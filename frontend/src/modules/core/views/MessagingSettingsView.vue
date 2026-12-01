<script setup lang="ts">
/**
 * إعداد الرسائل النصية والواتساب للجمعية: المزود وبيانات حساب الجمعية لديه (التكلفة على حساب الجمعية)،
 * وقالب واتساب العام، والإشعارات التلقائية، والحد اليومي، ورسالة تجريبية.
 * الأسرار لا تعود من الخادم أبدًا: يظهر آخر 4 خانات منها فقط، وتركها فارغة يبقي المحفوظ.
 */
import { computed, onMounted, reactive, ref } from 'vue';
import { api } from '../../../api';
import { useToast } from '../../../stores/toast';
import MessageTemplatesPane from '../components/MessageTemplatesPane.vue';
import MessageRulesPane from '../components/MessageRulesPane.vue';

type Channel = 'sms' | 'whatsapp';
interface WaTemplate { name: string; language: string }
interface EventSetting { channel: 'off' | Channel; template: WaTemplate | null }
interface Settings {
  smsEnabled: boolean; smsProvider: string | null; smsSender: string | null; smsUsername: string | null;
  hasSmsSecret: boolean; smsSecretHint: string | null;
  waEnabled: boolean; waPhoneNumberId: string | null; hasWaToken: boolean; waTokenHint: string | null;
  waGeneralTemplate: WaTemplate | null; dailyLimit: number;
  events: Record<string, EventSetting>;
  smsReady: boolean; waReady: boolean; waManualReady: boolean;
  updatedByName: string | null; updatedAt: string;
  history: { at: string; by: string; changes: Record<string, unknown>; secrets: string[]; note?: string }[];
  usage: { smsSent: number; smsSegments: number; waSent: number; failed: number; sentLast24h: number };
  providers: { code: string; name: string }[];
  eventsCatalog: { code: string; name: string; params: string[] }[];
}

const toast = useToast();
const s = ref<Settings | null>(null);
const loadError = ref('');
const formError = ref('');
const saving = ref(false);

const form = reactive({
  smsEnabled: false, smsProvider: '', smsSender: '', smsUsername: '', smsSecret: '', clearSmsSecret: false,
  waEnabled: false, waPhoneNumberId: '', waToken: '', clearWaToken: false,
  generalName: '', generalLang: 'ar', dailyLimit: 200,
  events: {} as Record<string, { channel: 'off' | Channel; name: string; language: string }>,
});

const SIGNUP: Record<string, string> = {
  taqnyat: 'من لوحة تقنيات: «المطورين ← رموز الوصول (Bearer Token)»، واسم المرسل المعتمد.',
  msegat: 'من لوحة Msegat: اسم المستخدم، و«مفتاح API» من الإعدادات، واسم المرسل المعتمد.',
  unifonic: 'من لوحة يونيفونك: «AppSid» للتطبيق، واسم المرسل (Sender ID) المعتمد.',
};

function fill(v: Settings) {
  s.value = v;
  Object.assign(form, {
    smsEnabled: v.smsEnabled, smsProvider: v.smsProvider ?? '', smsSender: v.smsSender ?? '', smsUsername: v.smsUsername ?? '',
    smsSecret: '', clearSmsSecret: false,
    waEnabled: v.waEnabled, waPhoneNumberId: v.waPhoneNumberId ?? '', waToken: '', clearWaToken: false,
    generalName: v.waGeneralTemplate?.name ?? '', generalLang: v.waGeneralTemplate?.language ?? 'ar', dailyLimit: v.dailyLimit,
    events: Object.fromEntries(v.eventsCatalog.map((e) => {
      const cur = v.events[e.code] ?? { channel: 'off', template: null };
      return [e.code, { channel: cur.channel, name: cur.template?.name ?? '', language: cur.template?.language ?? 'ar' }];
    })),
  });
}

async function load() {
  try {
    fill(await api<Settings>('/messaging/settings'));
  } catch (e) {
    loadError.value = (e as Error).message;
  }
}
onMounted(load);

