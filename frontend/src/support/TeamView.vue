<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue';
import { api } from '../api';
import { useSession } from '../stores/session';
import { useToast } from '../stores/toast';
import IssueTempConfirm from '../components/IssueTempConfirm.vue';
import TempPasswordDialog from '../components/TempPasswordDialog.vue';
import '../modules/platform/platform.css';
import { ROLE, fmtDT } from './support';

/** فريق الدعم: إضافة الأعضاء وتحديد أدوارهم، مع حمل العمل الحالي */
interface Member { id: string; fullName: string; email: string; role: string; isActive: boolean; lastLoginAt: string | null; twoFactor?: 'totp' | 'sms' | null; openTickets: number; openTasks: number; overdueTasks: number }
const toast = useToast();
const session = useSession();
const rows = ref<Member[]>([]);
const error = ref('');
const open = ref(false);
const busy = ref(false);
const formError = ref('');
const form = reactive({ fullName: '', email: '', password: '', sendTemp: true, role: 'support_agent' });
type Issued = { fullName: string; login: string; password: string; expiresAt: string; emailedTo: string | null };
const temp = ref<(Issued & { emailRequested: boolean; emailUrl: string; email: string }) | null>(null);
const asking = ref<Member | null>(null);
const issuing = ref(false);

async function load() {
  try { rows.value = await api<Member[]>('/support-desk/team'); } catch (e) { error.value = (e as Error).message; }
}
onMounted(load);

async function add() {
  busy.value = true;
  formError.value = '';
  try {
    const json = form.sendTemp
      ? { fullName: form.fullName, email: form.email, role: form.role, sendTempPassword: true }
      : { fullName: form.fullName, email: form.email, role: form.role, password: form.password };
    const r = await api<{ id: string; temp?: Issued }>('/support-desk/team', { method: 'POST', json });
    toast.success(`تمت إضافة ${form.fullName} إلى فريق الدعم`);
    if (r.temp) temp.value = { ...r.temp, emailRequested: true, emailUrl: `/support-desk/team/${r.id}/temp-password/email`, email: json.email };
    Object.assign(form, { fullName: '', email: '', password: '', sendTemp: true, role: 'support_agent' });
    open.value = false;
    load();
  } catch (e) {
    formError.value = (e as Error).message;
  } finally {
    busy.value = false;
  }
}
async function update(m: Member, json: Record<string, unknown>, msg: string) {
  try {
    await api(`/support-desk/team/${m.id}`, { method: 'PATCH', json });
    toast.success(msg);
    load();
  } catch (e) {
    toast.error((e as Error).message);
  }
}
async function confirmIssue(sendEmail: boolean) {
  const m = asking.value;
  if (!m) return;
  issuing.value = true;
  try {
    const r = await api<Issued>(`/support-desk/team/${m.id}/temp-password`, { method: 'POST', json: { sendEmail } });
    temp.value = { ...r, emailRequested: sendEmail, emailUrl: `/support-desk/team/${m.id}/temp-password/email`, email: m.email };
    asking.value = null;
  } catch (e) {
    toast.error((e as Error).message);
  } finally {
    issuing.value = false;
  }
}
// عضو فقد جواله: إلغاء التحقق بخطوتين وأجهزته الموثوقة
async function resetTwoFactor(m: Member) {
  if (!confirm(`إلغاء التحقق بخطوتين لـ ${m.fullName}؟ سيدخل بكلمة المرور وحدها حتى يفعّله من جديد.`)) return;
  try {
    await api(`/support-desk/team/${m.id}/two-factor/reset`, { method: 'POST' });
    toast.success('أُلغي التحقق بخطوتين لهذا العضو');
    await load();
  } catch (e) {
    toast.error((e as Error).message);
  }
}
const loginLink = `${location.origin}/login`;
</script>

