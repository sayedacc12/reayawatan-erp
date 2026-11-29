<script setup lang="ts">
/** لوحة التسويات البنكية: كل بنك وآخر تسوية وحالتها، وبدء تسوية الشهر التالي بالتسلسل */
import { computed, onMounted, reactive, ref } from 'vue';
import { useRouter } from 'vue-router';
import { api } from '../../../api';
import { useToast } from '../../../stores/toast';
import { dt, money, monthName, sar } from '../lib';
import '../../projects/projects.css';
import '../acc.css';

interface Hist { id: string; month: string; seq: number; status: string; statusLabel: string; statementClosing: number | null; bookClosing: number | null; approvedAt: string | null; approvedByName: string | null; difference: number | null }
interface Bank {
  id: string; name: string; bankName: string | null; accountNumber: string | null; isActive: boolean; glAccount: { code: string; name: string } | null; bookBalance: number;
  started: boolean; dueMonth: string | null; late: boolean; changedAfterApproval: boolean; canCreate: boolean;
  last: { id: string; month: string; status: string; statusLabel: string; openItems: number } | null; history: Hist[];
}
interface Config { matchDays: number; staleItemDays: number; staleChequeDays: number; lateDays: number; allowSelfApproval: boolean; monthClose: 'warn' | 'block' }
interface Overview { config: Config; banks: Bank[]; currentMonth: string; can: { prepare: boolean; approve: boolean; settings: boolean; reports: boolean } }

const router = useRouter();
const toast = useToast();
const data = ref<Overview | null>(null);
const error = ref('');
const busy = ref(false);
async function load() {
  try {
    data.value = await api<Overview>('/accounting/bank-recs');
  } catch (e) {
    error.value = (e as Error).message;
  }
}
onMounted(load);

const STATUS_COLOR: Record<string, string> = { draft: '#64748b', pending: '#6366f1', returned: '#f59e0b', approved: '#10b981' };
const kpis = computed(() => {
  const b = data.value?.banks ?? [];
  return {
    banks: b.length, started: b.filter((x) => x.started).length, late: b.filter((x) => x.late).length,
    pending: b.filter((x) => x.last?.status === 'pending').length, flags: b.filter((x) => x.changedAfterApproval).length,
  };
});
const expanded = ref<string | null>(null);

// بدء تسوية
const show = ref<Bank | null>(null);
const form = reactive({ month: '', statementOpening: null as number | null, statementClosing: null as number | null });
function openCreate(b: Bank) {
  show.value = b;
  const [y, m] = data.value!.currentMonth.split('-').map(Number);
  const prev = m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
  Object.assign(form, { month: b.started ? b.dueMonth : prev, statementOpening: null, statementClosing: null });
}
async function create() {
  if (!show.value) return;
  busy.value = true;
  try {
    const body = show.value.started
      ? { cashAccountId: show.value.id, statementClosing: form.statementClosing }
      : { cashAccountId: show.value.id, month: form.month, statementOpening: form.statementOpening, statementClosing: form.statementClosing };
    const r = await api<{ id: string }>('/accounting/bank-recs', { method: 'POST', json: body });
    toast.success('أُنشئت التسوية وجُلبت حركات الدفاتر');
    router.push(`/accounting/bank-recs/${r.id}`);
  } catch (e) {
    toast.error((e as Error).message);
  } finally {
    busy.value = false;
  }
}