async function save() {
  formError.value = '';
  saving.value = true;
  try {
    const json = {
      smsEnabled: form.smsEnabled,
      smsProvider: form.smsProvider || null,
      smsSender: form.smsSender.trim() || null,
      smsUsername: form.smsProvider === 'msegat' ? form.smsUsername.trim() || null : null,
      ...(form.smsSecret.trim() ? { smsSecret: form.smsSecret.trim() } : {}),
      ...(form.clearSmsSecret ? { clearSmsSecret: true } : {}),
      waEnabled: form.waEnabled,
      waPhoneNumberId: form.waPhoneNumberId.trim() || null,
      ...(form.waToken.trim() ? { waToken: form.waToken.trim() } : {}),
      ...(form.clearWaToken ? { clearWaToken: true } : {}),
      waGeneralTemplate: form.generalName.trim() ? { name: form.generalName.trim(), language: form.generalLang.trim() } : null,
      dailyLimit: Number(form.dailyLimit),
      events: Object.fromEntries(Object.entries(form.events).map(([code, e]) => [code, {
        channel: e.channel,
        ...(e.channel === 'whatsapp' && e.name.trim() ? { template: { name: e.name.trim(), language: e.language.trim() } } : {}),
      }])),
    };
    fill(await api<Settings>('/messaging/settings', { method: 'PUT', json }));
    toast.success('تم حفظ إعدادات الرسائل');
  } catch (e) {
    formError.value = (e as Error).message;
    window.scrollTo({ top: 0, behavior: 'smooth' });
  } finally {
    saving.value = false;
  }
}

// ---- الرسالة التجريبية ----
const testTo = ref('');
const testing = ref<Channel | null>(null);
const testResult = ref<{ ok: boolean; text: string } | null>(null);
async function test(channel: Channel) {
  testResult.value = null;
  testing.value = channel;
  try {
    const r = await api<{ ok: boolean; status: string; error: string | null }>('/messaging/test', { method: 'POST', json: { channel, to: testTo.value } });
    testResult.value = r.ok
      ? { ok: true, text: channel === 'sms' ? 'أُرسلت الرسالة النصية بنجاح. تأكد من وصولها لجوالك.' : 'قَبِل واتساب الرسالة. تأكد من وصولها لجوالك.' }
      : { ok: false, text: r.error ?? 'لم تُرسل الرسالة' };
    await load();
  } catch (e) {
    testResult.value = { ok: false, text: (e as Error).message };
  } finally {
    testing.value = null;
  }
}

const FIELD: Record<string, string> = {
  smsEnabled: 'تفعيل الرسائل النصية', smsProvider: 'المزود', smsSender: 'اسم المرسل', smsUsername: 'اسم المستخدم', smsKey: 'مفتاح المزود',
  waEnabled: 'تفعيل الواتساب', waPhoneNumberId: 'معرف رقم الهاتف', waToken: 'رمز واتساب', waGeneralTemplate: 'القالب العام',
  dailyLimit: 'الحد اليومي', events: 'الإشعارات التلقائية',
  smsKeyReplaced: 'استُبدل مفتاح المزود', smsKeyCleared: 'حُذف مفتاح المزود', waTokenReplaced: 'استُبدل رمز واتساب', waTokenCleared: 'حُذف رمز واتساب',
};
const historyText = (h: Settings['history'][number]) => h.note ?? [
  ...Object.keys(h.changes).filter((k) => k !== 'smsKey' && k !== 'waToken').map((k) => FIELD[k] ?? k),
  ...h.secrets.map((k) => FIELD[k] ?? k),
].join('، ');
const showHistory = ref(false);
type Tab = 'connect' | 'templates' | 'rules';
const tab = ref<Tab>('connect');
const TABS: [Tab, string][] = [['connect', 'الربط بالمزود'], ['templates', 'النماذج'], ['rules', 'قواعد الإرسال']];
/** الإشعار القديم الثابت: يظهر فقط إن كانت الجمعية فعّلته، لتستطيع إيقافه بعد إضافة قواعدها */
const legacyOn = computed(() => !!s.value && Object.values(s.value.events).some((e) => e.channel !== 'off'));
const unsaved = computed(() => !!s.value && (form.smsSecret || form.waToken));
const fmt = (d: string) => new Date(d).toLocaleString('ar-SA', { dateStyle: 'medium', timeStyle: 'short' });
</script>

