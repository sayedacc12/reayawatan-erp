<script setup lang="ts">
/* eslint-disable @typescript-eslint/no-explicit-any */
import { computed, onMounted, ref, watch } from 'vue';
import { api } from '../../../api';
import { useToast } from '../../../stores/toast';
import { money, sar } from '../lib';
import '../../../shared/module.css';
import '../../procurement/procurement.css';
import '../billing.css';

const toast = useToast();
const thisYear = new Date().getFullYear();
const year = ref(thisYear);
const t = ref<any>(null);
const editing = ref(false);
const busy = ref(false);
const draft = ref<any[]>([]);
const orgOwn = ref(false);
const addUser = ref('');
const metric = ref<'sales' | 'collection'>('sales');

async function load() {
  try {
    t.value = await api(`/billing/targets?year=${year.value}`);
    editing.value = false;
  } catch (e) {
    toast.error((e as Error).message);
  }
}
onMounted(load);
watch(year, load);

const h = (n: unknown) => Math.round(Number(n || 0) * 100);
const sum = (xs: number[]) => xs.reduce((s, x) => s + h(x), 0) / 100;
function startEdit() {
  const staff = t.value.people.filter((p: any) => p.userId);
  draft.value = staff.map((p: any) => ({ userId: p.userId, name: p.name, sales: [...p.sales], collection: [...p.collection] }));
  const staffSales = t.value.org.sales.map((_: number, i: number) => sum(staff.map((p: any) => p.sales[i])));
  orgOwn.value = t.value.org.sales.some((v: number, i: number) => h(v) !== h(staffSales[i]));
  draft.value.unshift({ userId: null, name: 'الجمعية كلها', sales: [...t.value.org.sales], collection: [...t.value.org.collection] });
  editing.value = true;
}
const candidates = computed(() => (t.value?.users ?? []).filter((u: any) => !draft.value.some((d) => d.userId === u.id)));
function addPerson() {
  const u = t.value.users.find((x: any) => x.id === addUser.value);
  if (!u) return;
  draft.value.push({ userId: u.id, name: u.fullName, sales: Array(12).fill(0), collection: Array(12).fill(0) });
  addUser.value = '';
}
function spread(row: any, key: 'sales' | 'collection') {
  const total = Number(window.prompt('المستهدف السنوي يُوزع بالتساوي على الأشهر الاثني عشر:', String(sum(row[key]))) ?? '');
  if (!Number.isFinite(total) || total < 0) return;
  const base = Math.floor((total * 100) / 12);
  row[key] = Array.from({ length: 12 }, (_, i) => (i === 11 ? Math.round(total * 100) - base * 11 : base) / 100);
}
async function save() {
  busy.value = true;
  try {
    const rows = draft.value.filter((r) => r.userId || orgOwn.value).flatMap((r) => Array.from({ length: 12 }, (_, i) => ({
      userId: r.userId, month: i + 1, sales: Number(r.sales[i]) || 0, collection: Number(r.collection[i]) || 0,
    }))).filter((r) => r.sales > 0 || r.collection > 0);
    t.value = await api('/billing/targets', { method: 'PUT', json: { year: year.value, rows } });
    editing.value = false;
    toast.success('حُفظت المستهدفات');
  } catch (e) {
    toast.error((e as Error).message);
  } finally {
    busy.value = false;
  }
}
const pctColor = (p: number | null) => (p === null ? 'var(--muted)' : p >= 100 ? '#059669' : p >= 75 ? '#ca8a04' : '#dc2626');
const bar = (p: number | null) => `${Math.min(100, Math.max(0, p ?? 0))}%`;
const rowsView = computed(() => (t.value ? [t.value.org, ...t.value.people] : []));
const actualKey = computed(() => (metric.value === 'sales' ? 'actualSales' : 'actualCollection'));
const cellPct = (p: any, i: number) => {
  const tg = p[metric.value][i];
  return tg > 0 ? Math.round((p[actualKey.value][i] / tg) * 100) : null;
};
const budgetMax = computed(() => Math.max(1, ...(t.value?.budget?.sales?.planned ?? []), ...(t.value?.budget?.sales?.actual ?? []), ...(t.value?.org?.sales ?? [])));
</script>

