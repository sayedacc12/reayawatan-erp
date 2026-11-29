<script setup lang="ts">
/**
 * شاشة التسوية البنكية: كشف التسوية في الأعلى، ثم عمودا كشف البنك والدفاتر للمطابقة.
 * التسوية لا تُنشئ أي قيد؛ زر «إنشاء سند» يفتح مسودة سند عادي تمر بمراحل اعتماد السندات.
 */
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { api, downloadProtectedFile, openProtectedFile } from '../../../api';
import { useSession } from '../../../stores/session';
import { useToast } from '../../../stores/toast';
import VoucherForm from '../components/VoucherForm.vue';
import { dt, money, monthName, sar } from '../lib';
import '../../projects/projects.css';
import '../acc.css';

interface Line {
  id: string; side: 'bank' | 'book'; origin: string; originLabel: string; lineDate: string; description: string; reference: string | null; amount: number;
  matchGroup: string | null; matchKind: string | null; category: string | null; categoryLabel: string | null; note: string | null; originMonth: string;
  ageDays: number; stale: boolean; staleCheque: boolean; entryId: string | null; entryNo: number | null; voucherId: string | null;
  voucher: { kind: string; serial: number; method: string; noCompletionDoc: boolean } | null; suggestion: { voucherId: string; serial: number; party: string } | null;
  editable: boolean; removable: boolean;
}
interface Totals {
  statementOpening: number; statementClosing: number | null; statementMoves: number; statementGap: number | null; bookOpening: number; book: number; liveBook: number;
  openBook: number; openBank: number; adjustedBank: number | null; adjustedBook: number; difference: number | null; continuityGap: number; prevClosing: number | null;
  bookItems: { category: string | null; label: string; amount: number }[]; bankItems: { category: string | null; label: string; amount: number }[];
  counts: { lines: number; matched: number; openBook: number; openBank: number; groups: number };
}
interface Rec {
  id: string; month: string; seq: number; isFirst: boolean; periodStart: string; periodEnd: string; status: string; statusLabel: string; note: string | null;
  bank: { id: string; name: string; bankName: string | null; accountNumber: string | null };
  preparedByName: string; submittedByName: string | null; submittedAt: string | null; approvedByName: string | null; approvedAt: string | null;
  totals: Totals; flags: { level: 'red' | 'amber'; code: string; text: string }[]; blockers: string[]; lines: Line[];
  completing: { id: string; serial: number; party: string; amount: number; date: string }[];
  categories: { value: string; label: string; side: 'bank' | 'book' | 'any' }[];
  files: { id: string; name: string; size: number; uploadedByName: string; at: string }[];
  actions: { id: string; action: string; label: string; note: string | null; actorName: string; at: string }[];
  config: { matchDays: number; staleItemDays: number; staleChequeDays: number; allowSelfApproval: boolean };
  can: { edit: boolean; submit: boolean; approve: boolean; selfApprovalBlocked: boolean; return: boolean; reopen: boolean; remove: boolean; attach: boolean; receipts: boolean; payments: boolean; reports: boolean };
}
interface ImportResult { status: 'complete' | 'rejected'; statusLabel: string; imported: number; rows: number; errors: { row: number; message: string }[]; rec: Rec }

const props = defineProps<{ id: string }>();
const router = useRouter();
const session = useSession();
const toast = useToast();
const r = ref<Rec | null>(null);
const error = ref('');
const busy = ref(false);
const base = computed(() => `/accounting/bank-recs/${props.id}`);
async function load() {
  try {
    r.value = await api<Rec>(base.value);
    head.statementOpening = r.value.totals.statementOpening;
    head.statementClosing = r.value.totals.statementClosing;
  } catch (e) {
    error.value = (e as Error).message;
  }
}
onMounted(load);
watch(() => props.id, load);

async function call(path: string, method: string, body: unknown, msg: string) {
  busy.value = true;
  try {
    r.value = await api<Rec>(`${base.value}${path}`, { method, json: body ?? {} });
    head.statementOpening = r.value.totals.statementOpening;
    head.statementClosing = r.value.totals.statementClosing;
    selected.value = new Set();
    if (msg) toast.success(msg);
    return true;
  } catch (e) {
    toast.error((e as Error).message);
    return false;
  } finally {
    busy.value = false;
  }
}

