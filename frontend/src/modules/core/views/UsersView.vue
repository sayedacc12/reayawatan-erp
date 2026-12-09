<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue';
import { api } from '../../../api';
import { useSession } from '../../../stores/session';
import { useToast } from '../../../stores/toast';
import { passwordProblem } from '../../../validation';
import IssueTempConfirm from '../../../components/IssueTempConfirm.vue';
import TempPasswordDialog from '../../../components/TempPasswordDialog.vue';
import WorkloadPanel from '../../../components/WorkloadPanel.vue';
import AuthActivity, { type AuthEvent, type TrustedDevice } from '../../../components/AuthActivity.vue';
import type { RoleRow, UserRow } from '../types';

const session = useSession();
const toast = useToast();
const canManage = computed(() => session.can('core.users.manage'));
const users = ref<UserRow[]>([]);
const roles = ref<RoleRow[]>([]);
const search = ref('');
const loadError = ref('');

const filtered = computed(() => {
  const q = search.value.trim().toLowerCase();
  if (!q) return users.value;
  return users.value.filter((u) => u.fullName.toLowerCase().includes(q) || u.email.includes(q));
});

// ---- التحقق بخطوتين والأجهزة الموثوقة وسجل الدخول لموظف ----
interface SecurityView {
  enabled: boolean; method: 'totp' | 'sms' | null; phoneHint: string | null; enabledAt: string | null; lockedUntil: string | null;
  required: boolean; requiredIndividually: boolean; requireAll: boolean;
  devices: TrustedDevice[]; events: AuthEvent[];
}
// إلزام التحقق بخطوتين: لكل مستخدمي الشركة (مدير النظام فقط) أو لمستخدم بعينه
const policy = ref<{ requireAll: boolean; updatedByName: string | null; updatedAt: string | null; mailReady?: boolean } | null>(null);
const policyBusy = ref(false);
async function loadPolicy() {
  if (!canManage.value) return;
  policy.value = await api<{ requireAll: boolean; updatedByName: string | null; updatedAt: string | null; mailReady?: boolean }>('/users/two-factor-policy').catch(() => null);
}
async function setRequireAll(requireAll: boolean) {
  const msg = requireAll
    ? 'إلزام كل مستخدمي الشركة بالتحقق بخطوتين؟ من لم يفعّله سيُطلب منه تفعيله عند دخوله القادم قبل أي عمل، وأنت منهم إن لم تكن فعّلته.'
    : 'إلغاء إلزام الجميع؟ يبقى التحقق مفعّلًا لمن فعّله، ويبقى إلزام من ألزمتهم بأسمائهم.';
  if (!window.confirm(msg)) return;
  policyBusy.value = true;
  try {
    policy.value = await api('/users/two-factor-policy', { method: 'PUT', json: { requireAll } });
    toast.success(requireAll ? 'أُلزم كل المستخدمين بالتحقق بخطوتين' : 'أُلغي إلزام الجميع');
    await load();
    await session.refresh();
  } catch (e) {
    toast.error((e as Error).message);
  } finally {
    policyBusy.value = false;
  }
}
async function setUserRequired(required: boolean) {
  const u = secFor.value;
  if (!u) return;
  secBusy.value = true;
  try {
    await api(`/users/${u.id}/two-factor/required`, { method: 'PUT', json: { required } });
    toast.success(required ? `أُلزم ${u.fullName} بالتحقق بخطوتين` : `أُلغي إلزام ${u.fullName}`);
    await openSecurity(u);
    await load();
    if (u.id === session.user?.id) await session.refresh();
  } catch (e) {
    secError.value = (e as Error).message;
  } finally {
    secBusy.value = false;
  }
}
const secFor = ref<UserRow | null>(null);
const sec = ref<SecurityView | null>(null);
const secError = ref('');
const secBusy = ref(false);
const secDevice = ref<string | null>(null);
async function openSecurity(u: UserRow) {
  secFor.value = u;
  sec.value = null;
  secError.value = '';
  try {
    sec.value = await api<SecurityView>(`/users/${u.id}/two-factor`);
  } catch (e) {
    secError.value = (e as Error).message;
  }
}
const canResetSec = computed(() => !!secFor.value && secFor.value.id !== session.user?.id && (!secFor.value.isSuperadmin || !!session.user?.isSuperadmin));
async function resetTwoFactor() {
  const u = secFor.value;
  if (!u || !window.confirm(`إلغاء التحقق بخطوتين لـ ${u.fullName}؟ سيدخل بكلمة المرور وحدها حتى يفعّله من جديد، وتُلغى كل أجهزته الموثوقة.`)) return;
  secBusy.value = true;
  try {
    await api(`/users/${u.id}/two-factor/reset`, { method: 'POST' });
    toast.success('أُلغي التحقق بخطوتين لهذا المستخدم');
    await openSecurity(u);
    await load();
  } catch (e) {
    secError.value = (e as Error).message;
  } finally {
    secBusy.value = false;
  }
}
async function revokeUserDevice(id: string) {
  const u = secFor.value;
  if (!u) return;
  secDevice.value = id;
  try {
    await api(`/users/${u.id}/devices/${id}/revoke`, { method: 'POST' });
    toast.success('أُلغي الجهاز');
    await openSecurity(u);
  } catch (e) {
    secError.value = (e as Error).message;
  } finally {
    secDevice.value = null;
  }
}

