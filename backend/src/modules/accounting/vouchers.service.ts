import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Brackets, DataSource, EntityManager, In } from 'typeorm';
import { OrgUser } from '../../core/auth/decorators';
import { Organization, Role } from '../../core/entities';
import { FileStore } from '../../core/files/file-store.service';
import { AccCore, cents, fromCents, today, VOUCHER_LABEL } from './acc-core.service';
import { LineDto, RequestDecisionDto, VoucherDecisionDto, VoucherDto, VoucherRequestDto, VoucherStagesDto } from './accounting.dto';
import { ACC_PERMISSIONS as P } from './accounting.manifest';
import {
  CashAccount, JournalEntry, Voucher, VoucherAction, VoucherFile, VoucherKind, VoucherMethod, VoucherSource, VoucherStage, VoucherStatus,
  Partner,
} from './entities/accounting.entity';

/** سند تنشئه وحدة أخرى بسطور قيد ثابتة (مثل شراء أصل ثابت أو بيعه) */
export interface SystemVoucherInput {
  voucherDate: string; partyName: string; partnerId: string | null; amount: number; purpose: string;
  sourceType: VoucherSource; sourceRef: string | null; method: VoucherMethod; cashAccountId: string | null; counterAccountId: string;
  lines: LineDto[];
}
type VoucherListener = (em: EntityManager, v: Voucher, status: VoucherStatus) => Promise<void>;
type VoucherGuard = (em: EntityManager, v: Voucher) => Promise<void>;
import { EntriesService } from './entries.service';
import { tafqeetSar } from './tafqeet';

export const VOUCHER_STATUS_AR: Record<VoucherStatus, string> = {
  draft: 'مسودة', pending: 'قيد الاعتماد', returned: 'معاد للتعديل', completing: 'بانتظار إتمام الصرف', approved: 'معتمد ومرحّل', rejected: 'مرفوض', cancelled: 'ملغي',
};
const METHOD_AR = { cash: 'نقدًا', transfer: 'حوالة بنكية', cheque: 'شيك', card: 'شبكة / بطاقة', credit: 'آجل' } as const;
const ACTION_AR: Record<string, string> = {
  create: 'إنشاء السند', update: 'تعديل السند', submit: 'إرسال للاعتماد', approve: 'موافقة', final: 'اعتماد نهائي وترحيل القيد',
  reject: 'رفض', return: 'إرجاع للتعديل', request_draft: 'طلب إعادة للمسودة', request_cancel: 'طلب إلغاء',
  request_rejected: 'رفض الطلب', to_draft: 'إعادة للمسودة وعكس القيد', cancel: 'إلغاء السند',
  final_wait: 'اعتماد نهائي، بانتظار إتمام الصرف', complete: 'إتمام الصرف وترحيل القيد',
  no_doc_on: 'تعليم: لا يوجد مستند إتمام صرف', no_doc_off: 'إلغاء علامة «لا يوجد مستند إتمام صرف»',
  attach: 'إرفاق ملف', detach: 'حذف مرفق',
  request_amend: 'طلب تعديل السند بقيد عكسي', amend: 'تعديل بقيد عكسي: إلغاء السند وإنشاء سند جديد', amended_from: 'إنشاء السند مسودة من سند معتمد عُدِّل بقيد عكسي',
};
/**
 * سندات القبض التي تُعدَّل بعد اعتمادها بقيد عكسي وسند جديد: المنشأة يدويًا في النظام المالي فقط.
 * سندات القبض الصادرة من أنظمة أخرى (المتجر، الفوترة، المساهمات، العضويات، الاتصالات...) يملكها نظامها المصدر وتُصحح منه.
 */
export const AMENDABLE_RECEIPT_SOURCES: VoucherSource[] = ['manual', 'opportunity'];
const AMENDED_LABEL = 'ملغي، وعُدِّل بقيد عكسي';
const REVERSED_LABEL = 'ملغي بقيد عكسي';
const statusLabel = (v: Voucher) => v.amendedToId ? AMENDED_LABEL : v.status === 'cancelled' && v.reversalEntryId ? REVERSED_LABEL : VOUCHER_STATUS_AR[v.status];
/** السندات التي لم يكتمل أثرها في القيود بعد (تمنع إغلاق الشهر وتظهر في متابعة الترحيل) */
export const OPEN_VOUCHER_STATUSES: VoucherStatus[] = ['draft', 'pending', 'returned', 'completing'];
const MAX_ATTACHMENTS = 10;
const FILE_KIND_AR = { attachment: 'مرفق', completion: 'مستند إتمام الصرف' } as const;

export interface VoucherFilters { status?: VoucherStatus; q?: string; dateFrom?: string; dateTo?: string; mine?: boolean }

/**
 * سندات القبض والصرف: لكل نوع شاشته ومراحل اعتماده المستقلة (موافقة / رفض / إرجاع).
 * عند الاعتماد النهائي يصدر قيد يومية مرحّل برقم السند نفسه ولا يُعدَّل. التعديل بعده بإعادة السند للمسودة،
 * فيُعكس القيد (يبقى رقمه ويظهر ملغيًا). سند القبض يعاد أو يُلغى باعتماد ثنائي، وسند الصرف يعيده المعتمد النهائي فقط.
 */
@Injectable()
export class VouchersService {
  constructor(private readonly db: DataSource, private readonly core: AccCore, private readonly entries: EntriesService, private readonly files: FileStore) {}

  private readonly listeners = new Map<VoucherSource, VoucherListener>();
  private readonly guards = new Map<VoucherSource, VoucherGuard>();

  /** تُبلَّغ الوحدة المصدر بتغير حالة سنداتها داخل المعاملة نفسها (اعتماد، رفض، إرجاع، إلغاء، إعادة للمسودة) */
  onStatusChange(source: VoucherSource, fn: VoucherListener) {
    this.listeners.set(source, fn);
  }

  /** تتحقق الوحدة المصدر قبل عكس قيد سند معتمد (مثل منع إلغاء شراء أصل احتُسب له إهلاك) */
  onBeforeReverse(source: VoucherSource, fn: VoucherGuard) {
    this.guards.set(source, fn);
  }

  private async notify(em: EntityManager, id: string) {
    const v = await em.getRepository(Voucher).findOneOrFail({ where: { id } });
    const fn = this.listeners.get(v.sourceType);
    if (fn) await fn(em, v, v.status);
  }

  private managePerm(kind: VoucherKind) {
    return kind === 'receipt' ? P.receipts : P.payments;
  }

  /** سند قبض منشأ في النظام المالي (لا يملكه نظام مصدر آخر)، فيُعدَّل بعد اعتماده بقيد عكسي وسند جديد */
  private amendable(v: Voucher) {
    return v.kind === 'receipt' && AMENDABLE_RECEIPT_SOURCES.includes(v.sourceType) && !v.customLines;
  }

