<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { api } from '../api';
import { useToast } from '../stores/toast';
import AuthActivity, { type AuthEvent, type TrustedDevice } from './AuthActivity.vue';
import AuthenticatorApps from './AuthenticatorApps.vue';
import PasswordInput from './PasswordInput.vue';

/** التحقق بخطوتين لحساب المستخدم نفسه (اختياري): التفعيل، ورموز الاستعادة، والإلغاء، والأجهزة الموثوقة */
interface Status {
  enabled: boolean;
  required: boolean;
  method: 'totp' | 'sms' | null;
  phoneHint: string | null;
  enabledAt: string | null;
  recoveryLeft: number;
  smsAvailable: boolean;
  smsProblem: string | null;
  devices: TrustedDevice[];
  events: AuthEvent[];
}

/** forced: صفحة التفعيل الإلزامي (يبدأ باختيار الطريقة، ويُعلم الصفحة عند انتهاء التفعيل) */
const props = defineProps<{ forced?: boolean }>();
const emit = defineEmits<{ enabled: [] }>();
const toast = useToast();
const status = ref<Status | null>(null);
const loadError = ref('');
const error = ref('');
const busy = ref(false);
const busyDevice = ref<string | null>(null);

// خطوات التفعيل: choose ← verify ← codes
const step = ref<'idle' | 'choose' | 'verify' | 'codes' | 'disable' | 'regenerate'>('idle');
const method = ref<'totp' | 'sms'>('totp');
const password = ref('');
const phone = ref('');
const code = ref('');
const emailCode = ref('');
const setupData = ref<{ secret?: string; qr?: string; phoneHint?: string; emailHint?: string } | null>(null);
const recoveryCodes = ref<string[]>([]);
const savedCodes = ref(false);

async function load() {
  try {
    status.value = await api<Status>('/auth/two-factor');
    loadError.value = '';
  } catch (e) {
    loadError.value = (e as Error).message;
  }
}
onMounted(async () => {
  await load();
  if (props.forced && status.value && !status.value.enabled) step.value = 'choose';
});

function finishCodes() {
  recoveryCodes.value = [];
  reset();
  if (props.forced) emit('enabled');
}

function reset(to: typeof step.value = 'idle') {
  step.value = to;
  error.value = '';
  password.value = '';
  code.value = '';
  emailCode.value = '';
  setupData.value = null;
}

async function run<T>(fn: () => Promise<T>): Promise<T | undefined> {
  error.value = '';
  busy.value = true;
  try {
    return await fn();
  } catch (e) {
    error.value = (e as Error).message;
    return undefined;
  } finally {
    busy.value = false;
  }
}

async function startSetup() {
  if (!password.value) return (error.value = 'اكتب كلمة المرور الحالية للتأكيد');
  if (method.value === 'sms' && !phone.value.trim()) return (error.value = 'اكتب رقم الجوال');
  const r = await run(() => api<{ secret?: string; qr?: string; phoneHint?: string; emailHint?: string }>('/auth/two-factor/setup', {
    method: 'POST', json: { method: method.value, password: password.value, ...(method.value === 'sms' ? { phone: phone.value } : {}) },
  }));
  if (!r) return;
  setupData.value = r;
  password.value = '';
  code.value = '';
  emailCode.value = '';
  step.value = 'verify';
}

async function resendSetup() {
  const r = await run(() => api<{ phoneHint: string }>('/auth/two-factor/setup/resend', { method: 'POST' }));
  if (r) toast.success(`أُرسل رمز جديد إلى ${r.phoneHint}`);
}

async function resendEmail() {
  const r = await run(() => api<{ emailHint: string }>('/auth/two-factor/setup/email-resend', { method: 'POST' }));
  if (r) toast.success(`أُرسل رمز جديد إلى ${r.emailHint}`);
}

async function confirmSetup() {
  if (!/^\s*[\d٠-٩]{6}\s*$/.test(emailCode.value)) return (error.value = 'اكتب الرمز المرسل إلى بريدك (6 أرقام)');
  if (!/^\s*[\d٠-٩]{6}\s*$/.test(code.value)) return (error.value = 'اكتب الرمز المكوّن من 6 أرقام');
  const r = await run(() => api<{ recoveryCodes: string[] }>('/auth/two-factor/enable', { method: 'POST', json: { code: code.value, emailCode: emailCode.value } }));
  if (!r) return;
  recoveryCodes.value = r.recoveryCodes;
  savedCodes.value = false;
  step.value = 'codes';
  toast.success('تم تفعيل التحقق بخطوتين');
  await load();
}