// الأرصدة
const head = reactive({ statementOpening: 0 as number, statementClosing: null as number | null });
const saveHead = () => call('', 'PATCH', { statementOpening: head.statementOpening, statementClosing: head.statementClosing === ('' as unknown) ? null : head.statementClosing }, 'حُفظت أرصدة الكشف');

// البنود
const view = ref<'open' | 'all' | 'matched'>('open');
const visible = (side: 'bank' | 'book') => (r.value?.lines ?? []).filter((l) => l.side === side && (view.value === 'all' || (view.value === 'open' ? !l.matchGroup : !!l.matchGroup)));
const bankLines = computed(() => visible('bank'));
const bookLines = computed(() => visible('book'));
const GROUP_COLORS = ['#0ea5e9', '#8b5cf6', '#14b8a6', '#f59e0b', '#ec4899', '#22c55e', '#6366f1', '#ef4444'];
const groupColor = computed(() => {
  const m = new Map<string, string>();
  for (const l of r.value?.lines ?? []) if (l.matchGroup && !m.has(l.matchGroup)) m.set(l.matchGroup, GROUP_COLORS[m.size % GROUP_COLORS.length]);
  return m;
});
const cats = (side: 'bank' | 'book') => (r.value?.categories ?? []).filter((c) => c.side === side || c.side === 'any');

// المطابقة اليدوية
const selected = ref(new Set<string>());
function toggle(l: Line) {
  if (!r.value?.can.edit || l.matchGroup) return;
  const s = new Set(selected.value);
  if (s.has(l.id)) s.delete(l.id); else s.add(l.id);
  selected.value = s;
}
const selSum = computed(() => {
  const ls = (r.value?.lines ?? []).filter((l) => selected.value.has(l.id));
  const c = (side: string) => Math.round(ls.filter((l) => l.side === side).reduce((s, l) => s + l.amount * 100, 0)) / 100;
  return { n: ls.length, bank: c('bank'), book: c('book') };
});
const canMatch = computed(() => selSum.value.n >= 2 && selSum.value.bank === selSum.value.book);
const match = () => call('/match', 'POST', { lineIds: [...selected.value] }, 'تمت المطابقة');
const unmatch = (g: string) => call('/unmatch', 'POST', { group: g }, 'فُكت المطابقة');

async function setCategory(l: Line, category: string) {
  let note = l.note;
  if (category === 'other' && !note) {
    note = prompt('اكتب سبب البند:');
    if (!note) return;
  }
  await call(`/lines/${l.id}`, 'PATCH', { category: category || null, note }, '');
}
async function setNote(l: Line) {
  const note = prompt('ملاحظة على البند:', l.note ?? '');
  if (note === null) return;
  await call(`/lines/${l.id}`, 'PATCH', { note: note || null }, 'حُفظت الملاحظة');
}
const removeLine = (l: Line) => confirm('حذف هذه الحركة؟') && call(`/lines/${l.id}`, 'DELETE', undefined, 'حُذفت الحركة');

// إضافة حركة كشف أو بند افتتاحي
const add = reactive({ show: false, origin: 'statement' as 'statement' | 'opening', side: 'book' as 'bank' | 'book', lineDate: '', description: '', reference: '', dir: 'in' as 'in' | 'out', amount: null as number | null, category: '' });
function openAdd(origin: 'statement' | 'opening') {
  Object.assign(add, { show: true, origin, side: 'book', lineDate: origin === 'statement' ? r.value!.periodStart : '', description: '', reference: '', dir: 'out', amount: null, category: '' });
}
async function saveAdd() {
  const amount = Math.abs(Number(add.amount ?? 0)) * (add.dir === 'in' ? 1 : -1);
  const ok = await call('/lines', 'POST', {
    origin: add.origin, side: add.origin === 'opening' ? add.side : undefined, lineDate: add.lineDate, description: add.description,
    reference: add.reference || null, amount, category: add.category || null,
  }, add.origin === 'statement' ? 'أُضيفت حركة الكشف' : 'أُضيف البند الافتتاحي');
  if (ok) add.show = false;
}