  private assertManage(actor: OrgUser, kind: VoucherKind) {
    if (!actor.permissions.includes(this.managePerm(kind))) {
      throw new ForbiddenException(kind === 'receipt' ? 'ليست لديك صلاحية سندات القبض' : 'ليست لديك صلاحية سندات الصرف');
    }
  }

  private async roleIds(actor: OrgUser): Promise<Set<string>> {
    const rows: { role_id: string }[] = await this.db.query('SELECT role_id FROM effective_user_roles WHERE user_id = $1', [actor.id]);
    return new Set(rows.map((r) => r.role_id));
  }

  private canDecideStage(actor: OrgUser, stage: VoucherStage | null | undefined, roles: Set<string>) {
    if (!actor.permissions.includes(P.approveVouchers)) return false;
    if (!stage?.roleId || actor.isSuperadmin) return true;
    return roles.has(stage.roleId);
  }

  // ---------------- مراحل الاعتماد ----------------

  async stages(org: string, kind: VoucherKind, em: EntityManager = this.db.manager) {
    return em.getRepository(VoucherStage).find({ where: { organizationId: org, kind }, order: { sortOrder: 'ASC' } });
  }

  async listStages(actor: OrgUser, kind: VoucherKind) {
    const stages = await this.stages(actor.organizationId, kind);
    const roleIds = stages.map((s) => s.roleId).filter(Boolean) as string[];
    const roles = roleIds.length ? await this.db.getRepository(Role).find({ where: { id: In(roleIds) } }) : [];
    const pending: { current_stage_id: string; n: number }[] = await this.db.query(
      `SELECT current_stage_id, COUNT(*)::int AS n FROM acc_vouchers WHERE organization_id = $1 AND status = 'pending' GROUP BY 1`, [actor.organizationId]);
    return stages.map((s) => ({
      id: s.id, name: s.name, instructions: s.instructions, sortOrder: s.sortOrder, roleId: s.roleId,
      roleName: roles.find((r) => r.id === s.roleId)?.name ?? null, pending: pending.find((p) => p.current_stage_id === s.id)?.n ?? 0,
    }));
  }

  async saveStages(actor: OrgUser, kind: VoucherKind, dto: VoucherStagesDto) {
    const org = actor.organizationId;
    await this.db.transaction(async (em) => {
      const repo = em.getRepository(VoucherStage);
      const existing = await this.stages(org, kind, em);
      const roleIds = [...new Set(dto.stages.map((s) => s.roleId).filter(Boolean) as string[])];
      if (roleIds.length && (await em.count(Role, { where: { id: In(roleIds), organizationId: org } })) !== roleIds.length) {
        throw new BadRequestException('أحد الأدوار المختارة غير موجود');
      }
      const keep = new Set(dto.stages.map((s) => s.id).filter(Boolean));
      for (const s of existing.filter((x) => !keep.has(x.id))) {
        const n = await em.count(Voucher, { where: { currentStageId: s.id, status: 'pending' } });
        if (n) throw new ConflictException(`لا يمكن حذف مرحلة «${s.name}» وعليها ${n} سند ينتظر القرار`);
        await repo.delete({ id: s.id });
      }
      for (const [i, s] of dto.stages.entries()) {
        const data = { name: s.name, instructions: s.instructions ?? null, roleId: s.roleId ?? null, sortOrder: i + 1 };
        if (s.id && existing.some((x) => x.id === s.id)) await repo.update({ id: s.id }, data);
        else await repo.save(repo.create({ organizationId: org, kind, ...data }));
      }
    });
    return this.listStages(actor, kind);
  }

  // ---------------- القراءة ----------------

  async list(actor: OrgUser, kind: VoucherKind, f: VoucherFilters) {
    const org = actor.organizationId;
    const qb = this.db.getRepository(Voucher).createQueryBuilder('v')
      .leftJoinAndSelect('v.cashAccount', 'c').leftJoinAndSelect('v.counterAccount', 'a')
      .where('v.organization_id = :org AND v.kind = :kind', { org, kind });
    if (f.status) qb.andWhere('v.status = :st', { st: f.status });
    if (f.dateFrom) qb.andWhere('v.voucher_date >= :df', { df: f.dateFrom });
    if (f.dateTo) qb.andWhere('v.voucher_date <= :dt', { dt: f.dateTo });
    if (f.q) {
      const q = f.q.trim();
      qb.andWhere(new Brackets((w) => {
        w.where('v.party_name ILIKE :q', { q: `%${q}%` }).orWhere('v.purpose ILIKE :q', { q: `%${q}%` });
        if (/^\d+$/.test(q)) w.orWhere('v.serial = :n', { n: Number(q) });
      }));
    }
    const rows = await qb.orderBy('v.serial', 'DESC').take(500).getMany();
    const [stages, roles] = await Promise.all([this.stages(org, kind), this.roleIds(actor)]);
    const counts: { status: VoucherStatus; n: number; total: string }[] = await this.db.query(
      'SELECT status, COUNT(*)::int AS n, COALESCE(SUM(amount), 0) AS total FROM acc_vouchers WHERE organization_id = $1 AND kind = $2 GROUP BY 1', [org, kind]);
    const items = rows.map((v) => {
      const stage = stages.find((s) => s.id === v.currentStageId);
      return {
        id: v.id, serial: v.serial, voucherDate: v.voucherDate, partyName: v.partyName, amount: v.amount, purpose: v.purpose,
        method: v.method, methodLabel: METHOD_AR[v.method], cashAccountName: v.cashAccount?.name ?? '', counterAccount: v.counterAccount ? `${v.counterAccount.code} ${v.counterAccount.name}` : '',
        status: v.status, statusLabel: statusLabel(v), stageName: stage?.name ?? null, requestKind: v.requestKind,
        amended: !!v.amendedToId, amendedFrom: !!v.amendedFromId,
        noCompletionDoc: v.kind === 'payment' && v.noCompletionDoc,
        awaitingMe: (v.status === 'pending' && this.canDecideStage(actor, stage, roles))
          || (v.status === 'completing' && actor.permissions.includes(P.payments))
          || (!!v.requestKind && v.kind === 'receipt' && actor.permissions.includes(P.approveReceiptCancel) && v.requestById !== actor.id),
        createdByName: v.createdByName,
      };
    });
    return {
      items: f.mine ? items.filter((i) => i.awaitingMe) : items,
      counts: Object.fromEntries(counts.map((c) => [c.status, { count: c.n, total: Number(c.total) }])),
      stagesCount: stages.length,
    };
  }

  private async load(em: EntityManager, org: string, id: string, lock = true) {
    const qb = em.getRepository(Voucher).createQueryBuilder('v').where('v.id = :id AND v.organization_id = :org', { id, org });
    if (lock) qb.setLock('pessimistic_write');
    const v = await qb.getOne();
    if (!v) throw new NotFoundException('السند غير موجود');
    return v;
  }

