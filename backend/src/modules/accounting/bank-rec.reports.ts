import { Injectable, OnModuleInit } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { dynamicFilter, org } from '../../core/reports/report-helpers';
import { ReportDefinition, ReportRow } from '../../core/reports/report.types';
import { ReportsRegistry } from '../../core/reports/reports.registry';
import { ACC_PERMISSIONS as P } from './accounting.manifest';
import { BANK_REC_STATUS_AR, BankRecService, ORIGIN_AR } from './bank-rec.service';
import { BANK_REC_CATEGORIES, BankRecCategory, BankRecStatus } from './entities/bank-rec.entity';

const cat = (c: string | null) => (c ? BANK_REC_CATEGORIES[c as BankRecCategory]?.label ?? c : 'غير مصنف');

/** تقارير التسويات البنكية ضمن تقارير النظام المالي */
@Injectable()
export class BankRecReports implements OnModuleInit {
  constructor(private readonly registry: ReportsRegistry, private readonly recs: BankRecService, private readonly db: DataSource) {}

  private banks = async (u: { organizationId: string }) =>
    (await this.db.query(`SELECT id AS value, name AS label FROM acc_cash_accounts WHERE organization_id = $1 AND kind = 'bank' ORDER BY name`, [u.organizationId])) as { value: string; label: string }[];

  /** آخر تسوية لكل بنك (بنودها غير المطابقة هي البنود المعلقة الحالية) */
  private async latestOpen(orgId: string, bankId?: string) {
    return (await this.db.query(
      `SELECT c.name AS bank, r.month, r.status, to_char(r.period_end, 'YYYY-MM-DD') AS period_end, l.side, l.origin, to_char(l.line_date, 'YYYY-MM-DD') AS line_date,
              l.description, l.reference, l.amount, l.category, l.note, l.origin_month
         FROM acc_bank_recs r
         JOIN acc_cash_accounts c ON c.id = r.cash_account_id AND c.organization_id = $1
         JOIN acc_bank_rec_lines l ON l.rec_id = r.id AND l.organization_id = $1
        WHERE r.organization_id = $1 AND l.match_group IS NULL AND ($2::uuid IS NULL OR r.cash_account_id = $2)
          AND r.seq = (SELECT MAX(x.seq) FROM acc_bank_recs x WHERE x.organization_id = $1 AND x.cash_account_id = r.cash_account_id)
        ORDER BY c.name, l.line_date`, [orgId, bankId ?? null])) as {
      bank: string; month: string; status: BankRecStatus; period_end: string; side: string; origin: string; line_date: string; description: string;
      reference: string | null; amount: string; category: string | null; note: string | null; origin_month: string;
    }[];
  }

