<script setup lang="ts">
/* eslint-disable @typescript-eslint/no-explicit-any */
import { computed, onMounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { api } from '../../../api';
import { useSession } from '../../../stores/session';
import { useToast } from '../../../stores/toast';
import { BL, QUOTE_COLOR, billingLookups, fmtDate, sar } from '../lib';
import '../../../shared/module.css';
import '../../procurement/procurement.css';
import '../billing.css';

const router = useRouter();
const toast = useToast();
const session = useSession();
const rows = ref<any[]>([]);
const lk = ref<any>(null);
const loading = ref(true);
const f = ref({ q: '', status: '' });
async function load() {
  loading.value = true;
  try {
    const q = new URLSearchParams(Object.entries(f.value).filter(([, v]) => v) as [string, string][]);
    rows.value = await api(`/billing/quotations?${q}`);
  } catch (e) {
    toast.error((e as Error).message);
  } finally {
    loading.value = false;
  }
}
onMounted(async () => {
  lk.value = await billingLookups().catch(() => null);
  await load();
});
let t: ReturnType<typeof setTimeout>;
watch(() => f.value.q, () => { clearTimeout(t); t = setTimeout(load, 300); });
watch(() => f.value.status, load);
const stats = computed(() => {
  const by = (s: string[]) => rows.value.filter((r) => s.includes(r.status));
  const sum = (xs: any[]) => xs.reduce((t, r) => t + Math.round(r.total * 100), 0) / 100;
  const decided = by(['accepted', 'converted', 'rejected']).length;
  return { open: sum(by(['draft', 'sent'])), won: sum(by(['accepted', 'converted'])), rate: decided ? Math.round((by(['accepted', 'converted']).length / decided) * 100) : null };
});
</script>

<template>
  <div>
    <div class="page-head">
      <div>
        <h1>عروض الأسعار</h1>
        <p class="muted">يُعدّ العرض للعميل أو لعميل محتمل، ثم يُرسل ويُسجل قبوله أو رفضه، والمقبول يتحول لمسودة فاتورة بضغطة. العرض لا يُنشئ قيدًا ولا رقمًا ضريبيًا.</p>
      </div>
      <div v-if="session.can(BL.invoices)"><button class="btn btn-primary" @click="router.push('/billing/quotations/new')">عرض سعر جديد</button></div>
    </div>
    <div class="pm-kpis" style="margin-bottom: 14px">
      <div class="pm-kpi" style="--a: #0369a1; --i: 0"><span>عروض مفتوحة</span><strong>{{ sar(stats.open) }}</strong><small>مسودة أو مرسلة</small></div>
      <div class="pm-kpi" style="--a: #059669; --i: 1"><span>عروض مقبولة</span><strong>{{ sar(stats.won) }}</strong><small>منها المحوّلة لفواتير</small></div>
      <div class="pm-kpi" style="--a: #7c3aed; --i: 2"><span>نسبة القبول</span><strong>{{ stats.rate === null ? '—' : `${stats.rate}%` }}</strong><small>من العروض التي بُت فيها</small></div>
    </div>
    <div class="pc-toolbar">
      <input v-model="f.q" class="input grow" placeholder="بحث برقم العرض أو اسم العميل" />
      <select v-model="f.status" class="input"><option value="">كل الحالات</option><option v-for="(l, k) in lk?.quoteStatus ?? {}" :key="k" :value="k">{{ l }}</option></select>
    </div>
    <div class="card table-wrap">
      <table class="table">
        <thead><tr><th>الرقم</th><th>العميل</th><th>التاريخ</th><th>صالح حتى</th><th>الإجمالي</th><th>موظف المبيعات</th><th>الحالة</th></tr></thead>
        <tbody>
          <tr v-for="r in rows" :key="r.id" class="pc-row" :class="{ off: ['cancelled', 'expired', 'rejected'].includes(r.status) }" @click="router.push(`/billing/quotations/${r.id}`)">
            <td class="pc-code">{{ r.code }}</td>
            <td>{{ r.customerName ?? '—' }}</td>
            <td>{{ fmtDate(r.quoteDate) }}</td>
            <td>{{ fmtDate(r.validUntil) }}</td>
            <td class="pc-num"><b>{{ sar(r.total) }}</b></td>
            <td style="font-size: .85rem">{{ r.salespersonName ?? '—' }}</td>
            <td><span class="pm-pill" :style="{ '--c': QUOTE_COLOR[r.status] }">{{ r.statusLabel }}</span></td>
          </tr>
          <tr v-if="!loading && !rows.length"><td colspan="7" class="pc-empty">لا توجد عروض أسعار.</td></tr>
        </tbody>
      </table>
    </div>
  </div>
</template>