  async get(actor: OrgUser, id: string) {
    const org = actor.organizationId;
    const v = await this.db.getRepository(Voucher).findOne({
      where: { id, organizationId: org },
      relations: { fiscalYear: true, cashAccount: { glAccount: true }, counterAccount: true, partner: true },
    });
    if (!v) throw new NotFoundException('السند غير موجود');
    const [stages, roles, actions, orgRow, entries, files, settings] = await Promise.all([
      this.stages(org, v.kind), this.roleIds(actor),
      this.db.getRepository(VoucherAction).find({ where: { voucherId: v.id, organizationId: org }, order: { createdAt: 'ASC' } }),
      this.db.getRepository(Organization).findOneOrFail({ where: { id: org } }),
      this.db.getRepository(JournalEntry).find({ where: { voucherId: v.id, organizationId: org }, order: { entryNo: 'ASC' } }),
      this.db.getRepository(VoucherFile).find({ where: { voucherId: v.id, organizationId: org }, order: { createdAt: 'ASC' } }),
      this.core.settings(org),
    ]);
    const analyticIds = v.analytic.map((a) => a.analyticId);
    const names: { id: string; code: string; name: string }[] = analyticIds.length
      ? await this.db.query('SELECT id, code, name FROM acc_analytic_accounts WHERE id = ANY($1)', [analyticIds]) : [];
    const stage = stages.find((s) => s.id === v.currentStageId);
    const linkIds = [v.amendedFromId, v.amendedToId].filter(Boolean) as string[];
    const links = linkIds.length ? await this.db.getRepository(Voucher).find({ where: { id: In(linkIds), organizationId: org } }) : [];
    const link = (lid: string | null) => {
      const x = lid ? links.find((l) => l.id === lid) : null;
      return x ? { id: x.id, serial: x.serial, status: x.status, statusLabel: VOUCHER_STATUS_AR[x.status] } : null;
    };
    const manage = actor.permissions.includes(this.managePerm(v.kind));
    const finalApprover = this.isFinalApprover(actor, stages, roles);
    const editable = v.status === 'draft' || v.status === 'returned';
    const isPayment = v.kind === 'payment';
    return {
      id: v.id, kind: v.kind, kindLabel: VOUCHER_LABEL[v.kind], serial: v.serial, fiscalYear: v.fiscalYear?.name, voucherDate: v.voucherDate,
      partyName: v.partyName, partnerId: v.partnerId, partnerName: v.partner?.name ?? null,
      amount: v.amount, amountWords: tafqeetSar(v.amount), purpose: v.purpose,
      sourceType: v.sourceType, sourceRef: v.sourceRef, projectName: v.projectName,
      method: v.method, methodLabel: METHOD_AR[v.method], methodRef: v.methodRef,
      cashAccountId: v.cashAccountId, cashAccountName: v.cashAccount?.name ?? '', cashKind: v.cashAccount?.kind,
      cashGl: v.cashAccount?.glAccount ? `${v.cashAccount.glAccount.code} ${v.cashAccount.glAccount.name}` : '',
      counterAccountId: v.counterAccountId, counterAccountCode: v.counterAccount?.code, counterAccountName: v.counterAccount?.name,
      analytic: v.analytic.map((a) => ({ ...a, code: names.find((n) => n.id === a.analyticId)?.code ?? '', name: names.find((n) => n.id === a.analyticId)?.name ?? '' })),
      status: v.status, statusLabel: statusLabel(v),
      amendedFrom: link(v.amendedFromId), amendedTo: link(v.amendedToId), reversalEntryId: v.reversalEntryId,
      amendable: this.amendable(v),
      stages: stages.map((s) => ({ id: s.id, name: s.name, instructions: s.instructions })), currentStageId: v.currentStageId, stageName: stage?.name ?? null,
      request: v.requestKind && { kind: v.requestKind, byName: v.requestByName, reason: v.requestReason, at: v.requestAt },
      entries: entries.map((e) => ({ id: e.id, entryNo: e.entryNo, status: e.status, reversal: !!e.reversesEntryId, cancelReason: e.cancelReason, postedAt: e.postedAt, cancelledAt: e.cancelledAt })),
      entryId: v.entryId, approvedAt: v.approvedAt, createdByName: v.createdByName, createdAt: v.createdAt,
      noCompletionDoc: isPayment && v.noCompletionDoc, completedAt: v.completedAt,
      /** هل يمر السند بمرحلة إتمام الصرف قبل ترحيل قيده */
      completionStage: v.status === 'completing' || !!v.completedAt
        || (isPayment && v.method !== 'credit' && !v.noCompletionDoc && settings.paymentCompletion && ['draft', 'returned', 'pending'].includes(v.status)),
      files: files.map((x) => ({
        id: x.id, kind: x.kind, kindLabel: FILE_KIND_AR[x.kind], name: x.fileName, mime: x.fileMime, size: x.fileSize, note: x.note,
        uploadedByName: x.uploadedByName, at: x.createdAt,
      })),
      lockedSource: v.sourceType === 'assets' || v.sourceType === 'procurement' || v.sourceType === 'billing',
      lines: v.customLines ? await this.linesView(v.customLines) : null,
      organization: { name: orgRow.name, taxNumber: (orgRow as Organization & { taxNumber?: string | null }).taxNumber ?? null },
      actions: actions.map((a) => ({ id: a.id, action: a.action, label: ACTION_AR[a.action] ?? a.action, stageName: a.stageName, note: a.note, actorName: a.actorName, at: a.createdAt })),
      can: {
        edit: editable && manage && v.sourceType !== 'assets' && v.sourceType !== 'procurement' && v.sourceType !== 'billing',
        submit: editable && manage,
        decide: v.status === 'pending' && this.canDecideStage(actor, stage, roles),
        approveDirect: editable && !stages.length && actor.permissions.includes(P.approveVouchers),
        cancelDraft: editable && manage && !v.amendedFromId,
        request: (v.status === 'approved' || (v.status === 'completing' && isPayment)) && !v.requestKind
          && (v.kind === 'receipt' ? actor.permissions.includes(P.cancel) : finalApprover),
        /** تعديل سند القبض المعتمد بقيد عكسي وسند جديد (طلب يعتمده مستخدم آخر) */
        amend: v.status === 'approved' && !v.requestKind && this.amendable(v) && actor.permissions.includes(P.amendReceipts),
        /** إعادة سند القبض اليدوي للمسودة برقمه لم تعد متاحة: يُعدَّل بقيد عكسي بدلًا منها */
        toDraft: !(v.kind === 'receipt' && this.amendable(v)),
        decideRequest: !!v.requestKind && actor.permissions.includes(P.approveReceiptCancel) && v.requestById !== actor.id,
        complete: v.status === 'completing' && manage,
        setNoCompletion: isPayment && v.method !== 'credit' && manage && editable,
        attach: manage && (editable || v.status === 'completing') && files.filter((x) => x.kind === 'attachment').length < MAX_ATTACHMENTS,
        removeFile: manage && editable,
      },
    };
  }

