import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { OrgUser } from '../../core/auth/decorators';
import { MailService } from '../../core/mail/mail.service';
import { mailLayout } from '../../core/mail/mail-templates';
import { ACC_PERMISSIONS as ACC } from '../accounting/accounting.manifest';
import { EntriesService } from '../accounting/entries.service';
import { BILLING_PERMISSIONS as P } from './billing.manifest';
import { BillingCore, blToday, customerCode, docCode, fromH, logEntry, r2, toH } from './billing-core.service';
import { CustomerReceiptDto, DecisionDto, FollowupDto, WriteoffDto } from './billing.dto';
import { AGING_BUCKETS, AgingKey, OpenInstallment, bucketOf, daysBetween, openInstallments } from './billing-terms';
import { DocumentsService, PENDING_VOUCHER, heldOn, outstandingOf } from './documents.service';
import {
  BlCustomer, BlDocument, BlFollowup, BlSettings, BlWriteoff, DOC_TYPES, FOLLOWUP_KINDS, FollowupKind, PAYMENT_TERMS, WRITEOFF_STATUS,
} from './entities/billing.entity';

const can = (a: OrgUser, code: string) => a.isSuperadmin || a.permissions.includes(code);
const sum = (xs: number[]) => fromH(xs.reduce((t, x) => t + toH(x), 0));
const HOUR = 3600_000;

type Buckets = Record<AgingKey, number>;
const emptyBuckets = (): Buckets => Object.fromEntries(AGING_BUCKETS.map((b) => [b.key, 0])) as Buckets;

interface OpenDoc {
  id: string; code: string; docType: string; issueDate: string; dueDate: string | null; total: number; outstanding: number; overdue: number;
  daysOverdue: number; installments: OpenInstallment[]; salespersonId: string | null; salespersonName: string | null;
}

/**
 * التحصيل (يملكه نظام الفوترة، والسندات يملكها النظام المالي):
 * أعمار الديون من جدول أقساط كل فاتورة، ومتابعات التحصيل ووعود السداد، وتحصيل دفعة واحدة من العميل وتوزيعها على فواتيره
 * بسندات قبض في النظام المالي، وتذكير العملاء بالبريد قبل الاستحقاق وبعده، وإعدام الدين المتعذر بطلب يعتمده موظف آخر وقيد يملكه نظام الفوترة.
 */