<template>
  <div v-if="t">
    <div class="page-head">
      <div>
        <h1>مستهدفات المبيعات والتحصيل</h1>
        <p class="muted">مستهدف شهري لكل موظف مبيعات وللجمعية، يُقارن بالفعلي: المبيعات صافي الفواتير قبل الضريبة حسب موظف المبيعات وشهر الإصدار، والتحصيل سندات القبض المعتمدة. ويُقارن مستهدف الجمعية بإيرادات المبيعات في الموازنة المعتمدة.</p>
      </div>
      <div class="pc-inline">
        <select v-model.number="year" class="input" style="width: auto"><option v-for="y in [thisYear - 1, thisYear, thisYear + 1]" :key="y" :value="y">{{ y }}</option></select>
        <button v-if="t.can.edit && !editing" class="btn btn-primary" @click="startEdit">تحديد المستهدفات</button>
      </div>
    </div>

    <template v-if="!editing">
      <div class="pm-kpis" style="margin-bottom: 14px">
        <div class="pm-kpi" style="--a: #0369a1; --i: 0"><span>مستهدف المبيعات حتى {{ t.months[Math.max(0, t.upTo - 1)] }}</span><strong>{{ sar(t.org.toDate.salesTarget) }}</strong><small>السنة كلها {{ sar(t.org.yearSales) }}</small></div>
        <div class="pm-kpi" style="--a: #7c3aed; --i: 1"><span>المبيعات الفعلية</span><strong>{{ sar(t.org.toDate.sales) }}</strong><small :style="{ color: pctColor(t.org.toDate.salesPct) }">{{ t.org.toDate.salesPct ?? '—' }}% من المستهدف</small></div>
        <div class="pm-kpi" style="--a: #059669; --i: 2"><span>التحصيل الفعلي</span><strong>{{ sar(t.org.toDate.collection) }}</strong><small :style="{ color: pctColor(t.org.toDate.collectionPct) }">{{ t.org.toDate.collectionPct ?? '—' }}% من {{ sar(t.org.toDate.collectionTarget) }}</small></div>
        <div v-if="t.budget" class="pm-kpi" style="--a: #ca8a04; --i: 3"><span>إيرادات المبيعات في الموازنة</span><strong>{{ sar(t.budget.sales.year) }}</strong><small>الفرق عن المستهدف {{ sar(t.gap) }}</small></div>
      </div>

      <section class="card pm-panel" style="margin-bottom: 16px">
        <h2>الأداء حتى الآن</h2>
        <div v-for="p in rowsView" :key="p.userId ?? p.name" class="bl-goal" :style="{ fontWeight: p === t.org ? 700 : 400 }">
          <span>{{ p.name }} · المبيعات {{ sar(p.toDate.sales) }} من {{ sar(p.toDate.salesTarget) }} · التحصيل {{ sar(p.toDate.collection) }} من {{ sar(p.toDate.collectionTarget) }}</span>
          <b :style="{ color: pctColor(p.toDate.salesPct) }">{{ p.toDate.salesPct ?? '—' }}%</b>
          <div><i :style="{ width: bar(p.toDate.salesPct) }" /></div>
        </div>
        <p v-if="!t.people.length" class="pm-muted">لا توجد مستهدفات أو مبيعات في {{ year }}.</p>
      </section>

      <section class="card pm-panel" style="margin-bottom: 16px">
        <div class="pc-inline" style="justify-content: space-between">
          <h2 style="margin: 0">المستهدف والفعلي شهريًا</h2>
          <div class="pc-tabs" style="margin: 0"><button :class="{ on: metric === 'sales' }" @click="metric = 'sales'">المبيعات</button><button :class="{ on: metric === 'collection' }" @click="metric = 'collection'">التحصيل</button></div>
        </div>
        <div class="table-wrap">
          <table class="bl-lines bl-tgt">
            <thead><tr><th>الموظف</th><th v-for="m in t.months" :key="m">{{ m }}</th></tr></thead>
            <tbody>
              <tr v-for="p in rowsView" :key="p.userId ?? p.name" :style="{ fontWeight: p === t.org ? 700 : 400 }">
                <td>{{ p.name }}</td>
                <td v-for="(_, i) in t.months" :key="i" class="pc-num" style="font-size: .78rem">
                  <div>{{ money(p[actualKey][i]) }}</div>
                  <small class="pm-muted">من {{ money(p[metric][i]) }}</small>
                  <small v-if="cellPct(p, i) !== null" :style="{ color: pctColor(cellPct(p, i)), display: 'block' }">{{ cellPct(p, i) }}%</small>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <section v-if="t.budget" class="card pm-panel">
        <h2>الربط مع الموازنة: {{ t.budget.code }} {{ t.budget.title }} (الإصدار {{ t.budget.version }})</h2>
        <p class="pm-muted" style="font-size: .84rem; margin-top: 0">بنود الإيرادات في الموازنة المعتمدة المرتبطة بحسابات إيراد الفوترة، مخططها الشهري وفعليها من القيود، مقابل مستهدف المبيعات.</p>
        <div class="bl-months" style="height: 170px">
          <div v-for="(m, i) in t.months" :key="m" class="c" :title="`${m}: الموازنة ${money(t.budget.sales.planned[i])} · المستهدف ${money(t.org.sales[i])} · الفعلي ${money(t.budget.sales.actual[i])}`">
            <div style="display: flex; gap: 2px; align-items: flex-end; height: 100%; width: 100%; justify-content: center">
              <i :style="{ height: `${(t.budget.sales.planned[i] / budgetMax) * 100}%`, background: '#cbd5e1' }" />
              <i :style="{ height: `${(t.org.sales[i] / budgetMax) * 100}%`, background: '#818cf8' }" />
              <i :style="{ height: `${(t.budget.sales.actual[i] / budgetMax) * 100}%`, background: '#059669' }" />
            </div>
            <small>{{ m }}</small>
          </div>
        </div>
        <div class="bl-aging-legend" style="margin: 8px 0 12px"><span><i style="background: #cbd5e1" />الموازنة</span><span><i style="background: #818cf8" />مستهدف المبيعات</span><span><i style="background: #059669" />الفعلي في الدليل</span></div>
        <table class="bl-lines">
          <thead><tr><th>بند الموازنة</th><th>المعتمد للسنة</th><th>المخطط حتى الآن</th><th>الفعلي</th><th>الانحراف</th></tr></thead>
          <tbody>
            <tr v-for="l in t.budget.sales.lines" :key="l.name"><td>{{ l.name }}</td><td class="pc-num">{{ money(l.current) }}</td><td class="pc-num">{{ money(l.plannedToDate) }}</td><td class="pc-num">{{ money(l.actual) }}</td><td class="pc-num">{{ l.variancePct === null ? '—' : `${l.variancePct}%` }}</td></tr>
            <tr v-if="!t.budget.sales.lines.length"><td colspan="5" class="pc-empty">لا توجد بنود إيرادات في الموازنة مرتبطة بحسابات إيراد الفوترة. اربط بند الإيراد بحساب المبيعات في نظام التخطيط.</td></tr>
          </tbody>
        </table>
      </section>
      <p v-else-if="t.can.budget" class="alert" style="background: #f8fafc">لا توجد موازنة معتمدة لسنة {{ year }}. بعد اعتمادها في نظام التخطيط والموازنات تظهر هنا المقارنة بين الموازنة والمستهدف والفعلي.</p>
    </template>

    <section v-else class="card pm-panel">
      <p class="pm-muted" style="font-size: .84rem; margin-top: 0">اكتب المستهدف الشهري لكل موظف (قبل الضريبة). اضغط «توزيع» لتوزيع مبلغ سنوي على الأشهر بالتساوي. الحفظ يستبدل مستهدفات السنة كلها ويُسجل في سجل الإعدادات.</p>
      <label class="pc-inline" style="margin-bottom: 8px"><input v-model="orgOwn" type="checkbox" /> مستهدف مستقل للجمعية كلها (وإلا فهو مجموع مستهدفات الموظفين)</label>
      <div class="table-wrap">
        <table class="bl-lines bl-tgt">
          <thead><tr><th>الموظف</th><th /><th v-for="m in t.months" :key="m">{{ m }}</th><th>السنة</th></tr></thead>
          <tbody>
            <template v-for="r in draft" :key="r.userId ?? 'org'">
              <template v-if="r.userId || orgOwn">
                <tr>
                  <td :rowspan="2"><b>{{ r.name }}</b></td>
                  <td>المبيعات <button type="button" class="btn btn-ghost" style="font-size: .72rem; padding: 2px 6px" @click="spread(r, 'sales')">توزيع</button></td>
                  <td v-for="(_, i) in t.months" :key="i"><input v-model.number="r.sales[i]" type="number" min="0" step="0.01" class="input" /></td>
                  <td class="pc-num">{{ money(sum(r.sales)) }}</td>
                </tr>
                <tr>
                  <td>التحصيل <button type="button" class="btn btn-ghost" style="font-size: .72rem; padding: 2px 6px" @click="spread(r, 'collection')">توزيع</button></td>
                  <td v-for="(_, i) in t.months" :key="i"><input v-model.number="r.collection[i]" type="number" min="0" step="0.01" class="input" /></td>
                  <td class="pc-num">{{ money(sum(r.collection)) }}</td>
                </tr>
              </template>
            </template>
          </tbody>
        </table>
      </div>
      <div class="pc-inline" style="margin-top: 10px">
        <select v-model="addUser" class="input" style="width: auto"><option value="">إضافة موظف…</option><option v-for="u in candidates" :key="u.id" :value="u.id">{{ u.fullName }}</option></select>
        <button type="button" class="btn" :disabled="!addUser" @click="addPerson">إضافة</button>
      </div>
      <div class="modal-actions" style="justify-content: flex-start"><button class="btn btn-primary" :disabled="busy" @click="save">حفظ المستهدفات</button><button class="btn" @click="editing = false">رجوع</button></div>
    </section>
  </div>
</template>