<template>
  <div class="msg-page">
    <div class="page-head">
      <h1>الرسائل النصية والواتساب</h1>
      <router-link to="/settings/messages" class="btn">سجل الرسائل</router-link>
    </div>
    <div v-if="loadError" class="alert alert-error">{{ loadError }}</div>
    <template v-if="s">
      <p class="muted intro">
        اربط حساب الجمعية لدى مزود الرسائل النصية أو واتساب للأعمال، ليرسل النظام الرسائل باسم الجمعية.
        تكلفة الرسائل على حساب الجمعية لدى المزود مباشرة. بيانات الحساب تُحفظ مشفرة ولا تظهر بعد حفظها.
      </p>

      <div class="msg-stats">
        <div class="card stat"><b>{{ s.usage.smsSent }}</b><span>رسالة نصية هذا الشهر ({{ s.usage.smsSegments }} محتسبة)</span></div>
        <div class="card stat"><b>{{ s.usage.waSent }}</b><span>رسالة واتساب هذا الشهر</span></div>
        <div class="card stat"><b>{{ s.usage.sentLast24h }} / {{ s.dailyLimit }}</b><span>آخر 24 ساعة من الحد اليومي</span></div>
        <div class="card stat" :class="{ warn: s.usage.failed }"><b>{{ s.usage.failed }}</b><span>لم تُرسل هذا الشهر</span></div>
      </div>

      <nav class="tabs" role="tablist">
        <button v-for="[k, label] in TABS" :key="k" type="button" role="tab" :aria-selected="tab === k" :class="['tab', { on: tab === k }]" @click="tab = k">{{ label }}</button>
      </nav>

      <MessageTemplatesPane v-if="tab === 'templates'" :wa-ready="s.waReady" @changed="load" />
      <MessageRulesPane v-else-if="tab === 'rules'" :sms-ready="s.smsReady" :wa-ready="s.waReady" @changed="load" />

      <template v-else>
      <div v-if="formError" class="alert alert-error">{{ formError }}</div>

      <form @submit.prevent="save">
        <section class="card msg-card">
          <div class="msg-card-head">
            <h2>الرسائل النصية (SMS)</h2>
            <span :class="['badge', s.smsReady ? 'badge-success' : 'badge-muted']">{{ s.smsReady ? 'مفعلة وجاهزة' : 'غير مفعلة' }}</span>
          </div>
          <div class="grid2">
            <div class="field">
              <label>المزود</label>
              <select v-model="form.smsProvider" class="input">
                <option value="">اختر المزود</option>
                <option v-for="p in s.providers" :key="p.code" :value="p.code">{{ p.name }}</option>
              </select>
              <small v-if="form.smsProvider" class="muted">{{ SIGNUP[form.smsProvider] }}</small>
            </div>
            <div class="field">
              <label>اسم المرسل المعتمد</label>
              <input v-model="form.smsSender" class="input" dir="ltr" maxlength="11" placeholder="Sanabel" />
              <small class="muted">بحروف إنجليزية كما اعتمدته هيئة الاتصالات لدى المزود.</small>
            </div>
            <div v-if="form.smsProvider === 'msegat'" class="field">
              <label>اسم المستخدم في Msegat</label>
              <input v-model="form.smsUsername" class="input" dir="ltr" maxlength="100" />
            </div>
            <div class="field">
              <label>{{ form.smsProvider === 'unifonic' ? 'AppSid' : 'مفتاح الحساب (API Key)' }}</label>
              <input v-model="form.smsSecret" class="input" dir="ltr" type="password" autocomplete="off"
                :placeholder="s.hasSmsSecret ? `محفوظ ينتهي بـ ${s.smsSecretHint || '••••'} (اتركه فارغًا لإبقائه)` : 'الصق المفتاح هنا'" />
              <label v-if="s.hasSmsSecret" class="check small"><input v-model="form.clearSmsSecret" type="checkbox" /> حذف المفتاح المحفوظ</label>
            </div>
          </div>
          <label class="check"><input v-model="form.smsEnabled" type="checkbox" /> تفعيل الإرسال بالرسائل النصية</label>
        </section>

        <section class="card msg-card">
          <div class="msg-card-head">
            <h2>واتساب للأعمال (من Meta)</h2>
            <span :class="['badge', s.waReady ? 'badge-success' : 'badge-muted']">{{ s.waReady ? 'مفعل وجاهز' : 'غير مفعل' }}</span>
          </div>
          <p class="muted small">
            يلزم حساب «WhatsApp Business Platform» للجمعية لدى Meta. واتساب لا يسمح بأن تبدأ الجمعية المحادثة إلا بقالب معتمد مسبقًا من Meta،
            فأنشئ القوالب في حسابك أولًا ثم اكتب أسماءها هنا كما هي.
          </p>
          <div class="grid2">
            <div class="field">
              <label>معرف رقم الهاتف (Phone number ID)</label>
              <input v-model="form.waPhoneNumberId" class="input" dir="ltr" inputmode="numeric" maxlength="30" />
            </div>
            <div class="field">
              <label>رمز الوصول الدائم (Access token)</label>
              <input v-model="form.waToken" class="input" dir="ltr" type="password" autocomplete="off"
                :placeholder="s.hasWaToken ? `محفوظ ينتهي بـ ${s.waTokenHint || '••••'} (اتركه فارغًا لإبقائه)` : 'الصق الرمز هنا'" />
              <label v-if="s.hasWaToken" class="check small"><input v-model="form.clearWaToken" type="checkbox" /> حذف الرمز المحفوظ</label>
            </div>
            <div class="field">
              <label>القالب العام للرسائل اليدوية</label>
              <input v-model="form.generalName" class="input" dir="ltr" placeholder="general_message" />
              <small class="muted">قالب معتمد فيه متغير واحد {{ '{' + '{1}' + '}' }} يوضع فيه نص الرسالة التي يكتبها الموظف.</small>
            </div>
            <div class="field">
              <label>لغة القالب</label>
              <input v-model="form.generalLang" class="input" dir="ltr" maxlength="6" placeholder="ar" />
            </div>
          </div>
          <label class="check"><input v-model="form.waEnabled" type="checkbox" /> تفعيل الإرسال بالواتساب</label>
        </section>

        <section v-if="legacyOn" class="card msg-card">
          <h2>الإشعار الافتراضي القديم</h2>
          <p class="muted small">إشعار بنص ثابت فعّلته سابقًا. يتوقف تلقائيًا عن أي حدث تضيف له قاعدة في تبويب «قواعد الإرسال»، ويمكنك إيقافه من هنا.</p>
          <div v-for="e in s.eventsCatalog" :key="e.code" class="event-row">
            <div class="event-name">{{ e.name }}</div>
            <select v-model="form.events[e.code].channel" class="input">
              <option value="off">موقوف</option>
              <option value="sms">رسالة نصية</option>
              <option value="whatsapp">واتساب</option>
            </select>
            <template v-if="form.events[e.code].channel === 'whatsapp'">
              <input v-model="form.events[e.code].name" class="input" dir="ltr" placeholder="اسم القالب" />
              <input v-model="form.events[e.code].language" class="input lang" dir="ltr" placeholder="ar" />
              <small class="muted full">متغيرات القالب بالترتيب: <span v-for="(p, i) in e.params" :key="p">{{ '{' + '{' + (i + 1) + '}' + '}' }} {{ p }}{{ i < e.params.length - 1 ? '، ' : '' }}</span></small>
            </template>
          </div>
        </section>

        <section class="card msg-card">
          <h2>الحد اليومي</h2>
          <div class="field" style="max-width: 260px">
            <label>أقصى عدد للرسائل في 24 ساعة</label>
            <input v-model.number="form.dailyLimit" class="input" type="number" min="1" max="10000" required />
            <small class="muted">حماية من الإرسال الخاطئ واستهلاك الرصيد. ما زاد عليه يبقى في الانتظار ويُرسل لاحقًا.</small>
          </div>
        </section>

        <div class="save-bar">
          <button class="btn btn-primary" :disabled="saving">حفظ الإعدادات</button>
          <span v-if="s.updatedByName" class="muted small">آخر تعديل: {{ s.updatedByName }} · {{ fmt(s.updatedAt) }}</span>
        </div>
      </form>

      <section class="card msg-card">
        <h2>رسالة تجريبية</h2>
        <p class="muted small">احفظ الإعدادات أولًا، ثم أرسل رسالة لجوالك للتأكد من صحة الربط.<span v-if="unsaved"> لديك بيانات لم تُحفظ بعد.</span></p>
        <div class="test-row">
          <input v-model="testTo" class="input" dir="ltr" placeholder="05xxxxxxxx" maxlength="20" />
          <button type="button" class="btn" :disabled="!testTo || !s.smsReady || !!testing" @click="test('sms')">{{ testing === 'sms' ? 'جارٍ الإرسال…' : 'تجربة الرسالة النصية' }}</button>
          <button type="button" class="btn" :disabled="!testTo || !s.waManualReady || !!testing" @click="test('whatsapp')">{{ testing === 'whatsapp' ? 'جارٍ الإرسال…' : 'تجربة الواتساب' }}</button>
        </div>
        <div v-if="testResult" :class="['alert', testResult.ok ? 'alert-success' : 'alert-error']" style="margin-top: 12px">{{ testResult.text }}</div>
      </section>

      <section v-if="s.history.length" class="card msg-card">
        <button type="button" class="btn btn-sm" style="align-self: flex-start" @click="showHistory = !showHistory">{{ showHistory ? 'إخفاء' : 'عرض' }} سجل تغييرات الإعدادات ({{ s.history.length }})</button>
        <ul v-if="showHistory" class="history">
          <li v-for="h in s.history" :key="h.at"><b>{{ h.by }}</b> <span class="muted small">{{ fmt(h.at) }}</span><div class="small">{{ historyText(h) }}</div></li>
        </ul>
      </section>
      </template>
    </template>
  </div>
