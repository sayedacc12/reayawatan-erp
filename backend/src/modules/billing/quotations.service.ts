import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { OrgUser } from '../../core/auth/decorators';
import { BILLING_PERMISSIONS as P } from './billing.manifest';
import { BillingCore, addDays, blToday, buyerOf, computeDoc, customerCode, diffNote, logEntry } from './billing-core.service';
import { DocDto, QuotationDto, QuoteListQueryDto, QuoteStatusDto } from './billing.dto';
import { CatalogService } from './catalog.service';
import { DocumentsService, canReadBilling } from './documents.service';
import { BlCustomer, BlQuotation, DOC_TYPES, DocType, PAYMENT_TERMS, QUOTE_STATUS, QuoteStatus, VAT_CATEGORIES } from './entities/billing.entity';

const can = (a: OrgUser, code: string) => a.isSuperadmin || a.permissions.includes(code);
export const quoteCode = (n: number) => `QT-${String(n).padStart(5, '0')}`;
const VALID_DAYS = 15;

/** الانتقالات المسموحة لحالة العرض */
const NEXT: Record<QuoteStatus, QuoteStatus[]> = {
  draft: ['sent', 'cancelled'], sent: ['accepted', 'rejected', 'cancelled'], accepted: ['cancelled'], rejected: [], expired: [], converted: [], cancelled: [],
};

/**
 * عروض الأسعار: يعدّها موظف الفوترة للعميل (أو لعميل محتمل باسمه)، بسطور وأسعار وضريبة مثل الفاتورة وشروط دفع وصلاحية.
 * تُرسل للعميل ثم تُقبل أو تُرفض، والمقبول (أو المرسل) يتحول لمسودة فاتورة بضغطة، تمر بعدها بدورة الإصدار المعتادة.
 * العرض لا يُنشئ قيدًا ولا عدادًا ضريبيًا.
 */
@Injectable()
export class QuotationsService {
  constructor(private readonly db: DataSource, private readonly core: BillingCore, private readonly catalog: CatalogService, private readonly docs: DocumentsService) {}

  private assertRead(a: OrgUser) {
    if (!canReadBilling(a)) throw new ForbiddenException('لا تملك صلاحية عرض عروض الأسعار');
  }

  private assertWrite(a: OrgUser) {
    if (!can(a, P.invoices)) throw new ForbiddenException('لا تملك صلاحية إعداد عروض الأسعار');
  }

  private async lock(em: EntityManager, org: string, id: string) {
    const q = await em.getRepository(BlQuotation).createQueryBuilder('q').setLock('pessimistic_write').where('q.id = :id AND q.organization_id = :org', { id, org }).getOne();
    if (!q) throw new NotFoundException('عرض السعر غير موجود');
    return q;
  }

  private status(q: BlQuotation): QuoteStatus {
    return ['draft', 'sent'].includes(q.status) && q.validUntil < blToday() ? 'expired' : q.status;
  }

  async list(a: OrgUser, f: QuoteListQueryDto) {
    this.assertRead(a);
    const rows: (BlQuotation & { customerName: string | null })[] = await this.db.query(
      `SELECT q.id, q.quote_no AS "quoteNo", q.customer_id AS "customerId", COALESCE(c.name, q.buyer_name) AS "customerName", to_char(q.quote_date, 'YYYY-MM-DD') AS "quoteDate",
              to_char(q.valid_until, 'YYYY-MM-DD') AS "validUntil", q.total::float AS total, q.status, q.salesperson_name AS "salespersonName", q.invoice_id AS "invoiceId"
         FROM bl_quotations q LEFT JOIN bl_customers c ON c.id = q.customer_id AND c.organization_id = q.organization_id
        WHERE q.organization_id = $1 AND ($2::uuid IS NULL OR q.customer_id = $2::uuid)
          AND ($3::text IS NULL OR COALESCE(c.name, q.buyer_name, '') ILIKE '%' || $3 || '%' OR LPAD(q.quote_no::text, 5, '0') LIKE '%' || $3 || '%')
        ORDER BY q.quote_no DESC LIMIT 500`, [a.organizationId, f.customer ?? null, f.q?.trim() || null]);
    const out = rows.map((q) => {
      const status = this.status(q);
      return { ...q, code: quoteCode(q.quoteNo), status, statusLabel: QUOTE_STATUS[status] };
    });
    return f.status ? out.filter((q) => q.status === f.status) : out;
  }

