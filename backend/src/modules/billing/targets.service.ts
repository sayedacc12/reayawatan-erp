import { BadRequestException, ForbiddenException, Injectable } from '@nestjs/common';
import { DataSource, In, MoreThanOrEqual } from 'typeorm';
import { OrgUser } from '../../core/auth/decorators';
import { BudgetExecution, ExecRow } from '../planning/budget/budget-execution.service';
import { Budget, BudgetLine } from '../planning/budget/budget.entity';
import { PLANNING_PERMISSIONS as PL } from '../planning/planning.manifest';
import { BILLING_PERMISSIONS as P } from './billing.manifest';
import { BillingCore, fromH, logEntry, toH } from './billing-core.service';
import { TargetsDto } from './billing.dto';
import { BlSettings, BlTarget } from './entities/billing.entity';

const can = (a: OrgUser, code: string) => a.isSuperadmin || a.permissions.includes(code);
const ORG = 'org';
const PLANNING_READ = [PL.read, PL.budgets];
const MONTHS = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
const zeros = () => Array.from({ length: 12 }, () => 0);
const pct = (actual: number, target: number) => (target > 0 ? Math.round((actual / target) * 1000) / 10 : null);
const add = (xs: number[]) => fromH(xs.reduce((t, x) => t + toH(x), 0));

interface Person { userId: string | null; name: string; sales: number[]; collection: number[]; actualSales: number[]; actualCollection: number[] }

/**
 * مستهدفات المبيعات والتحصيل الشهرية لكل موظف مبيعات وللجمعية كلها، ومقارنتها بالفعلي:
 * المبيعات = صافي الفواتير والإشعارات المدينة ناقص الإشعارات الدائنة الصادرة (قبل الضريبة) حسب موظف المبيعات وشهر الإصدار،
 * والتحصيل = سندات القبض المعتمدة على فواتير الموظف حسب تاريخ السند.
 * والربط مع الموازنة المعتمدة للسنة (نظام التخطيط): بنود الإيرادات المرتبطة بحسابات إيراد المبيعات، مخططها الشهري وفعليها من القيود.
 */
@Injectable()
export class TargetsService {
  constructor(private readonly db: DataSource, private readonly core: BillingCore, private readonly exec: BudgetExecution) {}

  private assertView(a: OrgUser) {
    if (![P.targets, P.reports, P.read].some((c) => can(a, c))) throw new ForbiddenException('لا تملك صلاحية عرض المستهدفات');
  }

