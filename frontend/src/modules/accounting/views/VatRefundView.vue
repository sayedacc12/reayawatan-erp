<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { api, downloadProtectedFile } from '../../../api';
import { useToast } from '../../../stores/toast';
import { monthName, sar, todayStr } from '../lib';

/**
 * ضريبة المشتريات القابلة للخصم: ضريبة القيمة المضافة على فواتير الموردين المعتمدة، مصنفة لإقرار الضريبة
 * (جاهزة، تحتاج مراجعة، لا تُخصم) مع ملخص الفترة حسب الشهر. البيانات من تقرير accounting.vatRefund.
 */
type Status = 'ready' | 'review' | 'none';
interface Row {
  invoiceDate: string; month: string; supplierInvoiceNo: string; supplierName: string; vatNumber: string;
  reference: string; subtotal: number; vat: number; total: number; status: Status; statusLabel: string; check: string | null;
}
const STATUS: Record<Status, { label: string; color: string; hint: string }> = {
  ready: { label: 'جاهزة للخصم', color: '#10b981', hint: 'ضريبة برقم ضريبي صحيح ونسبة 15%' },
  review: { label: 'تحتاج مراجعة', color: '#f59e0b', hint: 'صيغة الرقم الضريبي غير صحيحة، أو نسبة غير 15%' },
  none: { label: 'لا تُخصم ضريبتها', color: '#94a3b8', hint: 'بلا ضريبة أو مورد غير مسجل في الضريبة' },
};
const CODE = 'accounting.vatRefund';
const toast = useToast();

const today = todayStr();
const quarterStart = (d: string, back = 0) => {
  const y = Number(d.slice(0, 4));
  let q = Math.floor((Number(d.slice(5, 7)) - 1) / 3) - back;
  let yy = y;
  while (q < 0) { q += 4; yy--; }
  const m = q * 3 + 1;
  return { from: `${yy}-${String(m).padStart(2, '0')}-01`, to: new Date(Date.UTC(yy, m + 2, 0)).toISOString().slice(0, 10) };
};
const PRESETS = [
  { key: 'q', label: 'الربع الحالي', range: () => quarterStart(today) },
  { key: 'pq', label: 'الربع السابق', range: () => quarterStart(today, 1) },
  { key: 'm', label: 'الشهر الحالي', range: () => ({ from: `${today.slice(0, 7)}-01`, to: today }) },
  { key: 'y', label: 'السنة الحالية', range: () => ({ from: `${today.slice(0, 4)}-01-01`, to: today }) },
];
const preset = ref('q');
const from = ref(quarterStart(today).from);
const to = ref(quarterStart(today).to);
const statusFilter = ref<'' | Status>('');
const search = ref('');
const rows = ref<Row[]>([]);
const loading = ref(false);
const loaded = ref(false);

const qs = () => new URLSearchParams({ from: from.value, to: to.value }).toString();
async function load() {
  loading.value = true;
  try {
    const out = await api<{ rows: Row[] }>(`/reports/run/${CODE}?${qs()}`);
    rows.value = out.rows;
    loaded.value = true;
  } catch (e) {
    toast.error((e as Error).message);
  } finally {
    loading.value = false;
  }
}
function pick(key: string) {
  preset.value = key;
  const r = PRESETS.find((p) => p.key === key)!.range();
  from.value = r.from;
  to.value = r.to;
  void load();
}
async function exportAs(format: 'xlsx' | 'pdf') {
  try {
    await downloadProtectedFile(`/reports/export/${CODE}?${qs()}&format=${format}`, `ضريبة-المشتريات-${from.value}-${to.value}.${format}`);
  } catch (e) {
    toast.error((e as Error).message);
  }
}

const cents = (n: number) => Math.round(Number(n) * 100);
const sum = (list: Row[], k: 'subtotal' | 'vat' | 'total') => list.reduce((t, r) => t + cents(r[k]), 0) / 100;
const by = (s: Status) => rows.value.filter((r) => r.status === s);
const summary = computed(() => ({
  ready: { count: by('ready').length, vat: sum(by('ready'), 'vat'), subtotal: sum(by('ready'), 'subtotal') },
  review: { count: by('review').length, vat: sum(by('review'), 'vat') },
  none: { count: by('none').length, total: sum(by('none'), 'total') },
  all: { count: rows.value.length, subtotal: sum(rows.value, 'subtotal'), vat: sum(rows.value, 'vat'), total: sum(rows.value, 'total') },
}));
const months = computed(() => {
  const m = new Map<string, { ready: number; review: number }>();
  for (const r of rows.value) {
    if (r.status === 'none') continue;
    const x = m.get(r.month) ?? { ready: 0, review: 0 };
    x[r.status] += cents(r.vat);
    m.set(r.month, x);
  }
  const list = [...m.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => ({ month: k, ready: v.ready / 100, review: v.review / 100 }));
  const max = Math.max(1, ...list.map((x) => x.ready + x.review));
  return list.map((x) => ({ ...x, readyPct: (x.ready / max) * 100, reviewPct: (x.review / max) * 100 }));
});
const issues = computed(() => rows.value.filter((r) => r.status === 'review'));
const shown = computed(() => {
  const q = search.value.trim();
  return rows.value.filter((r) => (!statusFilter.value || r.status === statusFilter.value)
    && (!q || [r.supplierName, r.supplierInvoiceNo, r.vatNumber, r.reference].some((v) => String(v ?? '').includes(q))));
});
onMounted(load);
</script>