// ---- استعادة كلمة المرور: طلبات «نسيت كلمة المرور» وكلمات المرور المؤقتة ----
interface ResetRow {
  id: string; userId: string | null; name: string; origin: 'request' | 'direct'; superadmin: boolean;
  status: 'pending' | 'issued' | 'completed' | 'cancelled' | 'expired'; requestIp: string | null;
  createdAt: string; issuedAt: string | null; issuedBy: string | null; expiresAt: string | null; completedAt: string | null;
}
const resets = ref<{ pending: ResetRow[]; log: ResetRow[] }>({ pending: [], log: [] });
const showLog = ref(false);
type TempResult = { emailUrl: string; email: string | null; name: string; login: string; password: string; expiresAt: string; emailRequested: boolean; emailedTo: string | null };
type Issued = { login: string; password: string; expiresAt: string; fullName: string; emailedTo: string | null };
const temp = ref<TempResult | null>(null);
// تأكيد الإصدار مع خيار الإرسال إلى البريد
const asking = ref<{ id: string; name: string; email: string | null } | null>(null);
const issuing = ref(false);
const RESET_STATUS: Record<ResetRow['status'], [string, string]> = {
  pending: ['بانتظار التسليم', 'badge-amber'], issued: ['سُلّمت كلمة مؤقتة', 'badge-primary'], completed: ['غيّرها صاحبها', 'badge-success'],
  cancelled: ['أُلغيت', 'badge-muted'], expired: ['انتهت صلاحيتها', 'badge-muted'],
};
const loginUrl = computed(() => `${location.origin}/o/${session.user?.organizationSlug ?? ''}`);
function issueTemp(userId: string, name: string) {
  asking.value = { id: userId, name, email: users.value.find((u) => u.id === userId)?.email ?? null };
}
async function confirmIssue(sendEmail: boolean) {
  if (!asking.value) return;
  issuing.value = true;
  try {
    const { id, email } = asking.value;
    const r = await api<Issued>(`/users/${id}/temp-password`, { method: 'POST', json: { sendEmail } });
    temp.value = { ...r, name: r.fullName, emailRequested: sendEmail, emailUrl: `/users/${id}/temp-password/email`, email };
    asking.value = null;
    await loadResets();
  } catch (e) {
    toast.error((e as Error).message);
  } finally {
    issuing.value = false;
  }
}
async function loadResets() {
  if (canManage.value) resets.value = await api('/users/password-resets');
}