  private async linesView(lines: NonNullable<Voucher['customLines']>) {
    const ids = [...new Set(lines.map((l) => l.accountId))];
    const accs: { id: string; code: string; name: string }[] = await this.db.query('SELECT id, code, name FROM acc_accounts WHERE id = ANY($1)', [ids]);
    return lines.map((l) => {
      const a = accs.find((x) => x.id === l.accountId);
      return { accountCode: a?.code ?? '', accountName: a?.name ?? '', debit: l.debit, credit: l.credit, label: l.label };
    });
  }

  /** المعتمد النهائي: صاحب قرار المرحلة الأخيرة (أو صاحب صلاحية الاعتماد إن لم تُعرَّف مراحل) */
  private isFinalApprover(actor: OrgUser, stages: VoucherStage[], roles: Set<string>) {
    return this.canDecideStage(actor, stages.at(-1) ?? null, roles);
  }

  // ---------------- الإنشاء والتعديل ----------------

  /** بناء سطور القيد المقابل للسند والتحقق منها بقواعد القيود نفسها */
  private async buildLines(em: EntityManager, org: string, kind: VoucherKind, d: {
    amount: number; purpose: string; cashAccountId: string; counterAccountId: string; partnerId: string | null; analytic: { analyticId: string; percent: number }[];
  }): Promise<LineDto[]> {
    const cash = await em.getRepository(CashAccount).findOne({ where: { id: d.cashAccountId, organizationId: org } });
    if (!cash) throw new BadRequestException('البنك أو الصندوق غير موجود');
    if (!cash.isActive) throw new BadRequestException(`«${cash.name}» موقوف`);
    if (cash.glAccountId === d.counterAccountId) throw new BadRequestException('الحساب المقابل هو نفسه حساب البنك أو الصندوق');
    const amount = fromCents(cents(d.amount));
    const cashLine: LineDto = { accountId: cash.glAccountId, debit: kind === 'receipt' ? amount : 0, credit: kind === 'payment' ? amount : 0, label: d.purpose };
    const counterLine: LineDto = {
      accountId: d.counterAccountId, debit: kind === 'payment' ? amount : 0, credit: kind === 'receipt' ? amount : 0, label: d.purpose,
      partnerId: d.partnerId, analytic: d.analytic,
    };
    const lines = kind === 'receipt' ? [cashLine, counterLine] : [counterLine, cashLine];
    await this.entries.cleanLines(org, kind, lines, em);
    return lines;
  }

  private async log(em: EntityManager, actor: OrgUser, v: Voucher, action: string, note: string | null = null, stageName: string | null = null) {
    await em.getRepository(VoucherAction).save(em.create(VoucherAction, {
      organizationId: v.organizationId, voucherId: v.id, action, note, stageName, actorId: actor.id, actorName: actor.fullName,
    }));
  }

  /** الشريك المسجل يحدد الحساب المقابل من ملفه تلقائيًا (حساب العميل أو المورد في الدليل) */
  private async fields(em: EntityManager, org: string, kind: VoucherKind, dto: VoucherDto) {
    let counterAccountId = dto.counterAccountId ?? null;
    if (dto.partnerId) {
      const p = await em.getRepository(Partner).findOne({ where: { id: dto.partnerId, organizationId: org } });
      if (!p) throw new BadRequestException('الشريك غير موجود');
      if (p.accountId) counterAccountId = p.accountId;
    }
    if (!counterAccountId) throw new BadRequestException('اختر الحساب المقابل، أو اربط الشريك بحساب في ملفه');
    return {
      voucherDate: dto.voucherDate, partyName: dto.partyName, partnerId: dto.partnerId ?? null, amount: fromCents(cents(dto.amount)),
      purpose: dto.purpose, sourceType: dto.sourceType ?? 'manual', sourceRef: dto.sourceRef ?? null, projectName: dto.projectName ?? null,
      method: dto.method, methodRef: dto.methodRef ?? null, cashAccountId: dto.cashAccountId, counterAccountId,
      analytic: (dto.analytic ?? []).map((a) => ({ analyticId: a.analyticId, percent: a.percent })),
      noCompletionDoc: kind === 'payment' && !!dto.noCompletionDoc,
    };
  }

  async create(actor: OrgUser, kind: VoucherKind, dto: VoucherDto) {
    this.assertManage(actor, kind);
    const id = await this.db.transaction(async (em) => (await this.insertDraft(em, actor, kind, dto)).id);
    return this.get(actor, id);
  }

  /**
   * سند مسودة تنشئه وحدة أخرى (مثل مسير الرواتب) داخل معاملتها. صلاحية الإنشاء تتحقق منها الوحدة المرسلة،
   * ثم يمر السند بمراحل اعتماد سندات الصرف المعتادة في النظام المالي.
   */
  async insertDraft(em: EntityManager, actor: OrgUser, kind: VoucherKind, dto: VoucherDto) {
    const org = actor.organizationId;
    const year = await this.core.assertWritable(org, dto.voucherDate, em);
    await this.entries.assertNoApprovedInventory(em, year);
    const f = await this.fields(em, org, kind, dto);
    await this.buildLines(em, org, kind, f);
    // الرقم يُحجز عند الإنشاء ولا يُعاد استخدامه أبدًا (يبقى ولو أُلغي السند)
    const serial = await this.entries.reserveSerial(em, year, kind);
    const v = await em.getRepository(Voucher).save(em.create(Voucher, {
      organizationId: org, kind, fiscalYearId: year.id, serial, ...f, status: 'draft', createdById: actor.id, createdByName: actor.fullName,
    }));
    await this.log(em, actor, v, 'create');
    return v;
  }

  /**
   * سند بسطور قيد ثابتة تنشئه وحدة أخرى (الأصول الثابتة): يُتحقق من سطوره بقواعد القيود، ثم يُرسل لمراحل الاعتماد مباشرة
   * إن وُجدت مراحل، وإلا يبقى مسودة يعتمدها صاحب صلاحية اعتماد السندات. لا يُعدَّل من النظام المالي.
   */
  async insertSystemDraft(em: EntityManager, actor: OrgUser, kind: VoucherKind, d: SystemVoucherInput) {
    const org = actor.organizationId;
    const year = await this.core.assertWritable(org, d.voucherDate, em);
    await this.entries.assertNoApprovedInventory(em, year);
    await this.entries.cleanLines(org, kind, d.lines, em, d.method !== 'credit');
    const serial = await this.entries.reserveSerial(em, year, kind);
    const v = await em.getRepository(Voucher).save(em.create(Voucher, {
      organizationId: org, kind, fiscalYearId: year.id, serial, voucherDate: d.voucherDate, partyName: d.partyName, partnerId: d.partnerId,
      amount: fromCents(cents(d.amount)), purpose: d.purpose, sourceType: d.sourceType, sourceRef: d.sourceRef, projectName: null,
      method: d.method, methodRef: null, cashAccountId: d.cashAccountId, counterAccountId: d.counterAccountId, analytic: [],
      customLines: d.lines.map((l) => ({ accountId: l.accountId, debit: l.debit, credit: l.credit, label: l.label ?? null, partnerId: l.partnerId ?? null, analytic: l.analytic ?? [] })),
      status: 'draft', createdById: actor.id, createdByName: actor.fullName,
    }));
    await this.log(em, actor, v, 'create');
    const stages = await this.stages(org, kind, em);
    if (stages.length) {
      await em.getRepository(Voucher).update({ id: v.id }, { status: 'pending', currentStageId: stages[0].id });
      await this.log(em, actor, v, 'submit', null, stages[0].name);
    }
    return em.getRepository(Voucher).findOneOrFail({ where: { id: v.id } });
  }