<template>
  <div class="vr">
    <div class="page-head">
      <div>
        <h1>ضريبة المشتريات للإقرار</h1>
        <p class="muted">ضريبة القيمة المضافة على فواتير الموردين المعتمدة، مصنفة لخصمها في إقرار ضريبة القيمة المضافة. راجع «تحتاج مراجعة» قبل تقديم الإقرار.</p>
      </div>
      <div class="vr-actions">
        <button class="btn btn-sm" :disabled="!loaded" @click="exportAs('xlsx')">⬇ Excel</button>
        <button class="btn btn-sm btn-primary" :disabled="!loaded" @click="exportAs('pdf')">⬇ PDF</button>
      </div>
    </div>

    <div class="card vr-filters">
      <div class="vr-presets">
        <button v-for="p in PRESETS" :key="p.key" :class="['btn', 'btn-sm', preset === p.key ? 'btn-primary' : 'btn-ghost']" @click="pick(p.key)">{{ p.label }}</button>
      </div>
      <label>من <input v-model="from" type="date" class="input" @change="preset = ''" /></label>
      <label>إلى <input v-model="to" type="date" class="input" @change="preset = ''" /></label>
      <button class="btn btn-sm" :disabled="loading" @click="load">{{ loading ? 'جارٍ التحميل…' : 'عرض' }}</button>
    </div>

    <section class="vr-cards">
      <div class="vr-card hero">
        <small>الضريبة القابلة للخصم</small>
        <b>{{ sar(summary.ready.vat) }}</b>
        <span>{{ summary.ready.count }} فاتورة جاهزة · قبل الضريبة {{ sar(summary.ready.subtotal) }}</span>
      </div>
      <div class="vr-card" :style="{ '--c': STATUS.review.color }" @click="statusFilter = 'review'">
        <small>تحتاج مراجعة</small><b>{{ sar(summary.review.vat) }}</b><span>{{ summary.review.count }} فاتورة</span>
      </div>
      <div class="vr-card" :style="{ '--c': STATUS.none.color }" @click="statusFilter = 'none'">
        <small>لا تُخصم ضريبتها</small><b>{{ summary.none.count }}</b><span>فاتورة بإجمالي {{ sar(summary.none.total) }}</span>
      </div>
      <div class="vr-card" :style="{ '--c': '#0ea5e9' }" @click="statusFilter = ''">
        <small>كل الفواتير في الفترة</small><b>{{ summary.all.count }}</b><span>الضريبة {{ sar(summary.all.vat) }} · الإجمالي {{ sar(summary.all.total) }}</span>
      </div>
    </section>

    <div class="vr-grid">
      <div class="card vr-panel">
        <h2>الضريبة حسب الشهر</h2>
        <p v-if="!months.length" class="muted">لا توجد ضريبة في الفترة.</p>
        <div v-for="m in months" :key="m.month" class="vr-bar">
          <span class="vr-bar-l">{{ monthName(m.month) }}</span>
          <div class="vr-track">
            <i class="ok" :style="{ width: `${m.readyPct}%` }" />
            <i class="warn" :style="{ width: `${m.reviewPct}%` }" />
          </div>
          <span class="vr-bar-v">{{ sar(m.ready + m.review) }}</span>
        </div>
        <div class="vr-legend"><span><i class="ok" />جاهزة</span><span><i class="warn" />تحتاج مراجعة</span></div>
      </div>
      <div class="card vr-panel">
        <h2>تنبيهات المراجعة</h2>
        <p v-if="!issues.length" class="muted">لا توجد فواتير تحتاج مراجعة.</p>
        <ul v-else class="vr-issues">
          <li v-for="(r, i) in issues.slice(0, 6)" :key="i"><b>{{ r.supplierName }}</b> · {{ r.supplierInvoiceNo }}<small>{{ r.check }}</small></li>
          <li v-if="issues.length > 6" class="muted">و{{ issues.length - 6 }} فواتير أخرى في الجدول.</li>
        </ul>
      </div>
    </div>

    <div class="card">
      <div class="vr-table-head">
        <div class="vr-presets">
          <button :class="['btn', 'btn-sm', !statusFilter ? 'btn-primary' : 'btn-ghost']" @click="statusFilter = ''">الكل ({{ rows.length }})</button>
          <button v-for="(s, k) in STATUS" :key="k" :class="['btn', 'btn-sm', statusFilter === k ? 'btn-primary' : 'btn-ghost']" :title="s.hint" @click="statusFilter = k">
            {{ s.label }} ({{ by(k).length }})
          </button>
        </div>
        <input v-model="search" class="input" placeholder="بحث بالمورد أو رقم الفاتورة أو الرقم الضريبي" style="max-width: 320px" />
      </div>
      <div class="table-wrap">
        <p v-if="loaded && !shown.length" class="muted" style="padding: 16px">لا توجد فواتير.</p>
        <table v-else class="table">
          <thead><tr><th>التاريخ</th><th>المورد</th><th>الرقم الضريبي</th><th>رقم الفاتورة</th><th>قبل الضريبة</th><th>الضريبة</th><th>الإجمالي</th><th>الحالة</th></tr></thead>
          <tbody>
            <tr v-for="(r, i) in shown" :key="i" :style="{ borderInlineStart: `4px solid ${STATUS[r.status].color}` }">
              <td>{{ r.invoiceDate }}</td>
              <td>{{ r.supplierName }}</td>
              <td dir="ltr" style="text-align: right">{{ r.vatNumber }}</td>
              <td>{{ r.supplierInvoiceNo }}<small class="muted" style="display: block">{{ r.reference }}</small></td>
              <td class="num">{{ sar(r.subtotal) }}</td>
              <td class="num"><b>{{ sar(r.vat) }}</b></td>
              <td class="num">{{ sar(r.total) }}</td>
              <td>
                <span class="vr-pill" :style="{ '--c': STATUS[r.status].color }">{{ STATUS[r.status].label }}</span>
                <small v-if="r.check" class="vr-check">{{ r.check }}</small>
              </td>
            </tr>
          </tbody>
          <tfoot v-if="shown.length">
            <tr><td colspan="4">الإجمالي</td><td class="num">{{ sar(sum(shown, 'subtotal')) }}</td><td class="num"><b>{{ sar(sum(shown, 'vat')) }}</b></td><td class="num">{{ sar(sum(shown, 'total')) }}</td><td></td></tr>
          </tfoot>
        </table>
      </div>
    </div>
  </div>
