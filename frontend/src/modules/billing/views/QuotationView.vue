<script setup lang="ts">
/* eslint-disable @typescript-eslint/no-explicit-any */
import { computed, onMounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { api } from '../../../api';
import { useToast } from '../../../stores/toast';
import { CAT_COLOR, QUOTE_COLOR, addressText, fmtDate, fmtDateTime, money, sar, waLink } from '../lib';
import '../../../shared/module.css';
import '../../procurement/procurement.css';
import '../billing.css';

const props = defineProps<{ id: string }>();
const router = useRouter();
const toast = useToast();
const q = ref<any>(null);
const brand = ref<any>(null);
const busy = ref(false);
async function load() {
  try {
    q.value = await api(`/billing/quotations/${props.id}`);
  } catch (e) {
    toast.error((e as Error).message);
  }
}
onMounted(async () => {
  await load();
  brand.value = await api('/identity').catch(() => null);
});
watch(() => props.id, load);
const DONE: Record<string, string> = { sent: 'سُجل إرسال العرض للعميل', accepted: 'سُجل قبول العميل للعرض', rejected: 'سُجل رفض العميل للعرض', cancelled: 'أُلغي العرض' };
async function setStatus(status: string) {
  if (status === 'cancelled' && !window.confirm('إلغاء عرض السعر؟')) return;
  busy.value = true;
  try {
    q.value = await api(`/billing/quotations/${props.id}/status`, { method: 'POST', json: { status } });
    toast.success(DONE[status]);
  } catch (e) {
    toast.error((e as Error).message);
  } finally {
    busy.value = false;
  }
}
async function convert() {
  busy.value = true;
  try {
    const r = await api<any>(`/billing/quotations/${props.id}/convert`, { method: 'POST', json: {} });
    toast.success('أُنشئت مسودة فاتورة من العرض. راجعها ثم أرسلها للإصدار');
    router.push(`/billing/invoices/${r.invoiceId}`);
  } catch (e) {
    toast.error((e as Error).message);
  } finally {
    busy.value = false;
  }
}
const printPage = () => window.print();
const phone = computed(() => q.value?.customer?.buyer?.phone ?? null);
const waText = computed(() => q.value && [`السلام عليكم ${q.value.customer?.name ?? q.value.buyerName ?? ''}`.trim(),
  `يسعدنا تقديم عرض السعر ${q.value.code} من ${brand.value?.name ?? q.value.seller?.name ?? ''} بإجمالي ${money(q.value.total)} ريال شامل الضريبة، صالح حتى ${q.value.validUntil}.`,
  'نرفق لكم العرض، ويسعدنا الرد على استفساراتكم.'].join('\n'));
</script>

<template>
  <div v-if="q" class="bl-doc-page">
    <div class="page-head">
      <div>
        <h1>عرض سعر {{ q.code }}</h1>
        <p class="muted">{{ q.customer?.name ?? q.buyerName }} · <span class="pm-pill" :style="{ '--c': QUOTE_COLOR[q.status] }">{{ q.statusLabel }}</span>
          <RouterLink v-if="q.invoice" class="pm-link" :to="`/billing/invoices/${q.invoice.id}`" style="margin-inline-start: 6px">الفاتورة الناتجة</RouterLink></p>
      </div>
      <div class="pc-inline pc-noprint">
        <button v-if="q.can.edit" class="btn" @click="router.push(`/billing/quotations/${q.id}/edit`)">تعديل</button>
        <button v-if="q.can.send" class="btn btn-primary" :disabled="busy" @click="setStatus('sent')">تسجيل الإرسال للعميل</button>
        <template v-if="q.can.decide">
          <button class="btn btn-primary" :disabled="busy" @click="setStatus('accepted')">قبِل العميل</button>
          <button class="btn" :disabled="busy" @click="setStatus('rejected')">رفض العميل</button>
        </template>
        <button v-if="q.can.convert" class="btn bl-glow" :disabled="busy" @click="convert">تحويل لفاتورة</button>
        <a v-if="phone" class="btn" :href="waLink(phone, waText)" target="_blank" rel="noopener">إرسال بواتساب</a>
        <button v-if="q.can.cancel" class="btn btn-ghost" :disabled="busy" @click="setStatus('cancelled')">إلغاء</button>
        <button class="btn" @click="printPage">طباعة</button>
      </div>
    </div>
    <div v-if="q.status === 'expired'" class="alert alert-error pc-noprint">انتهت صلاحية العرض في {{ fmtDate(q.validUntil) }}. أنشئ عرضًا جديدًا.</div>
    <div class="pc-grid" style="grid-template-columns: minmax(0, 2fr) minmax(0, 1fr)">
      <section class="card bl-invoice">
        <div class="bl-band">
          <div class="bl-brand">
            <img v-if="brand?.logoUrl" :src="brand.logoUrl" alt="شعار الجمعية" class="bl-logo" />
            <div><b>{{ q.seller?.name }}</b><small v-if="q.seller?.nameEn || brand?.englishName" dir="ltr">{{ q.seller?.nameEn || brand?.englishName }}</small></div>
          </div>
          <div class="bl-doc-title"><h2>عرض سعر</h2><small dir="ltr">Quotation</small><p class="pc-code">{{ q.code }}</p></div>
        </div>
        <div class="bl-meta">
          <div><span>التاريخ <i dir="ltr">Date</i></span><b>{{ fmtDate(q.quoteDate) }}</b></div>
          <div><span>صالح حتى <i dir="ltr">Valid until</i></span><b>{{ fmtDate(q.validUntil) }}</b></div>
          <div><span>شرط الدفع <i dir="ltr">Payment terms</i></span><b>{{ q.paymentTermLabel }}</b><small v-if="q.paymentTerm === 'installments'">{{ q.installmentCount }} أقساط كل {{ q.installmentMonths }} شهر</small><small v-else-if="q.paymentTerm === 'net'">{{ q.paymentDays }} يومًا</small></div>
          <div v-if="q.salespersonName"><span>موظف المبيعات <i dir="ltr">Sales rep</i></span><b>{{ q.salespersonName }}</b></div>
        </div>
        <div class="bl-parties">
          <div>
            <h3>من <i dir="ltr">From</i></h3>
            <p><b>{{ q.seller?.name }}</b></p>
            <p v-if="q.seller?.vatNumber">الرقم الضريبي: <span class="pc-code">{{ q.seller.vatNumber }}</span></p>
            <p>{{ addressText(q.seller?.address) }}</p>
          </div>
          <div>
            <h3>إلى <i dir="ltr">To</i></h3>
            <p><b>{{ q.customer?.name ?? q.buyerName }}</b></p>
            <p v-if="q.customer?.buyer?.vatNumber">الرقم الضريبي: <span class="pc-code">{{ q.customer.buyer.vatNumber }}</span></p>
            <p v-if="q.customer?.buyer?.address">{{ addressText(q.customer.buyer.address) }}</p>
          </div>
        </div>
        <div class="table-wrap">
          <table class="bl-lines bl-print-lines">
            <thead><tr><th>#</th><th>البيان <i>Description</i></th><th>الكمية <i>Qty</i></th><th>السعر <i>Price</i></th><th>الخصم <i>Disc.</i></th><th>الصافي <i>Net</i></th><th>الضريبة <i>VAT</i></th><th>الإجمالي <i>Total</i></th></tr></thead>
            <tbody>
              <tr v-for="(l, i) in q.lines" :key="i">
                <td class="pc-num">{{ i + 1 }}</td>
                <td>{{ l.description }}<small class="pm-muted" style="display: block"><span :style="{ color: CAT_COLOR[l.category] }">{{ l.categoryLabel }} {{ l.rate }}%</span></small></td>
                <td class="pc-num">{{ l.qty }} {{ l.unit ?? '' }}</td>
                <td class="pc-num">{{ money(l.unitPrice) }}</td>
                <td class="pc-num">{{ l.discount ? money(l.discount) : '—' }}</td>
                <td class="pc-num">{{ money(l.net) }}</td>
                <td class="pc-num">{{ money(l.vat) }}</td>
                <td class="pc-num">{{ money(l.total) }}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <div class="bl-foot">
          <div class="bl-foot-side"><p v-if="q.notes" style="white-space: pre-line; margin: 0; font-size: .86rem">{{ q.notes }}</p></div>
          <div class="bl-totals">
            <div><span>الإجمالي قبل الخصم <i>Subtotal</i></span><span class="pc-num">{{ sar(q.gross) }}</span></div>
            <div v-if="q.discount"><span>الخصم <i>Discount</i></span><span class="pc-num">− {{ sar(q.discount) }}</span></div>
            <div><span>الخاضع للضريبة <i>Taxable</i></span><span class="pc-num">{{ sar(q.taxable) }}</span></div>
            <div v-if="q.docType !== 'nontax'"><span>ضريبة القيمة المضافة <i>VAT</i></span><span class="pc-num">{{ sar(q.vat) }}</span></div>
            <div class="grand"><span>الإجمالي <i>Total</i></span><span class="pc-num">{{ sar(q.total) }}</span></div>
          </div>
        </div>
        <p v-if="q.terms" class="pm-muted" style="white-space: pre-line; font-size: .8rem; margin-top: 12px">{{ q.terms }}</p>
        <footer class="bl-print-foot"><span>هذا عرض سعر وليس فاتورة ضريبية.</span><span>أُعدّ عبر منصة سنابل</span></footer>
      </section>
      <div style="display: grid; gap: 16px; align-content: start" class="pc-noprint">
        <section class="card pm-panel">
          <h2>الإعداد</h2>
          <dl class="pc-dl" style="grid-template-columns: 1fr">
            <div><dt>أعدّه</dt><dd>{{ q.createdByName }}</dd></div>
            <div><dt>نوع الفاتورة عند التحويل</dt><dd>{{ q.typeLabel }}</dd></div>
          </dl>
        </section>
        <section class="card pm-panel">
          <h2>السجل</h2>
          <ul class="pc-log">
            <li v-for="(x, i) in [...q.log].reverse()" :key="i"><span><b>{{ x.action }}</b> · {{ x.byName }} <small class="pm-muted">{{ fmtDateTime(x.at) }}</small><div v-if="x.note" class="pm-muted" style="font-size: .8rem">{{ x.note }}</div></span></li>
          </ul>
        </section>
      </div>
    </div>
  </div>
</template>