// ---- التكليفات: دور مؤقت بتاريخ بداية ونهاية (أو مفتوح حتى يُنهى) يسقط تلقائيًا ----
interface AssignmentRow {
  id: string; userId: string; userName: string | null; roleId: string; roleName: string | null;
  startDate: string; endDate: string | null; note: string | null;
  state: 'upcoming' | 'active' | 'expired' | 'ended'; stateLabel: string;
  createdByName: string; createdAt: string; endedAt: string | null; endedByName: string | null;
}
const STATE_CLASS: Record<AssignmentRow['state'], string> = { upcoming: 'badge-amber', active: 'badge-success', expired: 'badge-muted', ended: 'badge-muted' };
const assignments = ref<AssignmentRow[]>([]);
const showPast = ref(false);
const current = computed(() => assignments.value.filter((a) => a.state === 'active' || a.state === 'upcoming'));
const past = computed(() => assignments.value.filter((a) => a.state === 'expired' || a.state === 'ended'));
const currentOf = (userId: string) => current.value.filter((a) => a.userId === userId);
const todayStr = () => new Date(Date.now() + 3 * 3600000).toISOString().slice(0, 10);
const assignFor = ref<UserRow | null>(null);
const assignError = ref('');
const assignForm = reactive({ roleId: '', startDate: '', endDate: '', note: '' });
function openAssign(u: UserRow) {
  assignFor.value = u;
  assignError.value = '';
  Object.assign(assignForm, { roleId: '', startDate: todayStr(), endDate: '', note: '' });
}
async function saveAssign() {
  if (!assignFor.value) return;
  assignError.value = '';
  saving.value = true;
  try {
    await api(`/users/${assignFor.value.id}/assignments`, {
      method: 'POST',
      json: { roleId: assignForm.roleId, startDate: assignForm.startDate, ...(assignForm.endDate ? { endDate: assignForm.endDate } : {}), ...(assignForm.note.trim() ? { note: assignForm.note.trim() } : {}) },
    });
    toast.success('تم التكليف');
    assignFor.value = null;
    await loadAssignments();
  } catch (e) {
    assignError.value = (e as Error).message;
  } finally {
    saving.value = false;
  }
}
async function endAssign(a: AssignmentRow) {
  if (!confirm(`إنهاء تكليف "${a.userName}" بدور "${a.roleName}" الآن؟ تسقط صلاحيات الدور فورًا.`)) return;
  try {
    await api(`/users/assignments/${a.id}/end`, { method: 'POST' });
    toast.success('أُنهي التكليف');
    await loadAssignments();
  } catch (e) {
    toast.error((e as Error).message);
  }
}
async function loadAssignments() {
  assignments.value = await api<AssignmentRow[]>('/users/assignments');
}

// ---- ملف عمل المستخدم: مؤشراته ومهامه وطلباته المفتوحة ----
type Counts = { tasks: number; urgent: number; kpis: number; requests: number };
const counts = ref<Record<string, Counts> | null>(null);
const workloadOf = ref<UserRow | null>(null);
async function loadCounts() {
  try {
    counts.value = await api<Record<string, Counts>>('/users/workload-counts');
  } catch { counts.value = {}; }
}

async function load() {
  try {
    users.value = await api<UserRow[]>('/users');
    await loadAssignments();
    loadCounts();
    await loadResets();
    if (session.can('core.roles.read')) roles.value = await api<RoleRow[]>('/roles');
  } catch (e) {
    loadError.value = (e as Error).message;
  }
}
onMounted(() => {
  load();
  loadPolicy();
});

// ---- نموذج الإضافة/التعديل ----
const editing = ref<UserRow | null>(null);
const open = ref(false);
const formError = ref('');
const saving = ref(false);
const form = reactive({ fullName: '', email: '', password: '', sendTemp: true, isActive: true, isSuperadmin: false, roleIds: [] as string[] });

function openForm(u?: UserRow) {
  editing.value = u ?? null;
  formError.value = '';
  Object.assign(form, {
    fullName: u?.fullName ?? '',
    email: u?.email ?? '',
    password: '',
    sendTemp: !u,
    isActive: u?.isActive ?? true,
    isSuperadmin: u?.isSuperadmin ?? false,
    roleIds: u?.roles.map((r) => r.id) ?? [],
  });
  open.value = true;
}

// عند إرسال كلمة مؤقتة للمستخدم الجديد لا تُكتب كلمة مرور
const typesPassword = computed(() => !!editing.value || !form.sendTemp);
const pwProblem = computed(() => typesPassword.value ? passwordProblem(form.password) : null);