</template>

<style scoped>
.intro { margin-bottom: 16px; max-width: 820px; }
.msg-stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); gap: 12px; margin-bottom: 18px; }
.stat { display: flex; flex-direction: column; gap: 4px; padding: 14px 16px; }
.stat b { font-size: 1.35rem; }
.stat span { color: var(--muted); font-size: 0.85rem; }
.stat.warn b { color: var(--danger); }
.msg-card { padding: 18px 20px; margin-bottom: 16px; display: flex; flex-direction: column; gap: 12px; }
.msg-card-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.msg-card h2 { font-size: 1.05rem; margin: 0; }
.grid2 { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 12px 18px; }
.event-row { display: grid; grid-template-columns: minmax(200px, 1fr) 160px 200px 80px; gap: 10px; align-items: center; padding: 10px 0; border-top: 1px solid var(--border); }
.event-row .full { grid-column: 1 / -1; }
.event-name { font-weight: 600; }
.save-bar { display: flex; align-items: center; gap: 14px; margin-bottom: 18px; flex-wrap: wrap; }
.tabs { display: flex; gap: 4px; border-bottom: 1px solid var(--border); margin-bottom: 18px; flex-wrap: wrap; }
.tab { background: none; border: 0; padding: 10px 16px; font: inherit; color: var(--muted); cursor: pointer; border-bottom: 2px solid transparent; margin-bottom: -1px; }
.tab.on { color: var(--primary); border-bottom-color: var(--primary); font-weight: 600; }
.history { list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; gap: 8px; }
.history li { border-top: 1px solid var(--border); padding-top: 8px; }
.test-row { display: flex; gap: 10px; flex-wrap: wrap; }
.test-row .input { max-width: 220px; }
@media (max-width: 720px) {
  .event-row { grid-template-columns: 1fr; }
}
</style>
