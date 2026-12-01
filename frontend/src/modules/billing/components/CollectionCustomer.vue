<script setup lang="ts">
/* eslint-disable @typescript-eslint/no-explicit-any */
import { computed, onMounted, ref } from 'vue';
import { api } from '../../../api';
import { useToast } from '../../../stores/toast';
import { AGING_COLOR, fmtDate, fmtDateTime, money, sar, today, waLink } from '../lib';

/** ملف تحصيل العميل: فواتيره المفتوحة وأقساطها، والمتابعات ووعود السداد، والتحصيل المجمع، والتذكير */
const props = defineProps<{ customerId: string; lk: any }>();
const emit = defineEmits<{ close: []; changed: [] }>();
const toast = useToast();
const c = ref<any>(null);
const busy = ref(false);
const pane = ref<'' | 'followup' | 'receipt'>('');
const fu = ref<any>({});
const rc = ref<any>({});
async function load() {
  try {
    c.value = await api(`/billing/collections/customers/${props.customerId}`);
  } catch (e) {
    toast.error((e as Error).message);
    emit('close');
  }
}
onMounted(load);

function openFollowup(kind = 'call', documentId = '') {
  fu.value = { kind, documentId, note: '', promiseDate: '', promiseAmount: null, nextDate: '' };
  pane.value = 'followup';
}
function openReceipt() {
  rc.value = { date: today(), method: 'transfer', cashAccountId: '', amount: Math.max(0, Math.round((c.value.total - c.value.pendingReceipts) * 100) / 100), note: '', manual: false, alloc: {} as Record<string, number> };
  pane.value = 'receipt';
}
const kinds = computed(() => Object.keys(props.lk?.followupKinds ?? {}).filter((k) => k !== 'reminder'));
const cashFor = computed(() => (props.lk?.cashAccounts ?? []).filter((x: any) => (rc.value.method === 'cash' ? x.kind === 'cash' : x.kind === 'bank')));
const allocSum = computed(() => Object.values(rc.value.alloc ?? {}).reduce((t: number, x: any) => t + Math.round(Number(x || 0) * 100), 0) / 100);

async function run(fn: () => Promise<any>, done: string) {
  busy.value = true;
  try {
    await fn();
    toast.success(done);
    pane.value = '';
    emit('changed');
  } catch (e) {
    toast.error((e as Error).message);
  } finally {
    busy.value = false;
  }
}
const saveFollowup = () => run(async () => {
  const x = fu.value;
  c.value = await api('/billing/collections/followups', {
    method: 'POST',
    json: {
      customerId: props.customerId, documentId: x.documentId || null, kind: x.kind, note: x.note,
      promiseDate: x.kind === 'promise' ? x.promiseDate || null : null, promiseAmount: x.kind === 'promise' && x.promiseAmount ? Number(x.promiseAmount) : null, nextDate: x.nextDate || null,
    },
  });
}, 'سُجلت المتابعة');
const closeFollowup = (id: string) => run(async () => { c.value = await api(`/billing/collections/followups/${id}/close`, { method: 'POST', json: {} }); }, 'أُغلقت المتابعة');
const saveReceipt = () => run(async () => {
  const x = rc.value;
  const allocations = x.manual ? Object.entries(x.alloc).filter(([, v]) => Number(v) > 0).map(([documentId, amount]) => ({ documentId, amount: Number(amount) })) : undefined;
  const r = await api<any>('/billing/collections/receipts', {
    method: 'POST',
    json: { customerId: props.customerId, date: x.date, method: x.method, cashAccountId: x.cashAccountId, amount: x.manual ? allocSum.value : Number(x.amount), note: x.note || null, allocations },
  });
  c.value = r.collection;
}, 'أُنشئت سندات القبض، وتمر بمراحل اعتمادها في النظام المالي');
const remind = (docId: string) => run(async () => {
  await api(`/billing/documents/${docId}/remind`, { method: 'POST', json: {} });
  await load();
}, 'أُرسل التذكير بالبريد');
const waFor = (d: any) => {
  const i = d.installments[0];
  return waLink(c.value.customer.phone, [`السلام عليكم ${c.value.customer.name}`, `نذكّركم بالفاتورة ${d.code} بتاريخ ${d.issueDate}.`,
    i ? `المستحق ${money(i.open)} ريال${i.daysOverdue ? ` (متأخر ${i.daysOverdue} يومًا)` : ` بتاريخ ${i.dueDate}`}.` : '', `المتبقي على الفاتورة ${money(d.outstanding)} ريال.`, 'شاكرين تعاونكم.'].filter(Boolean).join('\n'));
};
</script>