// استيراد Excel وملف الكشف
const importResult = ref<ImportResult | null>(null);
async function pickImport(e: Event) {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  if (!confirm('استبدال كل حركات الكشف غير المطابقة في هذه التسوية بحركات الملف؟')) return;
  busy.value = true;
  try {
    const fd = new FormData();
    fd.append('file', file);
    const res = await api<ImportResult>(`${base.value}/import`, { method: 'POST', body: fd });
    importResult.value = res;
    r.value = res.rec;
    if (res.status === 'complete') toast.success(`استُورد ${res.imported} حركة`); else toast.error('رُفض الملف: صحح الأخطاء ثم ارفعه مرة أخرى');
  } catch (err) {
    toast.error((err as Error).message);
  } finally {
    busy.value = false;
  }
}
const template = () => downloadProtectedFile('/accounting/bank-recs/import-template', 'نموذج كشف البنك.xlsx').catch((e) => toast.error((e as Error).message));
async function pickFile(e: Event) {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  busy.value = true;
  try {
    const fd = new FormData();
    fd.append('file', file);
    r.value = await api<Rec>(`${base.value}/files`, { method: 'POST', body: fd });
    toast.success('أُرفق ملف الكشف');
  } catch (err) {
    toast.error((err as Error).message);
  } finally {
    busy.value = false;
  }
}
const openFile = (id: string) => openProtectedFile(`${base.value}/files/${id}`).catch((e) => toast.error((e as Error).message));
const removeFile = (id: string) => confirm('حذف الملف؟') && call(`/files/${id}`, 'DELETE', undefined, 'حُذف الملف');

// دورة الاعتماد
const submit = () => confirm('رفع التسوية للاعتماد؟ لن تُعدّل بعدها إلا إذا أُعيدت للتعديل.') && call('/submit', 'POST', {}, 'رُفعت التسوية للاعتماد');
const approve = () => confirm('اعتماد التسوية وقفلها؟ تُرحَّل بنودها المعلقة إلى تسوية الشهر التالي كبنود فقط، دون أي قيد.') && call('/approve', 'POST', {}, 'اعتُمدت التسوية وقُفلت');
function returnRec() {
  const reason = prompt('سبب إعادة التسوية للتعديل:');
  if (reason) call('/return', 'POST', { reason }, 'أُعيدت التسوية للتعديل');
}
function reopen() {
  const reason = prompt('سبب إعادة فتح التسوية المعتمدة:');
  if (reason) call('/reopen', 'POST', { reason }, 'أُعيد فتح التسوية');
}
async function remove() {
  if (!confirm('حذف مسودة التسوية بكل بنودها؟')) return;
  try {
    await api(base.value, { method: 'DELETE' });
    toast.success('حُذفت المسودة');
    router.push('/accounting/bank-recs');
  } catch (e) {
    toast.error((e as Error).message);
  }
}
const print = () => router.push({ path: '/accounting/reports', query: { r: 'accounting.bank-rec', f_recId: props.id } });

// إنشاء سند عادي لبند في البنك لم يُسجل (رسوم، عوائد، تحويل وارد)
const voucherFor = ref<Line | null>(null);
const voucherKind = computed(() => (voucherFor.value && voucherFor.value.amount > 0 ? 'receipt' : 'payment'));
function voucherSaved(v: { id: string; serial: number }) {
  voucherFor.value = null;
  toast.success(`أُنشئت مسودة السند رقم ${v.serial}. بعد اعتماده وترحيله اضغط «تحديث حركات الدفاتر» لتتم المطابقة`);
}
const canVoucher = (l: Line) => r.value?.can.edit && l.side === 'bank' && !l.matchGroup && !l.suggestion && (l.amount > 0 ? r.value.can.receipts : r.value.can.payments);

const diffOk = computed(() => r.value?.totals.difference === 0);
const STATUS_COLOR: Record<string, string> = { draft: '#64748b', pending: '#6366f1', returned: '#f59e0b', approved: '#10b981' };
</script>