// الإعدادات
const showCfg = ref(false);
const cfg = reactive<Config>({ matchDays: 5, staleItemDays: 60, staleChequeDays: 180, lateDays: 10, allowSelfApproval: true, monthClose: 'warn' });
function openCfg() {
  Object.assign(cfg, data.value!.config);
  showCfg.value = true;
}
async function saveCfg() {
  busy.value = true;
  try {
    await api('/accounting/bank-recs/settings', { method: 'PUT', json: { ...cfg } });
    toast.success('حُفظت إعدادات التسويات');
    showCfg.value = false;
    await load();
  } catch (e) {
    toast.error((e as Error).message);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <div>
    <section class="pm-hero ac-hero">
      <div>
        <p class="pm-kicker">النظام المالي ‹ الترحيل والإغلاق</p>
        <h1>التسويات البنكية</h1>
        <p class="pm-sub">تسوية شهرية لكل حساب بنكي بالتسلسل: تطابق كشف البنك مع الدفاتر، وترحّل البنود المعلقة إلى الشهر التالي كبنود فقط. التسوية لا تُنشئ أي قيد محاسبي.</p>
      </div>
      <div class="pm-actions">
        <RouterLink v-if="data?.can.reports" class="btn ac-ghost" :to="{ path: '/accounting/reports', query: { r: 'accounting.bank-rec-items' } }">البنود المعلقة</RouterLink>
        <button v-if="data?.can.settings" class="btn ac-ghost" @click="openCfg">الإعدادات</button>
      </div>
    </section>
    <div v-if="error" class="alert alert-error">{{ error }}</div>

    <template v-if="data">
      <div class="pm-kpis">
        <div class="pm-kpi" style="--a: #0ea5e9"><span>الحسابات البنكية</span><strong>{{ kpis.banks }}</strong><small>بدأت تسوياتها: {{ kpis.started }}</small></div>
        <div class="pm-kpi" style="--a: #6366f1"><span>قيد الاعتماد</span><strong>{{ kpis.pending }}</strong></div>
        <div class="pm-kpi" :style="{ '--a': kpis.late ? '#ef4444' : '#10b981' }"><span>تسويات متأخرة</span><strong>{{ kpis.late }}</strong><small>بعد {{ data.config.lateDays }} أيام من نهاية الشهر</small></div>
        <div class="pm-kpi" :style="{ '--a': kpis.flags ? '#ef4444' : '#10b981' }"><span>تغيّر بعد الاعتماد</span><strong>{{ kpis.flags }}</strong></div>
      </div>

      <div class="rec-grid">
        <article v-for="(b, i) in data.banks" :key="b.id" :class="['card', 'rcard', { late: b.late, flag: b.changedAfterApproval }]" :style="{ animationDelay: i * 60 + 'ms' }">
          <header>
            <div>
              <h3>{{ b.name }}</h3>
              <p class="pm-muted">{{ b.bankName }}<template v-if="b.accountNumber"> · <span class="ac-code">{{ b.accountNumber }}</span></template></p>
            </div>
            <span class="glow-dot" :style="{ '--c': b.late || b.changedAfterApproval ? '#ef4444' : b.last?.status === 'approved' ? '#10b981' : '#f59e0b' }" />
          </header>
          <div class="rbal"><span>رصيد الدفاتر اليوم</span><b class="pm-money">{{ sar(b.bookBalance) }}</b></div>
          <div v-if="b.last" class="rlast">
            <span>آخر تسوية: <b>{{ monthName(b.last.month) }}</b></span>
            <span class="pm-pill" :style="{ '--c': STATUS_COLOR[b.last.status] }">{{ b.last.statusLabel }}</span>
            <span v-if="b.last.openItems" class="pm-tag">{{ b.last.openItems }} بند معلق</span>
          </div>
          <p v-else class="pm-muted">لم تبدأ التسويات لهذا البنك بعد.</p>
          <div class="rbadges">
            <span v-if="b.late" class="red-badge">⏰ تسوية {{ monthName(b.dueMonth!) }} متأخرة</span>
            <span v-if="b.changedAfterApproval" class="red-badge">⚠ تغيّر رصيد الدفاتر بعد الاعتماد</span>
          </div>
          <div class="racts">
            <RouterLink v-if="b.last && b.last.status !== 'approved'" class="btn btn-primary btn-sm" :to="`/accounting/bank-recs/${b.last.id}`">فتح تسوية {{ monthName(b.last.month) }}</RouterLink>
            <button v-else-if="data.can.prepare && b.canCreate && b.isActive" class="btn btn-primary btn-sm" @click="openCreate(b)">
              {{ b.started ? `بدء تسوية ${monthName(b.dueMonth!)}` : 'بدء أول تسوية' }}
            </button>
            <button v-if="b.history.length" class="btn btn-sm" @click="expanded = expanded === b.id ? null : b.id">السجل ({{ b.history.length }})</button>
          </div>
          <div v-if="expanded === b.id" class="table-wrap">
            <table class="table">
              <thead><tr><th>الشهر</th><th>الحالة</th><th>رصيد الكشف</th><th>رصيد الدفاتر</th><th>المعتمد</th></tr></thead>
              <tbody>
                <tr v-for="h in b.history" :key="h.id" class="ac-row-click" @click="router.push(`/accounting/bank-recs/${h.id}`)">
                  <td>{{ monthName(h.month) }}</td>
                  <td><span class="pm-pill" :style="{ '--c': STATUS_COLOR[h.status] }">{{ h.statusLabel }}</span></td>
                  <td class="ac-num">{{ h.statementClosing === null ? '—' : money(h.statementClosing) }}</td>
                  <td class="ac-num">{{ h.bookClosing === null ? '—' : money(h.bookClosing) }}</td>
                  <td>{{ h.approvedByName ?? '—' }}<span v-if="h.approvedAt" class="pm-muted">{{ dt(h.approvedAt) }}</span></td>
                </tr>
              </tbody>
            </table>
          </div>
        </article>
        <div v-if="!data.banks.length" class="card ac-empty-state" style="grid-column: 1 / -1">
          <div class="ic">🏦</div><h3>لا توجد حسابات بنكية</h3>
          <p class="pm-muted">أضف الحسابات البنكية من <RouterLink class="pm-link" to="/accounting/banks">البنوك والنقدية</RouterLink> لتبدأ تسوياتها.</p>
        </div>
      </div>
    </template>

    <div v-if="show" class="modal-backdrop" @click.self="show = null">
      <form class="card modal" @submit.prevent="create">
        <h2>{{ show.started ? `تسوية ${monthName(show.dueMonth!)}` : 'أول تسوية' }}: {{ show.name }}</h2>
        <template v-if="!show.started">
          <p class="pm-muted">اختر الشهر الذي تبدأ منه التسويات، واكتب رصيد الحساب في كشف البنك في بداية هذا الشهر. البنود المعلقة قبل البداية (مثل شيكات لم تُصرف) تضيفها بعد الإنشاء كبنود افتتاحية.</p>
          <label class="field"><span>شهر أول تسوية</span><input v-model="form.month" type="month" class="input" :max="data!.currentMonth" required /></label>
          <label class="field"><span>رصيد الكشف في بداية الشهر</span><input v-model.number="form.statementOpening" type="number" step="0.01" class="input ac-code" required /></label>
        </template>
        <p v-else class="pm-muted">تُرحَّل البنود غير المطابقة من التسوية السابقة كما هي، ويُؤخذ الرصيد الافتتاحي من ختام التسوية السابقة.</p>
        <label class="field"><span>رصيد الكشف في نهاية الشهر (يمكن كتابته لاحقًا)</span><input v-model.number="form.statementClosing" type="number" step="0.01" class="input ac-code" /></label>
        <div class="modal-actions"><button class="btn btn-primary" :disabled="busy">إنشاء التسوية</button><button type="button" class="btn" @click="show = null">إلغاء</button></div>
      </form>
    </div>

    <div v-if="showCfg" class="modal-backdrop" @click.self="showCfg = false">
      <form class="card modal" @submit.prevent="saveCfg">
        <h2>إعدادات التسويات البنكية</h2>
        <div class="field-row">
          <label class="field"><span>فرق الأيام في المطابقة الآلية</span><input v-model.number="cfg.matchDays" type="number" min="0" max="31" class="input" /></label>
          <label class="field"><span>تأخر التسوية بعد نهاية الشهر (أيام)</span><input v-model.number="cfg.lateDays" type="number" min="0" max="365" class="input" /></label>
          <label class="field"><span>البند المعلق القديم (أيام)</span><input v-model.number="cfg.staleItemDays" type="number" min="1" class="input" /></label>
          <label class="field"><span>الشيك المتقادم (أيام)</span><input v-model.number="cfg.staleChequeDays" type="number" min="1" class="input" /></label>
        </div>
        <label class="check"><input v-model="cfg.allowSelfApproval" type="checkbox" /> يسمح لمن أعدّ التسوية أن يعتمدها بنفسه</label>
        <p class="pm-muted">عند إلغاء هذا الخيار يجب أن يعتمد التسوية مستخدم آخر غير من أعدّها.</p>
        <label class="field"><span>عند إغلاق شهر فيه بنك لم تُعتمد تسويته</span>
          <select v-model="cfg.monthClose" class="input"><option value="warn">تنبيه فقط</option><option value="block">منع الإغلاق</option></select>
        </label>
        <div class="modal-actions"><button class="btn btn-primary" :disabled="busy">حفظ</button><button type="button" class="btn" @click="showCfg = false">إلغاء</button></div>
      </form>
    </div>
  </div>
</template>

<style scoped>
.rec-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(320px, 1fr)); gap: 16px; }
.rcard { padding: 18px; display: flex; flex-direction: column; gap: 10px; animation: pm-rise .5s var(--ease) both; position: relative; overflow: hidden; transition: transform .25s var(--ease), box-shadow .25s; }
.rcard:hover { transform: translateY(-3px); box-shadow: 0 18px 40px rgba(15,118,110,.14); }
.rcard::before { content: ''; position: absolute; inset-inline-start: 0; top: 0; bottom: 0; width: 4px; background: linear-gradient(#14b8a6, #0f766e); }
.rcard.late::before, .rcard.flag::before { background: linear-gradient(#f87171, #b91c1c); box-shadow: 0 0 16px rgba(239,68,68,.6); }
.rcard header { display: flex; justify-content: space-between; gap: 10px; align-items: flex-start; }
.rcard h3 { margin: 0; font-size: 1.05rem; }
.rcard p { margin: 0; }
.glow-dot { width: 12px; height: 12px; border-radius: 50%; background: var(--c); box-shadow: 0 0 0 4px color-mix(in srgb, var(--c) 20%, transparent), 0 0 14px var(--c); animation: dot 2.4s ease-in-out infinite; flex: 0 0 12px; }
@keyframes dot { 50% { box-shadow: 0 0 0 7px color-mix(in srgb, var(--c) 10%, transparent), 0 0 22px var(--c); } }
.rbal { display: flex; justify-content: space-between; align-items: baseline; padding: 10px 12px; border-radius: 12px; background: var(--surface-2); }
.rbal span { color: var(--muted); font-size: .84rem; }
.rlast { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; font-size: .88rem; }
.rbadges { display: flex; gap: 6px; flex-wrap: wrap; }
.red-badge { font-size: .76rem; font-weight: 600; color: #b91c1c; background: #fef2f2; border: 1px solid #fecaca; padding: 2px 10px; border-radius: 99px; animation: ac-pulse 2.4s ease-in-out infinite; }
.racts { display: flex; gap: 8px; flex-wrap: wrap; margin-top: auto; }
.check { display: flex; gap: 8px; align-items: center; margin-top: 6px; }
</style>