  onModuleInit() {
    const base = { module: 'accounting', category: 'التسويات البنكية', permission: [P.reports, P.bankRecPrepare, P.bankRecApprove] };
    const bankFilter = dynamicFilter('bankId', 'الحساب البنكي', (u) => this.banks(u));
    const age = (d: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${d}T00:00:00Z`)) / 86_400_000);
    const defs: ReportDefinition[] = [
      {
        ...base, code: 'accounting.bank-rec', title: 'كشف التسوية البنكية',
        description: 'كشف التسوية لشهر وبنك: رصيد البنك والبنود المعلقة في الجهتين ورصيد الدفاتر والفرق، مع المعد والمعتمد',
        filters: [dynamicFilter('recId', 'التسوية', (u) => this.recs.options(u.organizationId), 'اختر التسوية', true)],
        columns: [
          { key: 'label', label: 'البند' }, { key: 'date', label: 'التاريخ', type: 'date' }, { key: 'reference', label: 'المرجع' },
          { key: 'amount', label: 'المبلغ', type: 'money' },
        ],
        run: async (u, f) => {
          if (!f.recId || !/^[0-9a-f-]{36}$/i.test(f.recId)) return { rows: [] };
          const r = await this.recs.reportRec(org(u), f.recId);
          const t = r.totals;
          const open = r.lines.filter((l) => !l.matchGroup);
          const rows: ReportRow[] = [];
          const section = (title: string, items: typeof open, total: number) => {
            rows.push({ label: title, _style: 'group', _skipTotal: true });
            for (const l of items) rows.push({ label: `${cat(l.category)}: ${l.description}`, date: l.lineDate, reference: l.reference, amount: l.amount, _level: 1, _skipTotal: true });
            if (!items.length) rows.push({ label: 'لا توجد بنود', _level: 1, _style: 'muted', _skipTotal: true });
            rows.push({ label: `إجمالي ${title}`, amount: total, _style: 'strong', _skipTotal: true });
          };
          rows.push({ label: 'الرصيد الختامي في كشف البنك', amount: t.statementClosing, _style: 'strong', _skipTotal: true });
          section('بنود في الدفاتر ولم تظهر في البنك (تُضاف لرصيد البنك)', open.filter((l) => l.side === 'book'), t.openBook);
          rows.push({ label: 'رصيد البنك المعدّل', amount: t.adjustedBank, _style: 'strong', _skipTotal: true });
          rows.push({ label: 'رصيد حساب البنك في الدفاتر', amount: t.book, _style: 'strong', _skipTotal: true });
          section('بنود في البنك ولم تُسجل في الدفاتر (تُضاف لرصيد الدفاتر)', open.filter((l) => l.side === 'bank'), t.openBank);
          rows.push({ label: 'رصيد الدفاتر المعدّل', amount: t.adjustedBook, _style: 'strong', _skipTotal: true });
          rows.push({ label: 'الفرق', amount: t.difference, _style: 'strong', _skipTotal: true });
          return {
            rows,
            subtitle: `${r.bank.name}${r.bank.accountNumber ? ` (${r.bank.accountNumber})` : ''} · شهر ${r.month} · ${r.statusLabel}`,
            summary: [
              { label: 'رصيد الكشف', value: t.statementClosing, type: 'money' }, { label: 'رصيد الدفاتر', value: t.book, type: 'money' },
              { label: 'البنود المعلقة', value: t.counts.openBook + t.counts.openBank, type: 'number' }, { label: 'الفرق', value: t.difference, type: 'money' },
            ],
            notes: [
              `أعدّها: ${r.preparedByName}${r.submittedByName ? ` · رفعها للاعتماد: ${r.submittedByName}` : ''}`,
              r.approvedByName ? `اعتمدها: ${r.approvedByName} في ${new Date(r.approvedAt!).toISOString().slice(0, 10)}${r.selfApproved ? ' (اعتمدها من أعدّها أو عدّل بنودها، وفق إعداد الجمعية)' : ''}` : 'لم تُعتمد بعد',
              'التسوية البنكية لا تُنشئ قيودًا محاسبية؛ البنود المعلقة تُرحَّل كبنود إلى تسوية الشهر التالي.',
              'التوقيع: المعد ____________    المعتمد ____________',
            ],
          };
        },
      },
      {
        ...base, code: 'accounting.bank-rec-items', title: 'البنود المعلقة في التسويات البنكية بأعمارها',
        description: 'البنود غير المطابقة في آخر تسوية لكل بنك: الجهة والتصنيف وشهر النشأة والعمر بالأيام',
        filters: [bankFilter], orientation: 'landscape',
        columns: [
          { key: 'bank', label: 'البنك' }, { key: 'month', label: 'آخر تسوية' }, { key: 'side', label: 'الجهة' }, { key: 'category', label: 'التصنيف' },
          { key: 'date', label: 'التاريخ', type: 'date' }, { key: 'description', label: 'الوصف' }, { key: 'reference', label: 'المرجع' },
          { key: 'origin', label: 'المصدر' }, { key: 'age', label: 'العمر (يوم)', type: 'number' }, { key: 'amount', label: 'المبلغ', type: 'money', total: true },
        ],
        run: async (u, f) => (await this.latestOpen(u.organizationId!, f.bankId)).map((l) => ({
          bank: l.bank, month: `${l.month} (${BANK_REC_STATUS_AR[l.status]})`, side: l.side === 'bank' ? 'في البنك لا في الدفاتر' : 'في الدفاتر لا في البنك',
          category: cat(l.category), date: l.line_date, description: l.note ? `${l.description} — ${l.note}` : l.description, reference: l.reference,
          origin: ORIGIN_AR[l.origin], age: age(l.line_date, l.period_end), amount: Number(l.amount),
        })),
      },
      {
        ...base, code: 'accounting.bank-rec-cheques', title: 'الشيكات الصادرة غير المصروفة',
        description: 'الشيكات المسجلة في الدفاتر ولم تظهر في كشف البنك حتى آخر تسوية، مع أعمارها',
        filters: [bankFilter],
        columns: [
          { key: 'bank', label: 'البنك' }, { key: 'date', label: 'تاريخ الشيك', type: 'date' }, { key: 'reference', label: 'رقم الشيك' },
          { key: 'description', label: 'البيان' }, { key: 'age', label: 'العمر (يوم)', type: 'number' }, { key: 'amount', label: 'المبلغ', type: 'money', total: true },
        ],
        run: async (u, f) => (await this.latestOpen(u.organizationId!, f.bankId)).filter((l) => l.category === 'outstanding_cheque').map((l) => ({
          bank: l.bank, date: l.line_date, reference: l.reference, description: l.description, age: age(l.line_date, l.period_end), amount: Math.abs(Number(l.amount)),
        })),
      },
      {
        ...base, code: 'accounting.bank-recs', title: 'سجل التسويات البنكية',
        description: 'كل التسويات لكل بنك بالترتيب: الأرصدة والبنود المعلقة والحالة والمعتمد',
        filters: [bankFilter], orientation: 'landscape',
        columns: [
          { key: 'bank', label: 'البنك' }, { key: 'month', label: 'الشهر' }, { key: 'status', label: 'الحالة' },
          { key: 'statementClosing', label: 'رصيد الكشف', type: 'money' }, { key: 'bookClosing', label: 'رصيد الدفاتر', type: 'money' },
          { key: 'openItems', label: 'بنود معلقة', type: 'number' }, { key: 'preparedBy', label: 'المعد' }, { key: 'approvedBy', label: 'المعتمد' },
          { key: 'approvedAt', label: 'تاريخ الاعتماد', type: 'date' },
        ],
        link: '/accounting/bank-recs/{id}',
        run: async (u, f) => {
          const rows: {
            id: string; bank: string; month: string; status: BankRecStatus; statement_closing: string | null; book_closing: string | null; open_items: number;
            prepared_by_name: string; approved_by_name: string | null; approved_at: Date | null;
          }[] = await this.db.query(
            `SELECT r.id, c.name AS bank, r.month, r.status, r.statement_closing, r.book_closing, r.prepared_by_name, r.approved_by_name, r.approved_at,
                    (SELECT COUNT(*)::int FROM acc_bank_rec_lines l WHERE l.organization_id = $1 AND l.rec_id = r.id AND l.match_group IS NULL) AS open_items
               FROM acc_bank_recs r JOIN acc_cash_accounts c ON c.id = r.cash_account_id AND c.organization_id = $1
              WHERE r.organization_id = $1 AND ($2::uuid IS NULL OR r.cash_account_id = $2) ORDER BY c.name, r.seq`, [u.organizationId, f.bankId ?? null]);
          return rows.map((r) => ({
            id: r.id, bank: r.bank, month: r.month, status: BANK_REC_STATUS_AR[r.status], statementClosing: r.statement_closing === null ? null : Number(r.statement_closing),
            bookClosing: r.book_closing === null ? null : Number(r.book_closing), openItems: r.open_items, preparedBy: r.prepared_by_name,
            approvedBy: r.approved_by_name, approvedAt: r.approved_at ? new Date(r.approved_at).toISOString().slice(0, 10) : null,
          }));
        },
      },
    ];
    this.registry.register(defs);
  }
}
