import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import ExcelJS from 'exceljs';
import { DataSource, EntityManager, In } from 'typeorm';
import { OrgUser } from '../../core/auth/decorators';
import { FileStore } from '../../core/files/file-store.service';
import { findSheet, loadXlsx, parseDate, readSheet, SheetCol, writeHelp, writeSheet } from '../../core/files/xlsx-sheets';
import { AccCore, addDays, addMonths, cents, fromCents, today } from './acc-core.service';
import { ACC_PERMISSIONS as P } from './accounting.manifest';
import { BankRecConfigDto, BankRecCreateDto, BankRecHeaderDto, BankRecLineDto, BankRecLineUpdateDto } from './bank-rec.dto';
import { AccountingSettings, CashAccount } from './entities/accounting.entity';
import {
  BANK_REC_CATEGORIES, BANK_REC_DEFAULTS, BankRec, BankRecAction, BankRecCategory, BankRecConfig, BankRecFile, BankRecLine, BankRecStatus,
} from './entities/bank-rec.entity';

export const BANK_REC_STATUS_AR: Record<BankRecStatus, string> = {
  draft: 'مسودة', pending: 'قيد الاعتماد', returned: 'معادة للتعديل', approved: 'معتمدة ومقفلة',
};
export const ORIGIN_AR: Record<string, string> = {
  statement: 'كشف البنك', ledger: 'الدفاتر', opening: 'بند افتتاحي', carried: 'مرحّل من تسوية سابقة',
  reversal: 'تغيير على قيد سبق إدراجه', drift: 'فرق في رصيد الدفاتر',
};
const ACTION_AR: Record<string, string> = {
  create: 'إنشاء التسوية', header: 'تعديل أرصدة الكشف', import: 'استيراد كشف البنك', line_add: 'إضافة بند', line_edit: 'تعديل بند', line_remove: 'حذف بند',
  refresh: 'تحديث حركات الدفاتر', auto_match: 'مطابقة آلية', match: 'مطابقة يدوية', unmatch: 'فك مطابقة', submit: 'رفع للاعتماد', approve: 'اعتماد وقفل',
  return: 'إعادة للتعديل', reopen: 'إعادة فتح', attach: 'إرفاق ملف الكشف', detach: 'حذف ملف الكشف',
};
const EDITABLE: BankRecStatus[] = ['draft', 'returned'];
const MAX_FILES = 5;
const MAX_STATEMENT_ROWS = 3000;
const IMPORT_COLS: SheetCol[] = [
  { key: 'date', label: 'التاريخ', required: true, width: 14, note: 'سنة-شهر-يوم أو يوم/شهر/سنة' },
  { key: 'description', label: 'الوصف', required: true, width: 40 },
  { key: 'reference', label: 'المرجع', width: 20, note: 'رقم الشيك أو الحوالة إن وجد (يساعد على المطابقة الآلية)' },
  { key: 'debit', label: 'سحب (مدين)', width: 16, note: 'المبالغ الخارجة من الحساب' },
  { key: 'credit', label: 'إيداع (دائن)', width: 16, note: 'المبالغ الداخلة إلى الحساب' },
];