  async get(a: OrgUser, year: number, month?: number) {
    this.assertView(a);
    const org = a.organizationId;
    const upTo = month ?? (year < new Date().getFullYear() ? 12 : year > new Date().getFullYear() ? 0 : new Date().getMonth() + 1);
    const [users, targets, sales, coll] = await Promise.all([
      this.db.query('SELECT id, full_name AS "fullName" FROM users WHERE organization_id = $1 AND is_active ORDER BY full_name', [org]) as Promise<{ id: string; fullName: string }[]>,
      this.db.getRepository(BlTarget).find({ where: { organizationId: org, year } }),
      this.db.query(
        `SELECT salesperson_id AS "userId", MAX(salesperson_name) AS name, EXTRACT(MONTH FROM issue_date)::int AS m,
                SUM(CASE WHEN kind = 'credit_note' THEN -taxable ELSE taxable END)::numeric AS amount
           FROM bl_documents WHERE organization_id = $1 AND status IN ('issued', 'partial', 'paid') AND EXTRACT(YEAR FROM issue_date) = $2 GROUP BY 1, 3`, [org, year]),
      this.db.query(
        `SELECT d.salesperson_id AS "userId", MAX(d.salesperson_name) AS name, EXTRACT(MONTH FROM v.voucher_date)::int AS m, SUM(v.amount)::numeric AS amount
           FROM acc_vouchers v JOIN bl_documents d ON d.id::text = v.source_ref AND d.organization_id = v.organization_id
          WHERE v.organization_id = $1 AND v.source_type = 'billing' AND v.status = 'approved' AND EXTRACT(YEAR FROM v.voucher_date) = $2 GROUP BY 1, 3`, [org, year]),
    ]) as [{ id: string; fullName: string }[], BlTarget[], { userId: string | null; name: string | null; m: number; amount: string }[], { userId: string | null; name: string | null; m: number; amount: string }[]];

    const people = new Map<string, Person>();
    const person = (userId: string | null, name?: string | null) => {
      const k = userId ?? 'none';
      if (!people.has(k)) people.set(k, { userId, name: users.find((u) => u.id === userId)?.fullName ?? name ?? 'بلا موظف مبيعات', sales: zeros(), collection: zeros(), actualSales: zeros(), actualCollection: zeros() });
      return people.get(k)!;
    };
    const orgRow: Person = { userId: null, name: 'الجمعية كلها', sales: zeros(), collection: zeros(), actualSales: zeros(), actualCollection: zeros() };
    for (const t of targets) {
      const p = t.userKey === ORG ? orgRow : person(t.userId);
      p.sales[t.month - 1] = t.salesTarget;
      p.collection[t.month - 1] = t.collectionTarget;
    }
    for (const r of sales) {
      const v = fromH(toH(r.amount));
      person(r.userId, r.name).actualSales[r.m - 1] = v;
      orgRow.actualSales[r.m - 1] = fromH(toH(orgRow.actualSales[r.m - 1]) + toH(v));
    }
    for (const r of coll) {
      const v = fromH(toH(r.amount));
      person(r.userId, r.name).actualCollection[r.m - 1] = v;
      orgRow.actualCollection[r.m - 1] = fromH(toH(orgRow.actualCollection[r.m - 1]) + toH(v));
    }
    // مستهدف الجمعية إن لم يُحدد = مجموع مستهدفات الموظفين
    const staff = [...people.values()];
    if (!targets.some((t) => t.userKey === ORG)) {
      orgRow.sales = orgRow.sales.map((_, i) => add(staff.map((p) => p.sales[i])));
      orgRow.collection = orgRow.collection.map((_, i) => add(staff.map((p) => p.collection[i])));
    }
    const summarize = (p: Person) => {
      const ts = add(p.sales.slice(0, upTo)), as = add(p.actualSales.slice(0, upTo)), tc = add(p.collection.slice(0, upTo)), ac = add(p.actualCollection.slice(0, upTo));
      return {
        ...p, yearSales: add(p.sales), yearCollection: add(p.collection),
        toDate: { salesTarget: ts, sales: as, salesPct: pct(as, ts), collectionTarget: tc, collection: ac, collectionPct: pct(ac, tc) },
      };
    };
    // أرقام الموازنة لمن يحدد المستهدفات أو يملك صلاحية عرض الموازنات في نظام التخطيط، وتُعرض بنود إيراد المبيعات فقط
    const seeBudget = can(a, P.targets) || PLANNING_READ.some((c) => can(a, c));
    const budget = seeBudget ? await this.budget(org, year, upTo) : null;
    return {
      year, upTo, months: MONTHS, users,
      org: summarize(orgRow),
      people: staff.map(summarize).sort((x, y) => y.toDate.sales - x.toDate.sales),
      budget,
      // مقارنة: مستهدف المبيعات السنوي مقابل إيرادات المبيعات في الموازنة
      gap: budget ? fromH(toH(add(orgRow.sales)) - toH(budget.sales.year)) : null,
      can: { edit: can(a, P.targets), budget: seeBudget },
    };
  }