async function save() {
  formError.value = '';
  if (pwProblem.value) {
    formError.value = pwProblem.value;
    return;
  }
  saving.value = true;
  try {
    const body: Record<string, unknown> = {
      fullName: form.fullName, email: form.email, isActive: form.isActive, roleIds: form.roleIds,
    };
    if (session.user?.isSuperadmin) body.isSuperadmin = form.isSuperadmin;
    if (typesPassword.value && form.password) body.password = form.password;
    if (editing.value) {
      await api(`/users/${editing.value.id}`, { method: 'PATCH', json: body });
    } else if (form.sendTemp) {
      const r = await api<{ id: string; email: string; temp?: Issued }>('/users', { method: 'POST', json: { ...body, sendTempPassword: true } });
      if (r.temp) temp.value = { ...r.temp, name: r.temp.fullName, emailRequested: true, emailUrl: `/users/${r.id}/temp-password/email`, email: r.email };
    } else {
      await api('/users', { method: 'POST', json: { ...body, password: form.password } });
    }
    open.value = false;
    toast.success(editing.value ? 'تم حفظ تعديلات المستخدم' : 'تمت إضافة المستخدم');
    await load();
    if (editing.value?.id === session.user?.id) await session.refresh();
  } catch (e) {
    formError.value = (e as Error).message;
  } finally {
    saving.value = false;
  }
}

function formatDate(d: string | null) {
  return d ? new Date(d).toLocaleString('ar-EG', { dateStyle: 'medium', timeStyle: 'short' }) : '—';
}
</script>