  async get(a: OrgUser, id: string) {
    this.assertRead(a);
    const org = a.organizationId;
    const q = await this.db.getRepository(BlQuotation).findOne({ where: { id, organizationId: org } });
    if (!q) throw new NotFoundException('عرض السعر غير موجود');
    const customer = q.customerId ? await this.db.getRepository(BlCustomer).findOne({ where: { id: q.customerId, organizationId: org } }) : null;
    const [inv] = q.invoiceId ? await this.db.query('SELECT id, doc_no AS "docNo", status FROM bl_documents WHERE organization_id = $1 AND id = $2', [org, q.invoiceId]) : [];
    const status = this.status(q);
    const s = await this.core.settings(org);
    return {
      ...q, code: quoteCode(q.quoteNo), status, statusLabel: QUOTE_STATUS[status], typeLabel: DOC_TYPES[q.docType], paymentTermLabel: PAYMENT_TERMS[q.paymentTerm],
      lines: q.lines.map((l) => ({ ...l, categoryLabel: VAT_CATEGORIES[l.category] })),
      customer: customer ? { id: customer.id, code: customerCode(customer.customerNo), name: customer.name, buyer: buyerOf(customer) } : null,
      seller: { name: s.sellerName, nameEn: s.sellerNameEn, vatNumber: s.mode === 'unregistered' ? null : s.vatNumber, address: s.address },
      invoice: inv ? { id: inv.id, docNo: inv.docNo, status: inv.status } : null, terms: s.terms,
      can: {
        edit: q.status === 'draft' && can(a, P.invoices),
        send: status === 'draft' && can(a, P.invoices),
        decide: status === 'sent' && can(a, P.invoices),
        convert: ['sent', 'accepted'].includes(status) && can(a, P.invoices),
        cancel: ['draft', 'sent', 'accepted'].includes(status) && can(a, P.invoices),
      },
    };
  }