  async update(actor: OrgUser, id: string, dto: VoucherDto) {
    const org = actor.organizationId;
    await this.db.transaction(async (em) => {
      const v = await this.load(em, org, id);
      this.assertManage(actor, v.kind);
      if (v.status !== 'draft' && v.status !== 'returned') throw new ConflictException('لا يُعدَّل السند إلا وهو مسودة أو معاد للتعديل');
      if (v.sourceType === 'assets') throw new ConflictException('هذا السند صادر من الأصول الثابتة ولا يُعدَّل من النظام المالي. يمكن إرساله للاعتماد أو إلغاؤه');
      if (v.sourceType === 'billing') throw new ConflictException('هذا السند تحصيل لفاتورة مبيعات صادر من نظام الفوترة، ولا يُعدَّل. يمكن إرساله للاعتماد أو إلغاؤه وإنشاء غيره');
      if (v.sourceType === 'procurement') throw new ConflictException('هذا السند سداد لفاتورة مورد صادر من مستحقات الموردين، ولا يُعدَّل. يمكن إرساله للاعتماد أو إلغاؤه وإنشاء غيره');
      const year = await this.core.assertWritable(org, dto.voucherDate, em);
      if (year.id !== v.fiscalYearId) throw new BadRequestException('لا يمكن نقل السند إلى سنة مالية أخرى، لأن رقمه محجوز في سنته');
      const f = await this.fields(em, org, v.kind, dto);
      await this.buildLines(em, org, v.kind, f);
      await em.getRepository(Voucher).update({ id, organizationId: org }, f);
      await this.log(em, actor, v, 'update');
      if (f.noCompletionDoc !== v.noCompletionDoc) await this.log(em, actor, v, f.noCompletionDoc ? 'no_doc_on' : 'no_doc_off');
    });
    return this.get(actor, id);
  }

  // ---------------- الاعتماد ----------------

  async submit(actor: OrgUser, id: string) {
    const org = actor.organizationId;
    await this.db.transaction(async (em) => {
      const v = await this.load(em, org, id);
      this.assertManage(actor, v.kind);
      if (v.status !== 'draft' && v.status !== 'returned') throw new ConflictException('السند ليس مسودة');
      await this.core.assertWritable(org, v.voucherDate, em);
      const stages = await this.stages(org, v.kind, em);
      if (!stages.length) {
        if (!actor.permissions.includes(P.approveVouchers)) {
          throw new ForbiddenException('لم تُعرَّف مراحل اعتماد لهذا النوع، واعتماد السند مباشرة يحتاج صلاحية اعتماد السندات');
        }
        // السند البديل في التعديل بقيد عكسي يعتمده مستخدم غير صاحب طلب التعديل (فصل المهام)
        if (v.amendedFromId && v.createdById === actor.id) {
          throw new ForbiddenException('هذا السند بديل لسند قبض عُدِّل بقيد عكسي، ويعتمده مستخدم غير صاحب طلب التعديل');
        }
        await this.log(em, actor, v, 'submit');
        await this.finalize(em, actor, v, null);
        return;
      }
      await em.getRepository(Voucher).update({ id, organizationId: org }, { status: 'pending', currentStageId: stages[0].id });
      await this.log(em, actor, v, 'submit', null, stages[0].name);
    });
    return this.get(actor, id);
  }

  async decide(actor: OrgUser, id: string, dto: VoucherDecisionDto) {
    const org = actor.organizationId;
    await this.db.transaction(async (em) => {
      const v = await this.load(em, org, id);
      if (v.status !== 'pending') throw new ConflictException('السند لا ينتظر قرارًا');
      const stages = await this.stages(org, v.kind, em);
      const idx = stages.findIndex((s) => s.id === v.currentStageId);
      const stage = stages[idx];
      if (!this.canDecideStage(actor, stage, await this.roleIds(actor))) throw new ForbiddenException('القرار في هذه المرحلة ليس من صلاحيتك');
      if (dto.decision !== 'approve' && !dto.note) throw new BadRequestException(dto.decision === 'reject' ? 'اكتب سبب الرفض' : 'اكتب سبب الإرجاع');
      const repo = em.getRepository(Voucher);
      if (dto.decision === 'reject') {
        await repo.update({ id, organizationId: org }, { status: 'rejected', currentStageId: null });
        await this.log(em, actor, v, 'reject', dto.note ?? null, stage?.name ?? null);
        await this.notify(em, id);
      } else if (dto.decision === 'return') {
        await repo.update({ id, organizationId: org }, { status: 'returned', currentStageId: null });
        await this.log(em, actor, v, 'return', dto.note ?? null, stage?.name ?? null);
        await this.notify(em, id);
      } else if (idx >= 0 && idx < stages.length - 1) {
        await repo.update({ id, organizationId: org }, { currentStageId: stages[idx + 1].id });
        await this.log(em, actor, v, 'approve', dto.note ?? null, stage.name);
      } else {
        await this.log(em, actor, v, 'approve', dto.note ?? null, stage?.name ?? null);
        await this.finalize(em, actor, v, stage?.name ?? null);
      }
    });
    return this.get(actor, id);
  }

  /**
   * هل يحتاج سند الصرف مرحلة «إتمام الصرف» (إرفاق مستند البنك) قبل ترحيل قيده؟
   * لا يحتاجها سند القبض، ولا سند الصرف الآجل (لا خروج للنقد فيه)، ولا السند المعلَّم بـ«لا يوجد مستند إتمام صرف»،
   * ولا سندات الجمعية التي أوقفت المرحلة من الإعدادات.
   */
  private async needsCompletion(em: EntityManager, v: Voucher) {
    if (v.kind !== 'payment' || v.method === 'credit' || v.noCompletionDoc) return false;
    return (await this.core.settings(v.organizationId, em)).paymentCompletion;
  }

