import { addDays, fromH, toH } from './billing-core.service';
import { BlDocument, Installment, PaymentTerm } from './entities/billing.entity';

/** إضافة أشهر لتاريخ (YYYY-MM-DD) مع ضبط آخر الشهر: 31 يناير + شهر = 28 أو 29 فبراير */
export function addMonths(date: string, n: number) {
  const [y, m, d] = date.split('-').map(Number);
  const first = new Date(Date.UTC(y, m - 1 + n, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  return new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), Math.min(d, last))).toISOString().slice(0, 10);
}

export const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400_000);

export interface Terms { paymentTerm: PaymentTerm; paymentDays: number; installmentCount: number; installmentMonths: number }

/**
 * جدول الأقساط من شروط الدفع وتاريخ الإصدار. المبالغ بالهللات بلا كسور: الأقساط متساوية والفرق على آخرها.
 * النقدي يستحق يوم الإصدار، والآجل بعد الأيام، والأقساط أولها بعد الأيام ثم كل عدد من الأشهر.
 */
export function schedule(t: Terms, total: number, issueDate: string): Installment[] {
  const totalH = toH(total);
  if (t.paymentTerm === 'cash') return [{ no: 1, dueDate: issueDate, amount: fromH(totalH) }];
  const first = addDays(issueDate, t.paymentDays);
  if (t.paymentTerm === 'net') return [{ no: 1, dueDate: first, amount: fromH(totalH) }];
  const n = Math.max(1, t.installmentCount);
  const base = Math.floor(totalH / n);
  return Array.from({ length: n }, (_, i) => ({
    no: i + 1, dueDate: addMonths(first, i * Math.max(1, t.installmentMonths)), amount: fromH(i === n - 1 ? totalH - base * (n - 1) : base),
  }));
}

export interface OpenInstallment extends Installment { open: number; daysOverdue: number }

/**
 * المتبقي على كل قسط: الإشعارات المدينة تُضاف لآخر قسط، والمحصّل والإشعارات الدائنة والمعدوم يُخصم من الأقدم.
 * الفاتورة القديمة بلا جدول تُعامل كقسط واحد يستحق في تاريخ استحقاقها.
 */
export function openInstallments(
  d: Pick<BlDocument, 'installments' | 'total' | 'dueDate' | 'issueDate' | 'paidAmount' | 'creditedAmount' | 'debitedAmount' | 'writtenOffAmount'>, asOf: string,
): OpenInstallment[] {
  const plan = d.installments?.length ? d.installments : [{ no: 1, dueDate: d.dueDate ?? d.issueDate, amount: d.total }];
  const amounts = plan.map((x) => toH(x.amount));
  amounts[amounts.length - 1] += toH(d.debitedAmount);
  let settled = toH(d.paidAmount) + toH(d.creditedAmount) + toH(d.writtenOffAmount ?? 0);
  return plan.map((x, i) => {
    const take = Math.min(settled, amounts[i]);
    settled -= take;
    return { ...x, amount: fromH(amounts[i]), open: fromH(amounts[i] - take), daysOverdue: Math.max(0, daysBetween(x.dueDate, asOf)) };
  });
}

/** فئات أعمار الديون بعدد أيام التأخير */
export const AGING_BUCKETS = [
  { key: 'current', label: 'لم يستحق', min: 0, max: 0 },
  { key: 'd30', label: '1 - 30 يومًا', min: 1, max: 30 },
  { key: 'd60', label: '31 - 60 يومًا', min: 31, max: 60 },
  { key: 'd90', label: '61 - 90 يومًا', min: 61, max: 90 },
  { key: 'd90p', label: 'أكثر من 90 يومًا', min: 91, max: Infinity },
] as const;
export type AgingKey = (typeof AGING_BUCKETS)[number]['key'];
export const bucketOf = (daysOverdue: number): AgingKey => AGING_BUCKETS.find((b) => daysOverdue >= b.min && daysOverdue <= b.max)!.key;