async function regenerate() {
  if (!password.value) return (error.value = 'اكتب كلمة المرور الحالية للتأكيد');
  const r = await run(() => api<{ recoveryCodes: string[] }>('/auth/two-factor/recovery-codes', { method: 'POST', json: { password: password.value } }));
  if (!r) return;
  recoveryCodes.value = r.recoveryCodes;
  savedCodes.value = false;
  password.value = '';
  step.value = 'codes';
  await load();
}

async function sendDisableCode() {
  const r = await run(() => api<{ phoneHint: string }>('/auth/two-factor/disable/send-code', { method: 'POST' }));
  if (r) toast.success(`أُرسل رمز إلى ${r.phoneHint}`);
}

async function disable() {
  if (!password.value) return (error.value = 'اكتب كلمة المرور الحالية للتأكيد');
  if (!code.value.trim()) return (error.value = 'اكتب الرمز من جوالك أو رمز استعادة');
  const r = await run(() => api<{ ok: boolean }>('/auth/two-factor/disable', { method: 'POST', json: { password: password.value, code: code.value } }));
  if (!r) return;
  const wasRequired = status.value?.required;
  toast.success(wasRequired ? 'أُلغيت الطريقة السابقة. فعّل الطريقة الجديدة الآن' : 'أُلغي التحقق بخطوتين. يكفي الآن كلمة المرور للدخول');
  reset();
  if (wasRequired) {
    // الإلزام قائم: ينتقل لصفحة التفعيل الإلزامي
    window.location.assign('/two-factor-setup');
    return;
  }
  await load();
}

async function revoke(id: string) {
  busyDevice.value = id;
  try {
    await api(`/auth/devices/${id}`, { method: 'DELETE' });
    toast.success('أُلغي الجهاز. سيُطلب فيه الرمز في الدخول القادم');
    await load();
  } catch (e) {
    toast.error((e as Error).message);
  } finally {
    busyDevice.value = null;
  }
}