<template>
  <div>
    <div class="page-head">
      <h1>المستخدمون</h1>
      <div style="display: flex; gap: 8px">
        <input v-model="search" class="input" placeholder="بحث بالاسم أو البريد" style="width: 220px" />
        <button v-if="canManage" class="btn btn-primary" @click="openForm()">+ مستخدم جديد</button>
      </div>
    </div>
    <div v-if="loadError" class="alert alert-error">{{ loadError }}</div>
    <section v-if="canManage && policy" class="card tf-policy">
      <div>
        <strong>🔐 التحقق بخطوتين</strong>
        <p class="muted small">
          {{ policy.requireAll ? 'كل مستخدمي الشركة مُلزَمون به.' : 'اختياري لكل مستخدم (الافتراضي)، ويمكنك إلزام مستخدمين بأعيانهم من زر «الدخول والأجهزة».' }}
          <span v-if="policy.updatedByName"> · آخر تغيير: {{ policy.updatedByName }}</span>
        </p>
        <p v-if="policy.mailReady === false" class="small tf-warn">
          ⚠️ إرسال البريد غير مضبوط في المنصة الآن، والتفعيل يحتاج رمزًا يصل إلى البريد. لا تُلزم أحدًا حتى تضبطه إدارة المنصة.
        </p>
      </div>
      <label v-if="session.user?.isSuperadmin" class="tf-switch">
        <input type="checkbox" :checked="policy.requireAll" :disabled="policyBusy" @change="setRequireAll(($event.target as HTMLInputElement).checked)" />
        إلزام كل المستخدمين
      </label>
    </section>
    <section v-if="canManage && resets.pending.length" class="card pr-box">
      <h2>طلبات نسيت كلمة المرور ({{ resets.pending.length }})</h2>
      <p class="muted">تأكد أن الطلب من صاحب الحساب نفسه (اتصال أو حضور)، ثم أصدر له كلمة مرور مؤقتة وسلّمها له.</p>
      <div v-for="r in resets.pending" :key="r.id" class="pr-row">
        <div><b>{{ r.name }}</b> <span v-if="r.superadmin" class="badge badge-primary">مدير نظام</span><div class="muted small">طلبها {{ formatDate(r.createdAt) }}</div></div>
        <button v-if="r.userId && (!r.superadmin || session.user?.isSuperadmin)" class="btn btn-primary btn-sm" @click="issueTemp(r.userId, r.name)">إصدار كلمة مرور مؤقتة</button>
        <span v-else class="muted small">يصدرها مدير النظام</span>
      </div>
    </section>
    <p class="muted small wl-legend">تحت اسم كل مستخدم: 🎯 المؤشرات التي يملكها · 🔔 المهام والاعتمادات التي تنتظره (الأحمر فيه عاجل) · 📋 طلباته المفتوحة. اضغط عليها لعرض التفاصيل.</p>
    <div class="card table-wrap">
      <table class="table">
        <thead>
          <tr><th>الاسم</th><th>البريد الإلكتروني</th><th>الأدوار</th><th>الحالة</th><th>آخر دخول</th><th v-if="canManage"></th></tr>
        </thead>
        <tbody>
          <tr v-for="u in filtered" :key="u.id">
            <td>
              <div>{{ u.fullName }}</div>
              <button type="button" class="wl-counts" title="عرض المؤشرات التي يملكها ومهامه وطلباته المفتوحة" @click="workloadOf = u">
                <template v-if="counts">
                  <span title="المؤشرات التي يملكها">🎯 {{ counts[u.id]?.kpis ?? 0 }}</span>
                  <span :class="{ hot: counts[u.id]?.urgent }" title="مهام بانتظاره">🔔 {{ counts[u.id]?.tasks ?? 0 }}</span>
                  <span title="طلباته المفتوحة">📋 {{ counts[u.id]?.requests ?? 0 }}</span>
                </template>
                <span v-else class="muted">…</span>
              </button>
            </td>
            <td dir="ltr" style="text-align: right">{{ u.email }}</td>
            <td>
              <span v-if="u.isSuperadmin" class="badge badge-primary">مدير نظام الشركة</span>
              <span v-for="r in u.roles" :key="r.id" class="badge">{{ r.name }}</span>
              <span v-for="a in currentOf(u.id)" :key="a.id" :class="['badge', STATE_CLASS[a.state]]" :title="a.note ?? ''">
                تكليف: {{ a.roleName }} {{ a.state === 'upcoming' ? `من ${a.startDate}` : '' }} {{ a.endDate ? `حتى ${a.endDate}` : '(مفتوح)' }}
              </span>
              <span v-if="!u.isSuperadmin && !u.roles.length && !currentOf(u.id).length" class="muted">بدون دور</span>
            </td>
            <td>
              <span :class="['badge', u.isActive ? 'badge-success' : 'badge-muted']">{{ u.isActive ? 'نشط' : 'موقوف' }}</span>
              <span v-if="u.twoFactorRequired && !u.twoFactor" class="badge" title="مُلزَم بالتحقق بخطوتين، وسيُطلب منه التفعيل عند دخوله القادم">🔐 بانتظار التفعيل</span>
              <span v-if="u.twoFactor" class="badge badge-primary" :title="u.twoFactor === 'totp' ? 'التحقق بخطوتين: تطبيق الرموز' : 'التحقق بخطوتين: رسالة نصية'">🔐 بخطوتين</span>
            </td>
            <td class="muted">{{ formatDate(u.lastLoginAt) }}</td>
            <td v-if="canManage" class="row-actions">
              <button class="btn btn-sm" @click="openForm(u)">تعديل</button>
              <button class="btn btn-sm" title="التحقق بخطوتين والأجهزة الموثوقة وسجل الدخول" @click="openSecurity(u)">الدخول والأجهزة</button>
              <button v-if="!u.isSuperadmin && u.isActive && roles.length" class="btn btn-sm" title="إسناد دور لمدة محددة أو حتى يُنهى" @click="openAssign(u)">تكليف</button>
              <button v-if="u.id !== session.user?.id && u.isActive && (!u.isSuperadmin || session.user?.isSuperadmin)" class="btn btn-sm" title="كلمة مرور مؤقتة يغيّرها عند أول دخول" @click="issueTemp(u.id, u.fullName)">كلمة مؤقتة</button>
            </td>
          </tr>
          <tr v-if="!filtered.length"><td colspan="6" class="muted" style="text-align: center">لا يوجد مستخدمون</td></tr>
        </tbody>
      </table>
    </div>

    <section class="card table-wrap assign-box">
      <h2>التكليفات</h2>
      <p class="muted">التكليف دور يُسند لمستخدم من تاريخ إلى تاريخ، أو مفتوح حتى يُنهى. صلاحياته تعمل في مدته فقط وتسقط تلقائيًا بعدها.</p>
      <table v-if="current.length" class="table">
        <thead><tr><th>المستخدم</th><th>الدور</th><th>من</th><th>إلى</th><th>ملاحظة</th><th>الحالة</th><th v-if="canManage"></th></tr></thead>
        <tbody>
          <tr v-for="a in current" :key="a.id">
            <td>{{ a.userName }}</td><td>{{ a.roleName }}</td><td>{{ a.startDate }}</td><td>{{ a.endDate ?? 'مفتوح' }}</td>
            <td class="muted">{{ a.note ?? '—' }}<div class="small">أسنده {{ a.createdByName }}</div></td>
            <td><span :class="['badge', STATE_CLASS[a.state]]">{{ a.stateLabel }}</span></td>
            <td v-if="canManage"><button class="btn btn-sm" @click="endAssign(a)">إنهاء</button></td>
          </tr>
        </tbody>
      </table>
      <p v-else class="muted">لا توجد تكليفات سارية.</p>
      <button v-if="past.length" class="btn btn-sm" @click="showPast = !showPast">{{ showPast ? 'إخفاء' : 'عرض' }} التكليفات المنتهية ({{ past.length }})</button>
      <table v-if="showPast && past.length" class="table" style="margin-top: 10px">
        <thead><tr><th>المستخدم</th><th>الدور</th><th>من</th><th>إلى</th><th>الحالة</th></tr></thead>
        <tbody>
          <tr v-for="a in past" :key="a.id">
            <td>{{ a.userName }}</td><td>{{ a.roleName }}</td><td>{{ a.startDate }}</td><td>{{ a.endDate ?? 'مفتوح' }}</td>
            <td><span class="badge badge-muted">{{ a.stateLabel }}</span><div v-if="a.endedByName" class="muted small">أنهاه {{ a.endedByName }} {{ formatDate(a.endedAt) }}</div></td>
          </tr>
        </tbody>
      </table>
    </section>

    <div v-if="secFor" class="modal-backdrop" @click.self="secFor = null" @keydown.esc="secFor = null">
      <div class="card modal sec-modal">
        <h2 style="margin-bottom: 12px">الدخول والأجهزة: {{ secFor.fullName }}</h2>
        <div v-if="secError" class="alert alert-error">{{ secError }}</div>
        <p v-if="!sec && !secError" class="muted">جارٍ التحميل…</p>
        <template v-if="sec">
          <p>
            التحقق بخطوتين:
            <strong v-if="sec.enabled">مفعّل ({{ sec.method === 'totp' ? 'تطبيق الرموز' : `رسالة نصية إلى ${sec.phoneHint ?? ''}` }})</strong>
            <span v-else class="muted">غير مفعّل (اختياري، يفعّله المستخدم من صفحة «حسابي»)</span>
            <br v-if="sec.lockedUntil" /><span v-if="sec.lockedUntil" class="field-error">موقوف مؤقتًا بعد محاولات رمز خاطئة حتى {{ formatDate(sec.lockedUntil) }}</span>
          </p>
          <label v-if="!secFor.isSuperadmin || session.user?.isSuperadmin" class="tf-switch" style="margin-bottom: 10px">
            <input
              type="checkbox" :checked="sec.requiredIndividually" :disabled="secBusy || (secFor.id === session.user?.id && sec.requiredIndividually && !session.user?.isSuperadmin)"
              @change="setUserRequired(($event.target as HTMLInputElement).checked)"
            />
            إلزام {{ secFor.id === session.user?.id ? 'نفسي' : 'هذا المستخدم' }} بالتحقق بخطوتين
            <small v-if="sec.requireAll" class="muted">(كل المستخدمين مُلزَمون حاليًا من إعداد الشركة)</small>
          </label>
          <button v-if="canResetSec && (sec.enabled || sec.devices.length)" type="button" class="btn btn-danger" :disabled="secBusy" @click="resetTwoFactor">
            فقد جواله: إلغاء التحقق بخطوتين وأجهزته
          </button>
          <AuthActivity :devices="sec.devices" :events="sec.events" :busy-id="secDevice" @revoke="revokeUserDevice" />
        </template>
        <div class="modal-actions"><button type="button" class="btn" @click="secFor = null">إغلاق</button></div>
      </div>
    </div>

    <div v-if="assignFor" class="modal-backdrop" @click.self="assignFor = null" @keydown.esc="assignFor = null">
      <form class="card modal" @submit.prevent="saveAssign">
        <h2 style="margin-bottom: 16px">تكليف {{ assignFor.fullName }}</h2>
        <div v-if="assignError" class="alert alert-error">{{ assignError }}</div>
        <div class="field">
          <label>الدور</label>
          <select v-model="assignForm.roleId" class="input" required>
            <option value="" disabled>اختر الدور</option>
            <option v-for="r in roles" :key="r.id" :value="r.id">{{ r.name }}</option>
          </select>
        </div>
        <div class="field"><label>من تاريخ</label><input v-model="assignForm.startDate" class="input" type="date" required /></div>
        <div class="field"><label>إلى تاريخ (اتركه فارغًا ليبقى التكليف مفتوحًا حتى يُنهى)</label><input v-model="assignForm.endDate" class="input" type="date" :min="assignForm.startDate" /></div>
        <div class="field"><label>سبب التكليف أو رقم قراره (اختياري)</label><input v-model="assignForm.note" class="input" maxlength="500" /></div>
        <div class="modal-actions">
          <button class="btn btn-primary" :disabled="saving">حفظ التكليف</button>
          <button type="button" class="btn" @click="assignFor = null">إلغاء</button>
        </div>
      </form>
    </div>

    <section v-if="canManage && resets.log.length" class="pr-log">
      <button class="btn btn-sm" @click="showLog = !showLog">{{ showLog ? 'إخفاء' : 'عرض' }} سجل استعادة كلمات المرور</button>
      <div v-if="showLog" class="card table-wrap" style="margin-top: 10px">
        <table class="table">
          <thead><tr><th>الحساب</th><th>الطريقة</th><th>التاريخ</th><th>سلّمها</th><th>الحالة</th></tr></thead>
          <tbody>
            <tr v-for="r in resets.log" :key="r.id">
              <td>{{ r.name }}</td>
              <td>{{ r.origin === 'request' ? 'طلب من «نسيت كلمة المرور»' : 'إصدار مباشر' }}</td>
              <td class="muted">{{ formatDate(r.createdAt) }}</td>
              <td>{{ r.issuedBy ?? '—' }}<div v-if="r.issuedAt" class="muted small">{{ formatDate(r.issuedAt) }}</div></td>
              <td><span :class="['badge', RESET_STATUS[r.status][1]]">{{ RESET_STATUS[r.status][0] }}</span><div v-if="r.completedAt" class="muted small">{{ formatDate(r.completedAt) }}</div></td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>

    <div v-if="workloadOf" class="modal-backdrop" @click.self="workloadOf = null" @keydown.esc="workloadOf = null">
      <div class="card modal modal-wide" role="dialog" aria-modal="true" :aria-label="`ملف عمل ${workloadOf.fullName}`">
        <div class="wl-head">
          <div>
            <h2>ملف عمل {{ workloadOf.fullName }}</h2>
            <p class="muted small">المؤشرات المسجلة باسمه، والمهام والاعتمادات التي تنتظره، وطلباته التي لم تُغلق بعد في كل الأنظمة.</p>
          </div>
          <button type="button" class="btn btn-sm" aria-label="إغلاق" @click="workloadOf = null">✕</button>
        </div>
        <WorkloadPanel :url="`/users/${workloadOf.id}/workload`" :self="workloadOf.id === session.user?.id" @navigate="workloadOf = null" />
      </div>
    </div>

    <IssueTempConfirm v-if="asking" :name="asking.name" :email="asking.email" :busy="issuing" @confirm="confirmIssue" @close="asking = null" />
    <TempPasswordDialog v-if="temp" :name="temp.name" :login="temp.login" :password="temp.password" :expires-at="temp.expiresAt" :login-url="loginUrl" :place="session.user?.organizationName ?? undefined" :email-requested="temp.emailRequested" :emailed-to="temp.emailedTo" :email-url="temp.emailUrl" :email="temp.email" @close="temp = null" />

    <div v-if="open" class="modal-backdrop" @click.self="open = false" @keydown.esc="open = false">
      <form class="card modal" @submit.prevent="save">
        <h2 style="margin-bottom: 16px">{{ editing ? 'تعديل مستخدم' : 'مستخدم جديد' }}</h2>
        <div v-if="formError" class="alert alert-error">{{ formError }}</div>
        <div class="field"><label>الاسم الكامل</label><input v-model="form.fullName" class="input" required /></div>
        <div class="field"><label>البريد الإلكتروني</label><input v-model="form.email" class="input" type="email" dir="ltr" required /></div>
        <label v-if="!editing" class="check send-temp">
          <input v-model="form.sendTemp" type="checkbox" />
          <span>إنشاء كلمة مرور مؤقتة وإرسالها إلى بريده (يغيّرها عند أول دخول)</span>
        </label>
        <div v-if="typesPassword" class="field">
          <label>{{ editing ? 'كلمة مرور جديدة (اتركها فارغة لعدم التغيير)' : 'كلمة المرور (8 أحرف على الأقل)' }}</label>
          <input v-model="form.password" :class="['input', { invalid: pwProblem }]" type="password" dir="ltr" minlength="8" :required="!editing" autocomplete="new-password" />
          <small v-if="pwProblem" class="field-error">{{ pwProblem }}</small>
        </div>
        <div class="field">
          <label>الأدوار</label>
          <div v-if="roles.length" class="roles-pick">
            <label v-for="r in roles" :key="r.id" class="check">
              <input v-model="form.roleIds" type="checkbox" :value="r.id" /> {{ r.name }}
            </label>
          </div>
          <span v-else class="muted">لا توجد أدوار بعد، أنشئها من شاشة الأدوار والصلاحيات.</span>
        </div>
        <div class="field" style="flex-direction: row; gap: 24px">
          <label class="check"><input v-model="form.isActive" type="checkbox" /> الحساب نشط</label>
          <label v-if="session.user?.isSuperadmin" class="check"><input v-model="form.isSuperadmin" type="checkbox" /> مدير نظام الشركة (كل الصلاحيات)</label>
        </div>
        <div class="modal-actions">
          <button class="btn btn-primary" :disabled="saving">حفظ</button>
          <button type="button" class="btn" @click="open = false">إلغاء</button>
        </div>
      </form>
    </div>
  </div>