  /** الاعتماد النهائي: قيد يومية مرحّل برقم السند، أو انتظار إتمام الصرف إن كان السند يحتاج مستند البنك */
  private async finalize(em: EntityManager, actor: OrgUser, v: Voucher, stageName: string | null) {
    await this.core.assertWritable(v.organizationId, v.voucherDate, em);
    if (await this.needsCompletion(em, v)) {
      await em.getRepository(Voucher).update({ id: v.id, organizationId: v.organizationId }, { status: 'completing', currentStageId: null, approvedAt: new Date() });
      await this.log(em, actor, v, 'final_wait', 'يُرحَّل القيد بعد إرفاق مستند يؤكد الصرف من البنك', stageName);
      return;
    }
    await this.post(em, actor, v, stageName, 'final');
  }

  /** ترحيل قيد السند برقمه وإبلاغ الوحدة المصدر بأن السند صار معتمدًا */
  private async post(em: EntityManager, actor: OrgUser, v: Voucher, stageName: string | null, action: 'final' | 'complete') {
    const year = await this.core.assertWritable(v.organizationId, v.voucherDate, em);
    const lines: LineDto[] = v.customLines
      ? v.customLines.map((l) => ({ accountId: l.accountId, debit: l.debit, credit: l.credit, label: l.label ?? undefined, partnerId: l.partnerId ?? undefined, analytic: l.analytic ?? [] }))
      : await this.buildLines(em, v.organizationId, v.kind, { ...v, cashAccountId: v.cashAccountId ?? '' });
    const entry = await this.entries.createVoucherEntry(em, actor, year, v.kind, { id: v.id, serial: v.serial }, {
      documentDate: v.voucherDate, description: `${VOUCHER_LABEL[v.kind]} رقم ${v.serial}: ${v.purpose}`, counterparty: v.partyName,
    }, lines, v.method !== 'credit');
    const now = new Date();
    await em.getRepository(Voucher).update({ id: v.id, organizationId: v.organizationId }, {
      status: 'approved', currentStageId: null, entryId: entry.id,
      ...(action === 'final' ? { approvedAt: now } : { completedAt: now }),
    });
    await this.log(em, actor, v, action, `القيد رقم ${entry.entryNo}`, stageName);
    await this.notify(em, v.id);
  }

  // ---------------- إتمام الصرف والمرفقات ----------------

  /**
   * إتمام الصرف: يُرفق المحاسب مستندًا يؤكد الصرف من البنك (إشعار حوالة أو كشف أو صورة شيك مصروف)،
   * وعندها فقط يصير السند قيد يومية مرحّلًا يظهر أثره في الدليل المحاسبي ودفتر اليومية.
   */
  async complete(actor: OrgUser, id: string, file: Express.Multer.File | undefined, note: string | null) {
    const org = actor.organizationId;
    const text = note?.trim() ? note.trim().slice(0, 500) : null;
    // تحقق مبدئي قبل حفظ الملف على القرص
    const pre = await this.db.getRepository(Voucher).findOne({ where: { id, organizationId: org } });
    if (!pre) throw new NotFoundException('السند غير موجود');
    this.assertManage(actor, pre.kind);
    if (pre.status !== 'completing') throw new ConflictException('السند لا ينتظر إتمام الصرف');
    const saved = await this.files.save(`acc-vouchers/${org}`, file, 'مستند إتمام الصرف');
    try {
      await this.db.transaction(async (em) => {
        const v = await this.load(em, org, id);
        if (v.status !== 'completing') throw new ConflictException('السند لا ينتظر إتمام الصرف');
        await em.getRepository(VoucherFile).save(em.create(VoucherFile, {
          organizationId: org, voucherId: v.id, kind: 'completion', fileKey: saved.key, fileName: saved.name, fileMime: saved.mime,
          fileSize: file?.size ?? 0, note: text, uploadedById: actor.id, uploadedByName: actor.fullName,
        }));
        await this.post(em, actor, v, null, 'complete');
      });
    } catch (e) {
      await this.files.remove(saved.key).catch(() => undefined);
      throw e;
    }
    return this.get(actor, id);
  }

  /** علامة «لا يوجد مستند إتمام صرف»: تُحدد قبل الاعتماد النهائي، فيُرحَّل القيد مباشرة بعده */
  async setNoCompletion(actor: OrgUser, id: string, value: boolean) {
    const org = actor.organizationId;
    await this.db.transaction(async (em) => {
      const v = await this.load(em, org, id);
      if (v.kind !== 'payment') throw new BadRequestException('هذه العلامة لسندات الصرف فقط');
      this.assertManage(actor, v.kind);
      // تُحدد والسند مسودة أو معاد للتعديل فقط، حتى يرى كل المعتمدين السند بعلامته كما هي
      if (!['draft', 'returned'].includes(v.status)) throw new ConflictException('تُحدد العلامة والسند مسودة أو معاد للتعديل، قبل إرساله للاعتماد');
      if (v.method === 'credit') throw new BadRequestException('السند الآجل لا يمر بمرحلة إتمام الصرف');
      if (v.noCompletionDoc === value) return;
      await em.getRepository(Voucher).update({ id, organizationId: org }, { noCompletionDoc: value });
      await this.log(em, actor, v, value ? 'no_doc_on' : 'no_doc_off');
    });
    return this.get(actor, id);
  }

  /** مرفق اختياري مع السند (فاتورة، عرض سعر، خطاب...) قبل إرساله للاعتماد أو أثناء انتظار إتمام الصرف */
  async attach(actor: OrgUser, id: string, file: Express.Multer.File | undefined) {
    const org = actor.organizationId;
    const pre = await this.db.getRepository(Voucher).findOne({ where: { id, organizationId: org } });
    if (!pre) throw new NotFoundException('السند غير موجود');
    this.assertManage(actor, pre.kind);
    const saved = await this.files.save(`acc-vouchers/${org}`, file, 'المرفق');
    try {
      await this.db.transaction(async (em) => {
        const v = await this.load(em, org, id);
        if (!['draft', 'returned', 'completing'].includes(v.status)) throw new ConflictException('تُضاف المرفقات والسند مسودة أو معاد للتعديل أو بانتظار إتمام الصرف');
        const n = await em.count(VoucherFile, { where: { organizationId: org, voucherId: v.id, kind: 'attachment' } });
        if (n >= MAX_ATTACHMENTS) throw new BadRequestException(`الحد الأعلى ${MAX_ATTACHMENTS} مرفقات للسند`);
        await em.getRepository(VoucherFile).save(em.create(VoucherFile, {
          organizationId: org, voucherId: v.id, kind: 'attachment', fileKey: saved.key, fileName: saved.name, fileMime: saved.mime,
          fileSize: file?.size ?? 0, note: null, uploadedById: actor.id, uploadedByName: actor.fullName,
        }));
        await this.log(em, actor, v, 'attach', saved.name);
      });
    } catch (e) {
      await this.files.remove(saved.key).catch(() => undefined);
      throw e;
    }
    return this.get(actor, id);
  }