  private async save(a: OrgUser, dto: QuotationDto, id: string | null) {
    this.assertWrite(a);
    const org = a.organizationId;
    const s = await this.core.settings(org);
    if (s.mode === 'off') throw new BadRequestException('فعّل نظام الفوترة من الإعدادات أولًا');
    const validUntil = dto.validUntil ?? addDays(blToday(), VALID_DAYS);
    if (validUntil < blToday()) throw new BadRequestException('تاريخ انتهاء العرض في الماضي');
    return this.db.transaction(async (em) => {
      let customer: BlCustomer | null = null;
      if (dto.customerId) {
        customer = await this.catalog.customer(org, dto.customerId, em);
        if (!customer.isActive) throw new BadRequestException(`العميل «${customer.name}» موقوف`);
      } else if (!dto.buyerName) throw new BadRequestException('اختر العميل أو اكتب اسم العميل المحتمل');
      const asDoc = { ...dto, kind: 'invoice' } as DocDto;
      const docType: DocType = this.docs.resolveType(s, asDoc, customer);
      const calc = computeDoc(await this.docs.buildLines(em, org, s, asDoc, null), Number(s.vatRate), docType !== 'nontax');
      if (calc.total <= 0) throw new BadRequestException('إجمالي العرض صفر');
      const sp = await this.core.salesperson(org, dto.salespersonId ?? customer?.salespersonId ?? a.id, em).catch(() => null);
      const paymentTerm = dto.paymentTerm ?? customer?.paymentTerm ?? s.paymentTerm;
      const body = {
        customerId: customer?.id ?? null, buyerName: customer ? null : dto.buyerName ?? null, validUntil, docType, ...calc,
        paymentTerm, paymentDays: paymentTerm === 'cash' ? 0 : dto.paymentDays ?? customer?.paymentDays ?? s.paymentDays,
        installmentCount: paymentTerm === 'installments' ? dto.installmentCount ?? 3 : 1, installmentMonths: paymentTerm === 'installments' ? dto.installmentMonths ?? 1 : 1,
        salespersonId: sp?.id ?? null, salespersonName: sp?.fullName ?? null, notes: dto.notes ?? null,
      };
      if (id) {
        const q = await this.lock(em, org, id);
        if (q.status !== 'draft') throw new ConflictException('لا يُعدّل العرض بعد إرساله للعميل. ألغه وأنشئ عرضًا جديدًا');
        const before = { total: q.total, validUntil: q.validUntil, lines: q.lines.length };
        Object.assign(q, body);
        q.log = [...q.log, logEntry('تعديل العرض', a.fullName, diffNote(before, { total: q.total, validUntil: q.validUntil, lines: q.lines.length }, { total: 'الإجمالي', validUntil: 'الصلاحية', lines: 'عدد السطور' }))];
        await em.save(q);
        return q.id;
      }
      await em.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`bl_quotations:${org}`]);
      const [{ n }] = await em.query('SELECT COALESCE(MAX(quote_no), 0)::int + 1 AS n FROM bl_quotations WHERE organization_id = $1', [org]);
      const q = await em.getRepository(BlQuotation).save(em.create(BlQuotation, {
        organizationId: org, quoteNo: n, quoteDate: blToday(), ...body, status: 'draft', createdById: a.id, createdByName: a.fullName, log: [logEntry('إنشاء عرض السعر', a.fullName)],
      }));
      return q.id;
    });
  }

  async create(a: OrgUser, dto: QuotationDto) {
    return this.get(a, await this.save(a, dto, null));
  }

  async update(a: OrgUser, id: string, dto: QuotationDto) {
    return this.get(a, await this.save(a, dto, id));
  }

  /** إرسال العرض للعميل، ثم قبوله أو رفضه، أو إلغاؤه */
  async setStatus(a: OrgUser, id: string, dto: QuoteStatusDto) {
    this.assertWrite(a);
    await this.db.transaction(async (em) => {
      const q = await this.lock(em, a.organizationId, id);
      const now = this.status(q);
      if (now === 'expired' && dto.status !== 'cancelled') throw new ConflictException('انتهت صلاحية العرض. أنشئ عرضًا جديدًا');
      if (!NEXT[q.status].includes(dto.status)) throw new ConflictException(`لا يتحول العرض من «${QUOTE_STATUS[now]}» إلى «${QUOTE_STATUS[dto.status]}»`);
      q.status = dto.status;
      q.log = [...q.log, logEntry(`${QUOTE_STATUS[dto.status]}`, a.fullName, dto.note ?? null)];
      await em.save(q);
    });
    return this.get(a, id);
  }

  /** تحويل العرض لمسودة فاتورة بسطوره وشروطه، تمر بدورة الإصدار المعتادة (العرض يُحجز أولًا فلا يتحول مرتين) */
  async convert(a: OrgUser, id: string) {
    this.assertWrite(a);
    const org = a.organizationId;
    const q = await this.db.getRepository(BlQuotation).findOne({ where: { id, organizationId: org } });
    if (!q) throw new NotFoundException('عرض السعر غير موجود');
    if (!['sent', 'accepted'].includes(this.status(q))) throw new ConflictException('يتحول العرض المرسل أو المقبول (غير المنتهي) فقط');
    // الفاتورة والعرض في معاملة واحدة: يُقفل العرض ويُعاد فحص حالته، فلا يتحول مرتين ولا يبقى محوّلًا بلا فاتورة
    const doc = await this.docs.create(a, {
      kind: 'invoice', customerId: q.customerId, buyerName: q.buyerName, docType: q.docType, salespersonId: q.salespersonId,
      paymentTerm: q.paymentTerm, paymentDays: q.paymentDays, installmentCount: q.installmentCount, installmentMonths: q.installmentMonths, notes: q.notes,
      lines: q.lines.map((l) => ({ itemId: l.itemId, description: l.description, unit: l.unit, qty: l.qty, unitPrice: l.unitPrice, discount: l.discount, category: l.category, reasonCode: l.reasonCode })),
    } as DocDto, async (em, docId) => {
      const x = await this.lock(em, org, id);
      if (!['sent', 'accepted'].includes(this.status(x))) throw new ConflictException('يتحول العرض المرسل أو المقبول (غير المنتهي) فقط');
      x.status = 'converted';
      x.invoiceId = docId;
      x.log = [...x.log, logEntry('تحويل لمسودة فاتورة', a.fullName)];
      await em.save(x);
      await em.query('UPDATE bl_documents SET quotation_id = $3 WHERE organization_id = $1 AND id = $2', [org, docId, id]);
    });
    return { invoiceId: doc.id, quotation: await this.get(a, id) };
  }
}