const codesText = computed(() => `رموز استعادة حساب رعاية وطن (كل رمز يُستعمل مرة واحدة)\n\n${recoveryCodes.value.join('\n')}\n`);
async function copyCodes() {
  try {
    await navigator.clipboard.writeText(codesText.value);
    toast.success('نُسخت الرموز');
  } catch {
    toast.error('تعذر النسخ، انسخها يدويًا');
  }
}
function downloadCodes() {
  const url = URL.createObjectURL(new Blob([codesText.value], { type: 'text/plain;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = 'sanabel-recovery-codes.txt';
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
</script>

<template>
  <div class="card tf">
    <div class="head">
      <h2>التحقق بخطوتين</h2>
      <span v-if="status?.enabled" class="badge badge-success">مفعّل</span>
      <span v-else-if="status" class="badge badge-muted">غير مفعّل</span>
    </div>
    <div v-if="loadError" class="alert alert-error">{{ loadError }}</div>
    <div v-if="error" class="alert alert-error">{{ error }}</div>

    <template v-if="status">
      <!-- غير مفعّل -->
      <template v-if="!status.enabled && step === 'idle'">
        <p class="muted">طبقة حماية إضافية اختيارية: بعد كلمة المرور يطلب النظام رمزًا من جوالك، فلا يدخل أحد حسابك بكلمة المرور وحدها.</p>
        <button type="button" class="btn btn-primary" @click="reset('choose')">تفعيل التحقق بخطوتين</button>
      </template>

      <template v-if="step === 'choose'">
        <div class="methods">
          <label :class="['method', { on: method === 'totp' }]">
            <input v-model="method" type="radio" value="totp" />
            <strong>تطبيق الرموز</strong>
            <small>مثل Google Authenticator أو Microsoft Authenticator. يعمل بلا إنترنت وبلا تكلفة. (الأنسب)</small>
          </label>
          <label :class="['method', { on: method === 'sms', off: !status.smsAvailable }]">
            <input v-model="method" type="radio" value="sms" :disabled="!status.smsAvailable" />
            <strong>رسالة نصية على الجوال</strong>
            <small v-if="status.smsAvailable">يصلك رمز برسالة نصية عند كل دخول، على حساب رسائل الشركة.</small>
            <small v-else>غير متاحة: {{ status.smsProblem }}</small>
          </label>
        </div>
        <div v-if="method === 'sms'" class="field">
          <label>رقم الجوال</label>
          <input v-model="phone" class="input" dir="ltr" inputmode="tel" placeholder="05xxxxxxxx" autocomplete="tel" />
        </div>
        <div class="field">
          <label>كلمة المرور الحالية (للتأكيد)</label>
          <PasswordInput v-model="password" autocomplete="current-password" />
        </div>
        <div class="modal-actions">
          <button type="button" class="btn btn-primary" :disabled="busy" @click="startSetup">{{ busy ? 'جارٍ…' : 'متابعة' }}</button>
          <button v-if="!forced" type="button" class="btn" @click="reset()">إلغاء</button>
        </div>
      </template>

      <template v-if="step === 'verify' && setupData">
        <template v-if="method === 'totp'">
          <AuthenticatorApps />
          <ol class="steps">
            <li>ثبّت تطبيق رموز على جوالك إن لم يكن عندك (من الرموز أعلاه).</li>
            <li>في التطبيق اختر «إضافة حساب» ثم «مسح رمز QR»، وامسح الرمز التالي.</li>
            <li>اكتب الرمز المكوّن من 6 أرقام الظاهر في التطبيق.</li>
          </ol>
          <div class="qr-box">
            <img v-if="setupData.qr" :src="setupData.qr" alt="رمز QR لإضافة الحساب في تطبيق الرموز" width="200" height="200" />
            <div>
              <small class="muted">لا تستطيع المسح؟ اكتب هذا المفتاح في التطبيق يدويًا:</small>
              <code class="secret" dir="ltr">{{ setupData.secret?.replace(/(.{4})/g, '$1 ').trim() }}</code>
            </div>
          </div>
        </template>
        <p v-else class="muted">أرسلنا رمزًا برسالة نصية إلى {{ setupData.phoneHint }}. اكتبه هنا. صالح 5 دقائق.</p>
        <div class="field">
          <label>{{ method === 'totp' ? 'الرمز الظاهر في التطبيق' : 'رمز الرسالة النصية' }}</label>
          <input v-model="code" class="input code" dir="ltr" inputmode="numeric" autocomplete="one-time-code" maxlength="6" @keyup.enter="confirmSetup" />
        </div>
        <div class="field">
          <label>الرمز المرسل إلى بريدك {{ setupData.emailHint ? `(${setupData.emailHint})` : '' }}</label>
          <input v-model="emailCode" class="input code" dir="ltr" inputmode="numeric" autocomplete="off" maxlength="6" @keyup.enter="confirmSetup" />
          <small class="muted">للتأكد أنك صاحب الحساب. صالح 15 دقيقة. لم يصل؟ افحص مجلد الرسائل غير المرغوب فيها، أو <a href="#" @click.prevent="resendEmail">أرسل رمزًا جديدًا</a>.</small>
        </div>
        <div class="modal-actions">
          <button type="button" class="btn btn-primary" :disabled="busy" @click="confirmSetup">{{ busy ? 'جارٍ…' : 'تأكيد وتفعيل' }}</button>
          <button v-if="method === 'sms'" type="button" class="btn" :disabled="busy" @click="resendSetup">إرسال رمز جديد</button>
          <button type="button" class="btn" @click="reset(forced ? 'choose' : 'idle')">{{ forced ? 'رجوع' : 'إلغاء' }}</button>
        </div>
      </template>

      <template v-if="step === 'codes'">
        <div class="alert alert-success">احفظ رموز الاستعادة الآن. تظهر مرة واحدة فقط.</div>
        <p class="muted">إن فقدت جوالك تدخل بأحد هذه الرموز بدلًا من رمز الجوال. كل رمز يصلح مرة واحدة. احفظها في مكان آمن بعيدًا عن جوالك.</p>
        <ul class="codes" dir="ltr">
          <li v-for="c in recoveryCodes" :key="c"><code>{{ c }}</code></li>
        </ul>
        <div class="modal-actions">
          <button type="button" class="btn" @click="copyCodes">نسخ</button>
          <button type="button" class="btn" @click="downloadCodes">تنزيل ملف</button>
        </div>
        <label class="ack"><input v-model="savedCodes" type="checkbox" /> حفظت الرموز في مكان آمن</label>
        <button type="button" class="btn btn-primary" :disabled="!savedCodes" @click="finishCodes">{{ forced ? 'تم، تابع إلى النظام' : 'تم' }}</button>
      </template>

      <!-- مفعّل -->
      <template v-if="status.enabled && step === 'idle'">
        <p>
          الطريقة: <strong>{{ status.method === 'totp' ? 'تطبيق الرموز' : `رسالة نصية إلى ${status.phoneHint ?? ''}` }}</strong><br />
          <span :class="status.recoveryLeft <= 3 ? 'low' : 'muted'">بقي {{ status.recoveryLeft }} من رموز الاستعادة</span>
        </p>
        <div class="modal-actions">
          <button type="button" class="btn" @click="reset('regenerate')">رموز استعادة جديدة</button>
          <button type="button" class="btn btn-danger" @click="reset('disable')">{{ status.required ? 'تغيير الجوال أو الطريقة' : 'إلغاء التحقق بخطوتين' }}</button>
        </div>
        <p v-if="status.required" class="muted small-note">الشركة تُلزم حسابك بالتحقق بخطوتين. يمكنك تغيير الجوال أو الطريقة، وسيُطلب منك التفعيل من جديد فورًا.</p>
      </template>

      <template v-if="step === 'regenerate'">
        <p class="muted">تُلغى الرموز القديمة كلها وتظهر عشرة رموز جديدة.</p>
        <div class="field">
          <label>كلمة المرور الحالية</label>
          <PasswordInput v-model="password" autocomplete="current-password" />
        </div>
        <div class="modal-actions">
          <button type="button" class="btn btn-primary" :disabled="busy" @click="regenerate">إنشاء رموز جديدة</button>
          <button type="button" class="btn" @click="reset()">إلغاء</button>
        </div>
      </template>

      <template v-if="step === 'disable'">
        <p class="muted">{{ status.required ? 'بعد التأكيد تُلغى الطريقة الحالية وكل أجهزتك الموثوقة، ثم تفعّل الطريقة الجديدة مباشرة.' : 'بعد الإلغاء يكفي كلمة المرور للدخول، وتُلغى كل أجهزتك الموثوقة.' }}</p>
        <div class="field">
          <label>كلمة المرور الحالية</label>
          <PasswordInput v-model="password" autocomplete="current-password" />
        </div>
        <div class="field">
          <label>{{ status.method === 'sms' ? 'الرمز المرسل إلى جوالك' : 'الرمز من تطبيق الرموز' }}، أو رمز استعادة</label>
          <input v-model="code" class="input" dir="ltr" autocomplete="one-time-code" maxlength="11" />
        </div>
        <div class="modal-actions">
          <button type="button" class="btn btn-danger" :disabled="busy" @click="disable">تأكيد الإلغاء</button>
          <button v-if="status.method === 'sms'" type="button" class="btn" :disabled="busy" @click="sendDisableCode">أرسل لي رمزًا</button>
          <button type="button" class="btn" @click="reset()">رجوع</button>
        </div>
      </template>

      <AuthActivity v-if="!forced" :devices="status.devices" :events="status.events" :busy-id="busyDevice" @revoke="revoke" />
    </template>
  </div>
</template>

<style scoped>
.tf { padding: 20px; margin-top: 16px; }
.head { display: flex; align-items: center; gap: 10px; margin-bottom: 8px; }
.head h2 { margin: 0; }
.methods { display: grid; gap: 10px; margin: 12px 0; }
.method { display: grid; grid-template-columns: auto 1fr; gap: 2px 10px; padding: 12px; border: 1px solid var(--border); border-radius: 10px; cursor: pointer; }
.method input { grid-row: span 2; align-self: center; }
.method.on { border-color: var(--primary); background: var(--primary-soft); }
.method.off { opacity: .6; cursor: not-allowed; }
.method small { color: var(--muted); }
.steps { padding-inline-start: 20px; line-height: 1.9; }
.qr-box { display: flex; flex-wrap: wrap; gap: 16px; align-items: center; margin: 8px 0 14px; }
.qr-box img { background: #fff; padding: 6px; border-radius: 8px; border: 1px solid var(--border); }
.secret { display: block; margin-top: 6px; font-size: 1rem; letter-spacing: .06em; word-break: break-all; }
.code { letter-spacing: .3em; font-size: 1.15rem; max-width: 180px; text-align: center; }
.codes { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px 16px; list-style: none; padding: 12px; margin: 10px 0; background: var(--surface-2); border-radius: 10px; }
.codes code { font-size: 1.02rem; letter-spacing: .05em; }
.ack { display: flex; gap: 8px; align-items: center; margin: 10px 0; }
.low { color: var(--danger); font-weight: 600; }
.small-note { font-size: .88rem; margin-top: 8px; }
</style>
