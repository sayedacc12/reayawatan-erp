<script setup lang="ts">
/* eslint-disable @typescript-eslint/no-explicit-any */
import { computed, onMounted, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { api } from '../../../api';
import { useSession } from '../../../stores/session';
import { useToast } from '../../../stores/toast';
import CollectionCustomer from '../components/CollectionCustomer.vue';
import { AGING_COLOR, BL, WO_COLOR, billingLookups, fmtDate, fmtDateTime, money, sar, today } from '../lib';
import '../../../shared/module.css';
import '../../procurement/procurement.css';
import '../billing.css';

const route = useRoute();
const toast = useToast();
const session = useSession();
const lk = ref<any>(null);
const tab = ref<'aging' | 'agenda' | 'writeoffs'>((route.query.tab as any) || 'aging');
const aging = ref<any>(null);
const agenda = ref<any[]>([]);
const writeoffs = ref<any[]>([]);
const f = ref({ asOf: today(), salesperson: '', bucket: '', q: '', woStatus: 'pending' });
const openCustomer = ref<string>('');
const decision = ref<any>(null);
const busy = ref(false);

async function loadAging() {
  const q = new URLSearchParams(Object.entries({ asOf: f.value.asOf, salesperson: f.value.salesperson }).filter(([, v]) => v) as [string, string][]);
  aging.value = await api(`/billing/collections/aging?${q}`);
}
async function load() {
  try {
    if (tab.value === 'aging') await loadAging();
    if (tab.value === 'agenda') agenda.value = await api('/billing/collections/agenda');
    if (tab.value === 'writeoffs') writeoffs.value = await api(`/billing/writeoffs${f.value.woStatus ? `?status=${f.value.woStatus}` : ''}`);
  } catch (e) {
    toast.error((e as Error).message);
  }
}
onMounted(async () => {
  lk.value = await billingLookups().catch(() => null);
  await load();
});
watch(() => [tab.value, f.value.asOf, f.value.salesperson, f.value.woStatus], load);

const rows = computed(() => (aging.value?.customers ?? []).filter((c: any) =>
  (!f.value.bucket || c.buckets[f.value.bucket] > 0) && (!f.value.q || c.name.includes(f.value.q) || (c.code ?? '').includes(f.value.q))));
const promises = computed(() => (aging.value?.customers ?? []).filter((c: any) => c.promiseDate));

async function decide(approve: boolean) {
  busy.value = true;
  try {
    writeoffs.value = await api(`/billing/writeoffs/${decision.value.id}/decide`, { method: 'POST', json: { approve, note: decision.value.note || null } });
    if (f.value.woStatus) writeoffs.value = writeoffs.value.filter((w) => w.status === f.value.woStatus);
    toast.success(approve ? 'اعتُمد الإعدام وأُنشئ قيده في النظام المالي' : 'رُفض طلب الإعدام');
    decision.value = null;
  } catch (e) {
    toast.error((e as Error).message);
  } finally {
    busy.value = false;
  }
}
const changed = () => (tab.value === 'aging' ? loadAging() : load()).catch(() => undefined);
</script>

<template>
  <div>
    <div class="page-head">
      <div>
        <h1>التحصيل وأعمار الديون</h1>
        <p class="muted">المستحق على كل عميل حسب أقساط فواتيره وأعمارها، ومتابعات التحصيل ووعود السداد، والتحصيل المجمع بسندات القبض، والتذكير بالبريد وواتساب، وإعدام الديون المتعذرة باعتماد موظف آخر.</p>
      </div>
      <RouterLink v-if="session.can(BL.reports)" class="btn" to="/billing/reports">تقارير التحصيل</RouterLink>
    </div>
    <div class="pc-tabs" style="margin-bottom: 12px">
      <button :class="{ on: tab === 'aging' }" @click="tab = 'aging'">أعمار الديون</button>
      <button :class="{ on: tab === 'agenda' }" @click="tab = 'agenda'">متابعات اليوم <span v-if="agenda.length" class="pm-pill" style="--c: #dc2626">{{ agenda.length }}</span></button>
      <button :class="{ on: tab === 'writeoffs' }" @click="tab = 'writeoffs'">إعدام الديون</button>
    </div>

    <template v-if="tab === 'aging' && aging">
      <div class="bl-buckets">
        <button class="bl-bucket" :class="{ on: !f.bucket }" :style="{ '--c': '#0369a1' }" @click="f.bucket = ''"><small>المستحق كله</small><b class="pc-num">{{ sar(aging.total) }}</b><small>المتأخر {{ sar(aging.overdue) }}</small></button>
        <button v-for="b in aging.buckets" :key="b.key" class="bl-bucket" :class="{ on: f.bucket === b.key }" :style="{ '--c': AGING_COLOR[b.key] }" @click="f.bucket = f.bucket === b.key ? '' : b.key">
          <small>{{ b.label }}</small><b class="pc-num">{{ sar(b.amount) }}</b>
        </button>
      </div>
      <div class="pc-toolbar">
        <input v-model="f.q" class="input grow" placeholder="بحث باسم العميل أو رقمه" />
        <label class="field"><span>حتى تاريخ</span><input v-model="f.asOf" type="date" class="input" /></label>
        <label class="field"><span>موظف المبيعات</span><select v-model="f.salesperson" class="input"><option value="">الكل</option><option v-for="u in lk?.users ?? []" :key="u.id" :value="u.id">{{ u.fullName }}</option></select></label>
      </div>
      <div class="card table-wrap">
        <table class="table">
          <thead><tr><th>العميل</th><th>المستحق</th><th v-for="b in aging.buckets" :key="b.key" style="font-size: .74rem">{{ b.label }}</th><th>أقصى تأخير</th><th>المتابعة</th></tr></thead>
          <tbody>
            <tr v-for="c in rows" :key="c.customerId ?? c.name" class="pc-row" @click="c.customerId && (openCustomer = c.customerId)">
              <td>{{ c.name }}<small class="pm-muted" style="display: block">{{ c.code ?? 'عميل نقدي' }} · {{ c.docs.length }} فاتورة</small></td>
              <td class="pc-num"><b>{{ money(c.total) }}</b></td>
              <td v-for="b in aging.buckets" :key="b.key" class="pc-num" :style="{ color: c.buckets[b.key] ? AGING_COLOR[b.key] : 'var(--muted)' }">{{ c.buckets[b.key] ? money(c.buckets[b.key]) : '—' }}</td>
              <td class="pc-num" :class="{ 'bl-cell-late': c.maxDays > 30 }">{{ c.maxDays ? `${c.maxDays} يومًا` : '—' }}</td>
              <td style="font-size: .78rem">
                <div v-if="c.promiseDate" :class="c.promiseBroken ? 'bl-cell-late' : ''">وعد {{ money(c.promiseAmount) }} · {{ fmtDate(c.promiseDate) }}</div>
                <div v-if="c.nextDate" class="pm-muted">متابعة {{ fmtDate(c.nextDate) }}</div>
                <div v-if="!c.promiseDate && !c.nextDate && c.lastFollowupAt" class="pm-muted">آخر متابعة {{ fmtDate(c.lastFollowupAt) }}</div>
              </td>
            </tr>
            <tr v-if="!rows.length"><td :colspan="aging.buckets.length + 4" class="pc-empty">لا يوجد مستحق على العملاء.</td></tr>
          </tbody>
        </table>
      </div>
      <div class="pc-grid" style="margin-top: 16px">
        <section class="card pm-panel">
          <h2>توقع التحصيل</h2>
          <p class="pm-muted" style="font-size: .82rem; margin-top: 0">أقساط لم يحن موعدها تستحق خلال الأيام القادمة.</p>
          <div v-for="x in aging.forecast" :key="x.days" class="bl-line"><span>خلال {{ x.days }} يومًا</span><b class="pc-num">{{ sar(x.amount) }}</b></div>
        </section>
        <section class="card pm-panel">
          <h2>وعود السداد</h2>
          <div v-for="c in promises" :key="c.customerId" class="bl-line pc-row" @click="openCustomer = c.customerId">
            <span>{{ c.name }}<small :class="c.promiseBroken ? 'bl-cell-late' : 'pm-muted'">{{ fmtDate(c.promiseDate) }}{{ c.promiseBroken ? ' · فات موعده' : '' }}</small></span><b class="pc-num">{{ sar(c.promiseAmount) }}</b>
          </div>
          <p v-if="!promises.length" class="pm-muted">لا توجد وعود سداد مفتوحة.</p>
        </section>
      </div>
    </template>

    <section v-if="tab === 'agenda'" class="card pm-panel">
      <p class="pm-muted" style="margin-top: 0; font-size: .85rem">متابعات حان موعدها، ووعود سداد فات تاريخها ولم تُغلق.</p>
      <div v-for="x in agenda" :key="x.id" class="bl-line pc-row" @click="openCustomer = x.customerId">
        <span>
          <b>{{ x.customerName }}</b> <small class="pm-muted" style="display: inline">{{ x.customerCode }}</small>
          <small>{{ x.kindLabel }} · {{ x.createdByName }} · {{ fmtDateTime(x.createdAt) }}</small>
          <small class="pm-muted" style="white-space: pre-line">{{ x.note }}</small>
        </span>
        <span style="text-align: end; font-size: .82rem">
          <span v-if="x.promiseBroken" class="pc-flag">وعد {{ money(x.promiseAmount) }} فات في {{ fmtDate(x.promiseDate) }}</span>
          <span v-else-if="x.nextDate" class="pm-pill" style="--c: #0369a1">موعد {{ fmtDate(x.nextDate) }}</span>
        </span>
      </div>
      <p v-if="!agenda.length" class="pc-empty">لا توجد متابعات مستحقة اليوم 🎉</p>
    </section>

    <template v-if="tab === 'writeoffs'">
      <div class="pc-toolbar">
        <select v-model="f.woStatus" class="input"><option value="">كل الطلبات</option><option v-for="(l, k) in lk?.writeoffStatus ?? {}" :key="k" :value="k">{{ l }}</option></select>
      </div>
      <div class="card table-wrap">
        <table class="table">
          <thead><tr><th>الفاتورة</th><th>العميل</th><th>المبلغ</th><th>السبب</th><th>طلبه</th><th>الحالة</th><th /></tr></thead>
          <tbody>
            <tr v-for="w in writeoffs" :key="w.id">
              <td><RouterLink class="pm-link pc-code" :to="`/billing/invoices/${w.documentId}`">{{ w.code }}</RouterLink><small class="pm-muted" style="display: block">{{ fmtDate(w.issueDate) }} · {{ sar(w.total) }}</small></td>
              <td>{{ w.buyer ?? 'عميل نقدي' }}</td>
              <td class="pc-num"><b>{{ money(w.amount) }}</b></td>
              <td style="max-width: 280px; font-size: .84rem; white-space: pre-line">{{ w.reason }}</td>
              <td style="font-size: .82rem">{{ w.requestedByName }}<small class="pm-muted" style="display: block">{{ fmtDateTime(w.createdAt) }}</small></td>
              <td><span class="pm-pill" :style="{ '--c': WO_COLOR[w.status] }">{{ w.statusLabel }}</span><small v-if="w.decidedByName" class="pm-muted" style="display: block">{{ w.decidedByName }}<template v-if="w.decisionNote">: {{ w.decisionNote }}</template></small></td>
              <td><button v-if="w.canDecide" class="btn btn-primary" @click="decision = { ...w, note: '' }">مراجعة وقرار</button><RouterLink v-else-if="w.entryId" class="pm-link" :to="`/accounting/entries/${w.entryId}`">القيد</RouterLink></td>
            </tr>
            <tr v-if="!writeoffs.length"><td colspan="7" class="pc-empty">لا توجد طلبات.</td></tr>
          </tbody>
        </table>
      </div>
      <p class="pm-muted" style="font-size: .82rem">يُطلب الإعدام من شاشة الفاتورة، ويعتمده موظف غير الطالب لديه صلاحية إعدام الديون.</p>
    </template>

    <CollectionCustomer v-if="openCustomer && lk" :customer-id="openCustomer" :lk="lk" @close="openCustomer = ''" @changed="changed" />

    <div v-if="decision" class="modal-backdrop" @click.self="decision = null">
      <form class="card modal" @submit.prevent>
        <h2>قرار إعدام الدين</h2>
        <dl class="pc-dl" style="grid-template-columns: 1fr 1fr">
          <div><dt>الفاتورة</dt><dd><RouterLink class="pm-link" :to="`/billing/invoices/${decision.documentId}`" target="_blank">{{ decision.code }}</RouterLink> · {{ fmtDate(decision.issueDate) }}</dd></div>
          <div><dt>العميل</dt><dd>{{ decision.buyer ?? 'عميل نقدي' }}</dd></div>
          <div><dt>إجمالي الفاتورة</dt><dd>{{ sar(decision.total) }}</dd></div>
          <div><dt>المبلغ المطلوب إعدامه</dt><dd><b>{{ sar(decision.amount) }}</b></dd></div>
          <div style="grid-column: 1 / -1"><dt>السبب</dt><dd style="white-space: pre-line">{{ decision.reason }}</dd></div>
          <div><dt>طلبه</dt><dd>{{ decision.requestedByName }} · {{ fmtDateTime(decision.createdAt) }}</dd></div>
        </dl>
        <p class="pm-muted" style="font-size: .84rem">الاعتماد ينشئ قيدًا مرحّلًا: مدين مصروف الديون المعدومة، ودائن حساب العملاء، ويُخفض المتبقي على الفاتورة. لا يمكن التراجع عنه إلا بقيد عكسي.</p>
        <label class="field"><span>ملاحظة القرار</span><textarea v-model="decision.note" class="input" rows="2" maxlength="1000" /></label>
        <div class="modal-actions">
          <button type="button" class="btn btn-primary" :disabled="busy" @click="decide(true)">اعتماد الإعدام</button>
          <button type="button" class="btn" :disabled="busy" @click="decide(false)">رفض</button>
          <button type="button" class="btn btn-ghost" @click="decision = null">رجوع</button>
        </div>
      </form>
    </div>
  </div>
</template>