</template>

<style scoped>
.pr-box { padding: 16px 18px; margin-bottom: 14px; border-inline-start: 4px solid #f59e0b; }
.pr-box h2 { font-size: 1.05rem; margin: 0 0 4px; }
.pr-row { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 10px 0; border-top: 1px solid var(--border); flex-wrap: wrap; }
.pr-log { margin-top: 14px; }
.assign-box { padding: 16px 18px; margin-top: 14px; }
.assign-box h2 { font-size: 1.05rem; margin: 0 0 4px; }
.badge-amber { background: #fef3c7; color: #92400e; border-color: transparent; }
.small { font-size: .82rem; }
.wl-counts { display: inline-flex; gap: 10px; margin-top: 4px; padding: 2px 10px; border-radius: 999px; border: 1px solid var(--border); background: var(--surface-2); color: var(--text); cursor: pointer; font: inherit; font-size: .85rem; white-space: nowrap; }
.wl-counts:hover { border-color: var(--primary); }
.wl-counts .hot { color: #b91c1c; font-weight: 600; }
.wl-legend { margin: 0 0 8px; }
.wl-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 10px; margin-bottom: 12px; }
.wl-head h2 { margin: 0 0 2px; font-size: 1.15rem; }
.row-actions { display: flex; gap: 6px; flex-wrap: wrap; }
.send-temp { display: flex; align-items: center; gap: 8px; margin-bottom: 14px; }
.roles-pick { display: grid; grid-template-columns: repeat(auto-fill, minmax(170px, 1fr)); gap: 8px; padding: 10px; border: 1px solid var(--border); border-radius: 8px; }
.tf-policy { display: flex; flex-wrap: wrap; gap: 12px; align-items: center; justify-content: space-between; padding: 14px 18px; margin-bottom: 14px; }
.tf-policy p { margin: 4px 0 0; }
.tf-warn { color: #b45309; }
.tf-switch { display: flex; gap: 8px; align-items: center; font-weight: 600; cursor: pointer; }
.sec-modal { max-width: 820px; width: 100%; max-height: 88vh; overflow-y: auto; }
</style>