<template>
  <div class="modal-backdrop" @click.self="emit('close')">
    <div class="card modal" style="max-width: 980px; width: 100%">
      <template v-if="c">
        <div class="page-head" style="margin-bottom: 8px">
          <div>
            <h2 style="margin: 0">{{ c.customer.name }} <RouterLink class="pm-link" :to="`/billing/customers/${c.customer.id}`" style="font-size: .8rem">{{ c.customer.code }}</RouterLink></h2>
            <p class="pm-muted" style="margin: 2px 0 0; font-size: .84rem">
              <span v-if="c.customer.phone" class="pc-code">{{ c.customer.phone }}</span> <span v-if="c.customer.email" class="pc-code">· {{ c.customer.email }}</span>
              <template v-if="c.customer.paymentTermLabel"> · {{ c.customer.paymentTermLabel }}</template>
              <template v-if="c.customer.creditLimit !== null"> · حد الائتمان {{ sar(c.customer.creditLimit) }}</template>
            </p>
          </div>
          <div class="pc-inline">
            <button v-if="c.can.followup" class="btn" @click="openFollowup()">+ متابعة</button>
            <button v-if="c.can.followup" class="btn" @click="openFollowup('promise')">+ وعد بالسداد</button>
            <button v-if="c.can.receipt && c.total > c.pendingReceipts" class="btn btn-primary" @click="openReceipt">تحصيل دفعة</button>
            <button class="btn btn-ghost" @click="emit('close')">✕</button>
          </div>
        </div>
        <div class="bl-buckets">
          <div class="bl-bucket" :style="{ '--c': '#0369a1' }"><small>المستحق كله</small><b class="pc-num">{{ sar(c.total) }}</b><small v-if="c.pendingReceipts">{{ sar(c.pendingReceipts) }} في سندات قيد الاعتماد</small></div>
          <div v-for="b in c.buckets" :key="b.key" class="bl-bucket" :style="{ '--c': AGING_COLOR[b.key] }"><small>{{ b.label }}</small><b class="pc-num">{{ sar(b.amount) }}</b></div>
        </div>

        <form v-if="pane === 'followup'" class="card pm-panel" style="margin-bottom: 12px; background: var(--surface-2)" @submit.prevent="saveFollowup">
          <div class="pc-fields">
            <label class="field"><span>النوع</span><select v-model="fu.kind" class="input"><option v-for="k in kinds" :key="k" :value="k">{{ lk.followupKinds[k] }}</option></select></label>
            <label class="field"><span>الفاتورة (اختياري)</span><select v-model="fu.documentId" class="input"><option value="">كل الفواتير</option><option v-for="d in c.docs" :key="d.id" :value="d.id">{{ d.code }} · {{ sar(d.outstanding) }}</option></select></label>
            <template v-if="fu.kind === 'promise'">
              <label class="field"><span>تاريخ الوعد</span><input v-model="fu.promiseDate" type="date" class="input" :min="today()" required /></label>
              <label class="field"><span>المبلغ الموعود</span><input v-model.number="fu.promiseAmount" type="number" min="0.01" step="0.01" class="input" required /></label>
            </template>
            <label class="field"><span>المتابعة التالية (اختياري)</span><input v-model="fu.nextDate" type="date" class="input" :min="today()" /></label>
            <label class="field wide"><span>ما تم</span><textarea v-model="fu.note" class="input" rows="2" required minlength="2" maxlength="1000" placeholder="مثال: اتصلنا بالمحاسب ووعد بالتحويل بعد صرف الدفعة" /></label>
          </div>
          <div class="modal-actions" style="justify-content: flex-start"><button class="btn btn-primary" :disabled="busy">حفظ</button><button type="button" class="btn" @click="pane = ''">رجوع</button></div>
        </form>

        <form v-if="pane === 'receipt'" class="card pm-panel" style="margin-bottom: 12px; background: var(--surface-2)" @submit.prevent="saveReceipt">
          <p class="pm-muted" style="font-size: .84rem; margin-top: 0">دفعة واحدة من العميل تُوزع على فواتيره بسند قبض لكل فاتورة في النظام المالي. التوزيع التلقائي على الأقدم استحقاقًا، أو حدده بنفسك.</p>
          <div class="pc-fields">
            <label class="field"><span>التاريخ</span><input v-model="rc.date" type="date" class="input" :max="today()" required /></label>
            <label class="field"><span>الطريقة</span><select v-model="rc.method" class="input" @change="rc.cashAccountId = ''"><option value="transfer">تحويل بنكي</option><option value="card">شبكة (مدى)</option><option value="cash">نقدًا</option></select></label>
            <label class="field"><span>{{ rc.method === 'cash' ? 'الصندوق' : 'الحساب البنكي' }}</span><select v-model="rc.cashAccountId" class="input" required><option value="">اختر…</option><option v-for="x in cashFor" :key="x.id" :value="x.id">{{ x.name }}</option></select></label>
            <label v-if="!rc.manual" class="field"><span>المبلغ</span><input v-model.number="rc.amount" type="number" min="0.01" step="0.01" class="input" required /></label>
            <label class="field wide"><span>ملاحظة</span><input v-model="rc.note" class="input" maxlength="500" /></label>
          </div>
          <label class="pc-inline" style="margin: 8px 0"><input v-model="rc.manual" type="checkbox" /> توزيع يدوي على الفواتير</label>
          <table v-if="rc.manual" class="bl-lines">
            <thead><tr><th>الفاتورة</th><th>المتبقي</th><th>المبلغ من الدفعة</th></tr></thead>
            <tbody><tr v-for="d in c.docs" :key="d.id"><td class="pc-code">{{ d.code }}</td><td class="pc-num">{{ money(d.outstanding) }}</td><td><input v-model.number="rc.alloc[d.id]" type="number" min="0" step="0.01" class="input" style="width: 120px" /></td></tr></tbody>
            <tfoot><tr><td colspan="2">مجموع الدفعة</td><td class="pc-num">{{ sar(allocSum) }}</td></tr></tfoot>
          </table>
          <div class="modal-actions" style="justify-content: flex-start"><button class="btn btn-primary" :disabled="busy || (rc.manual && !allocSum)">إنشاء سندات القبض</button><button type="button" class="btn" @click="pane = ''">رجوع</button></div>
        </form>

        <h3 style="font-size: .95rem">الفواتير المفتوحة</h3>
        <div class="table-wrap">
          <table class="bl-lines">
            <thead><tr><th>الفاتورة</th><th>الإجمالي</th><th>المتبقي</th><th>الأقساط المفتوحة</th><th>المتأخر</th><th /></tr></thead>
            <tbody>
              <tr v-for="d in c.docs" :key="d.id">
                <td><RouterLink class="pm-link pc-code" :to="`/billing/invoices/${d.id}`">{{ d.code }}</RouterLink><small class="pm-muted" style="display: block">{{ fmtDate(d.issueDate) }}<template v-if="d.salespersonName"> · {{ d.salespersonName }}</template></small></td>
                <td class="pc-num">{{ money(d.total) }}</td>
                <td class="pc-num"><b>{{ money(d.outstanding) }}</b></td>
                <td style="font-size: .8rem">
                  <div v-for="i in d.installments" :key="i.no" :class="{ 'bl-cell-late': i.daysOverdue > 0 }">{{ d.installments.length > 1 || i.no > 1 ? `قسط ${i.no}: ` : '' }}{{ money(i.open) }} · {{ fmtDate(i.dueDate) }}<template v-if="i.daysOverdue"> (متأخر {{ i.daysOverdue }} يومًا)</template></div>
                </td>
                <td class="pc-num" :class="{ 'bl-cell-late': d.overdue > 0 }">{{ d.overdue ? money(d.overdue) : '—' }}</td>
                <td class="pc-inline" style="flex-wrap: nowrap">
                  <button v-if="c.can.followup && c.customer.email" class="btn btn-ghost" :disabled="busy" title="تذكير بالبريد" @click="remind(d.id)">✉</button>
                  <a v-if="c.customer.phone" class="btn btn-ghost" :href="waFor(d)" target="_blank" rel="noopener" title="تذكير بواتساب">واتساب</a>
                  <button v-if="c.can.followup" class="btn btn-ghost" title="متابعة على هذه الفاتورة" @click="openFollowup('call', d.id)">+</button>
                </td>
              </tr>
              <tr v-if="!c.docs.length"><td colspan="6" class="pc-empty">لا توجد فواتير مفتوحة على العميل.</td></tr>
            </tbody>
          </table>
        </div>

        <h3 style="font-size: .95rem; margin-top: 14px">سجل المتابعة</h3>
        <ul class="pc-log">
          <li v-for="f in c.followups" :key="f.id">
            <span>
              <b>{{ f.kindLabel }}</b> · {{ f.createdByName }} <small class="pm-muted">{{ fmtDateTime(f.createdAt) }}</small>
              <span v-if="f.promiseDate" :class="f.promiseBroken ? 'pc-flag' : 'pm-pill'" style="margin-inline-start: 6px; --c: #059669">وعد {{ sar(f.promiseAmount) }} في {{ fmtDate(f.promiseDate) }}{{ f.promiseBroken ? ' (فات موعده)' : '' }}</span>
              <span v-if="f.nextDate && !f.done" class="pm-pill" style="--c: #0369a1; margin-inline-start: 6px">متابعة {{ fmtDate(f.nextDate) }}</span>
              <span v-if="f.done && f.kind !== 'reminder'" class="pm-muted" style="font-size: .75rem"> · منتهية</span>
              <div class="pm-muted" style="font-size: .82rem; white-space: pre-line">{{ f.note }}</div>
            </span>
            <button v-if="!f.done && c.can.followup" class="btn btn-ghost" style="font-size: .78rem" :disabled="busy" @click="closeFollowup(f.id)">إغلاق</button>
          </li>
          <li v-if="!c.followups.length" class="pm-muted">لا توجد متابعات بعد.</li>
        </ul>
      </template>
      <p v-else class="pm-muted">جارٍ التحميل…</p>
    </div>
  </div>
</template>