const monthEnd = (m: string) => addDays(addMonths(`${m}-01`, 1), -1);
const nextMonth = (m: string) => addMonths(`${m}-01`, 1).slice(0, 7);
const days = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
/** توحيد رقم المرجع للمقارنة: بلا مسافات أو شرطات أو أصفار بادئة */
const normRef = (s: string | null | undefined) => (s ?? '').toUpperCase().replace(/[\s\-_/#.]/g, '').replace(/^0+/, '');
const catLabel = (c: string | null) => (c ? BANK_REC_CATEGORIES[c as BankRecCategory]?.label ?? c : null);

interface LineView {
  id: string; side: 'bank' | 'book'; origin: string; originLabel: string; lineDate: string; description: string; reference: string | null; amount: number;
  matchGroup: string | null; matchKind: string | null; category: string | null; categoryLabel: string | null; note: string | null; originMonth: string;
  ageDays: number; stale: boolean; staleCheque: boolean; entryId: string | null; entryNo: number | null; voucherId: string | null;
  voucher: { kind: string; serial: number; method: string; noCompletionDoc: boolean } | null; suggestion: { voucherId: string; serial: number; party: string } | null;
  editable: boolean; removable: boolean;
}

/**
 * التسويات البنكية: تسوية شهرية متسلسلة لكل حساب بنكي، تقارن رصيد كشف البنك برصيد الدفاتر وتطابق الحركات،
 * وترحّل البنود غير المطابقة كبنود فقط إلى التسوية التالية. لا تُنشئ ولا تعدّل أي قيد محاسبي في أي خطوة.
 */
@Injectable()
export class BankRecService {
  constructor(private readonly db: DataSource, private readonly core: AccCore, private readonly files: FileStore) {}

  // ---------------- الصلاحيات والإعدادات ----------------

  private can(actor: OrgUser, code: string) {
    return actor.isSuperadmin || actor.permissions.includes(code);
  }

  private need(actor: OrgUser, code: string, msg: string) {
    if (!this.can(actor, code)) throw new ForbiddenException(msg);
  }

  async config(org: string, em: EntityManager = this.db.manager): Promise<Required<BankRecConfig>> {
    const s = await this.core.settings(org, em);
    const { history: _h, ...cfg } = (s.bankRecConfig ?? {}) as BankRecConfig & { history?: unknown };
    return { ...BANK_REC_DEFAULTS, ...cfg };
  }

  /** سجل تغييرات الإعدادات (من غيّر ماذا ومتى، بالقيم قبل وبعد)؛ يُحفظ مع الإعدادات نفسها */
  async configHistory(org: string) {
    const s = await this.core.settings(org);
    return ((s.bankRecConfig as { history?: unknown[] })?.history ?? []) as { at: string; actorId: string; actorName: string; before: object; after: object }[];
  }

  async saveConfig(actor: OrgUser, dto: BankRecConfigDto) {
    const org = actor.organizationId;
    await this.db.transaction(async (em) => {
      const s = await this.core.settings(org, em);
      await em.query('SELECT 1 FROM acc_settings WHERE organization_id = $1 FOR UPDATE', [org]);
      const { history = [], ...stored } = (s.bankRecConfig ?? {}) as BankRecConfig & { history?: unknown[] };
      const before = { ...BANK_REC_DEFAULTS, ...stored };
      const after = { ...before, ...Object.fromEntries(Object.entries(dto).filter(([, v]) => v !== undefined)) };
      const entry = { at: new Date().toISOString(), actorId: actor.id, actorName: actor.fullName, before, after };
      await em.getRepository(AccountingSettings).update({ organizationId: org }, { bankRecConfig: { ...after, history: [entry, ...history].slice(0, 100) } });
      new Logger('BankRecConfig').log(`bank rec settings of org ${org} changed by ${actor.id}: ${JSON.stringify(before)} -> ${JSON.stringify(after)}`);
    });
    return this.config(org);
  }

  // ---------------- أرصدة الدفاتر ----------------

  /** رصيد حساب البنك في الدفاتر (القيود المرحّلة فقط) حتى تاريخ، أو قبل تاريخ */
  private async bookBalance(em: EntityManager, org: string, glId: string, date: string, before = false) {
    const [r] = await em.query(
      `SELECT COALESCE(SUM(l.debit - l.credit), 0) AS b FROM acc_entry_lines l
         JOIN acc_entries e ON e.id = l.entry_id AND e.organization_id = $1
        WHERE l.organization_id = $1 AND l.account_id = $2 AND e.status = 'posted'
          AND (e.document_date < $3 OR (NOT $4::boolean AND e.document_date = $3))`,
      [org, glId, date, before]);
    return cents(r.b);
  }

  private async bank(em: EntityManager, org: string, id: string, lock = false) {
    const c = await em.getRepository(CashAccount).findOne({ where: { id, organizationId: org }, ...(lock ? { lock: { mode: 'pessimistic_write' as const } } : {}) });
    if (!c) throw new NotFoundException('الحساب البنكي غير موجود');
    return c;
  }

  private async load(em: EntityManager, org: string, id: string, lock = false) {
    const r = await em.getRepository(BankRec).findOne({ where: { id, organizationId: org }, ...(lock ? { lock: { mode: 'pessimistic_write' as const } } : {}) });
    if (!r) throw new NotFoundException('التسوية غير موجودة');
    return r;
  }

  private async log(em: EntityManager, actor: OrgUser, rec: BankRec, action: string, note: string | null = null, details: Record<string, unknown> | null = null) {
    await em.getRepository(BankRecAction).save(em.create(BankRecAction, {
      organizationId: rec.organizationId, recId: rec.id, action, note, details, actorId: actor.id, actorName: actor.fullName,
    }));
  }

  private assertEditable(actor: OrgUser, rec: BankRec) {
    this.need(actor, P.bankRecPrepare, 'ليست لديك صلاحية إعداد التسويات البنكية');
    if (!EDITABLE.includes(rec.status)) {
      throw new ConflictException(rec.status === 'approved' ? 'التسوية معتمدة ومقفلة. تُعاد فتحها أولًا من صاحب صلاحية الاعتماد' : 'التسوية مرفوعة للاعتماد، ولا تُعدّل إلا بعد إعادتها للتعديل');
    }
  }

  // ---------------- القوائم ----------------

  /** لوحة التسويات: كل حساب بنكي وآخر تسوياته وحالته */
  async overview(actor: OrgUser) {
    const org = actor.organizationId;
    const cfg = await this.config(org);
    const banks = await this.db.getRepository(CashAccount).find({ where: { organizationId: org, kind: 'bank' }, relations: { glAccount: true }, order: { createdAt: 'ASC' } });
    const recs = await this.db.getRepository(BankRec).find({ where: { organizationId: org }, order: { seq: 'DESC' } });
    const open: { rec_id: string; n: number; total: string }[] = await this.db.query(
      `SELECT rec_id, COUNT(*)::int AS n, COALESCE(SUM(ABS(amount)), 0) AS total FROM acc_bank_rec_lines WHERE organization_id = $1 AND match_group IS NULL GROUP BY rec_id`, [org]);
    const now = today();
    const out = [];
    for (const b of banks) {
      const mine = recs.filter((r) => r.cashAccountId === b.id);
      if (!b.isActive && !mine.length) continue;
      const last = mine[0] ?? null;
      const due = last ? (last.status === 'approved' ? nextMonth(last.month) : last.month) : null;
      const late = !!due && days(monthEnd(due), now) > cfg.lateDays;
      let changed = false;
      const lastApproved = mine.find((r) => r.status === 'approved');
      if (lastApproved) changed = (await this.bookBalance(this.db.manager, org, b.glAccountId, lastApproved.periodEnd)) !== cents(lastApproved.bookClosing);
      const o = last ? open.find((x) => x.rec_id === last.id) : undefined;
      out.push({
        id: b.id, name: b.name, bankName: b.bankName, accountNumber: b.accountNumber, isActive: b.isActive,
        glAccount: b.glAccount ? { code: b.glAccount.code, name: b.glAccount.name } : null,
        bookBalance: fromCents(await this.bookBalance(this.db.manager, org, b.glAccountId, now)),
        started: !!last, dueMonth: due, late, changedAfterApproval: changed,
        canCreate: !last || last.status === 'approved',
        last: last ? { id: last.id, month: last.month, status: last.status, statusLabel: BANK_REC_STATUS_AR[last.status], openItems: o?.n ?? 0 } : null,
        history: mine.map((r) => ({
          id: r.id, month: r.month, seq: r.seq, status: r.status, statusLabel: BANK_REC_STATUS_AR[r.status],
          statementClosing: r.statementClosing, bookClosing: r.bookClosing, approvedAt: r.approvedAt, approvedByName: r.approvedByName,
          difference: r.snapshot ? (r.snapshot as { difference?: number }).difference ?? 0 : null,
        })),
      });
    }
    return {
      config: cfg, banks: out, currentMonth: now.slice(0, 7),
      can: {
        prepare: this.can(actor, P.bankRecPrepare), approve: this.can(actor, P.bankRecApprove), settings: this.can(actor, P.settings),
        reports: this.can(actor, P.reports), receipts: this.can(actor, P.receipts), payments: this.can(actor, P.payments),
      },
    };
  }

  // ---------------- الإنشاء ----------------

  async create(actor: OrgUser, dto: BankRecCreateDto) {
    this.need(actor, P.bankRecPrepare, 'ليست لديك صلاحية إعداد التسويات البنكية');
    const org = actor.organizationId;
    const id = await this.db.transaction(async (em) => {
      const bank = await this.bank(em, org, dto.cashAccountId, true);
      if (bank.kind !== 'bank') throw new BadRequestException('التسوية البنكية للحسابات البنكية فقط، لا للصناديق');
      const prev = await em.getRepository(BankRec).findOne({ where: { organizationId: org, cashAccountId: bank.id }, order: { seq: 'DESC' } });
      if (prev && prev.status !== 'approved') throw new ConflictException(`اعتمد تسوية شهر ${prev.month} لهذا البنك أولًا: التسويات بالتسلسل شهرًا بعد شهر`);
      if (!prev && !bank.isActive) throw new ConflictException('الحساب البنكي موقوف');
      const month = prev ? nextMonth(prev.month) : dto.month;
      if (!month) throw new BadRequestException('اختر شهر أول تسوية لهذا البنك');
      if (month > today().slice(0, 7)) throw new BadRequestException(`لا تُنشأ تسوية لشهر لم يبدأ بعد (${month})`);
      const periodStart = `${month}-01`;
      const periodEnd = monthEnd(month);
      const opening = prev ? fromCents(cents(prev.statementClosing)) : dto.statementOpening;
      if (opening === null || opening === undefined) throw new BadRequestException('اكتب الرصيد الافتتاحي في كشف البنك لأول تسوية');
      const rec = await em.getRepository(BankRec).save(em.create(BankRec, {
        organizationId: org, cashAccountId: bank.id, month, seq: (prev?.seq ?? 0) + 1, periodStart, periodEnd, isFirst: !prev, status: 'draft',
        statementOpening: dto.statementOpening ?? opening, statementClosing: dto.statementClosing ?? null,
        bookOpening: prev ? 0 : fromCents(await this.bookBalance(em, org, bank.glAccountId, periodStart, true)),
        preparedById: actor.id, preparedByName: actor.fullName,
      }));
      if (prev) {
        // البنود غير المطابقة في التسوية السابقة تُرحَّل كما هي (بدون أي قيد)
        const carry = await em.getRepository(BankRecLine).find({ where: { organizationId: org, recId: prev.id }, order: { lineDate: 'ASC', createdAt: 'ASC' } });
        const items = carry.filter((l) => !l.matchGroup).map((l) => em.create(BankRecLine, {
          organizationId: org, recId: rec.id, cashAccountId: bank.id, side: l.side, origin: 'carried', lineDate: l.lineDate, description: l.description,
          reference: l.reference, amount: l.amount, entryLineId: l.entryLineId, entryId: l.entryId, voucherId: l.voucherId, rootId: l.rootId ?? l.id,
          carriedFromId: l.id, originMonth: l.originMonth, adjustsLineId: null, matchGroup: null, matchKind: null, category: l.category, note: l.note,
        }));
        if (items.length) await em.getRepository(BankRecLine).save(items);
      }
      await this.log(em, actor, rec, 'create', null, { month, statementOpening: rec.statementOpening });
      await this.refreshIn(em, actor, rec);
      return rec.id;
    });
    return this.get(actor, id);
  }

  // ---------------- تحديث حركات الدفاتر والمطابقة الآلية ----------------

  async refresh(actor: OrgUser, id: string) {
    const org = actor.organizationId;
    await this.db.transaction(async (em) => {
      const rec = await this.load(em, org, id, true);
      this.assertEditable(actor, rec);
      const r = await this.refreshIn(em, actor, rec);
      await this.log(em, actor, rec, 'refresh', null, r);
    });
    return this.get(actor, id);
  }

  /**
   * يجلب حركات حساب البنك المرحّلة حتى نهاية الشهر التي لم تُدرج في أي تسوية سابقة، ويضيف بند «تغيير على قيد»
   * لكل قيد سبق إدراجه ثم أُلغي أو فُك ترحيله أو تغيّر مبلغه، وبند «فرق في رصيد الدفاتر» لأي فرق آخر،
   * ثم يطابق آليًا. البنود غير المطابقة من هذه الأنواع تُحذف وتُعاد حسابها في كل تحديث؛ والمطابقة تبقى.
   */
  private async refreshIn(em: EntityManager, actor: OrgUser, rec: BankRec) {
    const org = rec.organizationId;
    const bank = await this.bank(em, org, rec.cashAccountId);
    const lines = em.getRepository(BankRecLine);
    await em.query(
      `DELETE FROM acc_bank_rec_lines WHERE organization_id = $1 AND rec_id = $2 AND match_group IS NULL AND origin IN ('ledger', 'reversal', 'drift')`, [org, rec.id]);
    const first = rec.isFirst ? rec : await em.getRepository(BankRec).findOneOrFail({ where: { organizationId: org, cashAccountId: rec.cashAccountId, seq: 1 } });
    if (rec.isFirst) {
      rec.bookOpening = fromCents(await this.bookBalance(em, org, bank.glAccountId, rec.periodStart, true));
      await em.getRepository(BankRec).update({ id: rec.id, organizationId: org }, { bookOpening: rec.bookOpening });
    }
    // 1) حركات جديدة
    const fresh: {
      id: string; entry_id: string; document_date: string; description: string; label: string | null; counterparty: string | null; amount: string;
      voucher_id: string | null; method_ref: string | null; method: string | null;
    }[] = await em.query(
      `SELECT l.id, l.entry_id, to_char(e.document_date, 'YYYY-MM-DD') AS document_date, e.description, l.label, e.counterparty, (l.debit - l.credit) AS amount,
              e.voucher_id, v.method_ref, v.method
         FROM acc_entry_lines l
         JOIN acc_entries e ON e.id = l.entry_id AND e.organization_id = $1
         LEFT JOIN acc_vouchers v ON v.id = e.voucher_id AND v.organization_id = $1
        WHERE l.organization_id = $1 AND l.account_id = $2 AND e.status = 'posted' AND e.document_date BETWEEN $3 AND $4
          AND NOT EXISTS (SELECT 1 FROM acc_bank_rec_lines b WHERE b.organization_id = $1 AND b.cash_account_id = $5 AND b.origin = 'ledger' AND b.entry_line_id = l.id)
        ORDER BY e.document_date, e.entry_no, l.line_no`,
      [org, bank.glAccountId, first.periodStart, rec.periodEnd, bank.id]);
    const add: BankRecLine[] = fresh.filter((f) => cents(f.amount) !== 0).map((f) => {
      const amount = fromCents(cents(f.amount));
      const desc = [f.label || f.description, f.counterparty].filter(Boolean).join(' · ').slice(0, 500);
      return em.create(BankRecLine, {
        organizationId: org, recId: rec.id, cashAccountId: bank.id, side: 'book', origin: 'ledger', lineDate: f.document_date, description: desc || 'قيد',
        reference: f.method_ref, amount, entryLineId: f.id, entryId: f.entry_id, voucherId: f.voucher_id, rootId: null, carriedFromId: null,
        originMonth: f.document_date.slice(0, 7), adjustsLineId: null, matchGroup: null, matchKind: null,
        category: amount > 0 ? 'deposit_transit' : f.method === 'cheque' ? 'outstanding_cheque' : 'outstanding_payment', note: null,
      });
    });
    // 2) قيود سبق إدراجها ثم تغيّرت
    const changed: { id: string; entry_line_id: string; entry_id: string; description: string; line_date: string; recorded: string; current: string; entry_no: number | null }[] = await em.query(
      `SELECT b.id, b.entry_line_id, b.entry_id, b.description, to_char(b.line_date, 'YYYY-MM-DD') AS line_date,
              b.amount + COALESCE((SELECT SUM(r.amount) FROM acc_bank_rec_lines r JOIN acc_bank_recs rr ON rr.id = r.rec_id AND rr.organization_id = $1
                                    WHERE r.organization_id = $1 AND r.adjusts_line_id = b.id AND rr.seq <= $4), 0) AS recorded,
              COALESCE((SELECT l.debit - l.credit FROM acc_entry_lines l JOIN acc_entries e ON e.id = l.entry_id AND e.organization_id = $1
                         WHERE l.organization_id = $1 AND l.id = b.entry_line_id AND l.account_id = $3 AND e.status = 'posted' AND e.document_date <= $5), 0) AS current,
              (SELECT e.entry_no FROM acc_entries e WHERE e.organization_id = $1 AND e.id = b.entry_id) AS entry_no
         FROM acc_bank_rec_lines b JOIN acc_bank_recs br ON br.id = b.rec_id AND br.organization_id = $1
        WHERE b.organization_id = $1 AND b.cash_account_id = $2 AND b.origin = 'ledger' AND br.seq <= $4`,
      [org, bank.id, bank.glAccountId, rec.seq, rec.periodEnd]);
    for (const c of changed) {
      const need = cents(c.current) - cents(c.recorded);
      if (!need) continue;
      add.push(em.create(BankRecLine, {
        organizationId: org, recId: rec.id, cashAccountId: bank.id, side: 'book', origin: 'reversal', lineDate: rec.periodEnd,
        description: `${cents(c.current) ? 'تغيّر مبلغ' : 'أُلغي أو فُك ترحيل'} القيد${c.entry_no ? ` رقم ${c.entry_no}` : ''} بعد إدراجه في تسوية سابقة: ${c.description}`.slice(0, 500),
        reference: null, amount: fromCents(need), entryLineId: c.entry_line_id, entryId: c.entry_id, voucherId: null, rootId: null, carriedFromId: null,
        originMonth: rec.month, adjustsLineId: c.id, matchGroup: null, matchKind: null, category: null, note: null,
      }));
    }
    if (add.length) await lines.save(add);
    // 3) أي فرق متبقٍ في رصيد الدفاتر (مثل قيد مرحّل لاحقًا بتاريخ قبل بداية التسويات)
    const [sum] = await em.query(
      `SELECT COALESCE(SUM(b.amount), 0) AS s FROM acc_bank_rec_lines b JOIN acc_bank_recs br ON br.id = b.rec_id AND br.organization_id = $1
        WHERE b.organization_id = $1 AND b.cash_account_id = $2 AND br.seq <= $3 AND b.origin IN ('ledger', 'reversal', 'drift')`, [org, bank.id, rec.seq]);
    const firstOpening = rec.isFirst ? cents(rec.bookOpening) : cents(first.bookOpening);
    const drift = (await this.bookBalance(em, org, bank.glAccountId, rec.periodEnd)) - firstOpening - cents(sum.s);
    if (drift) {
      await lines.save(em.create(BankRecLine, {
        organizationId: org, recId: rec.id, cashAccountId: bank.id, side: 'book', origin: 'drift', lineDate: rec.periodEnd,
        description: 'فرق في رصيد الدفاتر لا يقابله قيد في فترة التسويات (قيد بتاريخ قبل بداية أول تسوية رُحّل لاحقًا)',
        reference: null, amount: fromCents(drift), entryLineId: null, entryId: null, voucherId: null, rootId: null, carriedFromId: null,
        originMonth: rec.month, adjustsLineId: null, matchGroup: null, matchKind: null, category: null, note: null,
      }));
    }
    const matched = await this.autoMatchIn(em, rec);
    return { pulled: fresh.length, changed: add.length - fresh.length, drift: fromCents(drift), matched };
  }

  async autoMatch(actor: OrgUser, id: string) {
    const org = actor.organizationId;
    await this.db.transaction(async (em) => {
      const rec = await this.load(em, org, id, true);
      this.assertEditable(actor, rec);
      const n = await this.autoMatchIn(em, rec);
      await this.log(em, actor, rec, 'auto_match', null, { groups: n });
    });
    return this.get(actor, id);
  }

  /**
   * المطابقة الآلية (سطر مقابل سطر):
   *  0) بند دفاتر مرحّل مقابل بند «تغيير» لنفس القيد مجموعهما صفر،
   *  1) نفس المبلغ ونفس المرجع (رقم الشيك أو الحوالة)،
   *  2) نفس المبلغ وتاريخ قريب، إن كان الاحتمال واحدًا من الجهتين.
   */
  private async autoMatchIn(em: EntityManager, rec: BankRec) {
    const cfg = await this.config(rec.organizationId, em);
    const all = await em.getRepository(BankRecLine).find({ where: { organizationId: rec.organizationId, recId: rec.id }, order: { lineDate: 'ASC', createdAt: 'ASC' } });
    const free = new Set(all.filter((l) => !l.matchGroup).map((l) => l.id));
    const groups: string[][] = [];
    const take = (ids: string[]) => { ids.forEach((x) => free.delete(x)); groups.push(ids); };
    const isFree = (l: BankRecLine) => free.has(l.id);
    // 0)
    for (const r of all.filter((l) => l.origin === 'reversal')) {
      if (!isFree(r)) continue;
      const o = all.find((l) => isFree(l) && l.id !== r.id && l.side === 'book' && l.entryLineId === r.entryLineId && l.origin !== 'reversal' && cents(l.amount) + cents(r.amount) === 0);
      if (o) take([o.id, r.id]);
    }
    const bank = () => all.filter((l) => l.side === 'bank' && isFree(l));
    const book = () => all.filter((l) => l.side === 'book' && isFree(l));
    // 1)
    for (const b of bank()) {
      if (!isFree(b)) continue;
      const k = book().find((l) => {
        if (cents(l.amount) !== cents(b.amount)) return false;
        const ref = normRef(l.reference);
        if (!ref) return false;
        return ref === normRef(b.reference) || (ref.length >= 4 && normRef(`${b.reference ?? ''} ${b.description}`).includes(ref));
      });
      if (k) take([b.id, k.id]);
    }
    // 2)
    const near = (a: BankRecLine, b: BankRecLine) => cents(a.amount) === cents(b.amount) && Math.abs(days(a.lineDate, b.lineDate)) <= cfg.matchDays;
    for (const b of bank()) {
      if (!isFree(b)) continue;
      const ks = book().filter((l) => near(l, b));
      if (ks.length !== 1) continue;
      if (bank().filter((x) => near(x, ks[0])).length !== 1) continue;
      take([b.id, ks[0].id]);
    }
    for (const g of groups) {
      await em.getRepository(BankRecLine).update({ organizationId: rec.organizationId, recId: rec.id, id: In(g) }, { matchGroup: randomUUID(), matchKind: 'auto' });
    }
    return groups.length;
  }

  // ---------------- المطابقة اليدوية ----------------

  async match(actor: OrgUser, id: string, lineIds: string[]) {
    const org = actor.organizationId;
    await this.db.transaction(async (em) => {
      const rec = await this.load(em, org, id, true);
      this.assertEditable(actor, rec);
      const ids = [...new Set(lineIds)];
      const ls = await em.getRepository(BankRecLine).find({ where: { organizationId: org, recId: rec.id, id: In(ids) } });
      if (ls.length !== ids.length) throw new NotFoundException('بعض البنود غير موجودة في هذه التسوية');
      if (ls.length < 2) throw new BadRequestException('اختر بندين على الأقل للمطابقة');
      if (ls.some((l) => l.matchGroup)) throw new ConflictException('بعض البنود مطابقة بالفعل. فك مطابقتها أولًا');
      const bank = ls.filter((l) => l.side === 'bank').reduce((s, l) => s + cents(l.amount), 0);
      const book = ls.filter((l) => l.side === 'book').reduce((s, l) => s + cents(l.amount), 0);
      if (bank !== book) {
        throw new BadRequestException(`المجموعان غير متساويين: بنود البنك ${fromCents(bank).toLocaleString('en-US')} وبنود الدفاتر ${fromCents(book).toLocaleString('en-US')}. المطابقة تكون بين مبالغ متساوية`);
      }
      await em.getRepository(BankRecLine).update({ organizationId: org, recId: rec.id, id: In(ids) }, { matchGroup: randomUUID(), matchKind: 'manual' });
      await this.log(em, actor, rec, 'match', null, { lines: ls.map((l) => ({ id: l.id, side: l.side, amount: l.amount, description: l.description })) });
    });
    return this.get(actor, id);
  }

  async unmatch(actor: OrgUser, id: string, group: string) {
    const org = actor.organizationId;
    await this.db.transaction(async (em) => {
      const rec = await this.load(em, org, id, true);
      this.assertEditable(actor, rec);
      const ls = await em.getRepository(BankRecLine).find({ where: { organizationId: org, recId: rec.id, matchGroup: group } });
      if (!ls.length) throw new NotFoundException('المطابقة غير موجودة');
      await em.getRepository(BankRecLine).update({ organizationId: org, recId: rec.id, matchGroup: group }, { matchGroup: null, matchKind: null });
      await this.log(em, actor, rec, 'unmatch', null, { lines: ls.map((l) => ({ id: l.id, side: l.side, amount: l.amount, description: l.description })) });
    });
    return this.get(actor, id);
  }

  // ---------------- الكشف والبنود ----------------

  async updateHeader(actor: OrgUser, id: string, dto: BankRecHeaderDto) {
    const org = actor.organizationId;
    await this.db.transaction(async (em) => {
      const rec = await this.load(em, org, id, true);
      this.assertEditable(actor, rec);
      const before = { statementOpening: rec.statementOpening, statementClosing: rec.statementClosing, note: rec.note };
      if (dto.statementOpening !== undefined) rec.statementOpening = dto.statementOpening;
      if (dto.statementClosing !== undefined) rec.statementClosing = dto.statementClosing;
      if (dto.note !== undefined) rec.note = dto.note;
      await em.getRepository(BankRec).update({ id: rec.id, organizationId: org }, { statementOpening: rec.statementOpening, statementClosing: rec.statementClosing, note: rec.note });
      await this.log(em, actor, rec, 'header', null, { before, after: { statementOpening: rec.statementOpening, statementClosing: rec.statementClosing, note: rec.note } });
    });
    return this.get(actor, id);
  }

  private checkCategory(side: 'bank' | 'book', category: string | null | undefined, note: string | null | undefined) {
    if (!category) return;
    const c = BANK_REC_CATEGORIES[category as BankRecCategory];
    if (!c) throw new BadRequestException('تصنيف البند غير صحيح');
    if (c.side !== 'any' && c.side !== side) {
      throw new BadRequestException(`التصنيف «${c.label}» ${c.side === 'book' ? 'لبنود الدفاتر' : 'لبنود كشف البنك'} فقط`);
    }
    if (category === 'other' && !note) throw new BadRequestException('اكتب سبب البند عند اختيار «أخرى»');
  }

  async addLine(actor: OrgUser, id: string, dto: BankRecLineDto) {
    const org = actor.organizationId;
    await this.db.transaction(async (em) => {
      const rec = await this.load(em, org, id, true);
      this.assertEditable(actor, rec);
      if (!cents(dto.amount)) throw new BadRequestException('اكتب مبلغ الحركة');
      const side = dto.origin === 'statement' ? 'bank' : dto.side;
      if (dto.origin === 'opening') {
        if (!rec.isFirst) throw new BadRequestException('البنود الافتتاحية في أول تسوية للبنك فقط، وبعدها تُرحَّل البنود تلقائيًا');
        if (!side) throw new BadRequestException('حدد جهة البند الافتتاحي: في الدفاتر أو في البنك');
        if (dto.lineDate >= rec.periodStart) throw new BadRequestException('تاريخ البند الافتتاحي قبل بداية أول تسوية');
        if (!dto.category) throw new BadRequestException('صنّف البند الافتتاحي (مثل شيك صادر لم يُصرف أو رسوم بنكية لم تُسجل)');
      } else if (dto.lineDate < rec.periodStart || dto.lineDate > rec.periodEnd) {
        throw new BadRequestException(`تاريخ حركة الكشف خارج شهر التسوية (${rec.month})`);
      }
      this.checkCategory(side!, dto.category, dto.note);
      const l = await em.getRepository(BankRecLine).save(em.create(BankRecLine, {
        organizationId: org, recId: rec.id, cashAccountId: rec.cashAccountId, side: side!, origin: dto.origin, lineDate: dto.lineDate,
        description: dto.description, reference: dto.reference ?? null, amount: dto.amount, entryLineId: null, entryId: null, voucherId: null,
        rootId: null, carriedFromId: null, originMonth: dto.lineDate.slice(0, 7), adjustsLineId: null, matchGroup: null, matchKind: null,
        category: (dto.category as BankRecCategory) ?? null, note: dto.note ?? null,
      }));
      await this.log(em, actor, rec, 'line_add', null, { id: l.id, origin: l.origin, side: l.side, amount: l.amount, date: l.lineDate, description: l.description });
    });
    return this.get(actor, id);
  }

  async updateLine(actor: OrgUser, id: string, lineId: string, dto: BankRecLineUpdateDto) {
    const org = actor.organizationId;
    await this.db.transaction(async (em) => {
      const rec = await this.load(em, org, id, true);
      this.assertEditable(actor, rec);
      const l = await em.getRepository(BankRecLine).findOne({ where: { id: lineId, recId: rec.id, organizationId: org } });
      if (!l) throw new NotFoundException('البند غير موجود');
      const before = { lineDate: l.lineDate, description: l.description, reference: l.reference, amount: l.amount, category: l.category, note: l.note };
      const own = l.origin === 'statement' || l.origin === 'opening';
      if (!own && (dto.lineDate !== undefined || dto.description !== undefined || dto.reference !== undefined || dto.amount !== undefined)) {
        throw new ConflictException('هذا البند من الدفاتر أو مرحّل من تسوية سابقة: يُعدّل تصنيفه وملاحظته فقط');
      }
      if (l.matchGroup && (dto.amount !== undefined || dto.lineDate !== undefined)) throw new ConflictException('فك مطابقة البند أولًا قبل تعديل مبلغه أو تاريخه');
      if (dto.lineDate !== undefined) {
        if (l.origin === 'statement' && (dto.lineDate < rec.periodStart || dto.lineDate > rec.periodEnd)) throw new BadRequestException(`تاريخ حركة الكشف خارج شهر التسوية (${rec.month})`);
        if (l.origin === 'opening' && dto.lineDate >= rec.periodStart) throw new BadRequestException('تاريخ البند الافتتاحي قبل بداية أول تسوية');
        l.lineDate = dto.lineDate;
        l.originMonth = dto.lineDate.slice(0, 7);
      }
      if (dto.description !== undefined) l.description = dto.description;
      if (dto.reference !== undefined) l.reference = dto.reference ?? null;
      if (dto.amount !== undefined) {
        if (!cents(dto.amount)) throw new BadRequestException('اكتب مبلغ الحركة');
        l.amount = dto.amount;
      }
      if (dto.category !== undefined) l.category = (dto.category as BankRecCategory) ?? null;
      if (dto.note !== undefined) l.note = dto.note ?? null;
      this.checkCategory(l.side, l.category, l.note);
      if (l.origin === 'opening' && !l.category) throw new BadRequestException('صنّف البند الافتتاحي');
      await em.getRepository(BankRecLine).save(l);
      await this.log(em, actor, rec, 'line_edit', null, { id: l.id, before, after: { lineDate: l.lineDate, description: l.description, reference: l.reference, amount: l.amount, category: l.category, note: l.note } });
    });
    return this.get(actor, id);
  }

  async removeLine(actor: OrgUser, id: string, lineId: string) {
    const org = actor.organizationId;
    await this.db.transaction(async (em) => {
      const rec = await this.load(em, org, id, true);
      this.assertEditable(actor, rec);
      const l = await em.getRepository(BankRecLine).findOne({ where: { id: lineId, recId: rec.id, organizationId: org } });
      if (!l) throw new NotFoundException('البند غير موجود');
      if (l.origin !== 'statement' && l.origin !== 'opening') throw new ConflictException('يُحذف ما أُدخل من كشف البنك والبنود الافتتاحية فقط. بنود الدفاتر تتغير من قيودها');
      if (l.matchGroup) throw new ConflictException('فك مطابقة البند أولًا');
      await em.getRepository(BankRecLine).delete({ id: l.id, organizationId: org });
      await this.log(em, actor, rec, 'line_remove', null, { id: l.id, origin: l.origin, side: l.side, amount: l.amount, date: l.lineDate, description: l.description });
    });
    return this.get(actor, id);
  }

  // ---------------- استيراد الكشف من Excel ----------------

  async template() {
    const wb = new ExcelJS.Workbook();
    wb.creator = 'Sanabel ERP';
    const ws = writeSheet(wb, 'كشف البنك', IMPORT_COLS, [
      ['2026-11-02', 'إيداع تحويل عميل - محمد العتيبي', 'TRX-1001', null, 5000],
      ['2026-11-05', 'شيك مصروف', '000123', 1200, null],
      ['2026-11-30', 'رسوم خدمات بنكية', '', 23, null],
    ]);
    ws.getColumn(1).numFmt = 'yyyy-mm-dd';
    ws.getColumn(4).numFmt = '#,##0.00';
    ws.getColumn(5).numFmt = '#,##0.00';
    writeHelp(wb, [
      'نموذج استيراد حركات كشف البنك',
      'انسخ حركات الشهر من كشف البنك إلى ورقة «كشف البنك»: سطر لكل حركة.',
      'المبالغ الخارجة من الحساب في عمود «سحب (مدين)»، والداخلة في عمود «إيداع (دائن)». لا تكتب المبلغين في سطر واحد.',
      'التاريخ يجب أن يكون داخل شهر التسوية. اكتب رقم الشيك أو الحوالة في «المرجع» لتساعد المطابقة الآلية.',
      'احذف أسطر المثال قبل الرفع. الاستيراد يستبدل كل حركات الكشف غير المطابقة في التسوية بحركات الملف.',
    ]);
    return Buffer.from(await wb.xlsx.writeBuffer());
  }

  /** رفع حركات الكشف: يُفحص كل سطر، والملف يُرفض كاملًا إن وُجد أي خطأ، وإلا تستبدل حركاته حركات الكشف غير المطابقة */
  async importStatement(actor: OrgUser, id: string, file: Express.Multer.File | undefined) {
    const org = actor.organizationId;
    this.need(actor, P.bankRecPrepare, 'ليست لديك صلاحية إعداد التسويات البنكية');
    const pre = await this.load(this.db.manager, org, id);
    this.assertEditable(actor, pre);
    const wb = await loadXlsx(file);
    const ws = findSheet(wb, 'كشف البنك') ?? wb.worksheets[0];
    if (!ws) throw new BadRequestException('الملف لا يحتوي ورقة «كشف البنك»');
    const rows = readSheet(ws, IMPORT_COLS, MAX_STATEMENT_ROWS, ws.name);
    const errors: { row: number; message: string }[] = [];
    const ok: { date: string; description: string; reference: string | null; amount: number }[] = [];
    const amt = (s: string) => {
      const t = s.replace(/[,\s]/g, '');
      if (t === '') return 0;
      return /^\d{1,12}(\.\d{1,2})?$/.test(t) ? Number(t) : NaN;
    };
    for (const r of rows) {
      const e: string[] = [];
      const d = parseDate(r.v.date);
      if (!d) e.push('التاريخ غير صحيح أو فارغ');
      else if (d < pre.periodStart || d > pre.periodEnd) e.push(`التاريخ ${d} خارج شهر التسوية`);
      if (!r.v.description) e.push('الوصف فارغ');
      const debit = amt(r.v.debit);
      const credit = amt(r.v.credit);
      if (!Number.isFinite(debit) || !Number.isFinite(credit) || debit < 0 || credit < 0) e.push('المبلغ غير صحيح (رقم موجب بخانتين عشريتين على الأكثر)');
      else if (debit && credit) e.push('اكتب السحب أو الإيداع لا الاثنين');
      else if (!debit && !credit) e.push('لا يوجد مبلغ');
      if (e.length) { errors.push({ row: r.row, message: e.join('، ') }); continue; }
      ok.push({ date: d!, description: r.v.description.slice(0, 500), reference: r.v.reference ? r.v.reference.slice(0, 120) : null, amount: fromCents(cents(credit) - cents(debit)) });
    }
    if (!rows.length) throw new BadRequestException('الملف لا يحتوي حركات');
    if (errors.length) {
      return { status: 'rejected', statusLabel: 'مرفوض', imported: 0, rows: rows.length, errors: errors.slice(0, 200), rec: await this.get(actor, id) };
    }
    await this.db.transaction(async (em) => {
      const rec = await this.load(em, org, id, true);
      this.assertEditable(actor, rec);
      const removed = await em.query(
        `DELETE FROM acc_bank_rec_lines WHERE organization_id = $1 AND rec_id = $2 AND origin = 'statement' AND match_group IS NULL RETURNING id`, [org, rec.id]);
      await em.getRepository(BankRecLine).save(ok.map((x) => em.create(BankRecLine, {
        organizationId: org, recId: rec.id, cashAccountId: rec.cashAccountId, side: 'bank', origin: 'statement', lineDate: x.date, description: x.description,
        reference: x.reference, amount: x.amount, entryLineId: null, entryId: null, voucherId: null, rootId: null, carriedFromId: null,
        originMonth: x.date.slice(0, 7), adjustsLineId: null, matchGroup: null, matchKind: null, category: null, note: null,
      })));
      const matched = await this.autoMatchIn(em, rec);
      await this.log(em, actor, rec, 'import', file?.originalname ? Buffer.from(file.originalname, 'latin1').toString('utf8').slice(0, 200) : null,
        { rows: ok.length, replaced: Array.isArray(removed[0]) ? removed[0].length : removed.length, matched });
    });
    return { status: 'complete', statusLabel: 'مكتمل', imported: ok.length, rows: rows.length, errors: [], rec: await this.get(actor, id) };
  }

  // ---------------- عرض التسوية ----------------

  async get(actor: OrgUser, id: string) {
    const org = actor.organizationId;
    const rec = await this.load(this.db.manager, org, id);
    return this.view(actor, rec);
  }

  /** كل أرقام التسوية والعلامات الحمراء */
  private async compute(em: EntityManager, rec: BankRec) {
    const org = rec.organizationId;
    const cfg = await this.config(org, em);
    const bank = await this.bank(em, org, rec.cashAccountId);
    const raw = await em.getRepository(BankRecLine).find({ where: { organizationId: org, recId: rec.id }, order: { lineDate: 'ASC', createdAt: 'ASC' } });
    const vIds = [...new Set(raw.map((l) => l.voucherId).filter(Boolean))] as string[];
    const eIds = [...new Set(raw.map((l) => l.entryId).filter(Boolean))] as string[];
    const vouchers: { id: string; kind: string; serial: number; method: string; no_completion_doc: boolean }[] = vIds.length
      ? await em.query('SELECT id, kind, serial, method, no_completion_doc FROM acc_vouchers WHERE organization_id = $1 AND id = ANY($2)', [org, vIds]) : [];
    const entries: { id: string; entry_no: number }[] = eIds.length
      ? await em.query('SELECT id, entry_no FROM acc_entries WHERE organization_id = $1 AND id = ANY($2)', [org, eIds]) : [];
    // سندات صرف بانتظار إتمام الصرف على هذا البنك (لا قيد لها بعد)
    const completing: { id: string; serial: number; party: string; amount: string; voucher_date: string }[] = await em.query(
      `SELECT id, serial, party_name AS party, amount, to_char(voucher_date, 'YYYY-MM-DD') AS voucher_date FROM acc_vouchers
        WHERE organization_id = $1 AND kind = 'payment' AND status = 'completing' AND cash_account_id = $2 ORDER BY voucher_date`, [org, bank.id]);
    const editable = EDITABLE.includes(rec.status);
    const lines: LineView[] = raw.map((l) => {
      const v = vouchers.find((x) => x.id === l.voucherId);
      const age = days(l.lineDate, rec.periodEnd);
      const open = !l.matchGroup;
      const sug = open && l.side === 'bank' && l.amount < 0 ? completing.find((c) => cents(c.amount) === -cents(l.amount)) : undefined;
      return {
        id: l.id, side: l.side, origin: l.origin, originLabel: ORIGIN_AR[l.origin], lineDate: l.lineDate, description: l.description, reference: l.reference,
        amount: Number(l.amount), matchGroup: l.matchGroup, matchKind: l.matchKind, category: l.category, categoryLabel: catLabel(l.category), note: l.note,
        originMonth: l.originMonth, ageDays: age, stale: open && age > cfg.staleItemDays,
        staleCheque: open && l.category === 'outstanding_cheque' && age > cfg.staleChequeDays,
        entryId: l.entryId, entryNo: entries.find((e) => e.id === l.entryId)?.entry_no ?? null, voucherId: l.voucherId,
        voucher: v ? { kind: v.kind, serial: v.serial, method: v.method, noCompletionDoc: v.no_completion_doc } : null,
        suggestion: sug ? { voucherId: sug.id, serial: sug.serial, party: sug.party } : null,
        editable: editable && (l.origin === 'statement' || l.origin === 'opening') && !l.matchGroup,
        removable: editable && (l.origin === 'statement' || l.origin === 'opening') && !l.matchGroup,
      };
    });
    const sum = (f: (l: LineView) => boolean) => lines.filter(f).reduce((s, l) => s + cents(l.amount), 0);
    const liveBook = await this.bookBalance(em, org, bank.glAccountId, rec.periodEnd);
    const book = rec.status === 'approved' && rec.bookClosing !== null ? cents(rec.bookClosing) : liveBook;
    const S = rec.statementClosing === null ? null : cents(rec.statementClosing);
    const openBook = sum((l) => l.side === 'book' && !l.matchGroup);
    const openBank = sum((l) => l.side === 'bank' && !l.matchGroup);
    const stmtMoves = sum((l) => l.origin === 'statement');
    const stmtGap = S === null ? null : S - (cents(rec.statementOpening) + stmtMoves);
    const adjustedBank = S === null ? null : S + openBook;
    const adjustedBook = book + openBank;
    const difference = adjustedBank === null ? null : adjustedBank - adjustedBook;
    const prev = rec.isFirst ? null : await em.getRepository(BankRec).findOne({ where: { organizationId: org, cashAccountId: rec.cashAccountId, seq: rec.seq - 1 } });
    const continuityGap = prev ? cents(rec.statementOpening) - cents(prev.statementClosing) : 0;
    const byCat = (side: 'bank' | 'book') => {
      const m = new Map<string, number>();
      for (const l of lines.filter((x) => x.side === side && !x.matchGroup)) m.set(l.category ?? '', (m.get(l.category ?? '') ?? 0) + cents(l.amount));
      return [...m].map(([k, v]) => ({ category: k || null, label: catLabel(k || null) ?? 'غير مصنف', amount: fromCents(v) }));
    };
    const flags: { level: 'red' | 'amber'; code: string; text: string }[] = [];
    const sar = (c: number) => `${fromCents(c).toLocaleString('en-US', { minimumFractionDigits: 2 })} ريال`;
    if (S === null) flags.push({ level: 'amber', code: 'no_closing', text: 'اكتب الرصيد الختامي في كشف البنك' });
    if (stmtGap) flags.push({ level: 'red', code: 'statement_gap', text: `حركات الكشف لا تطابق رصيده: الافتتاحي + الحركات = ${sar(cents(rec.statementOpening) + stmtMoves)} والختامي ${sar(S!)}، الفرق ${sar(stmtGap)}. راجع حركات الكشف` });
    if (continuityGap) flags.push({ level: 'red', code: 'continuity', text: `الرصيد الافتتاحي للكشف (${sar(cents(rec.statementOpening))}) لا يساوي الرصيد الختامي في تسوية ${prev!.month} المعتمدة (${sar(cents(prev!.statementClosing))})` });
    if (difference) flags.push({ level: 'red', code: 'difference', text: `يوجد فرق في التسوية مقداره ${sar(difference)}. طابق البنود أو أضف حركات الكشف الناقصة` });
    const unclassified = lines.filter((l) => !l.matchGroup && !l.category).length;
    if (unclassified) flags.push({ level: 'amber', code: 'unclassified', text: `${unclassified} بند غير مطابق بلا تصنيف. صنّف كل بند معلق قبل الرفع للاعتماد` });
    const stale = lines.filter((l) => l.stale && !l.staleCheque).length;
    if (stale) flags.push({ level: 'red', code: 'stale', text: `${stale} بند معلق أقدم من ${cfg.staleItemDays} يومًا` });
    const staleCheques = lines.filter((l) => l.staleCheque).length;
    if (staleCheques) flags.push({ level: 'red', code: 'stale_cheque', text: `${staleCheques} شيك صادر لم يُصرف منذ أكثر من ${cfg.staleChequeDays} يومًا (احتمال شيك متقادم)` });
    const suggested = lines.filter((l) => l.suggestion && !l.note);
    if (suggested.length) flags.push({ level: 'red', code: 'completion', text: `${suggested.length} خصم في الكشف يطابق سند صرف بانتظار إتمام الصرف. أكمل صرف السند ثم حدّث الدفاتر، أو اكتب ملاحظة على البند` });
    const drift = lines.filter((l) => (l.origin === 'reversal' || l.origin === 'drift') && !l.matchGroup);
    if (drift.length) flags.push({ level: 'red', code: 'book_change', text: `تغيّر رصيد الدفاتر لفترة سبقت تسويتها (${drift.length} بند). راجع البنود الموسومة «${ORIGIN_AR.reversal}» أو «${ORIGIN_AR.drift}»` });
    if (rec.status === 'approved' && liveBook !== book) {
      flags.push({ level: 'red', code: 'changed_after_approval', text: `تغيّر رصيد الدفاتر لهذا الشهر بعد اعتماد التسوية: كان ${sar(book)} وصار ${sar(liveBook)}. سيظهر الفرق بندًا في التسوية التالية` });
    }
    const totals = {
      statementOpening: Number(rec.statementOpening), statementClosing: S === null ? null : fromCents(S), statementMoves: fromCents(stmtMoves),
      statementGap: stmtGap === null ? null : fromCents(stmtGap), bookOpening: Number(rec.bookOpening), book: fromCents(book), liveBook: fromCents(liveBook),
      openBook: fromCents(openBook), openBank: fromCents(openBank), adjustedBank: adjustedBank === null ? null : fromCents(adjustedBank),
      adjustedBook: fromCents(adjustedBook), difference: difference === null ? null : fromCents(difference), continuityGap: fromCents(continuityGap),
      prevClosing: prev ? Number(prev.statementClosing) : null,
      bookItems: byCat('book'), bankItems: byCat('bank'),
      counts: {
        lines: lines.length, matched: lines.filter((l) => l.matchGroup).length, openBook: lines.filter((l) => l.side === 'book' && !l.matchGroup).length,
        openBank: lines.filter((l) => l.side === 'bank' && !l.matchGroup).length, groups: new Set(lines.map((l) => l.matchGroup).filter(Boolean)).size,
      },
    };
    const blockers = flags.filter((f) => ['no_closing', 'statement_gap', 'continuity', 'difference', 'unclassified', 'completion'].includes(f.code)).map((f) => f.text);
    return { bank, lines, totals, flags, blockers, completing, cfg, liveBook };
  }

  private async view(actor: OrgUser, rec: BankRec) {
    const em = this.db.manager;
    const org = rec.organizationId;
    const c = await this.compute(em, rec);
    const [actions, files, later] = await Promise.all([
      em.getRepository(BankRecAction).find({ where: { organizationId: org, recId: rec.id }, order: { createdAt: 'DESC' }, take: 200 }),
      em.getRepository(BankRecFile).find({ where: { organizationId: org, recId: rec.id }, order: { createdAt: 'ASC' } }),
      em.getRepository(BankRec).exists({ where: { organizationId: org, cashAccountId: rec.cashAccountId, seq: rec.seq + 1 } }),
    ]);
    const prepare = this.can(actor, P.bankRecPrepare);
    const approve = this.can(actor, P.bankRecApprove);
    const editable = EDITABLE.includes(rec.status);
    const self = await this.isOwnWork(em, rec, actor.id);
    const display = rec.status === 'approved' && rec.snapshot ? { ...c.totals, ...(rec.snapshot as { totals?: object }).totals, liveBook: c.totals.liveBook } : c.totals;
    return {
      selfApproved: !!(rec.snapshot as { self?: boolean } | null)?.self,
      id: rec.id, month: rec.month, seq: rec.seq, isFirst: rec.isFirst, periodStart: rec.periodStart, periodEnd: rec.periodEnd,
      status: rec.status, statusLabel: BANK_REC_STATUS_AR[rec.status], note: rec.note,
      bank: { id: c.bank.id, name: c.bank.name, bankName: c.bank.bankName, accountNumber: c.bank.accountNumber },
      preparedByName: rec.preparedByName, submittedByName: rec.submittedByName, submittedAt: rec.submittedAt, approvedByName: rec.approvedByName, approvedAt: rec.approvedAt,
      totals: display, flags: c.flags, blockers: c.blockers, lines: c.lines,
      completing: c.completing.map((v) => ({ id: v.id, serial: v.serial, party: v.party, amount: Number(v.amount), date: v.voucher_date })),
      categories: Object.entries(BANK_REC_CATEGORIES).map(([k, v]) => ({ value: k, label: v.label, side: v.side })),
      files: files.map((f) => ({ id: f.id, name: f.fileName, size: f.fileSize, uploadedByName: f.uploadedByName, at: f.createdAt })),
      actions: actions.map((a) => ({ id: a.id, action: a.action, label: ACTION_AR[a.action] ?? a.action, note: a.note, actorName: a.actorName, at: a.createdAt })),
      config: c.cfg,
      can: {
        edit: prepare && editable,
        submit: prepare && editable && !c.blockers.length,
        approve: approve && rec.status === 'pending' && (c.cfg.allowSelfApproval || !self),
        selfApprovalBlocked: approve && rec.status === 'pending' && !c.cfg.allowSelfApproval && self,
        return: approve && rec.status === 'pending',
        reopen: approve && rec.status === 'approved' && !later,
        remove: prepare && rec.status === 'draft' && !rec.wasApproved && !later,
        attach: prepare && editable && files.length < MAX_FILES,
        receipts: this.can(actor, P.receipts), payments: this.can(actor, P.payments), reports: this.can(actor, P.reports),
      },
    };
  }

  // ---------------- دورة الاعتماد ----------------

  /** هل أعدّ المستخدم هذه التسوية أو رفعها أو عدّل بنودها منذ إنشائها أو آخر إعادة فتح؟ (لمنع الاعتماد الذاتي حين يُطلب) */
  private async isOwnWork(em: EntityManager, rec: BankRec, userId: string) {
    if (rec.preparedById === userId || rec.submittedById === userId) return true;
    const [row] = await em.query(
      `SELECT 1 FROM acc_bank_rec_actions a WHERE a.organization_id = $1 AND a.rec_id = $2 AND a.actor_id = $3
          AND a.action IN ('header', 'import', 'line_add', 'line_edit', 'line_remove', 'match', 'unmatch', 'attach', 'detach', 'refresh', 'auto_match', 'submit')
          AND a.created_at > COALESCE((SELECT MAX(r.created_at) FROM acc_bank_rec_actions r WHERE r.organization_id = $1 AND r.rec_id = $2 AND r.action = 'reopen'), '-infinity')
        LIMIT 1`, [rec.organizationId, rec.id, userId]);
    return !!row;
  }

  async submit(actor: OrgUser, id: string) {
    const org = actor.organizationId;
    let blockers: string[] = [];
    await this.db.transaction(async (em) => {
      const rec = await this.load(em, org, id, true);
      this.assertEditable(actor, rec);
      await this.refreshIn(em, actor, rec);
      const c = await this.compute(em, rec);
      blockers = c.blockers;
      if (blockers.length) return;
      await em.getRepository(BankRec).update({ id: rec.id, organizationId: org }, {
        status: 'pending', bookClosing: fromCents(c.liveBook), submittedById: actor.id, submittedByName: actor.fullName, submittedAt: new Date(),
      });
      await this.log(em, actor, rec, 'submit', null, { difference: c.totals.difference, book: c.totals.book, statementClosing: c.totals.statementClosing });
    });
    if (blockers.length) throw new ConflictException(`لا تُرفع التسوية للاعتماد قبل: ${blockers.join(' | ')}`);
    return this.get(actor, id);
  }

  async approve(actor: OrgUser, id: string, note?: string | null) {
    this.need(actor, P.bankRecApprove, 'ليست لديك صلاحية اعتماد التسويات البنكية');
    const org = actor.organizationId;
    await this.db.transaction(async (em) => {
      const rec = await this.load(em, org, id, true);
      if (rec.status !== 'pending') throw new ConflictException('التسوية ليست قيد الاعتماد');
      const cfg = await this.config(org, em);
      const own = await this.isOwnWork(em, rec, actor.id);
      if (!cfg.allowSelfApproval && own) {
        throw new ForbiddenException('من أعدّ التسوية أو عدّل بنودها لا يعتمدها. يعتمدها مستخدم آخر له صلاحية الاعتماد');
      }
      const c = await this.compute(em, rec);
      if (c.liveBook !== cents(rec.bookClosing)) {
        throw new ConflictException('تغيّر رصيد الدفاتر لهذا الشهر بعد رفع التسوية للاعتماد. أعدها للتعديل ليُحدَّث رصيدها وبنودها');
      }
      if (c.blockers.length) throw new ConflictException(`لا تُعتمد التسوية: ${c.blockers.join(' | ')}`);
      const snapshot = { totals: c.totals, approvedAt: new Date().toISOString(), approvedBy: actor.fullName, self: own };
      await em.getRepository(BankRec).update({ id: rec.id, organizationId: org }, {
        status: 'approved', approvedById: actor.id, approvedByName: actor.fullName, approvedAt: new Date(), wasApproved: true, snapshot,
      });
      await this.log(em, actor, rec, 'approve', note ?? null, { difference: c.totals.difference, openBook: c.totals.openBook, openBank: c.totals.openBank, selfApproved: snapshot.self });
    });
    return this.get(actor, id);
  }

  async returnRec(actor: OrgUser, id: string, reason: string) {
    this.need(actor, P.bankRecApprove, 'ليست لديك صلاحية اعتماد التسويات البنكية');
    const org = actor.organizationId;
    await this.db.transaction(async (em) => {
      const rec = await this.load(em, org, id, true);
      if (rec.status !== 'pending') throw new ConflictException('التسوية ليست قيد الاعتماد');
      await em.getRepository(BankRec).update({ id: rec.id, organizationId: org }, { status: 'returned' });
      await this.log(em, actor, rec, 'return', reason);
    });
    return this.get(actor, id);
  }

  /** إعادة فتح آخر تسوية معتمدة لهذا البنك فقط (بعكس التسلسل)، بسبب مكتوب */
  async reopen(actor: OrgUser, id: string, reason: string) {
    this.need(actor, P.bankRecApprove, 'ليست لديك صلاحية إعادة فتح التسويات البنكية');
    const org = actor.organizationId;
    await this.db.transaction(async (em) => {
      const rec = await this.load(em, org, id, true);
      if (rec.status !== 'approved') throw new ConflictException('التسوية ليست معتمدة');
      if (await this.core.isMonthLocked(org, rec.month, em)) {
        throw new ConflictException(`شهر ${rec.month} مغلق في النظام المالي. افتح الشهر أولًا ثم أعد فتح تسويته`);
      }
      await this.bank(em, org, rec.cashAccountId, true);
      const later = await em.getRepository(BankRec).findOne({ where: { organizationId: org, cashAccountId: rec.cashAccountId, seq: rec.seq + 1 } });
      if (later) throw new ConflictException(`تُعاد فتح آخر تسوية فقط. احذف مسودة تسوية ${later.month} أو أعد فتحها أولًا`);
      await em.getRepository(BankRec).update({ id: rec.id, organizationId: org }, { status: 'returned', approvedById: null, approvedByName: null, approvedAt: null, snapshot: null });
      await this.log(em, actor, rec, 'reopen', reason, { snapshot: rec.snapshot });
    });
    return this.get(actor, id);
  }

  /** حذف مسودة لم تُعتمد قط (آخر تسوية للبنك) */
  async remove(actor: OrgUser, id: string) {
    this.need(actor, P.bankRecPrepare, 'ليست لديك صلاحية إعداد التسويات البنكية');
    const org = actor.organizationId;
    const keys: string[] = [];
    await this.db.transaction(async (em) => {
      const rec = await this.load(em, org, id, true);
      if (rec.status !== 'draft' || rec.wasApproved) throw new ConflictException('تُحذف المسودة التي لم تُرفع ولم تُعتمد من قبل فقط');
      const later = await em.getRepository(BankRec).exists({ where: { organizationId: org, cashAccountId: rec.cashAccountId, seq: rec.seq + 1 } });
      if (later) throw new ConflictException('تُحذف آخر تسوية للبنك فقط');
      keys.push(...(await em.getRepository(BankRecFile).find({ where: { organizationId: org, recId: rec.id } })).map((f) => f.fileKey));
      await em.getRepository(BankRec).delete({ id: rec.id, organizationId: org });
    });
    for (const k of keys) await this.files.remove(k).catch(() => undefined);
    return { ok: true };
  }

  // ---------------- ملفات الكشف ----------------

  async attach(actor: OrgUser, id: string, file: Express.Multer.File | undefined) {
    const org = actor.organizationId;
    const pre = await this.load(this.db.manager, org, id);
    this.assertEditable(actor, pre);
    const saved = await this.files.save(`acc-bank-recs/${org}`, file, 'ملف كشف البنك');
    try {
      await this.db.transaction(async (em) => {
        const rec = await this.load(em, org, id, true);
        this.assertEditable(actor, rec);
        const n = await em.count(BankRecFile, { where: { organizationId: org, recId: rec.id } });
        if (n >= MAX_FILES) throw new BadRequestException(`الحد الأعلى ${MAX_FILES} ملفات للتسوية`);
        await em.getRepository(BankRecFile).save(em.create(BankRecFile, {
          organizationId: org, recId: rec.id, fileKey: saved.key, fileName: saved.name, fileMime: saved.mime, fileSize: file?.size ?? 0,
          uploadedById: actor.id, uploadedByName: actor.fullName,
        }));
        await this.log(em, actor, rec, 'attach', saved.name);
      });
    } catch (e) {
      await this.files.remove(saved.key).catch(() => undefined);
      throw e;
    }
    return this.get(actor, id);
  }

  async removeFile(actor: OrgUser, id: string, fileId: string) {
    const org = actor.organizationId;
    let key = '';
    await this.db.transaction(async (em) => {
      const rec = await this.load(em, org, id, true);
      this.assertEditable(actor, rec);
      const f = await em.getRepository(BankRecFile).findOne({ where: { id: fileId, recId: rec.id, organizationId: org } });
      if (!f) throw new NotFoundException('الملف غير موجود');
      await em.getRepository(BankRecFile).delete({ id: f.id, organizationId: org });
      await this.log(em, actor, rec, 'detach', f.fileName);
      key = f.fileKey;
    });
    await this.files.remove(key).catch(() => undefined);
    return this.get(actor, id);
  }

  async openFile(actor: OrgUser, id: string, fileId: string) {
    const org = actor.organizationId;
    const f = await this.db.getRepository(BankRecFile).findOne({ where: { id: fileId, recId: id, organizationId: org } });
    if (!f) throw new NotFoundException('الملف غير موجود');
    return { stream: this.files.open(f.fileKey), mime: f.fileMime, name: f.fileName };
  }

  // ---------------- للأنظمة الأخرى داخل المالي (الإغلاق والمهام والتقارير) ----------------

  /** البنوك التي بدأت تسوياتها ولم تُعتمد تسوية شهرها بعد (لإغلاق الشهور) */
  async unreconciledBanks(org: string, month: string, em: EntityManager = this.db.manager) {
    const rows: { name: string }[] = await em.query(
      `SELECT c.name FROM acc_cash_accounts c
        WHERE c.organization_id = $1 AND c.kind = 'bank'
          AND EXISTS (SELECT 1 FROM acc_bank_recs f WHERE f.organization_id = $1 AND f.cash_account_id = c.id AND f.month <= $2)
          AND NOT EXISTS (SELECT 1 FROM acc_bank_recs r WHERE r.organization_id = $1 AND r.cash_account_id = c.id AND r.month = $2 AND r.status = 'approved')
        ORDER BY c.name`, [org, month]);
    return rows.map((r) => r.name);
  }

  /** مهام جرس الإشعارات: الاعتماد والتأخر وتغيّر رصيد بعد الاعتماد */
  async tasks(u: OrgUser) {
    const org = u.organizationId;
    const prepare = this.can(u, P.bankRecPrepare);
    const approve = this.can(u, P.bankRecApprove);
    if (!prepare && !approve) return [];
    const out: { id: string; group: string; link: string; at: Date; title: string; subtitle: string }[] = [];
    if (approve) {
      const pending: { id: string; month: string; name: string; at: Date }[] = await this.db.query(
        `SELECT r.id, r.month, c.name, r.submitted_at AS at FROM acc_bank_recs r JOIN acc_cash_accounts c ON c.id = r.cash_account_id AND c.organization_id = $1
          WHERE r.organization_id = $1 AND r.status = 'pending' ORDER BY r.submitted_at`, [org]);
      out.push(...pending.map((r) => ({
        id: `bankrec:${r.id}`, group: 'التسويات البنكية', link: `/accounting/bank-recs/${r.id}`, at: r.at,
        title: `اعتماد التسوية البنكية: ${r.name} لشهر ${r.month}`, subtitle: 'راجع كشف التسوية والبنود المعلقة ثم اعتمدها أو أعدها للتعديل',
      })));
    }
    const ov = await this.overview(u);
    for (const b of ov.banks) {
      if (prepare && b.late && b.dueMonth) {
        out.push({
          id: `bankrec-late:${b.id}:${b.dueMonth}`, group: 'التسويات البنكية', link: b.last && b.last.status !== 'approved' ? `/accounting/bank-recs/${b.last.id}` : '/accounting/bank-recs',
          at: new Date(`${monthEnd(b.dueMonth)}T21:00:00Z`), title: `تسوية ${b.name} لشهر ${b.dueMonth} متأخرة`, subtitle: `مضى أكثر من ${ov.config.lateDays} أيام على نهاية الشهر دون اعتماد التسوية`,
        });
      }
      if (b.changedAfterApproval) {
        const last = b.history.find((h) => h.status === 'approved');
        out.push({
          id: `bankrec-changed:${b.id}:${last?.month}`, group: 'التسويات البنكية', link: last ? `/accounting/bank-recs/${last.id}` : '/accounting/bank-recs', at: new Date(),
          title: `تغيّر رصيد ${b.name} بعد اعتماد تسوية ${last?.month}`, subtitle: 'قيد بتاريخ قديم أو إلغاء سند في فترة معتمدة. سيظهر الفرق في التسوية التالية',
        });
      }
    }
    return out;
  }

  /** للتقارير: التسويات المعتمدة وغير المعتمدة بقائمة اختيار */
  async options(org: string) {
    const rows: { id: string; month: string; name: string; status: BankRecStatus }[] = await this.db.query(
      `SELECT r.id, r.month, c.name, r.status FROM acc_bank_recs r JOIN acc_cash_accounts c ON c.id = r.cash_account_id AND c.organization_id = $1
        WHERE r.organization_id = $1 ORDER BY r.month DESC, c.name`, [org]);
    return rows.map((r) => ({ value: r.id, label: `${r.name} · ${r.month} · ${BANK_REC_STATUS_AR[r.status]}` }));
  }

  async reportRec(actor: OrgUser, id: string) {
    const rec = await this.load(this.db.manager, actor.organizationId, id);
    return this.view(actor, rec);
  }
}