@Injectable()
export class CollectionsService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger('BillingCollections');
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly db: DataSource, private readonly core: BillingCore, private readonly docs: DocumentsService,
    private readonly entries: EntriesService, private readonly mail: MailService,
  ) {}

  onApplicationBootstrap() {
    if (process.env.JEST_WORKER_ID || process.env.BILLING_REMINDERS === 'off') return;
    const run = () => this.remindAll().catch((e) => this.logger.warn(`Billing reminders failed: ${(e as Error).message}`));
    setTimeout(run, 5 * 60_000).unref();
    this.timer = setInterval(run, 6 * HOUR);
    this.timer.unref();
  }

  onApplicationShutdown() {
    if (this.timer) clearInterval(this.timer);
  }

  private assertView(a: OrgUser) {
    // أمين الصندوق (سندات القبض) يرى المستحق على العميل ليوزع الدفعة على فواتيره
    if (![P.read, P.collections, P.reports, P.invoices, P.issue, P.writeoff, ACC.receipts].some((c) => can(a, c))) throw new ForbiddenException('لا تملك صلاحية عرض التحصيل');
  }

  /** الفواتير المفتوحة (صادرة غير محصلة بالكامل) مع أقساطها المتبقية */
  async openDocs(org: string, asOf: string, filter: { customerId?: string | null; salespersonId?: string | null } = {}, em: EntityManager = this.db.manager) {
    const rows = await em.getRepository(BlDocument).createQueryBuilder('d')
      .where(`d.organization_id = :org AND d.kind = 'invoice' AND d.status IN ('issued', 'partial')`, { org })
      .andWhere(filter.customerId ? 'd.customer_id = :c' : '1=1', { c: filter.customerId })
      .andWhere(filter.salespersonId ? 'd.salesperson_id = :sp' : '1=1', { sp: filter.salespersonId })
      .orderBy('d.issue_date').addOrderBy('d.doc_no').getMany();
    return rows.map((d) => {
      const inst = openInstallments(d, asOf).filter((x) => x.open > 0);
      return {
        doc: d,
        view: {
          id: d.id, code: docCode(d.kind, d.docNo), docType: d.docType, issueDate: d.issueDate, dueDate: d.dueDate, total: d.total, outstanding: outstandingOf(d),
          overdue: sum(inst.filter((x) => x.daysOverdue > 0).map((x) => x.open)), daysOverdue: Math.max(0, ...inst.map((x) => x.daysOverdue)), installments: inst,
          salespersonId: d.salespersonId, salespersonName: d.salespersonName,
        } as OpenDoc,
      };
    }).filter((x) => x.view.outstanding > 0);
  }

  /** أعمار الديون لكل عميل، مع آخر متابعة وأقرب موعد ووعود السداد المفتوحة */
  async aging(a: OrgUser, q: { asOf?: string; salespersonId?: string | null } = {}) {
    this.assertView(a);
    const org = a.organizationId;
    const asOf = q.asOf ?? blToday();
    const open = await this.openDocs(org, asOf, { salespersonId: q.salespersonId ?? null });
    const customers = new Map<string, { customerId: string | null; name: string; code: string | null; email: string | null; phone: string | null; buckets: Buckets; total: number; overdue: number; docs: OpenDoc[]; maxDays: number }>();
    const totals = emptyBuckets();
    for (const { doc, view } of open) {
      const key = doc.customerId ?? `cash:${doc.buyer?.name ?? ''}`;
      const c = customers.get(key) ?? { customerId: doc.customerId, name: doc.buyer?.name ?? 'عميل نقدي', code: null, email: doc.buyer?.email ?? null, phone: doc.buyer?.phone ?? null, buckets: emptyBuckets(), total: 0, overdue: 0, docs: [], maxDays: 0 };
      for (const i of view.installments) {
        const b = bucketOf(i.daysOverdue);
        c.buckets[b] = fromH(toH(c.buckets[b]) + toH(i.open));
        totals[b] = fromH(toH(totals[b]) + toH(i.open));
      }
      c.total = fromH(toH(c.total) + toH(view.outstanding));
      c.overdue = fromH(toH(c.overdue) + toH(view.overdue));
      c.maxDays = Math.max(c.maxDays, view.daysOverdue);
      c.docs.push(view);
      customers.set(key, c);
    }
    const ids = [...customers.values()].map((c) => c.customerId).filter(Boolean) as string[];
    const [info, follow] = await Promise.all([
      ids.length ? this.db.query(`SELECT id, customer_no AS "no", name, email, phone FROM bl_customers WHERE organization_id = $1 AND id = ANY($2)`, [org, ids]) : [],
      ids.length ? this.db.query(
        `SELECT customer_id AS "customerId", MAX(created_at) AS "lastAt",
                to_char(MIN(next_date) FILTER (WHERE NOT done AND next_date IS NOT NULL), 'YYYY-MM-DD') AS "nextDate",
                to_char(MIN(promise_date) FILTER (WHERE NOT done AND promise_date IS NOT NULL), 'YYYY-MM-DD') AS "promiseDate",
                SUM(promise_amount) FILTER (WHERE NOT done AND promise_date IS NOT NULL)::float AS "promiseAmount"
           FROM bl_followups WHERE organization_id = $1 AND customer_id = ANY($2) GROUP BY customer_id`, [org, ids]) : [],
    ]) as [{ id: string; no: number; name: string; email: string | null; phone: string | null }[], { customerId: string; lastAt: Date; nextDate: string | null; promiseDate: string | null; promiseAmount: number | null }[]];
    const rows = [...customers.values()].map((c) => {
      const i = info.find((x) => x.id === c.customerId);
      const f = follow.find((x) => x.customerId === c.customerId);
      const promiseDate = f?.promiseDate ?? null;
      return {
        ...c, name: i?.name ?? c.name, code: i ? customerCode(i.no) : null, email: i?.email ?? c.email, phone: i?.phone ?? c.phone,
        lastFollowupAt: f?.lastAt ?? null, nextDate: f?.nextDate ?? null,
        promiseDate, promiseAmount: f?.promiseAmount ?? null, promiseBroken: !!promiseDate && promiseDate < asOf,
      };
    }).sort((x, y) => y.overdue - x.overdue || y.total - x.total);
    return {
      asOf, buckets: AGING_BUCKETS.map((b) => ({ key: b.key, label: b.label, amount: totals[b.key] })),
      total: sum(rows.map((r) => r.total)), overdue: sum(rows.map((r) => r.overdue)), customers: rows,
      // توقع التحصيل: الأقساط التي تستحق في الأسابيع القادمة
      forecast: this.forecast(open.map((x) => x.view), asOf),
    };
  }

  private forecast(docs: OpenDoc[], asOf: string) {
    const upcoming = docs.flatMap((d) => d.installments.filter((i) => i.daysOverdue === 0).map((i) => ({ days: daysBetween(asOf, i.dueDate), open: i.open })));
    return [7, 14, 30, 60, 90].map((w) => ({ days: w, amount: sum(upcoming.filter((x) => x.days <= w).map((x) => x.open)) }));
  }

  /** ملف التحصيل لعميل: فواتيره المفتوحة وأقساطها، وسجل المتابعات والوعود */
  async customer(a: OrgUser, customerId: string) {
    this.assertView(a);
    const org = a.organizationId;
    const c = await this.db.getRepository(BlCustomer).findOne({ where: { id: customerId, organizationId: org } });
    if (!c) throw new NotFoundException('العميل غير موجود');
    const asOf = blToday();
    const open = (await this.openDocs(org, asOf, { customerId })).map((x) => x.view);
    const buckets = emptyBuckets();
    for (const d of open) for (const i of d.installments) buckets[bucketOf(i.daysOverdue)] = fromH(toH(buckets[bucketOf(i.daysOverdue)]) + toH(i.open));
    const followups = await this.db.getRepository(BlFollowup).find({ where: { organizationId: org, customerId }, order: { createdAt: 'DESC' }, take: 200 });
    const [pending] = await this.db.query(
      `SELECT COALESCE(SUM(v.amount), 0)::float AS amount FROM acc_vouchers v JOIN bl_documents d ON d.id::text = v.source_ref AND d.organization_id = v.organization_id
        WHERE v.organization_id = $1 AND v.source_type = 'billing' AND d.customer_id = $2 AND v.status = ANY($3)`, [org, customerId, PENDING_VOUCHER]);
    return {
      customer: { id: c.id, code: customerCode(c.customerNo), name: c.name, phone: c.phone, email: c.email, creditLimit: c.creditLimit, paymentTerm: c.paymentTerm, paymentTermLabel: c.paymentTerm ? PAYMENT_TERMS[c.paymentTerm] : null },
      buckets: AGING_BUCKETS.map((b) => ({ key: b.key, label: b.label, amount: buckets[b.key] })),
      total: sum(open.map((d) => d.outstanding)), overdue: sum(open.map((d) => d.overdue)), pendingReceipts: pending.amount as number,
      docs: open, followups: followups.map((f) => ({ ...f, kindLabel: FOLLOWUP_KINDS[f.kind], promiseBroken: !!f.promiseDate && !f.done && f.promiseDate < asOf })),
      can: { followup: can(a, P.collections), receipt: can(a, ACC.receipts), writeoff: can(a, P.writeoff) },
    };
  }

  /** جدول المتابعة اليومي: متابعات حان موعدها ووعود سداد فات تاريخها */
  async agenda(a: OrgUser) {
    this.assertView(a);
    const rows: (BlFollowup & { customerName: string; customerNo: number })[] = await this.db.query(
      `SELECT f.id, f.kind, f.note, to_char(f.next_date, 'YYYY-MM-DD') AS "nextDate", to_char(f.promise_date, 'YYYY-MM-DD') AS "promiseDate",
              f.promise_amount::float AS "promiseAmount", f.customer_id AS "customerId", f.document_id AS "documentId", f.created_by_name AS "createdByName", f.created_at AS "createdAt",
              c.name AS "customerName", c.customer_no AS "customerNo"
         FROM bl_followups f JOIN bl_customers c ON c.id = f.customer_id AND c.organization_id = f.organization_id
        WHERE f.organization_id = $1 AND NOT f.done AND (f.next_date <= $2::date OR f.promise_date < $2::date)
        ORDER BY LEAST(COALESCE(f.next_date, f.promise_date), COALESCE(f.promise_date, f.next_date)) LIMIT 200`, [a.organizationId, blToday()]);
    return rows.map((r) => ({ ...r, customerCode: customerCode(r.customerNo), kindLabel: FOLLOWUP_KINDS[r.kind as FollowupKind], promiseBroken: !!r.promiseDate && r.promiseDate < blToday() }));
  }

  async addFollowup(a: OrgUser, dto: FollowupDto) {
    if (!can(a, P.collections)) throw new ForbiddenException('لا تملك صلاحية متابعة التحصيل');
    const org = a.organizationId;
    const c = await this.db.getRepository(BlCustomer).findOne({ where: { id: dto.customerId, organizationId: org } });
    if (!c) throw new NotFoundException('العميل غير موجود');
    if (dto.documentId) {
      const d = await this.db.getRepository(BlDocument).findOne({ where: { id: dto.documentId, organizationId: org } });
      if (!d || d.customerId !== c.id) throw new BadRequestException('الفاتورة غير موجودة لهذا العميل');
    }
    if (dto.kind === 'promise' && (!dto.promiseDate || !dto.promiseAmount)) throw new BadRequestException('وعد السداد يحتاج تاريخًا ومبلغًا');
    if (dto.promiseDate && dto.promiseDate < blToday()) throw new BadRequestException('تاريخ وعد السداد في الماضي');
    if (dto.nextDate && dto.nextDate < blToday()) throw new BadRequestException('تاريخ المتابعة التالية في الماضي');
    // متابعة جديدة تُغلق ما قبلها من مواعيد هذا العميل (تمت متابعته)، أما وعود السداد فتبقى حتى تُغلق
    await this.db.transaction(async (em) => {
      await em.query(`UPDATE bl_followups SET done = true WHERE organization_id = $1 AND customer_id = $2 AND NOT done AND promise_date IS NULL`, [org, c.id]);
      await em.getRepository(BlFollowup).save(em.create(BlFollowup, {
        organizationId: org, customerId: c.id, documentId: dto.documentId ?? null, kind: dto.kind as FollowupKind, note: dto.note,
        promiseDate: dto.kind === 'promise' ? dto.promiseDate! : null, promiseAmount: dto.kind === 'promise' ? r2(dto.promiseAmount!) : null,
        nextDate: dto.nextDate ?? null, createdById: a.id, createdByName: a.fullName,
      }));
    });
    return this.customer(a, c.id);
  }

  async closeFollowup(a: OrgUser, id: string) {
    if (!can(a, P.collections)) throw new ForbiddenException('لا تملك صلاحية متابعة التحصيل');
    const f = await this.db.getRepository(BlFollowup).findOne({ where: { id, organizationId: a.organizationId } });
    if (!f) throw new NotFoundException('المتابعة غير موجودة');
    if (f.kind === 'reminder') throw new BadRequestException('التذكير الآلي لا يحتاج إغلاقًا');
    await this.db.getRepository(BlFollowup).update({ id, organizationId: a.organizationId }, { done: true });
    return this.customer(a, f.customerId);
  }

  /**
   * تحصيل دفعة واحدة من العميل: سند قبض في النظام المالي لكل فاتورة (يمر بمراحل اعتماده)، والتوزيع المحدد أو بالأقدم استحقاقًا.
   * كل السندات في معاملة واحدة: إن تعذر سند واحد لا يُنشأ أي منها.
   */
  async receipt(a: OrgUser, dto: CustomerReceiptDto) {
    if (!can(a, ACC.receipts)) throw new ForbiddenException('التحصيل بسندات القبض لمن لديه صلاحية سندات القبض في النظام المالي');
    const org = a.organizationId;
    const c = await this.db.getRepository(BlCustomer).findOne({ where: { id: dto.customerId, organizationId: org } });
    if (!c) throw new NotFoundException('العميل غير موجود');
    if (dto.date > blToday()) throw new BadRequestException('تاريخ السند في المستقبل');
    const s = await this.core.settings(org);
    if (!s.receivablesAccountId) throw new BadRequestException('حدد حساب الذمم في إعدادات الفوترة');
    const made = await this.db.transaction(async (em) => {
      const open = await this.openDocs(org, blToday(), { customerId: c.id }, em);
      // المتاح لكل فاتورة بعد سندات القبض قيد الاعتماد وطلبات الإعدام المعلقة
      const held = new Map<string, number>();
      for (const o of open) held.set(o.doc.id, await heldOn(em, org, o.doc.id));
      const room = (id: string) => toH(open.find((x) => x.doc.id === id)!.view.outstanding) - (held.get(id) ?? 0);
      let plan: { documentId: string; amount: number }[];
      if (dto.allocations?.length) {
        if (new Set(dto.allocations.map((x) => x.documentId)).size !== dto.allocations.length) throw new BadRequestException('الفاتورة مكررة في التوزيع');
        for (const x of dto.allocations) if (!open.some((o) => o.doc.id === x.documentId)) throw new BadRequestException('فاتورة في التوزيع غير مفتوحة لهذا العميل');
        if (dto.allocations.reduce((t, x) => t + toH(x.amount), 0) !== toH(dto.amount)) throw new BadRequestException('مجموع التوزيع لا يساوي مبلغ الدفعة');
        plan = dto.allocations;
      } else {
        // بالأقدم: الأكثر تأخرًا ثم الأقرب استحقاقًا
        let left = toH(dto.amount);
        plan = [];
        const order = [...open].sort((x, y) => (x.view.installments[0]?.dueDate ?? '').localeCompare(y.view.installments[0]?.dueDate ?? ''));
        for (const o of order) {
          if (left <= 0) break;
          const take = Math.min(left, room(o.doc.id));
          if (take > 0) plan.push({ documentId: o.doc.id, amount: fromH(take) });
          left -= Math.max(0, take);
        }
        if (left > 0) throw new BadRequestException(`الدفعة أكبر من المستحق على العميل بعد السندات قيد الاعتماد بمبلغ ${fromH(left)}`);
      }
      const out: { serial: number; code: string; amount: number }[] = [];
      for (const x of plan) {
        const v = await this.docs.collectTx(em, a, s, x.documentId, { date: dto.date, method: dto.method, cashAccountId: dto.cashAccountId, amount: x.amount, note: dto.note ?? null });
        out.push({ serial: v.serial, code: open.find((o) => o.doc.id === x.documentId)!.view.code, amount: x.amount });
      }
      return out;
    });
    return { receipts: made, collection: await this.customer(a, c.id) };
  }

  // ---------------- إعدام الديون ----------------

  async writeoffs(a: OrgUser, status?: string) {
    this.assertView(a);
    const rows = await this.db.query(
      `SELECT w.id, w.document_id AS "documentId", w.amount::float AS amount, w.reason, w.status, w.requested_by_id AS "requestedById", w.requested_by_name AS "requestedByName",
              w.decided_by_name AS "decidedByName", w.decision_note AS "decisionNote", w.decided_at AS "decidedAt", w.entry_id AS "entryId", w.created_at AS "createdAt",
              d.kind, d.doc_no AS "docNo", d.buyer->>'name' AS buyer, to_char(d.issue_date, 'YYYY-MM-DD') AS "issueDate", d.total::float AS total
         FROM bl_writeoffs w JOIN bl_documents d ON d.id = w.document_id AND d.organization_id = w.organization_id
        WHERE w.organization_id = $1 AND ($2::text IS NULL OR w.status = $2) ORDER BY w.created_at DESC LIMIT 300`, [a.organizationId, status ?? null]);
    return rows.map((r: { kind: BlDocument['kind']; docNo: number; status: keyof typeof WRITEOFF_STATUS; requestedById: string }) => ({
      ...r, code: docCode(r.kind, r.docNo), statusLabel: WRITEOFF_STATUS[r.status], canDecide: r.status === 'pending' && can(a, P.writeoff) && (a.isSuperadmin || r.requestedById !== a.id),
    }));
  }

  /** طلب إعدام جزء من دين فاتورة أو كله (لا يتجاوز المتبقي بعد السندات والطلبات المعلقة) */
  async requestWriteoff(a: OrgUser, documentId: string, dto: WriteoffDto) {
    if (!can(a, P.writeoff)) throw new ForbiddenException('لا تملك صلاحية إعدام الديون');
    const org = a.organizationId;
    await this.db.transaction(async (em) => {
      const d = await em.getRepository(BlDocument).createQueryBuilder('d').setLock('pessimistic_write').where('d.id = :id AND d.organization_id = :org', { id: documentId, org }).getOne();
      if (!d) throw new NotFoundException('المستند غير موجود');
      if (d.kind !== 'invoice' || !['issued', 'partial'].includes(d.status)) throw new ConflictException('يُعدم الدين على فاتورة صادرة غير محصلة بالكامل');
      const room = toH(outstandingOf(d)) - (await heldOn(em, org, d.id));
      if (toH(dto.amount) > room) throw new BadRequestException(`المبلغ أكبر من المتبقي على الفاتورة بعد السندات والطلبات المعلقة (${fromH(Math.max(0, room))})`);
      await em.getRepository(BlWriteoff).save(em.create(BlWriteoff, {
        organizationId: org, documentId: d.id, amount: r2(dto.amount), reason: dto.reason, status: 'pending', requestedById: a.id, requestedByName: a.fullName,
      }));
      await em.getRepository(BlDocument).update({ id: d.id, organizationId: org }, { log: [...d.log, logEntry('طلب إعدام دين', a.fullName, `${r2(dto.amount)}: ${dto.reason}`)] });
    });
    return this.writeoffs(a);
  }

  /**
   * قرار طلب الإعدام من موظف غير الطالب (فصل المهام). الاعتماد ينشئ قيدًا يملكه نظام الفوترة:
   * مدين مصروف الديون المعدومة، دائن الذمم (على شريك العميل)، ويُخفض المتبقي على الفاتورة.
   */
  async decideWriteoff(a: OrgUser, id: string, dto: DecisionDto) {
    if (!can(a, P.writeoff)) throw new ForbiddenException('لا تملك صلاحية إعدام الديون');
    const org = a.organizationId;
    await this.db.transaction(async (em) => {
      const w = await em.getRepository(BlWriteoff).createQueryBuilder('w').setLock('pessimistic_write').where('w.id = :id AND w.organization_id = :org', { id, org }).getOne();
      if (!w) throw new NotFoundException('الطلب غير موجود');
      if (w.status !== 'pending') throw new ConflictException('تم البت في الطلب');
      if (!a.isSuperadmin && w.requestedById === a.id) throw new ForbiddenException('لا يعتمد الموظف طلب إعدام قدمه بنفسه (فصل المهام)');
      const d = await em.getRepository(BlDocument).createQueryBuilder('d').setLock('pessimistic_write').where('d.id = :id AND d.organization_id = :org', { id: w.documentId, org }).getOneOrFail();
      const label = `إعدام دين ${DOC_TYPES[d.docType]} ${docCode(d.kind, d.docNo)} على ${d.buyer?.name ?? 'عميل نقدي'}`.slice(0, 250);
      let entryId: string | null = null;
      if (dto.approve) {
        const s = await em.getRepository(BlSettings).findOneOrFail({ where: { organizationId: org } });
        if (!s.badDebtAccountId || !s.receivablesAccountId) throw new BadRequestException('حدد حساب مصروف الديون المعدومة وحساب الذمم في إعدادات الفوترة');
        // المتبقي الآن بعد سندات القبض قيد الاعتماد وطلبات الإعدام المعلقة الأخرى (هذا الطلب محسوب فيها فيُستثنى)
        const room = toH(outstandingOf(d)) - ((await heldOn(em, org, d.id)) - toH(w.amount));
        if (!['issued', 'partial'].includes(d.status) || toH(w.amount) > room) {
          throw new ConflictException('المبلغ أكبر من المتبقي على الفاتورة الآن بعد سندات القبض قيد الاعتماد. انتظر اعتماد السندات أو ارفض الطلب');
        }
        const customer = d.customerId ? await em.getRepository(BlCustomer).findOne({ where: { id: d.customerId, organizationId: org } }) : null;
        const entry = await this.entries.createBillingEntry(em, a, { documentDate: blToday(), description: label, counterparty: d.buyer?.name ?? null }, [
          { accountId: s.badDebtAccountId, debit: w.amount, credit: 0, label, analytic: d.analyticId ?? s.analyticId ? [{ analyticId: (d.analyticId ?? s.analyticId)!, percent: 100 }] : [] },
          { accountId: s.receivablesAccountId, debit: 0, credit: w.amount, label, partnerId: customer?.partnerId ?? undefined, analytic: [] },
        ]);
        entryId = entry.id;
        await em.getRepository(BlDocument).update({ id: d.id, organizationId: org }, {
          writtenOffAmount: fromH(toH(d.writtenOffAmount) + toH(w.amount)), log: [...d.log, logEntry('إعدام دين معتمد', a.fullName, `${w.amount} بقيد ${entry.entryNo}`)],
        });
        await this.docs.refresh(em, d.id, org);
      } else {
        await em.getRepository(BlDocument).update({ id: d.id, organizationId: org }, { log: [...d.log, logEntry('رفض طلب إعدام دين', a.fullName, dto.note ?? null)] });
      }
      await em.getRepository(BlWriteoff).update({ id: w.id, organizationId: org }, {
        status: dto.approve ? 'approved' : 'rejected', decidedById: a.id, decidedByName: a.fullName, decisionNote: dto.note ?? null, decidedAt: new Date(), entryId,
      });
    });
    return this.writeoffs(a);
  }

  // ---------------- تذكير العملاء ----------------

  /** محتوى التذكير: بيانات الفاتورة والمتبقي واستحقاقه، بلا روابط سرية */
  private reminderMail(orgName: string, d: BlDocument, i: OpenInstallment, kind: 'before' | 'after' | 'manual') {
    const code = docCode(d.kind, d.docNo);
    const title = kind === 'before' ? `تذكير بموعد سداد الفاتورة ${code}` : `تذكير بفاتورة مستحقة ${code}`;
    return mailLayout({
      title, subject: `${orgName}: ${title}`,
      greeting: `السلام عليكم ${d.buyer?.name ?? ''}`.trim(),
      paragraphs: [
        kind === 'before' ? `نذكّركم بأن موعد سداد الفاتورة يقترب. نشكر لكم تعاملكم مع ${orgName}.` : `نذكّركم بأن على الفاتورة مبلغًا مستحقًا لم يُسدد بعد. نأمل التكرم بسداده، وإن كنتم سددتم فنرجو تجاهل هذه الرسالة.`,
      ],
      facts: [
        { label: 'رقم الفاتورة', value: code, ltr: true },
        { label: 'تاريخ الفاتورة', value: d.issueDate, ltr: true },
        { label: d.installments.length > 1 ? `القسط ${i.no}` : 'المبلغ المستحق', value: `${i.open.toFixed(2)} ريال`, ltr: true },
        { label: 'تاريخ الاستحقاق', value: i.dueDate, ltr: true },
      ],
      note: `رسالة من ${orgName} عبر منصة سنابل.`,
    });
  }

  private async sendReminder(em: EntityManager, org: string, orgName: string, c: BlCustomer, d: BlDocument, i: OpenInstallment, kind: 'before' | 'after' | 'manual', key: string, by: { id: string | null; name: string }) {
    if (!c.email) return false;
    const m = this.reminderMail(orgName, d, i, kind);
    const added = await this.mail.queue({ to: c.email, ...m, kind: 'billing-reminder', event: 'billingReminders', organizationId: org, dedupeKey: `bl:${d.id}:${key}`, createdBy: by.id });
    if (!added.length) return false;
    await em.query(`UPDATE bl_documents SET reminders_sent = reminders_sent || $3::jsonb WHERE organization_id = $1 AND id = $2`, [org, d.id, JSON.stringify([key])]);
    await em.getRepository(BlFollowup).save(em.create(BlFollowup, {
      organizationId: org, customerId: c.id, documentId: d.id, kind: 'reminder', done: true, createdById: by.id, createdByName: by.name,
      note: `${kind === 'before' ? 'تذكير قبل الاستحقاق' : kind === 'after' ? `تذكير بعد الاستحقاق بـ ${i.daysOverdue} يومًا` : 'تذكير يدوي'}: القسط ${i.no} بمبلغ ${i.open} (${i.dueDate})`,
    }));
    return true;
  }

  /** تذكير يدوي بالبريد بأقدم مستحق على الفاتورة */
  async remind(a: OrgUser, documentId: string) {
    if (!can(a, P.collections)) throw new ForbiddenException('لا تملك صلاحية متابعة التحصيل');
    const org = a.organizationId;
    const d = await this.db.getRepository(BlDocument).findOne({ where: { id: documentId, organizationId: org } });
    if (!d) throw new NotFoundException('المستند غير موجود');
    const i = d.kind === 'invoice' && ['issued', 'partial'].includes(d.status) ? openInstallments(d, blToday()).find((x) => x.open > 0) : undefined;
    if (!i) throw new ConflictException('لا يوجد مستحق على هذه الفاتورة');
    const c = d.customerId ? await this.db.getRepository(BlCustomer).findOne({ where: { id: d.customerId, organizationId: org } }) : null;
    if (!c?.email) throw new BadRequestException('لا يوجد بريد إلكتروني للعميل. أضفه في ملف العميل أو أرسل التذكير بواتساب');
    const [o] = await this.db.query('SELECT name FROM organizations WHERE id = $1', [org]);
    const sent = await this.db.transaction((em) => this.sendReminder(em, org, o.name, c, d, i, 'manual', `manual:${blToday()}`, { id: a.id, name: a.fullName }));
    if (!sent) throw new ConflictException('أُرسل تذكير لهذه الفاتورة اليوم، أو أن إرسال البريد موقوف');
    return { sent: true, to: c.email };
  }

  /** المرور الدوري: لكل جمعية فعّلت التذكير، يُرسل تذكير قبل الاستحقاق بالأيام المحددة، وبعده في الأيام المحددة، مرة واحدة لكل قسط ومرحلة */
  async remindAll() {
    const today = blToday();
    const orgs: { id: string; name: string; reminders: BlSettings['reminders'] }[] = await this.db.query(
      `SELECT o.id, o.name, s.reminders FROM bl_settings s JOIN organizations o ON o.id = s.organization_id WHERE (s.reminders->>'enabled')::boolean AND s.mode <> 'off'`);
    let sent = 0;
    for (const o of orgs) {
      const open = await this.openDocs(o.id, today);
      for (const { doc } of open) {
        if (!doc.customerId) continue;
        const c = await this.db.getRepository(BlCustomer).findOne({ where: { id: doc.customerId, organizationId: o.id } });
        if (!c?.email || !c.isActive) continue;
        for (const i of openInstallments(doc, today).filter((x) => x.open > 0)) {
          const before = daysBetween(today, i.dueDate);
          let key: string | null = null;
          let kind: 'before' | 'after' = 'before';
          if (before === o.reminders.beforeDays && o.reminders.beforeDays > 0) key = `${i.no}:before`;
          else {
            const after = [...o.reminders.afterDays].reverse().find((n) => i.daysOverdue >= n);
            if (after) { key = `${i.no}:after:${after}`; kind = 'after'; }
          }
          if (!key || doc.remindersSent.includes(key)) continue;
          const ok = await this.db.transaction((em) => this.sendReminder(em, o.id, o.name, c, doc, i, kind, key!, { id: null, name: 'النظام' })).catch(() => false);
          if (ok) sent += 1;
          break;
        }
      }
    }
    return sent;
  }
}