<template>
  <div>
    <section class="p-hero">
      <div>
        <p class="p-kicker">الدعم الفني</p>
        <h1>فريق الدعم</h1>
        <p class="p-sub">أضف موظفي الدعم ومديريه. موظف الدعم يعمل على الطلبات والمهام المسندة له فقط، ومدير الدعم يوزّع الطلبات ويكلّف بالمهام ويرى تقييم الأداء. لا يرى أي منهم شاشات إدارة المنصة.</p>
      </div>
      <button class="btn btn-gold" @click="open = true">+ عضو جديد</button>
    </section>
    <div v-if="error" class="alert alert-error">{{ error }}</div>

    <div class="p-link-box"><span>رابط دخول الفريق:</span><code>{{ loginLink }}</code></div>

    <div class="card table-wrap">
      <table class="table">
        <thead><tr><th>العضو</th><th>الدور</th><th>طلبات مفتوحة</th><th>مهام مفتوحة</th><th>آخر دخول</th><th>الحالة</th><th></th></tr></thead>
        <tbody>
          <tr v-for="m in rows" :key="m.id" :class="{ off: !m.isActive }">
            <td><b>{{ m.fullName }}</b><br /><small class="muted" dir="ltr">{{ m.email }}</small></td>
            <td>
              <span v-if="m.role === 'owner'" class="tone tone-info">{{ ROLE.owner }}</span>
              <select v-else class="input sel" :value="m.role" :disabled="m.id === session.user?.id" @change="update(m, { role: ($event.target as HTMLSelectElement).value }, 'تم تغيير الدور')">
                <option value="support_agent">{{ ROLE.support_agent }}</option>
                <option value="support_manager">{{ ROLE.support_manager }}</option>
              </select>
            </td>
            <td>{{ m.openTickets }}</td>
            <td>{{ m.openTasks }}<span v-if="m.overdueTasks" class="tone tone-bad late">{{ m.overdueTasks }} متأخرة</span></td>
            <td>{{ fmtDT(m.lastLoginAt) }}</td>
            <td>
              <span :class="['tone', m.isActive ? 'tone-ok' : 'tone-muted']">{{ m.isActive ? 'نشط' : 'موقوف' }}</span>
              <span v-if="m.twoFactor" class="tone tone-info" title="فعّل التحقق بخطوتين">🔐</span>
            </td>
            <td class="acts">
              <template v-if="m.role !== 'owner' && m.id !== session.user?.id">
                <button v-if="m.isActive" class="btn btn-sm" title="كلمة مرور مؤقتة يغيّرها عند أول دخول" @click="asking = m">كلمة مؤقتة</button>
                <button v-if="m.twoFactor" class="btn btn-sm btn-danger" title="فقد جواله" @click="resetTwoFactor(m)">إلغاء التحقق بخطوتين</button>
                <button :class="['btn btn-sm', m.isActive ? 'btn-danger' : '']" @click="update(m, { isActive: !m.isActive }, m.isActive ? 'تم إيقاف الحساب' : 'تم تفعيل الحساب')">{{ m.isActive ? 'إيقاف' : 'تفعيل' }}</button>
              </template>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <IssueTempConfirm v-if="asking" :name="asking.fullName" :email="asking.email" :busy="issuing" @confirm="confirmIssue" @close="asking = null" />
    <TempPasswordDialog v-if="temp" :name="temp.fullName" :login="temp.login" :password="temp.password" :expires-at="temp.expiresAt" :login-url="loginLink" place="فريق دعم منصة سنابل" :email-requested="temp.emailRequested" :emailed-to="temp.emailedTo" :email-url="temp.emailUrl" :email="temp.email" @close="temp = null" />

    <div v-if="open" class="modal-backdrop" @click.self="open = false">
      <form class="card modal" @submit.prevent="add">
        <h2>عضو جديد في فريق الدعم</h2>
        <div class="field"><label>الاسم الكامل</label><input v-model="form.fullName" class="input" required minlength="2" /></div>
        <div class="field"><label>البريد الإلكتروني (للدخول)</label><input v-model="form.email" class="input" type="email" dir="ltr" required /></div>
        <label class="check send-temp"><input v-model="form.sendTemp" type="checkbox" /> <span>إنشاء كلمة مرور مؤقتة وإرسالها إلى بريده (يغيّرها عند أول دخول)</span></label>
        <div v-if="!form.sendTemp" class="field"><label>كلمة المرور المبدئية</label><input v-model="form.password" class="input" type="text" dir="ltr" required minlength="8" /></div>
        <div class="field">
          <label>الدور</label>
          <select v-model="form.role" class="input">
            <option value="support_agent">{{ ROLE.support_agent }}: يعمل على الطلبات والمهام المسندة له</option>
            <option value="support_manager">{{ ROLE.support_manager }}: يوزّع ويكلّف ويقيّم الأداء</option>
          </select>
        </div>
        <div v-if="formError" class="alert alert-error">{{ formError }}</div>
        <div class="modal-actions">
          <button type="button" class="btn" @click="open = false">إلغاء</button>
          <button class="btn btn-primary" :disabled="busy">{{ busy ? 'جارٍ الحفظ...' : 'إضافة' }}</button>
        </div>
      </form>
    </div>
  </div>
</template>

<style scoped>
.send-temp { display: flex; align-items: center; gap: 8px; margin-bottom: 14px; }
.sel { width: auto; padding-block: 4px; }
.off { opacity: .6; }
.late { margin-inline-start: 6px; }
.acts { display: flex; gap: 6px; justify-content: flex-end; }
h2 { font-size: 1.1rem; margin-bottom: 14px; }
</style>
