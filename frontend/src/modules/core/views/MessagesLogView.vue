<script setup lang="ts">
/** سجل الرسائل النصية والواتساب للشركة: لمن أُرسلت، ونصها، وحالتها، وعدد الرسائل المحتسبة من الرصيد */
import { onMounted, reactive, ref, watch } from 'vue';
import { api } from '../../../api';
import { useSession } from '../../../stores/session';

interface Row {
  id: string; channel: 'sms' | 'whatsapp'; provider: string | null; to: string; toName: string | null;
  body: string | null; template: { name: string; language: string } | null; kind: string; segments: number;
  status: 'queued' | 'sending' | 'sent' | 'failed' | 'skipped'; attempts: number; lastError: string | null;
  createdByName: string | null; createdAt: string; sentAt: string | null;
}

const session = useSession();
const rows = ref<Row[]>([]);
const total = ref(0);
const loadError = ref('');
const filters = reactive({ channel: '', status: '', q: '', page: 1 });

const STATUS: Record<Row['status'], [string, string]> = {
  queued: ['في الانتظار', 'st-wait'], sending: ['قيد الإرسال', 'st-wait'], sent: ['أُرسلت', 'badge-success'],
  failed: ['لم تُرسل', 'st-fail'], skipped: ['لم تُرسل (الإعدادات)', 'badge-muted'],
};
const KIND: Record<string, string> = { manual: 'يدوية', test: 'تجريبية', meetingInvite: 'دعوة اجتماع', meetingReminder: 'تذكير باجتماع', minutesSign: 'توقيع محضر' };

async function load() {
  loadError.value = '';
  try {
    const p = new URLSearchParams();
    if (filters.channel) p.set('channel', filters.channel);
    if (filters.status) p.set('status', filters.status);
    if (filters.q.trim()) p.set('q', filters.q.trim());
    p.set('page', String(filters.page));
    const r = await api<{ items: Row[]; total: number }>(`/messaging/messages?${p}`);
    rows.value = r.items;
    total.value = r.total;
  } catch (e) {
    loadError.value = (e as Error).message;
  }
}
onMounted(load);
watch(() => [filters.channel, filters.status], () => { filters.page = 1; load(); });

const fmt = (d: string | null) => (d ? new Date(d).toLocaleString('ar-SA', { dateStyle: 'medium', timeStyle: 'short' }) : '—');
const pages = () => Math.max(1, Math.ceil(total.value / 50));
function go(p: number) { filters.page = p; load(); }
</script>

<template>
  <div>
    <div class="page-head">
      <h1>سجل الرسائل</h1>
      <router-link v-if="session.can('core.messaging.manage')" to="/settings/messaging" class="btn">إعدادات الرسائل</router-link>
    </div>
    <div class="filters">
      <select v-model="filters.channel" class="input">
        <option value="">كل القنوات</option>
        <option value="sms">رسائل نصية</option>
        <option value="whatsapp">واتساب</option>
      </select>
      <select v-model="filters.status" class="input">
        <option value="">كل الحالات</option>
        <option v-for="(v, k) in STATUS" :key="k" :value="k">{{ v[0] }}</option>
      </select>
      <form class="search" @submit.prevent="go(1)">
        <input v-model="filters.q" class="input" dir="ltr" placeholder="بحث برقم الجوال" />
        <button class="btn">بحث</button>
      </form>
    </div>
    <div v-if="loadError" class="alert alert-error">{{ loadError }}</div>
    <div class="card table-wrap">
      <table class="table">
        <thead><tr><th>التاريخ</th><th>إلى</th><th>القناة</th><th>النوع</th><th>الرسالة</th><th>الحالة</th></tr></thead>
        <tbody>
          <tr v-for="m in rows" :key="m.id">
            <td class="muted small">{{ fmt(m.createdAt) }}<div v-if="m.createdByName">{{ m.createdByName }}</div></td>
            <td>{{ m.toName ?? '' }}<div dir="ltr" class="small muted" style="text-align: right">+{{ m.to }}</div></td>
            <td>{{ m.channel === 'sms' ? 'نصية' : 'واتساب' }}<div v-if="m.channel === 'sms'" class="small muted">{{ m.segments }} محتسبة</div></td>
            <td>{{ KIND[m.kind] ?? m.kind }}</td>
            <td class="body">
              <span v-if="m.body">{{ m.body }}</span><span v-else class="muted small">النص مخفي لأنه يحوي بيانات شخصية</span>
              <div v-if="m.template" class="small muted" dir="ltr" style="text-align: right">{{ m.template.name }} ({{ m.template.language }})</div>
            </td>
            <td>
              <span :class="['badge', STATUS[m.status][1]]">{{ STATUS[m.status][0] }}</span>
              <div v-if="m.lastError && m.status !== 'sent'" class="small err">{{ m.lastError }}</div>
              <div v-if="m.sentAt" class="small muted">{{ fmt(m.sentAt) }}</div>
            </td>
          </tr>
          <tr v-if="!rows.length"><td colspan="6" class="muted" style="text-align: center">لا توجد رسائل</td></tr>
        </tbody>
      </table>
    </div>
    <div v-if="pages() > 1" class="pager">
      <button class="btn btn-sm" :disabled="filters.page <= 1" @click="go(filters.page - 1)">السابق</button>
      <span class="muted small">صفحة {{ filters.page }} من {{ pages() }} ({{ total }} رسالة)</span>
      <button class="btn btn-sm" :disabled="filters.page >= pages()" @click="go(filters.page + 1)">التالي</button>
    </div>
  </div>
</template>

<style scoped>
.filters { display: flex; gap: 10px; flex-wrap: wrap; margin-bottom: 14px; }
.filters .input { width: auto; min-width: 150px; }
.search { display: flex; gap: 6px; }
.body { max-width: 360px; white-space: pre-line; font-size: 0.9rem; }
.st-wait { background: #fef3c7; color: #92400e; border-color: transparent; }
.st-fail { background: var(--danger-soft); color: var(--danger); border-color: transparent; }
.err { color: var(--danger); max-width: 260px; }
.pager { display: flex; align-items: center; gap: 12px; justify-content: center; margin-top: 14px; }
</style>