  /** حذف مرفق اختياري: والسند مسودة أو معاد للتعديل فقط. مستند إتمام الصرف لا يُحذف */
  async removeFile(actor: OrgUser, id: string, fileId: string) {
    const org = actor.organizationId;
    let key = '';
    await this.db.transaction(async (em) => {
      const v = await this.load(em, org, id);
      this.assertManage(actor, v.kind);
      const f = await em.getRepository(VoucherFile).findOne({ where: { id: fileId, voucherId: v.id, organizationId: org } });
      if (!f) throw new NotFoundException('المرفق غير موجود');
      if (f.kind !== 'attachment') throw new ConflictException('مستند إتمام الصرف لا يُحذف');
      if (v.status !== 'draft' && v.status !== 'returned') throw new ConflictException('يُحذف المرفق والسند مسودة أو معاد للتعديل فقط');
      await em.getRepository(VoucherFile).delete({ id: f.id, organizationId: org });
      await this.log(em, actor, v, 'detach', f.fileName);
      key = f.fileKey;
    });
    await this.files.remove(key).catch(() => undefined);
    return this.get(actor, id);
  }

  async openFile(actor: OrgUser, id: string, fileId: string) {
    const org = actor.organizationId;
    const f = await this.db.getRepository(VoucherFile).findOne({ where: { id: fileId, voucherId: id, organizationId: org } });
    if (!f) throw new NotFoundException('المرفق غير موجود');
    return { stream: this.files.open(f.fileKey), mime: f.fileMime, name: f.fileName };
  }

  // ---------------- الإعادة للمسودة والإلغاء ----------------

  async request(actor: OrgUser, id: string, dto: VoucherRequestDto) {
    const org = actor.organizationId;
    await this.db.transaction(async (em) => {
      const v = await this.load(em, org, id);
      // سند لم يُعتمد بعد: يُلغى مباشرة (لا قيد له)، ويبقى رقمه ملغيًا
      if (v.status === 'draft' || v.status === 'returned') {
        this.assertManage(actor, v.kind);
        if (dto.kind !== 'cancel') throw new ConflictException('السند مسودة بالفعل');
        // السند البديل في تعديل سند قبض لا يُلغى منفردًا، حتى لا يصير التعديل المعتمد إلغاءً لتحصيل بلا اعتماد ثانٍ
        if (v.amendedFromId) {
          throw new ConflictException('هذا السند بديل لسند قبض عُدِّل بقيد عكسي، فلا يُلغى وهو مسودة. عدّله وأرسله للاعتماد، وإن لزم إلغاء التحصيل فاطلب إلغاءه بعد اعتماده باعتماد ثنائي');
        }
        await em.getRepository(Voucher).update({ id, organizationId: org }, { status: 'cancelled' });
        await this.log(em, actor, v, 'cancel', dto.reason);
        await this.notify(em, id);
        return;
      }
      if (v.status !== 'approved' && !(v.status === 'completing' && v.kind === 'payment')) {
        throw new ConflictException('لا يُعاد للمسودة أو يُلغى إلا السند المعتمد أو المسودة');
      }
      if (v.requestKind) throw new ConflictException('على السند طلب معلق بالفعل');
      if (dto.kind === 'amend') {
        if (!this.amendable(v)) {
          throw new ConflictException(v.kind === 'payment'
            ? 'التعديل بقيد عكسي لسندات القبض فقط'
            : 'هذا السند صادر من نظام آخر، ويُصحح من نظامه المصدر لا من النظام المالي');
        }
        if (v.status !== 'approved') throw new ConflictException('يُعدَّل بقيد عكسي سند القبض المعتمد والمرحّل فقط');
        if (!actor.permissions.includes(P.amendReceipts)) throw new ForbiddenException('ليست لديك صلاحية تعديل سندات القبض المعتمدة');
        await this.guards.get(v.sourceType)?.(em, v);
        // يُتحقق من وجود فترة مفتوحة للقيد العكسي عند الطلب، حتى لا يعتمده المستخدم الآخر ثم يتعذر التنفيذ
        await this.reversalDate(em, v);
        await em.getRepository(Voucher).update({ id, organizationId: org }, {
          requestKind: 'amend', requestById: actor.id, requestByName: actor.fullName, requestReason: dto.reason, requestAt: new Date(),
        });
        await this.log(em, actor, v, 'request_amend', dto.reason);
        return;
      }
      if (dto.kind === 'draft' && v.kind === 'receipt' && this.amendable(v)) {
        throw new ConflictException('سند القبض المعتمد لا يُعاد للمسودة؛ يُعدَّل بقيد عكسي: يُلغى السند ويُنشأ سند جديد برقم جديد');
      }
      // إلغاء سند القبض بقيد عكسي يُسجل في شهر مفتوح (شهر السند أو الشهر الحالي)، وما عداه يعكس القيد في شهره
      if (v.kind === 'receipt' && dto.kind === 'cancel') await this.reversalDate(em, v);
      else await this.core.assertWritable(org, v.voucherDate, em);
      await this.guards.get(v.sourceType)?.(em, v);
      if (v.kind === 'payment') {
        const stages = await this.stages(org, v.kind, em);
        if (!this.isFinalApprover(actor, stages, await this.roleIds(actor))) {
          throw new ForbiddenException('سند الصرف لا يعيده للمسودة أو يلغيه إلا المعتمد النهائي');
        }
        await this.execute(em, actor, v, dto.kind, dto.reason);
        return;
      }
      // سند القبض: طلب يحتاج اعتمادًا ثانيًا من مستخدم آخر
      if (!actor.permissions.includes(P.cancel)) throw new ForbiddenException('ليست لديك صلاحية طلب إلغاء سندات القبض');
      await em.getRepository(Voucher).update({ id, organizationId: org }, {
        requestKind: dto.kind, requestById: actor.id, requestByName: actor.fullName, requestReason: dto.reason, requestAt: new Date(),
      });
      await this.log(em, actor, v, dto.kind === 'draft' ? 'request_draft' : 'request_cancel', dto.reason);
    });
    return this.get(actor, id);
  }

  async decideRequest(actor: OrgUser, id: string, dto: RequestDecisionDto) {
    const org = actor.organizationId;
    await this.db.transaction(async (em) => {
      const v = await this.load(em, org, id);
      if (!v.requestKind) throw new ConflictException('لا يوجد طلب معلق على السند');
      if (!actor.permissions.includes(P.approveReceiptCancel)) throw new ForbiddenException('ليست لديك صلاحية الاعتماد الثاني لإلغاء سندات القبض');
      if (v.requestById === actor.id) throw new ForbiddenException('الاعتماد الثاني يكون من مستخدم غير صاحب الطلب');
      if (dto.decision === 'reject') {
        await em.getRepository(Voucher).update({ id, organizationId: org }, { requestKind: null, requestById: null, requestByName: null, requestReason: null, requestAt: null });
        await this.log(em, actor, v, 'request_rejected', dto.note ?? null);
        return;
      }
      const reason = `${v.requestReason ?? ''} (طلب ${v.requestByName}، واعتمد ${actor.fullName})`;
      if (v.requestKind === 'amend') await this.amend(em, actor, v, reason);
      else await this.execute(em, actor, v, v.requestKind, reason);
    });
    return this.get(actor, id);
  }