<template>
  <div v-if="error" class="alert alert-error">{{ error }}</div>
  <div v-else-if="r">
    <section class="pm-hero ac-hero no-print">
      <div>
        <p class="pm-kicker"><RouterLink to="/accounting/bank-recs" style="color: inherit">التسويات البنكية</RouterLink> ‹ {{ r.bank.name }}</p>
        <h1>تسوية {{ monthName(r.month) }}</h1>
        <p class="pm-sub">
          <span class="pm-pill" :style="{ '--c': STATUS_COLOR[r.status], background: 'rgba(255,255,255,.9)' }">{{ r.statusLabel }}</span>
          <span v-if="r.isFirst"> · أول تسوية لهذا البنك</span> · التسوية رقم {{ r.seq }} · {{ r.periodStart }} إلى {{ r.periodEnd }}
        </p>
      </div>
      <div class="pm-actions">
        <button v-if="r.can.edit" class="btn ac-ghost" :disabled="busy" @click="call('/refresh', 'POST', {}, 'حُدّثت حركات الدفاتر')">تحديث حركات الدفاتر</button>
        <button v-if="r.can.edit" class="btn ac-ghost" :disabled="busy" @click="call('/auto-match', 'POST', {}, 'تمت المطابقة الآلية')">مطابقة آلية</button>
        <button v-if="r.can.edit" class="btn ac-glow" :disabled="busy || !r.can.submit" :title="r.blockers.join('\n')" @click="submit">رفع للاعتماد</button>
        <button v-if="r.can.approve" class="btn ac-glow" :disabled="busy" @click="approve">اعتماد وقفل</button>
        <button v-if="r.can.return" class="btn ac-ghost" :disabled="busy" @click="returnRec">إعادة للتعديل</button>
        <button v-if="r.can.reopen" class="btn ac-ghost" :disabled="busy" @click="reopen">إعادة فتح</button>
        <button v-if="r.can.remove" class="btn ac-ghost" :disabled="busy" @click="remove">حذف المسودة</button>
        <button v-if="r.can.reports" class="btn ac-ghost" @click="print">طباعة كشف التسوية</button>
      </div>
    </section>

    <div v-if="r.can.selfApprovalBlocked" class="ac-warn">أنت من أعدّ هذه التسوية أو رفعها، والإعدادات تتطلب أن يعتمدها مستخدم آخر.</div>
    <div v-if="r.status === 'approved'" class="lockbar">🔒 معتمدة ومقفلة. اعتمدها {{ r.approvedByName }} في {{ dt(r.approvedAt) }}. لا تُعدّل إلا بإعادة فتحها (آخر تسوية فقط).</div>

    <!-- كشف التسوية -->
    <section class="card pm-panel recbox">
      <div class="col">
        <h3>جانب البنك</h3>
        <label class="row"><span>رصيد الكشف في بداية الشهر</span>
          <input v-if="r.can.edit" v-model.number="head.statementOpening" type="number" step="0.01" class="input ac-code" @change="saveHead" />
          <b v-else class="ac-num">{{ money(r.totals.statementOpening) }}</b>
        </label>
        <p v-if="r.totals.prevClosing !== null" class="pm-muted">ختام التسوية السابقة: {{ money(r.totals.prevClosing) }}</p>
        <div class="row"><span>+ حركات الكشف خلال الشهر</span><b class="ac-num">{{ money(r.totals.statementMoves) }}</b></div>
        <label class="row strong"><span>رصيد الكشف في نهاية الشهر</span>
          <input v-if="r.can.edit" v-model.number="head.statementClosing" type="number" step="0.01" class="input ac-code" placeholder="اكتبه من الكشف" @change="saveHead" />
          <b v-else class="ac-num">{{ r.totals.statementClosing === null ? '—' : money(r.totals.statementClosing) }}</b>
        </label>
        <div v-for="c in r.totals.bookItems" :key="'b' + c.category" class="row sub"><span>± {{ c.label }}</span><b class="ac-num">{{ money(c.amount) }}</b></div>
        <div class="row total"><span>رصيد البنك المعدّل</span><b class="ac-num">{{ r.totals.adjustedBank === null ? '—' : money(r.totals.adjustedBank) }}</b></div>
      </div>
      <div :class="['diff', { ok: diffOk, bad: r.totals.difference !== null && !diffOk }]">
        <span>الفرق</span>
        <strong>{{ r.totals.difference === null ? '—' : money(r.totals.difference) }}</strong>
        <small>{{ diffOk ? 'متطابقة ✓' : r.totals.difference === null ? 'اكتب رصيد الكشف' : 'غير متطابقة' }}</small>
        <small class="pm-muted">{{ r.totals.counts.groups }} مطابقة · {{ r.totals.counts.openBank + r.totals.counts.openBook }} بند معلق</small>
      </div>
      <div class="col">
        <h3>جانب الدفاتر</h3>
        <div v-if="r.isFirst" class="row"><span>رصيد الدفاتر قبل أول تسوية</span><b class="ac-num">{{ money(r.totals.bookOpening) }}</b></div>
        <div class="row strong"><span>رصيد حساب البنك في الدفاتر</span><b class="ac-num">{{ money(r.totals.book) }}</b></div>
        <p v-if="r.status === 'approved' && r.totals.liveBook !== r.totals.book" class="red-text">الرصيد الحالي في الدفاتر: {{ money(r.totals.liveBook) }}</p>
        <div v-for="c in r.totals.bankItems" :key="'k' + c.category" class="row sub"><span>± {{ c.label }}</span><b class="ac-num">{{ money(c.amount) }}</b></div>
        <div class="row total"><span>رصيد الدفاتر المعدّل</span><b class="ac-num">{{ money(r.totals.adjustedBook) }}</b></div>
      </div>
    </section>

    <div v-if="r.flags.length" class="flags">
      <div v-for="f in r.flags" :key="f.code" :class="['flag', f.level]">{{ f.level === 'red' ? '⛔' : '⚠' }} {{ f.text }}</div>
    </div>

    <section v-if="r.completing.length" class="card pm-panel">
      <h2>سندات صرف على هذا البنك بانتظار إتمام الصرف <span class="pm-tag">لا قيد لها بعد</span></h2>
      <p class="pm-muted">إذا ظهر الخصم في كشف البنك فأكمل صرف السند بإرفاق مستند البنك، ثم اضغط «تحديث حركات الدفاتر» لتتم المطابقة.</p>
      <div class="chips">
        <RouterLink v-for="v in r.completing" :key="v.id" class="vchip" :to="`/accounting/vouchers/${v.id}`">سند صرف {{ v.serial }} · {{ v.party }} · <b>{{ money(v.amount) }}</b> · {{ v.date }}</RouterLink>
      </div>
    </section>

    <!-- الأدوات -->
    <div class="ac-toolbar no-print">
      <div class="ac-switch">
        <button :class="{ on: view === 'open' }" @click="view = 'open'">غير المطابقة</button>
        <button :class="{ on: view === 'matched' }" @click="view = 'matched'">المطابقة</button>
        <button :class="{ on: view === 'all' }" @click="view = 'all'">الكل</button>
      </div>
      <span class="grow" />
      <template v-if="r.can.edit">
        <button class="btn btn-sm" @click="openAdd('statement')">+ حركة كشف</button>
        <button v-if="r.isFirst" class="btn btn-sm" @click="openAdd('opening')">+ بند افتتاحي</button>
        <label class="btn btn-sm">رفع الكشف من Excel<input type="file" accept=".xlsx" hidden @change="pickImport" /></label>
        <button class="btn btn-sm" @click="template">نموذج Excel</button>
      </template>
    </div>

    <div v-if="importResult && importResult.status === 'rejected'" class="ac-warn">
      <div style="flex: 1"><b>رُفض الملف ({{ importResult.errors.length }} خطأ في {{ importResult.rows }} سطر). لم يُستورد شيء.</b>
        <ul class="errs"><li v-for="e in importResult.errors.slice(0, 20)" :key="e.row">السطر {{ e.row }}: {{ e.message }}</li></ul>
      </div>
      <button class="btn btn-sm" @click="importResult = null">إخفاء</button>
    </div>

    <div v-if="selSum.n" :class="['selbar', { ok: canMatch }]">
      <span>المحدد: {{ selSum.n }} بند · البنك {{ money(selSum.bank) }} · الدفاتر {{ money(selSum.book) }}</span>
      <span v-if="!canMatch && selSum.n >= 2" class="pm-muted">المجموعان يجب أن يتساويا</span>
      <button class="btn btn-primary btn-sm" :disabled="!canMatch || busy" @click="match">مطابقة المحدد</button>
      <button class="btn btn-sm" @click="selected = new Set()">إلغاء التحديد</button>
    </div>

    <div class="ac-split">
      <section v-for="side in (['bank', 'book'] as const)" :key="side" class="card pm-panel">
        <h2>{{ side === 'bank' ? 'كشف البنك' : 'دفاتر الجمعية (حساب البنك)' }}
          <span class="pm-tag">{{ side === 'bank' ? r.totals.counts.openBank : r.totals.counts.openBook }} غير مطابق</span></h2>
        <div class="lines">
          <div v-for="l in (side === 'bank' ? bankLines : bookLines)" :key="l.id"
            :class="['line', { sel: selected.has(l.id), matched: !!l.matchGroup, stale: l.stale || l.staleCheque, pick: r.can.edit && !l.matchGroup }]"
            :style="l.matchGroup ? { '--g': groupColor.get(l.matchGroup) } : {}" @click="toggle(l)">
            <div class="l1">
              <span class="ac-code date">{{ l.lineDate }}</span>
              <span class="desc">{{ l.description }}</span>
              <b :class="['ac-num', l.amount >= 0 ? 'ac-dr' : 'ac-cr']">{{ money(l.amount) }}</b>
            </div>
            <div class="l2">
              <span v-if="l.reference" class="pm-tag ac-code">{{ l.reference }}</span>
              <span v-if="l.origin !== 'statement' && l.origin !== 'ledger'" :class="['pm-tag', { warn: l.origin === 'reversal' || l.origin === 'drift' }]">{{ l.originLabel }}<template v-if="l.origin === 'carried'"> من {{ monthName(l.originMonth) }}</template></span>
              <RouterLink v-if="l.voucherId && l.voucher" class="pm-tag" :to="`/accounting/vouchers/${l.voucherId}`" @click.stop>{{ l.voucher.kind === 'receipt' ? 'سند قبض' : 'سند صرف' }} {{ l.voucher.serial }}</RouterLink>
              <RouterLink v-else-if="l.entryId" class="pm-tag" :to="`/accounting/entries/${l.entryId}`" @click.stop>قيد {{ l.entryNo }}</RouterLink>
              <span v-if="l.voucher?.noCompletionDoc" class="pm-tag warn">⊘ بلا مستند إتمام صرف: المطابقة هي التأكيد البنكي</span>
              <span v-if="l.staleCheque" class="red-pill">شيك متقادم ({{ l.ageDays }} يومًا)</span>
              <span v-else-if="l.stale" class="red-pill">معلق منذ {{ l.ageDays }} يومًا</span>
              <span v-if="l.matchGroup" class="mchip" :style="{ '--g': groupColor.get(l.matchGroup) }">{{ l.matchKind === 'auto' ? 'مطابقة آلية' : 'مطابقة يدوية' }}
                <button v-if="r.can.edit" class="x" title="فك المطابقة" @click.stop="unmatch(l.matchGroup)">✕</button></span>
            </div>
            <div v-if="l.suggestion" class="sugg" @click.stop>🏦 هذا الخصم يخص <RouterLink class="pm-link" :to="`/accounting/vouchers/${l.suggestion.voucherId}`">سند الصرف رقم {{ l.suggestion.serial }}</RouterLink> ({{ l.suggestion.party }}) بانتظار إتمام الصرف</div>
            <div v-if="!l.matchGroup" class="l3" @click.stop>
              <select v-if="r.can.edit" class="input input-sm" :value="l.category ?? ''" @change="setCategory(l, ($event.target as HTMLSelectElement).value)">
                <option value="">— صنّف البند —</option>
                <option v-for="c in cats(l.side)" :key="c.value" :value="c.value">{{ c.label }}</option>
              </select>
              <span v-else class="pm-muted">{{ l.categoryLabel ?? 'غير مصنف' }}</span>
              <button v-if="r.can.edit" class="btn btn-sm" @click="setNote(l)">{{ l.note ? '✎ ملاحظة' : '+ ملاحظة' }}</button>
              <button v-if="canVoucher(l)" class="btn btn-sm" @click="voucherFor = l">إنشاء سند</button>
              <button v-if="l.removable" class="btn btn-sm" @click="removeLine(l)">حذف</button>
            </div>
            <p v-if="l.note" class="note">📝 {{ l.note }}</p>
          </div>
          <p v-if="!(side === 'bank' ? bankLines : bookLines).length" class="pm-empty">لا توجد بنود</p>
        </div>
      </section>
    </div>

    <div class="ac-split">
      <section class="card pm-panel">
        <h2>ملف كشف البنك الأصلي <label v-if="r.can.attach" class="btn btn-sm">إرفاق PDF أو صورة<input type="file" accept=".pdf,image/*" hidden @change="pickFile" /></label></h2>
        <ul class="files">
          <li v-for="f in r.files" :key="f.id"><a class="pm-link" href="#" @click.prevent="openFile(f.id)">📄 {{ f.name }}</a> <span class="pm-muted">{{ f.uploadedByName }} · {{ dt(f.at) }}</span>
            <button v-if="r.can.edit" class="btn btn-sm" @click="removeFile(f.id)">حذف</button></li>
        </ul>
        <p v-if="!r.files.length" class="pm-empty">لم يُرفق ملف الكشف بعد</p>
        <p class="pm-muted">أعدّها: {{ r.preparedByName }}<template v-if="r.submittedByName"> · رفعها: {{ r.submittedByName }} ({{ dt(r.submittedAt) }})</template></p>
      </section>
      <section class="card pm-panel">
        <h2>سجل الإجراءات</h2>
        <ul class="hist">
          <li v-for="a in r.actions" :key="a.id"><b>{{ a.label }}</b> · {{ a.actorName }} <span class="pm-muted">{{ dt(a.at) }}</span><div v-if="a.note" class="pm-muted">{{ a.note }}</div></li>
        </ul>
      </section>
    </div>

    <div v-if="add.show" class="modal-backdrop" @click.self="add.show = false">
      <form class="card modal" @submit.prevent="saveAdd">
        <h2>{{ add.origin === 'statement' ? 'حركة من كشف البنك' : 'بند افتتاحي معلق قبل أول تسوية' }}</h2>
        <label v-if="add.origin === 'opening'" class="field"><span>الجهة</span>
          <select v-model="add.side" class="input"><option value="book">في الدفاتر ولم يظهر في البنك (مثل شيك لم يُصرف)</option><option value="bank">في البنك ولم يُسجل في الدفاتر (مثل رسوم)</option></select>
        </label>
        <div class="field-row">
          <label class="field"><span>التاريخ</span><input v-model="add.lineDate" type="date" class="input" :min="add.origin === 'statement' ? r.periodStart : undefined" :max="add.origin === 'statement' ? r.periodEnd : undefined" required /></label>
          <label class="field"><span>النوع</span><select v-model="add.dir" class="input"><option value="in">إيداع (داخل للحساب)</option><option value="out">سحب (خارج من الحساب)</option></select></label>
          <label class="field"><span>المبلغ</span><input v-model.number="add.amount" type="number" step="0.01" min="0.01" class="input ac-code" required /></label>
        </div>
        <label class="field"><span>الوصف</span><input v-model="add.description" class="input" required minlength="2" maxlength="500" /></label>
        <label class="field"><span>المرجع (رقم الشيك أو الحوالة)</span><input v-model="add.reference" class="input ac-code" maxlength="120" /></label>
        <label v-if="add.origin === 'opening'" class="field"><span>التصنيف</span>
          <select v-model="add.category" class="input" required><option value="">اختر</option><option v-for="c in cats(add.side)" :key="c.value" :value="c.value">{{ c.label }}</option></select>
        </label>
        <div class="modal-actions"><button class="btn btn-primary" :disabled="busy">إضافة</button><button type="button" class="btn" @click="add.show = false">إلغاء</button></div>
      </form>
    </div>

    <div v-if="voucherFor" class="modal-backdrop" @click.self="voucherFor = null">
      <div class="modal modal-wide vmodal">
        <p class="ac-warn">التسوية لا تُنشئ قيدًا. هذا سند عادي يُحفظ مسودة ويمر بمراحل اعتماد السندات، وبعد ترحيله يُطابق مع البند.</p>
        <VoucherForm :kind="voucherKind" :org-name="session.user?.organizationName ?? ''"
          :initial="{ voucherDate: voucherFor.lineDate, amount: Math.abs(voucherFor.amount), cashAccountId: r.bank.id, purpose: voucherFor.description, partyName: r.bank.bankName ?? r.bank.name, methodRef: voucherFor.reference, method: 'transfer', noCompletionDoc: voucherKind === 'payment' }"
          @saved="voucherSaved" @close="voucherFor = null" />
      </div>
    </div>
  </div>