  /** إيرادات المبيعات في الموازنة المعتمدة للسنة (عبر خدمة متابعة التنفيذ في نظام التخطيط) */
  private async budget(org: string, year: number, upTo: number) {
    const b = await this.db.getRepository(Budget).findOne({ where: { organizationId: org, fiscalYear: year, isScenario: false, version: MoreThanOrEqual(1) }, order: { version: 'DESC' } });
    if (!b) return null;
    const r = await this.exec.compute(org, b, { month: upTo });
    const rev = r.rows.filter((x) => x.section === 'revenue');
    // بنود الإيرادات المرتبطة بحسابات إيراد الفوترة (الافتراضي في الإعدادات، وحسابات الأصناف، والحسابات المستخدمة في الفواتير)
    const s = await this.db.getRepository(BlSettings).findOne({ where: { organizationId: org } });
    const accs: { id: string }[] = await this.db.query(
      `SELECT DISTINCT revenue_account_id AS id FROM bl_items WHERE organization_id = $1 AND revenue_account_id IS NOT NULL
        UNION SELECT DISTINCT (l->>'revenueAccountId')::uuid FROM bl_documents d, jsonb_array_elements(d.lines) l WHERE d.organization_id = $1 AND d.status <> 'cancelled'`, [org]);
    const salesAccounts = new Set([s?.revenueAccountId, ...accs.map((x) => x.id)].filter(Boolean) as string[]);
    const lines = rev.flatMap((x) => x.lineIds).length
      ? await this.db.getRepository(BudgetLine).find({ where: { organizationId: org, budgetId: b.id, id: In(rev.flatMap((x) => x.lineIds)) }, select: ['id', 'accountId', 'actualMap'] })
      : [];
    const isSales = (x: ExecRow) => x.lineIds.some((id) => {
      const l = lines.find((y) => y.id === id);
      return !!l && [l.accountId, ...(l.actualMap?.accountIds ?? [])].some((acc) => !!acc && salesAccounts.has(acc));
    });
    const salesRows = rev.filter(isSales);
    const pack = (rs: ExecRow[]) => ({
      year: add(rs.map((x) => x.current)), planned: Array.from({ length: 12 }, (_, i) => add(rs.map((x) => x.planned[i]))),
      actual: Array.from({ length: 12 }, (_, i) => add(rs.map((x) => x.actualByMonth[i]))), plannedToDate: add(rs.map((x) => x.plannedToDate)), actualToDate: add(rs.map((x) => x.actual)),
    });
    return {
      id: b.id, code: b.code, title: b.title, version: b.version,
      sales: { ...pack(salesRows), lines: salesRows.map((x) => ({ name: x.name, current: x.current, plannedToDate: x.plannedToDate, actual: x.actual, variancePct: x.variancePct })) },
    };
  }

  /** حفظ مستهدفات السنة كاملة (تحل محل السابقة)، مع تسجيل التغيير في سجل إعدادات الفوترة */
  async save(a: OrgUser, dto: TargetsDto) {
    if (!can(a, P.targets)) throw new ForbiddenException('لا تملك صلاحية تحديد المستهدفات');
    const org = a.organizationId;
    const ids = [...new Set(dto.rows.map((r) => r.userId).filter(Boolean))] as string[];
    if (ids.length) {
      const found: { id: string }[] = await this.db.query('SELECT id FROM users WHERE organization_id = $1 AND id = ANY($2)', [org, ids]);
      if (found.length !== ids.length) throw new BadRequestException('موظف في المستهدفات غير موجود في الجمعية');
    }
    const keys = dto.rows.map((r) => `${r.userId ?? ORG}:${r.month}`);
    if (new Set(keys).size !== keys.length) throw new BadRequestException('مستهدف مكرر للموظف والشهر نفسيهما');
    await this.db.transaction(async (em) => {
      const before: { s: string; c: string }[] = await em.query(
        `SELECT COALESCE(SUM(sales_target), 0) AS s, COALESCE(SUM(collection_target), 0) AS c FROM bl_targets WHERE organization_id = $1 AND year = $2 AND user_key <> $3`, [org, dto.year, ORG]);
      await em.getRepository(BlTarget).delete({ organizationId: org, year: dto.year });
      const rows = dto.rows.filter((r) => r.sales > 0 || r.collection > 0).map((r) => em.create(BlTarget, {
        organizationId: org, year: dto.year, month: r.month, userId: r.userId ?? null, userKey: r.userId ?? ORG, salesTarget: fromH(toH(r.sales)), collectionTarget: fromH(toH(r.collection)),
      }));
      if (rows.length) await em.getRepository(BlTarget).save(rows);
      const staff = rows.filter((r) => r.userKey !== ORG);
      const note = `سنة ${dto.year}: مستهدف المبيعات ${fromH(toH(before[0].s))} ← ${add(staff.map((r) => r.salesTarget))}، والتحصيل ${fromH(toH(before[0].c))} ← ${add(staff.map((r) => r.collectionTarget))}`;
      await em.query(`UPDATE bl_settings SET log = log || $2::jsonb WHERE organization_id = $1`, [org, JSON.stringify([logEntry('تعديل مستهدفات المبيعات والتحصيل', a.fullName, note)])]);
    });
    return this.get(a, dto.year);
  }
}