  /** عكس القيد (يبقى رقمه ويظهر ملغيًا) ثم إعادة السند للمسودة أو إلغاؤه */
  private async execute(em: EntityManager, actor: OrgUser, v: Voucher, kind: 'draft' | 'cancel', reason: string) {
    await this.guards.get(v.sourceType)?.(em, v);
    if (kind === 'cancel' && v.kind === 'receipt' && v.entryId) {
      // إلغاء سند القبض المعتمد: قيد عكسي جديد مرحّل، والقيد الأصلي يبقى مرحّلًا بلا علامة «ملغي». القيدان مقفلان لأنهما ناتجان عن السند
      const date = await this.reversalDate(em, v);
      const original = await em.getRepository(JournalEntry).findOneOrFail({ where: { id: v.entryId, organizationId: v.organizationId } });
      const reversal = await this.entries.createReversalEntry(em, actor, v.entryId, date,
        `قيد عكسي لإلغاء سند القبض رقم ${v.serial} (القيد رقم ${original.entryNo}). ${reason}`.slice(0, 1000));
      await em.getRepository(Voucher).update({ id: v.id, organizationId: v.organizationId }, {
        status: 'cancelled', reversalEntryId: reversal.id, currentStageId: null,
        requestKind: null, requestById: null, requestByName: null, requestReason: null, requestAt: null,
      });
      await this.log(em, actor, v, 'cancel', `القيد العكسي رقم ${reversal.entryNo}. ${reason}`.slice(0, 1000));
      await this.notify(em, v.id);
      return;
    }
    if (v.entryId) await this.entries.reverseVoucherEntry(em, actor, v.entryId, `إلغاء سند: ${VOUCHER_LABEL[v.kind]} رقم ${v.serial}. ${reason}`);
    await em.getRepository(Voucher).update({ id: v.id, organizationId: v.organizationId }, {
      status: kind === 'draft' ? 'draft' : 'cancelled', entryId: null, currentStageId: null, approvedAt: null, completedAt: null,
      requestKind: null, requestById: null, requestByName: null, requestReason: null, requestAt: null,
    });
    await this.log(em, actor, v, kind === 'draft' ? 'to_draft' : 'cancel', reason);
    await this.notify(em, v.id);
  }

  /** تاريخ القيد العكسي: تاريخ السند الأصلي إن كان شهره مفتوحًا، وإلا تاريخ اليوم (ويجب أن يكون شهره مفتوحًا) لسندات النظام المالي فقط */
  private async reversalDate(em: EntityManager, v: Voucher) {
    // سندات الأنظمة الأخرى (بيع الأصول، الفوترة، المتجر، المساهمات...) تُعكس في شهرها فقط، لأن إلغاءها يعيد سجلات نظامها المصدر
    if (!this.amendable(v)) {
      await this.core.assertWritable(v.organizationId, v.voucherDate, em);
      return v.voucherDate;
    }
    try {
      await this.core.assertWritable(v.organizationId, v.voucherDate, em);
      return v.voucherDate;
    } catch (e) {
      if (!(e instanceof ConflictException)) throw e;
      const d = today();
      try {
        await this.core.assertWritable(v.organizationId, d, em);
      } catch (e2) {
        if (!(e2 instanceof ConflictException)) throw e2;
        throw new ConflictException(`شهر السند (${v.voucherDate.slice(0, 7)}) والشهر الحالي (${d.slice(0, 7)}) مغلقان، فلا يمكن تسجيل القيد العكسي. افتح الشهر الحالي أولًا`);
      }
      return d;
    }
  }

  /**
   * تعديل سند قبض معتمد بقيد عكسي (بعد الاعتماد الثاني):
   * 1) قيد عكسي جديد مرحّل يلغي أثر قيد السند، والقيد الأصلي يبقى مرحّلًا كما هو (لا يُلغى ولا يُحذف).
   * 2) السند الأصلي يصير «ملغي» ويبقى ظاهرًا برقمه وسجله ومرفقاته.
   * 3) نسخة منه مسودة برقم جديد مرتبطة به، تُعدَّل ثم تمر بمراحل الاعتماد وتُرحَّل كسند قبض جديد.
   */
  private async amend(em: EntityManager, actor: OrgUser, v: Voucher, reason: string) {
    if (!this.amendable(v) || v.status !== 'approved' || !v.entryId) throw new ConflictException('يُعدَّل بقيد عكسي سند القبض المعتمد والمرحّل فقط');
    await this.guards.get(v.sourceType)?.(em, v);
    const date = await this.reversalDate(em, v);
    const original = await em.getRepository(JournalEntry).findOneOrFail({ where: { id: v.entryId, organizationId: v.organizationId } });
    const reversal = await this.entries.createReversalEntry(em, actor, v.entryId,
      date, `قيد عكسي لقيد سند القبض رقم ${v.serial} (القيد رقم ${original.entryNo}) لتعديله. ${reason}`.slice(0, 1000));
    // السند الجديد: نسخة مسودة برقم جديد، في سنة تاريخ القيد العكسي
    const year = await this.core.assertWritable(v.organizationId, date, em);
    await this.entries.assertNoApprovedInventory(em, year);
    const serial = await this.entries.reserveSerial(em, year, 'receipt');
    const copy = await em.getRepository(Voucher).save(em.create(Voucher, {
      organizationId: v.organizationId, kind: 'receipt', fiscalYearId: year.id, serial, voucherDate: date,
      partyName: v.partyName, partnerId: v.partnerId, amount: v.amount, purpose: v.purpose, sourceType: v.sourceType, sourceRef: v.sourceRef,
      projectName: v.projectName, method: v.method, methodRef: v.methodRef, cashAccountId: v.cashAccountId, counterAccountId: v.counterAccountId,
      analytic: v.analytic, customLines: null, status: 'draft', noCompletionDoc: false, amendedFromId: v.id,
      // منشئ السند الجديد هو صاحب طلب التعديل (يعدّله ويرسله)، فيبقى المعتمد الثاني قادرًا على اعتماده (فصل المهام)
      createdById: v.requestById ?? actor.id, createdByName: v.requestByName ?? actor.fullName,
    }));
    await em.getRepository(Voucher).update({ id: v.id, organizationId: v.organizationId }, {
      status: 'cancelled', currentStageId: null, amendedToId: copy.id, reversalEntryId: reversal.id,
      requestKind: null, requestById: null, requestByName: null, requestReason: null, requestAt: null,
    });
    await this.log(em, actor, v, 'amend', `القيد العكسي رقم ${reversal.entryNo}، والسند الجديد رقم ${serial}. ${reason}`.slice(0, 1000));
    await this.log(em, actor, copy, 'amended_from', `من سند القبض رقم ${v.serial} بعد عكس قيده بالقيد رقم ${reversal.entryNo}`);
    await this.notify(em, v.id);
  }
}
