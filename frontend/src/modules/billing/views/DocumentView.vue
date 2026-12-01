<script setup lang="ts">
/* eslint-disable @typescript-eslint/no-explicit-any */
import { computed, onMounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { api, downloadProtectedFile } from '../../../api';
import { useSession } from '../../../stores/session';
import { useToast } from '../../../stores/toast';
import { BL, CAT_COLOR, DOC_COLOR, addressText, billingLookups, fmtDate, fmtDateTime, money, sar, today, waLink } from '../lib';
import '../../../shared/module.css';
import '../../procurement/procurement.css';
import '../billing.css';

const props = defineProps<{ id: string }>();
const router = useRouter();
const toast = useToast();
const session = useSession();
const brand = ref<any>(null);
const d = ref<any>(null);
const lk = ref<any>(null);
const busy = ref(false);
type Modal = '' | 'issue' | 'return' | 'cancel' | 'collect' | 'writeoff';
const modal = ref<Modal>('');
const note = ref('');
const issueDate = ref('');
const wo = ref<any>({ amount: 0, reason: '' });
const pay = ref<any>({ date: today(), method: 'transfer', cashAccountId: '', amount: 0, note: '' });
const base = () => `/billing/documents/${props.id}`;
async function downloadXml() {
  try {
    await downloadProtectedFile(`${base()}/xml`, `${d.value.code}.xml`);
  } catch (e) {
    toast.error((e as Error).message);
  }
}

async function load() {
  try {
    d.value = await api(base());
  } catch (e) {
    toast.error((e as Error).message);
  }
}
onMounted(async () => {
  await load();
  lk.value = await billingLookups().catch(() => null);
  brand.value = await api('/identity').catch(() => null);
});
watch(() => props.id, load);

const open = (m: Modal) => {
  note.value = '';
  issueDate.value = today();
  if (m === 'collect') pay.value = { date: today(), method: 'transfer', cashAccountId: '', amount: Math.max(0, Math.round((d.value.outstanding - d.value.pendingCollect) * 100) / 100), note: '' };
  if (m === 'writeoff') wo.value = { amount: Math.max(0, Math.round((d.value.outstanding - d.value.pendingCollect) * 100) / 100), reason: '' };
  modal.value = m;
};
const cashFor = computed(() => (lk.value?.cashAccounts ?? []).filter((c: any) => (pay.value.method === 'cash' ? c.kind === 'cash' : c.kind === 'bank')));
async function act(path: string, json: object, done: string) {
  busy.value = true;
  try {
    d.value = await api(`${base()}/${path}`, { method: 'POST', json });
    toast.success(done);
    modal.value = '';
  } catch (e) {
    toast.error((e as Error).message);
  } finally {
    busy.value = false;
  }
}
function confirm() {
  const m = modal.value;
  if (m === 'issue') return act('issue', { date: issueDate.value || null }, 'صدر المستند وأُنشئ قيده في النظام المالي');
  if (m === 'return') return act('return', { reason: note.value }, 'أُعيد المستند للتعديل');
  if (m === 'cancel') return act('cancel', { reason: note.value }, 'أُلغي المستند');
  if (m === 'writeoff') return requestWriteoff();
  if (m === 'collect') {
    return act('collect', { date: pay.value.date, method: pay.value.method, cashAccountId: pay.value.cashAccountId, amount: Number(pay.value.amount), note: pay.value.note || null },
      'أُنشئ سند القبض، ويمر بمراحل اعتماد سندات القبض في النظام المالي');
  }
}
const submit = () => act('submit', {}, 'أُرسل المستند للإصدار');
async function requestWriteoff() {
  busy.value = true;
  try {
    await api(`${base()}/writeoff`, { method: 'POST', json: { amount: Number(wo.value.amount), reason: wo.value.reason } });
    toast.success('أُرسل طلب إعدام الدين، ويعتمده موظف آخر من شاشة التحصيل');
    modal.value = '';
    await load();
  } catch (e) {
    toast.error((e as Error).message);
  } finally {
    busy.value = false;
  }
}
async function remind() {
  busy.value = true;
  try {
    const r = await api<any>(`${base()}/remind`, { method: 'POST', json: {} });
    toast.success(`أُرسل التذكير إلى ${r.to}`);
    await load();
  } catch (e) {
    toast.error((e as Error).message);
  } finally {
    busy.value = false;
  }
}
const TITLES: Record<string, string> = { issue: 'إصدار المستند', return: 'إعادة المستند للتعديل', cancel: 'إلغاء المستند قبل إصداره', collect: 'تحصيل بسند قبض', writeoff: 'طلب إعدام دين متعذر التحصيل' };
const isOpen = computed(() => d.value?.kind === 'invoice' && ['issued', 'partial'].includes(d.value?.status) && d.value?.outstanding > 0);
const nextDue = computed(() => (d.value?.schedule ?? []).find((x: any) => x.open > 0) ?? null);
const waText = computed(() => {
  if (!d.value) return '';
  const org = brand.value?.name ?? seller.value?.name ?? '';
  const i = nextDue.value;
  return [`السلام عليكم ${d.value.buyer?.name ?? ''}`.trim(), `نذكّركم بالفاتورة ${d.value.code} من ${org}.`,
    i ? `المستحق ${money(i.open)} ريال${i.daysOverdue ? ` (متأخر ${i.daysOverdue} يومًا)` : ` بتاريخ ${i.dueDate}`}.` : '', `المتبقي على الفاتورة ${money(d.value.outstanding)} ريال.`, 'شاكرين تعاونكم.'].filter(Boolean).join('\n');
});
const printPage = () => window.print();
const seller = computed(() => d.value?.seller ?? (lk.value ? { name: lk.value.settings.sellerName, vatNumber: lk.value.settings.vatNumber, address: lk.value.settings.address } : null));
/** وقت الإصدار بتوقيت الرياض بأرقام لاتينية (مثل 14:05) */
const timeOf = (t: string) => new Date(t).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Riyadh' });
const brandVars = computed(() => {
  const c = brand.value?.colors ?? {};
  return { '--rw-primary': c.primary || '#164e38', '--rw-accent': c.accent || '#c7a27a', '--rw-dark': c.dark || '#0f2e22', '--rw-soft': '#f3ede6' } as Record<string, string>;
});
const docTitleEn = computed(() => {
  if (!d.value) return '';
  const t = d.value.docType === 'standard' ? 'Tax Invoice' : d.value.docType === 'simplified' ? 'Simplified Tax Invoice' : 'Invoice';
  return d.value.kind === 'invoice' ? t : `${d.value.kind === 'credit_note' ? 'Credit Note' : 'Debit Note'} (${t})`;
});
const docTitle = computed(() => {
  if (!d.value) return '';
  const t = d.value.docType === 'standard' ? 'فاتورة ضريبية' : d.value.docType === 'simplified' ? 'فاتورة ضريبية مبسطة' : 'فاتورة';
  return d.value.kind === 'invoice' ? t : `${d.value.kindLabel} (${t})`;
});
</script>

<template>
  <div v-if="d" class="bl-doc-page">
    <div class="page-head">
      <div>
        <h1>{{ d.kindLabel }} {{ d.code }}</h1>
        <p class="muted">
          {{ d.typeLabel }} · {{ d.buyer?.name ?? 'عميل نقدي' }} ·
          <span class="pm-pill" :style="{ '--c': DOC_COLOR[d.status] }">{{ d.statusLabel }}</span>
          <span v-if="d.overdue" class="pc-flag" style="margin-inline-start: 6px">متأخرة السداد</span>
        </p>
      </div>
      <div class="pc-inline pc-noprint">
        <template v-if="d.can.edit">
          <button class="btn" @click="router.push(`/billing/invoices/${d.id}/edit`)">تعديل</button>
          <button class="btn btn-primary" :disabled="busy" @click="submit">إرسال للإصدار</button>
        </template>
        <button v-if="d.can.issue" class="btn btn-primary" @click="open('issue')">{{ d.zatcaStatus === 'clearing' ? 'إعادة إرسال للتخليص وإصدار' : 'إصدار' }}</button>
        <button v-if="d.can.return" class="btn" @click="open('return')">إعادة للتعديل</button>
        <button v-if="d.can.collect" class="btn btn-primary" @click="open('collect')">تحصيل</button>
        <button v-if="d.can.creditNote" class="btn btn-ghost" @click="router.push(`/billing/invoices/new?kind=credit_note&ref=${d.id}`)">إشعار دائن</button>
        <button v-if="d.can.debitNote" class="btn btn-ghost" @click="router.push(`/billing/invoices/new?kind=debit_note&ref=${d.id}`)">إشعار مدين</button>
        <button v-if="d.can.cancel" class="btn btn-ghost" @click="open('cancel')">إلغاء</button>
        <button class="btn" @click="printPage">طباعة</button>
      </div>
    </div>
    <div v-if="d.returnReason && ['draft', 'cancelled'].includes(d.status)" class="alert alert-error pc-noprint">{{ d.status === 'cancelled' ? 'سبب الإلغاء' : 'أُعيد للتعديل' }}: {{ d.returnReason }}</div>
    <div v-if="d.can.issueBlocked" class="alert pc-noprint" style="background: #fffbeb">لا يمكنك إصدار هذا المستند لأنك أعددته أو عدّلته أو أرسلته (فصل المهام). يصدره موظف آخر لديه صلاحية الإصدار.</div>
    <div v-if="d.categoryOverrides?.length && ['draft', 'pending'].includes(d.status)" class="alert pc-noprint" style="background: #fffbeb">
      <b>تنبيه للمصدِر: فئة ضريبية مختلفة عن فئة الصنف.</b> {{ d.categoryOverrides.join('؛ ') }}
    </div>
    <div v-if="d.status === 'pending' && d.zatcaStatus === 'clearing'" class="alert pc-noprint" style="background: #fffbeb">أُرسل المستند لمنصة «فاتورة» للتخليص ولم يصل ردها. أعد الإصدار لإرسال الملف الموقّع نفسه، ولا يصدر قبل قبول المنصة.</div>
    <div v-if="d.status === 'pending' && d.zatcaStatus === 'rejected'" class="alert alert-error pc-noprint">رفضت منصة «فاتورة» المستند: {{ d.zatcaResponse?.errors?.join('، ') }}. أعده للتعديل وصحّح البيانات ثم أصدره من جديد.</div>
    <div v-if="d.buyerProblems?.length" class="alert alert-error pc-noprint">بيانات المشتري ناقصة للفاتورة الضريبية: {{ d.buyerProblems.join('، ') }}</div>

    <div class="rw-doc-layout">
      <section class="card bl-invoice" :style="brandVars">
        <header class="rw-inv-top">
          <div class="rw-inv-brand">
            <img v-if="brand?.logoUrl" :src="brand.logoUrl" :alt="seller?.name" class="rw-inv-logo" />
            <div>
              <p class="rw-inv-legal">{{ seller?.name }}</p>
              <p v-if="seller?.nameEn || brand?.englishName" class="rw-inv-en" dir="ltr">{{ seller?.nameEn || brand?.englishName }}</p>
              <p class="rw-inv-ids">
                <template v-if="seller?.idNumber">{{ lk?.idTypes?.[seller.idType] ?? 'السجل التجاري' }} {{ seller.idNumber }}</template>
                <template v-if="seller?.vatNumber"> · الرقم الضريبي <b dir="ltr">{{ seller.vatNumber }}</b></template>
              </p>
            </div>
          </div>
          <div class="rw-inv-title">
            <h2>{{ docTitle }}</h2>
            <p class="rw-inv-title-en" dir="ltr">{{ docTitleEn }}</p>
            <p class="rw-inv-no" dir="ltr">{{ d.code }}</p>
            <span v-if="!d.icv" class="bl-stamp">مسودة غير صادرة</span>
          </div>
        </header>
        <div class="rw-inv-rule" />

        <div class="rw-inv-meta">
          <div><span>تاريخ الإصدار <i dir="ltr">Issue date</i></span><b>{{ fmtDate(d.issueDate) }}<small v-if="d.issuedAt" class="rw-inv-time" dir="ltr">{{ timeOf(d.issuedAt) }}</small></b></div>
          <div v-if="d.supplyDate"><span>تاريخ التوريد <i dir="ltr">Supply date</i></span><b>{{ fmtDate(d.supplyDate) }}</b></div>
          <div v-if="d.kind === 'invoice' && d.paymentTermLabel"><span>شرط الدفع <i dir="ltr">Payment terms</i></span><b>{{ d.paymentTermLabel }}<small v-if="d.paymentTerm === 'net'" class="rw-inv-time">{{ d.paymentDays }} يومًا</small></b></div>
          <div v-if="d.dueDate && d.kind === 'invoice'"><span>تاريخ الاستحقاق <i dir="ltr">Due date</i></span><b>{{ fmtDate(d.dueDate) }}</b></div>
          <div v-if="d.salespersonName"><span>موظف المبيعات <i dir="ltr">Sales rep</i></span><b>{{ d.salespersonName }}</b></div>
          <div v-if="d.ref"><span>الفاتورة الأصلية <i dir="ltr">Original invoice</i></span><b><RouterLink class="pm-link" :to="`/billing/invoices/${d.ref.id}`">{{ d.ref.code }}</RouterLink> · {{ fmtDate(d.ref.issueDate) }}</b></div>
          <div v-if="d.qrImage" class="rw-inv-qr"><img :src="d.qrImage" alt="رمز الاستجابة السريعة للفاتورة" /></div>
        </div>
        <p v-if="d.ref" class="rw-inv-reason">سبب {{ d.kindLabel }}: {{ d.reason }}</p>

        <div class="rw-inv-parties">
          <div>
            <h3>البائع <i dir="ltr">Seller</i></h3>
            <p><b>{{ seller?.name }}</b></p>
            <p v-if="seller?.vatNumber">الرقم الضريبي: <span dir="ltr">{{ seller.vatNumber }}</span></p>
            <p>{{ addressText(seller?.address) }}</p>
            <p v-if="brand?.contact?.phone || brand?.contact?.email" dir="ltr" class="rw-inv-contact">{{ [brand.contact.phone, brand.contact.email].filter(Boolean).join(' · ') }}</p>
          </div>
          <div>
            <h3>المشتري <i dir="ltr">Buyer</i></h3>
            <p><b>{{ d.buyer?.name ?? 'عميل نقدي' }}</b> <RouterLink v-if="d.customer" class="pm-link pc-noprint" :to="`/billing/customers/${d.customer.id}`">{{ d.customer.code }}</RouterLink></p>
            <p v-if="d.buyer?.vatNumber">الرقم الضريبي: <span dir="ltr">{{ d.buyer.vatNumber }}</span></p>
            <p v-if="d.buyer?.idNumber">{{ lk?.idTypes?.[d.buyer.idType] ?? 'المعرّف' }}: {{ d.buyer.idNumber }}</p>
            <p v-if="d.buyer?.address">{{ addressText(d.buyer.address) }}</p>
          </div>
        </div>

        <div class="table-wrap">
          <table class="rw-inv-lines">
            <thead>
              <tr>
                <th>#</th><th>البيان <i>Description</i></th><th>الكمية <i>Qty</i></th><th>سعر الوحدة <i>Unit price</i></th><th>الخصم <i>Discount</i></th>
                <th>الصافي <i>Net</i></th><th v-if="d.docType !== 'nontax'">الضريبة <i>VAT</i></th><th>الإجمالي <i>Total</i></th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="(l, i) in d.lines" :key="l.id">
                <td class="pc-num">{{ i + 1 }}</td>
                <td>{{ l.description }}<small v-if="d.docType !== 'nontax'" class="rw-inv-cat"><span :style="{ color: CAT_COLOR[l.category] }">{{ l.categoryLabel }} {{ l.rate }}%</span><template v-if="l.reasonText"> · {{ l.reasonText }}</template></small></td>
                <td class="pc-num">{{ l.qty }} {{ l.unit ?? '' }}</td>
                <td class="pc-num">{{ money(l.unitPrice) }}</td>
                <td class="pc-num">{{ l.discount ? money(l.discount) : '—' }}</td>
                <td class="pc-num">{{ money(l.net) }}</td>
                <td v-if="d.docType !== 'nontax'" class="pc-num">{{ money(l.vat) }}</td>
                <td class="pc-num"><b>{{ money(l.total) }}</b></td>
              </tr>
            </tbody>
          </table>
        </div>

        <div class="rw-inv-bottom">
          <div class="rw-inv-side">
            <template v-if="d.kind === 'invoice' && d.schedule?.length > 1">
              <h3>جدول الأقساط <i dir="ltr">Installments</i></h3>
              <table class="bl-lines">
                <thead><tr><th>القسط</th><th>الاستحقاق</th><th>المبلغ</th><th v-if="d.icv">المتبقي</th></tr></thead>
                <tbody>
                  <tr v-for="x in d.schedule" :key="x.no" :class="{ 'is-late': x.open > 0 && x.daysOverdue > 0 }">
                    <td class="pc-num">{{ x.no }}</td><td>{{ fmtDate(x.dueDate) }}</td><td class="pc-num">{{ money(x.amount) }}</td>
                    <td v-if="d.icv" class="pc-num">{{ x.open > 0 ? money(x.open) : '✓' }}</td>
                  </tr>
                </tbody>
              </table>
            </template>
            <div v-if="d.bank && d.kind !== 'credit_note'" class="rw-inv-bank">
              <h3>بيانات السداد <i dir="ltr">Payment details</i></h3>
              <p>{{ d.bank.bankName ?? '' }}<template v-if="d.bank.bankName"> · </template>{{ d.bank.accountName }}</p>
              <p v-if="d.bank.iban">الآيبان <b dir="ltr">{{ d.bank.iban }}</b></p>
            </div>
            <p v-if="d.notes" class="rw-inv-notes">{{ d.notes }}</p>
            <p v-if="d.terms && d.kind === 'invoice'" class="rw-inv-terms">{{ d.terms }}</p>
          </div>
          <div class="rw-inv-totals">
            <div><span>الإجمالي قبل الخصم</span><span class="pc-num">{{ sar(d.gross) }}</span></div>
            <div v-if="d.discount"><span>الخصم</span><span class="pc-num">− {{ sar(d.discount) }}</span></div>
            <div><span>{{ d.docType === 'nontax' ? 'الصافي' : 'الإجمالي الخاضع للضريبة' }}</span><span class="pc-num">{{ sar(d.taxable) }}</span></div>
            <template v-if="d.docType !== 'nontax'">
              <div v-for="b in d.breakdown" :key="`${b.category}${b.rate}${b.reasonCode}`" class="rw-inv-sub"><span>{{ lk?.vatCategories?.[b.category] }} {{ b.rate }}%<template v-if="b.reasonText"> ({{ b.reasonText }})</template>: {{ money(b.taxable) }}</span><span class="pc-num">{{ money(b.vat) }}</span></div>
              <div><span>ضريبة القيمة المضافة <i dir="ltr">VAT</i></span><span class="pc-num">{{ sar(d.vat) }}</span></div>
            </template>
            <div class="grand"><span>{{ d.docType === 'nontax' ? 'الإجمالي' : 'الإجمالي شامل الضريبة' }} <i dir="ltr">Total</i></span><span class="pc-num">{{ sar(d.total) }}</span></div>
            <template v-if="d.kind === 'invoice' && d.icv && d.outstanding !== d.total">
              <div v-if="d.paidAmount"><span>المدفوع <i>Paid</i></span><span class="pc-num">{{ sar(d.paidAmount) }}</span></div>
              <div class="due"><span>المتبقي <i>Balance due</i></span><span class="pc-num">{{ sar(d.outstanding) }}</span></div>
            </template>
          </div>
        </div>

        <div class="rw-inv-tech">
          <p v-if="d.uuid">المعرّف الفريد <span dir="ltr">{{ d.uuid }}</span> · العداد {{ d.icv }}</p>
          <p v-if="d.hasXml">بصمة المستند <span dir="ltr">{{ d.invoiceHash }}</span></p>
          <p v-if="d.hasXml && d.signedEnv !== 'production'"><span class="bl-stamp">نسخة تجريبية: موقّعة بشهادة {{ d.signedEnvLabel }}</span></p>
        </div>
        <footer class="rw-inv-foot">
          <span>{{ addressText(seller?.address) }}</span>
          <span v-if="brand?.contact?.email" dir="ltr">{{ brand.contact.email }}</span>
          <span v-if="brand?.contact?.phone" dir="ltr">{{ brand.contact.phone }}</span>
        </footer>
      </section>

      <div class="rw-doc-side pc-noprint">
        <section class="card pm-panel">
          <h2>القيد والتحصيل</h2>
          <dl class="pc-dl" style="grid-template-columns: 1fr">
            <div><dt>قيد المستند</dt><dd><RouterLink v-if="d.entry" class="pm-link" :to="`/accounting/entries/${d.entry.id}`">قيد {{ d.entry.entryNo }} · {{ d.entry.voucherNo }}</RouterLink><span v-else>يُنشأ عند الإصدار</span></dd></div>
            <template v-if="d.kind === 'invoice' && d.icv">
              <div><dt>المحصّل</dt><dd>{{ sar(d.paidAmount) }}</dd></div>
              <div v-if="d.creditedAmount"><dt>الإشعارات الدائنة</dt><dd>− {{ sar(d.creditedAmount) }}</dd></div>
              <div v-if="d.debitedAmount"><dt>الإشعارات المدينة</dt><dd>+ {{ sar(d.debitedAmount) }}</dd></div>
              <div><dt>المتبقي</dt><dd><b>{{ sar(d.outstanding) }}</b><small v-if="d.pendingCollect" class="pm-muted" style="display: block">منها {{ sar(d.pendingCollect) }} في سندات قيد الاعتماد</small></dd></div>
            </template>
            <div v-if="d.writtenOffAmount"><dt>ديون معدومة</dt><dd>− {{ sar(d.writtenOffAmount) }}</dd></div>
            <div v-if="isOpen && nextDue"><dt>أقرب مستحق</dt><dd>{{ sar(nextDue.open) }} · {{ fmtDate(nextDue.dueDate) }}<span v-if="nextDue.daysOverdue" class="pc-flag" style="margin-inline-start: 6px">متأخر {{ nextDue.daysOverdue }} يومًا</span></dd></div>
            <div v-if="d.analytic"><dt>مركز التكلفة</dt><dd>{{ d.analytic.code }} · {{ d.analytic.name }}</dd></div>
          </dl>
          <div v-if="isOpen" class="pc-inline" style="margin-top: 10px; flex-wrap: wrap">
            <button v-if="session.can(BL.collections)" class="btn" :disabled="busy || !d.buyer?.email" :title="d.buyer?.email ? '' : 'لا يوجد بريد للعميل'" @click="remind">تذكير بالبريد</button>
            <a v-if="d.buyer?.phone" class="btn" :href="waLink(d.buyer.phone, waText)" target="_blank" rel="noopener">تذكير بواتساب</a>
            <button v-if="session.can(BL.writeoff)" class="btn btn-ghost" @click="open('writeoff')">إعدام الدين</button>
          </div>
          <ul v-if="d.receipts.length" class="pc-log" style="margin-top: 8px">
            <li v-for="r in d.receipts" :key="r.id"><span><RouterLink class="pm-link" :to="`/accounting/vouchers/${r.id}`">سند قبض {{ r.serial }}</RouterLink> · {{ fmtDate(r.voucherDate) }} · {{ sar(r.amount) }} <small class="pm-muted">{{ r.statusLabel }}</small></span></li>
          </ul>
          <ul v-if="d.adjustments?.length" class="pc-log" style="margin-top: 8px">
            <li v-for="n in d.adjustments" :key="n.id"><span><RouterLink class="pm-link" :to="`/billing/invoices/${n.id}`">{{ n.kindLabel }} {{ n.code }}</RouterLink> · {{ sar(n.total) }} <small class="pm-muted">{{ n.statusLabel }}</small></span></li>
          </ul>
        </section>
        <section v-if="d.hasXml" class="card pm-panel">
          <h2>الفاتورة الإلكترونية</h2>
          <dl class="pc-dl" style="grid-template-columns: 1fr">
            <div><dt>التوقيع</dt><dd>موقّعة بشهادة الشركة ({{ d.signedEnvLabel }})</dd></div>
            <div><dt>بصمة المستند السابق</dt><dd class="pc-code" dir="ltr" style="font-size: .72rem; word-break: break-all">{{ d.pih }}</dd></div>
            <div><dt>الإرسال للمنصة</dt><dd>
              <b :style="{ color: d.zatcaStatus === 'rejected' ? '#b91c1c' : ['cleared', 'reported'].includes(d.zatcaStatus) ? '#047857' : 'inherit' }">{{ d.zatcaStatusLabel ?? '—' }}</b>
              <small v-if="d.zatcaSentAt" class="pm-muted" style="display: block">آخر محاولة {{ fmtDateTime(d.zatcaSentAt) }}<template v-if="d.zatcaAttempts > 1"> · {{ d.zatcaAttempts }} محاولات</template></small>
              <small v-if="d.zatcaStatus === 'cleared'" class="pm-muted" style="display: block">الملف المنزَّل هو النسخة المختومة من المنصة</small>
            </dd></div>
            <div v-if="d.zatcaResponse?.errors?.length || d.zatcaResponse?.warnings?.length"><dt>رد المنصة</dt><dd>
              <div v-for="(m, i) in d.zatcaResponse.errors" :key="`e${i}`" style="color: #b91c1c; font-size: .78rem" dir="auto">{{ m }}</div>
              <div v-for="(m, i) in d.zatcaResponse.warnings" :key="`w${i}`" class="pm-muted" style="font-size: .78rem" dir="auto">{{ m }}</div>
            </dd></div>
          </dl>
          <button class="btn" style="margin-top: 8px" @click="downloadXml">تنزيل ملف الفاتورة (XML)</button>
        </section>
        <section class="card pm-panel">
          <h2>الإعداد والإصدار</h2>
          <dl class="pc-dl" style="grid-template-columns: 1fr">
            <div><dt>أعدّه</dt><dd>{{ d.createdByName }}</dd></div>
            <div v-if="d.issuedByName"><dt>أصدره</dt><dd>{{ d.issuedByName }} · {{ fmtDateTime(d.issuedAt) }}</dd></div>
          </dl>
        </section>
        <section class="card pm-panel">
          <h2>السجل</h2>
          <ul class="pc-log">
            <li v-for="(x, i) in [...d.log].reverse()" :key="i"><span><b>{{ x.action }}</b> · {{ x.byName }} <small class="pm-muted">{{ fmtDateTime(x.at) }}</small><div v-if="x.note" class="pm-muted" style="font-size: .8rem">{{ x.note }}</div></span></li>
          </ul>
        </section>
      </div>
    </div>

    <div v-if="modal" class="modal-backdrop" @click.self="modal = ''">
      <form class="card modal" @submit.prevent="confirm">
        <h2>{{ TITLES[modal] }}</h2>
        <template v-if="modal === 'issue'">
          <p class="pm-muted" style="font-size: .85rem">راجع المستند كاملًا قبل الإصدار. بعد الإصدار يثبت رقمه وعداده ورمز QR، ويُنشأ قيده المرحّل في النظام المالي: {{ d.kind === 'credit_note' ? 'دائن الذمم، ومدين الإيراد والضريبة' : 'مدين الذمم بالإجمالي، ودائن الإيراد وضريبة المخرجات' }}. ولا يُعدّل ولا يُلغى بعد ذلك.</p>
          <div class="bl-totals" style="margin: 0 0 10px; max-width: none"><div><span>{{ d.buyer?.name ?? 'عميل نقدي' }}</span><b class="pc-num">{{ sar(d.total) }}</b></div></div>
          <label class="field"><span>تاريخ الإصدار</span><input v-model="issueDate" type="date" class="input" :max="today()" required /><small class="pm-muted">بعد الربط مع منصة «فاتورة» يكون تاريخ الإصدار هو اليوم دائمًا.</small></label>
        </template>
        <template v-if="modal === 'collect'">
          <p class="pm-muted" style="font-size: .85rem">ينشأ سند قبض في النظام المالي بالمبلغ على حساب العميل، ويمر بمراحل اعتماد سندات القبض، ويُحدّث المحصّل عند اعتماده.</p>
          <label class="field"><span>التاريخ</span><input v-model="pay.date" type="date" class="input" :max="today()" required /></label>
          <label class="field"><span>الطريقة</span><select v-model="pay.method" class="input" @change="pay.cashAccountId = ''"><option value="transfer">تحويل بنكي</option><option value="card">شبكة (مدى)</option><option value="cash">نقدًا</option></select></label>
          <label class="field"><span>{{ pay.method === 'cash' ? 'الصندوق' : 'الحساب البنكي' }}</span><select v-model="pay.cashAccountId" class="input" required><option value="">اختر…</option><option v-for="c in cashFor" :key="c.id" :value="c.id">{{ c.name }}</option></select></label>
          <label class="field"><span>المبلغ</span><input v-model.number="pay.amount" type="number" min="0.01" step="any" class="input" required /></label>
          <label class="field"><span>ملاحظة</span><input v-model="pay.note" class="input" maxlength="500" /></label>
        </template>
        <template v-if="modal === 'writeoff'">
          <p class="pm-muted" style="font-size: .85rem">للدين الذي تعذر تحصيله. يعتمد الطلب موظف آخر لديه صلاحية إعدام الديون، وعند اعتماده يُنشأ قيد: مدين مصروف الديون المعدومة، ودائن ذمة العميل، ويُخفض المتبقي على الفاتورة.</p>
          <label class="field"><span>المبلغ (المتبقي {{ sar(d.outstanding) }})</span><input v-model.number="wo.amount" type="number" min="0.01" step="0.01" class="input" required /></label>
          <label class="field"><span>السبب ومحاولات التحصيل</span><textarea v-model="wo.reason" class="input" rows="3" required minlength="5" maxlength="1000" /></label>
        </template>
        <label v-if="modal === 'return' || modal === 'cancel'" class="field"><span>السبب</span><textarea v-model="note" class="input" rows="3" required minlength="3" maxlength="500" /></label>
        <div class="modal-actions"><button class="btn btn-primary" :disabled="busy">تأكيد</button><button type="button" class="btn" @click="modal = ''">رجوع</button></div>
      </form>
    </div>
  </div>
</template>