</template>

<style scoped>
.vr-actions { display: flex; gap: 6px; }
.vr-filters { display: flex; flex-wrap: wrap; gap: 10px; align-items: end; padding: 12px; margin-bottom: 12px; }
.vr-filters label { display: grid; gap: 4px; font-size: .8rem; color: var(--muted); }
.vr-presets { display: flex; flex-wrap: wrap; gap: 6px; }
.vr-cards { display: grid; grid-template-columns: 1.4fr 1fr 1fr 1fr; gap: 10px; margin-bottom: 12px; }
.vr-card { background: var(--surface); border: 1px solid var(--border); border-radius: 16px; padding: 14px; display: grid; gap: 2px; cursor: pointer; border-top: 4px solid var(--c, var(--primary)); }
.vr-card small { color: var(--muted); }
.vr-card b { font-size: 1.35rem; }
.vr-card span { font-size: .78rem; color: var(--muted); }
.vr-card.hero { cursor: default; color: #fff; border: 0; background: linear-gradient(135deg, #065f46, #10b981); }
.vr-card.hero small, .vr-card.hero span { color: rgba(255, 255, 255, .85); }
.vr-card.hero b { font-size: 1.7rem; }
.vr-grid { display: grid; grid-template-columns: 1.5fr 1fr; gap: 10px; margin-bottom: 12px; }
.vr-panel { padding: 14px; }
.vr-panel h2 { font-size: 1rem; margin: 0 0 10px; }
.vr-bar { display: grid; grid-template-columns: 110px 1fr 120px; gap: 8px; align-items: center; margin-bottom: 8px; }
.vr-bar-l { font-size: .82rem; }
.vr-bar-v { font-size: .82rem; text-align: left; direction: ltr; }
.vr-track { height: 12px; border-radius: 999px; background: var(--surface-2); display: flex; overflow: hidden; }
.vr-track i, .vr-legend i { display: block; height: 100%; }
.ok { background: #10b981; }
.warn { background: #f59e0b; }
.vr-legend { display: flex; gap: 14px; font-size: .78rem; color: var(--muted); margin-top: 6px; }
.vr-legend i { display: inline-block; width: 10px; height: 10px; border-radius: 3px; margin-inline-end: 4px; }
.vr-issues { margin: 0; padding-inline-start: 18px; display: grid; gap: 6px; font-size: .85rem; }
.vr-issues small { display: block; color: #b45309; }
.vr-table-head { display: flex; justify-content: space-between; gap: 10px; flex-wrap: wrap; padding: 12px; }
.num { text-align: left; direction: ltr; font-variant-numeric: tabular-nums; white-space: nowrap; }
.vr-pill { display: inline-block; padding: 2px 10px; border-radius: 999px; font-size: .76rem; color: var(--c); background: color-mix(in srgb, var(--c) 14%, transparent); white-space: nowrap; }
.vr-check { display: block; color: #b45309; font-size: .74rem; }
tfoot td { font-weight: 700; background: var(--surface-2); }
@media (max-width: 900px) { .vr-cards, .vr-grid { grid-template-columns: 1fr 1fr; } }
</style>