</template>

<style scoped>
.lockbar { margin-bottom: 14px; padding: 10px 14px; border-radius: 12px; background: #ecfdf5; color: #065f46; border: 1px solid #a7f3d0; font-weight: 600; }
.recbox { display: grid; grid-template-columns: 1fr auto 1fr; gap: 18px; align-items: stretch; margin-bottom: 14px; }
.recbox h3 { margin: 0 0 8px; font-size: .95rem; color: var(--muted); }
.col { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.row { display: flex; justify-content: space-between; align-items: center; gap: 10px; font-size: .9rem; }
.row .input { max-width: 180px; text-align: end; }
.row.strong { font-weight: 700; }
.row.sub { color: var(--muted); padding-inline-start: 10px; font-size: .84rem; }
.row.total { margin-top: auto; padding-top: 8px; border-top: 2px dashed var(--border); font-weight: 800; font-size: 1rem; }
.diff { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 4px; min-width: 170px; padding: 16px; border-radius: 18px;
  background: var(--surface-2); border: 2px solid var(--border); transition: all .4s var(--ease); }
.diff strong { font-size: 1.8rem; font-variant-numeric: tabular-nums; }
.diff.ok { border-color: #10b981; background: radial-gradient(circle at 50% 0, rgba(16,185,129,.22), transparent 70%), var(--surface); color: #047857; box-shadow: 0 0 28px rgba(16,185,129,.28); }
.diff.bad { border-color: #ef4444; background: radial-gradient(circle at 50% 0, rgba(239,68,68,.2), transparent 70%), var(--surface); color: #b91c1c; animation: ac-pulse 2.4s ease-in-out infinite; }
.red-text { color: #b91c1c; font-size: .82rem; margin: 0; }
.flags { display: grid; gap: 6px; margin-bottom: 14px; }
.flag { padding: 9px 14px; border-radius: 12px; font-size: .88rem; animation: pm-rise .4s var(--ease) both; }
.flag.red { background: #fef2f2; color: #991b1b; border: 1px solid #fecaca; }
.flag.amber { background: #fffbeb; color: #92400e; border: 1px solid #fde68a; }
.chips { display: flex; gap: 8px; flex-wrap: wrap; }
.vchip { padding: 6px 12px; border-radius: 99px; background: #e0f2fe; color: #075985; font-size: .84rem; }
.selbar { position: sticky; top: 8px; z-index: 5; display: flex; gap: 10px; align-items: center; flex-wrap: wrap; padding: 10px 14px; margin-bottom: 12px; border-radius: 14px;
  background: var(--surface); border: 2px solid #f59e0b; box-shadow: var(--shadow); }
.selbar.ok { border-color: #10b981; box-shadow: 0 0 22px rgba(16,185,129,.3); }
.lines { display: grid; gap: 8px; max-height: 70vh; overflow-y: auto; padding: 2px; }
.line { border: 1px solid var(--border); border-radius: 12px; padding: 10px 12px; background: var(--surface); transition: all .2s var(--ease); }
.line.pick { cursor: pointer; }
.line.pick:hover { border-color: var(--primary); }
.line.sel { border-color: #f59e0b; box-shadow: 0 0 0 3px rgba(245,158,11,.25); background: #fffbeb; }
.line.matched { border-inline-start: 4px solid var(--g); opacity: .85; }
.line.stale { border-color: #fca5a5; }
.l1 { display: flex; gap: 10px; align-items: baseline; }
.l1 .date { font-size: .78rem; color: var(--muted); }
.l1 .desc { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.l2, .l3 { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; margin-top: 6px; }
.l3 .input-sm { width: auto; padding: 4px 8px; font-size: .82rem; }
.mchip { display: inline-flex; gap: 4px; align-items: center; font-size: .74rem; padding: 1px 8px; border-radius: 99px; color: var(--g); background: color-mix(in srgb, var(--g) 13%, transparent); }
.mchip .x { border: 0; background: none; cursor: pointer; color: inherit; font-size: .74rem; }
.red-pill { font-size: .74rem; padding: 1px 8px; border-radius: 99px; background: #fef2f2; color: #b91c1c; border: 1px solid #fecaca; }
.sugg { margin-top: 6px; padding: 6px 10px; border-radius: 10px; background: #e0f2fe; color: #075985; font-size: .82rem; }
.note { margin: 6px 0 0; font-size: .82rem; color: var(--muted); }
.errs { margin: 6px 0 0; padding-inline-start: 18px; font-size: .84rem; }
.files, .hist { list-style: none; margin: 0; padding: 0; display: grid; gap: 8px; }
.hist { max-height: 320px; overflow-y: auto; font-size: .86rem; }
.vmodal { padding: 0; }
.vmodal .ac-warn { margin: 12px; }
@media (max-width: 900px) { .recbox { grid-template-columns: 1fr; } .diff { order: -1; } }
</style>
