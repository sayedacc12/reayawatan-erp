<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue';
import { useRoute } from 'vue-router';
import { api } from '../../../api';
import BrandMark from '../../../components/BrandMark.vue';
import { fmtDate, meetingIcs, timeText } from '../lib';
import '../meetings.css';

/** صفحة الدعوة الشخصية: الموعد والمكان وجدول الأعمال والملفات المتاحة والرد على الدعوة. الاجتماع السري برمز تحقق */
interface View {
  organization: string | null; name: string; role: string; confidential: boolean; needCode: boolean; cancelled?: boolean;
  channels?: { email: string | null; mobile: string | null };
  title?: string; refNo?: string; body?: string; date?: string; startTime?: string; endTime?: string | null; mode?: string; modeLabel?: string;
  location?: string | null; onlineLink?: string | null; objectives?: string | null; status?: string;
  agenda?: { seq: number; title: string; presenterName: string | null; durationMinutes: number | null }[];
  files?: { id: string; name: string; size: number; mime: string }[];
  rsvp?: string; rsvpLabel?: string; rsvpNote?: string | null; canRsvp?: boolean; expires?: string;
}
const token = useRoute().params.token as string;
const KEY = `mtg-invite:${token.slice(0, 12)}`;
const v = ref<View | null>(null);
const error = ref('');
const info = ref('');
const busy = ref(false);
const codeSent = ref(false);
const f = reactive({ code: '', rsvp: 'accepted' as 'accepted' | 'declined' | 'tentative', note: '' });
const session = () => sessionStorage.getItem(KEY) ?? '';
const headers = () => (session() ? { 'x-invite-session': session() } : undefined);

async function load() {
  try {
    v.value = await api<View>(`/public/meetings/invite/${token}`, { headers: headers() });
    if (v.value.rsvp && v.value.rsvp !== 'pending') f.rsvp = v.value.rsvp as typeof f.rsvp;
    error.value = '';
  } catch (e) {
    error.value = (e as Error).message;
  }
}
onMounted(load);

async function run(fn: () => Promise<void>) {
  busy.value = true;
  error.value = '';
  info.value = '';
  try {
    await fn();
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    busy.value = false;
  }
}
const sendCode = () => run(async () => {
  const r = await api<{ channels: { email: string | null; mobile: string | null }; minutes: number }>(`/public/meetings/invite/${token}/code`, { method: 'POST' });
  codeSent.value = true;
  info.value = `أرسلنا الرمز إلى ${[r.channels.email, r.channels.mobile].filter(Boolean).join(' و')}. صالح ${r.minutes} دقائق.`;
});
const verify = () => run(async () => {
  const r = await api<{ session: string }>(`/public/meetings/invite/${token}/verify`, { method: 'POST', json: { code: f.code } });
  sessionStorage.setItem(KEY, r.session);
  f.code = '';
  await load();
});
const reply = () => run(async () => {
  const r = await api<{ rsvpLabel: string }>(`/public/meetings/invite/${token}/rsvp`, { method: 'POST', json: { rsvp: f.rsvp, note: f.note || null }, headers: headers() });
  info.value = `سُجّل ردك: ${r.rsvpLabel}. شكرًا لك.`;
  await load();
});
/** تنزيل الملف بالترويسة (لا يوضع رمز الجلسة في الرابط) */
const download = (file: { id: string; name: string }) => run(async () => {
  const res = await fetch(`/api/public/meetings/invite/${token}/files/${file.id}`, { headers: headers() });
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).message || 'تعذر تنزيل الملف');
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement('a');
  a.href = url;
  a.download = file.name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
});
const size = (n: number) => (n > 1048576 ? `${(n / 1048576).toFixed(1)} م.ب` : `${Math.max(1, Math.round(n / 1024))} ك.ب`);
const addToCalendar = () => {
  const x = v.value;
  if (!x?.title || !x.date || !x.startTime) return;
  meetingIcs({ id: x.refNo ?? token.slice(0, 12), refNo: x.refNo ?? '', title: x.title, date: x.date, startTime: x.startTime, endTime: x.endTime ?? null,
    location: x.location ?? null, onlineLink: x.onlineLink ?? null, body: { name: x.body ?? '' } });
};
</script>

<template>
  <div class="ms">
    <div class="glow" aria-hidden="true"><span /><span /></div>
    <main class="wrap">
      <header class="top"><BrandMark :size="30" /><b>{{ v?.organization || 'رعاية وطن' }}</b></header>
      <div v-if="!v && error" class="card box">{{ error }}</div>

      <div v-else-if="v?.needCode" class="card box">
        <p class="kicker">دعوة لحضور اجتماع سري</p>
        <h1>مرحبًا {{ v.name }}</h1>
        <p class="muted">لحماية تفاصيل الاجتماع، نرسل رمز تحقق إلى {{ [v.channels?.email, v.channels?.mobile].filter(Boolean).join(' أو ') || 'بريدك أو جوالك المسجل' }}.</p>
        <button v-if="!codeSent" class="btn mt-glow" style="width: 100%; padding: 12px" :disabled="busy" @click="sendCode">أرسل رمز التحقق</button>
        <form v-else @submit.prevent="verify">
          <input v-model="f.code" class="input code" inputmode="numeric" maxlength="6" placeholder="••••••" dir="ltr" autocomplete="one-time-code" />
          <button class="btn mt-glow" style="width: 100%; margin-top: 12px; padding: 12px" :disabled="busy || f.code.length !== 6">فتح الدعوة</button>
          <button type="button" class="btn" style="width: 100%; margin-top: 8px" :disabled="busy" @click="sendCode">إعادة إرسال الرمز</button>
        </form>
        <div v-if="info" class="ok">{{ info }}</div>
        <div v-if="error" class="alert alert-error" style="margin-top: 10px">{{ error }}</div>
      </div>

      <div v-else-if="v?.cancelled" class="card box">
        <p class="kicker">{{ v.body }} · <span dir="ltr">{{ v.refNo }}</span></p>
        <h1>{{ v.title }}</h1>
        <p class="closed">أُلغي هذا الاجتماع الذي كان مقررًا {{ fmtDate(v.date!) }}. نعتذر عن ذلك.</p>
      </div>

      <template v-else-if="v">
        <div class="card box">
          <p class="kicker">{{ v.body }} · <span dir="ltr">{{ v.refNo }}</span><template v-if="v.confidential"> · سري</template></p>
          <h1>{{ v.title }}</h1>
          <p class="muted">مرحبًا {{ v.name }}<template v-if="v.role"> ({{ v.role }})</template>. هذه صفحة دعوتك الشخصية، فلا تشارك رابطها.</p>
          <dl class="facts">
            <div><dt>الموعد</dt><dd>{{ fmtDate(v.date!) }} · {{ timeText(v.startTime!) }}<template v-if="v.endTime"> - {{ timeText(v.endTime) }}</template></dd></div>
            <div><dt>طريقة الانعقاد</dt><dd>{{ v.modeLabel }}</dd></div>
            <div v-if="v.location"><dt>المكان</dt><dd>{{ v.location }}</dd></div>
            <div v-if="v.onlineLink"><dt>رابط الاجتماع</dt><dd><a :href="v.onlineLink" target="_blank" rel="noopener noreferrer" dir="ltr">{{ v.onlineLink }}</a></dd></div>
          </dl>
          <button type="button" class="btn btn-sm" @click="addToCalendar">إضافة إلى التقويم</button>
          <template v-if="v.objectives"><h2>الأهداف</h2><p class="txt">{{ v.objectives }}</p></template>
        </div>

        <div class="card box">
          <h2>تأكيد الحضور</h2>
          <p class="muted">ردك الحالي: <b>{{ v.rsvpLabel }}</b><template v-if="v.rsvpNote"> · {{ v.rsvpNote }}</template></p>
          <form v-if="v.canRsvp" @submit.prevent="reply">
            <div class="seg">
              <button type="button" :class="{ on: f.rsvp === 'accepted' }" @click="f.rsvp = 'accepted'">سأحضر</button>
              <button type="button" :class="{ on: f.rsvp === 'tentative' }" @click="f.rsvp = 'tentative'">مبدئيًا</button>
              <button type="button" :class="{ on: f.rsvp === 'declined' }" @click="f.rsvp = 'declined'">أعتذر</button>
            </div>
            <input v-model="f.note" class="input" :placeholder="f.rsvp === 'declined' ? 'سبب الاعتذار (إلزامي)' : 'ملاحظة (اختياري)'" maxlength="500" />
            <button class="btn mt-glow" style="width: 100%; margin-top: 10px; padding: 11px" :disabled="busy || (f.rsvp === 'declined' && !f.note.trim())">إرسال الرد</button>
          </form>
          <p v-else class="muted">انتهى وقت الرد على الدعوة.</p>
          <div v-if="info" class="ok">{{ info }}</div>
          <div v-if="error" class="alert alert-error" style="margin-top: 10px">{{ error }}</div>
        </div>

        <div class="card box">
          <h2>جدول الأعمال</h2>
          <ol v-if="v.agenda?.length" class="agenda"><li v-for="i in v.agenda" :key="i.seq">{{ i.title }}<small v-if="i.presenterName" class="muted"> · {{ i.presenterName }}</small></li></ol>
          <p v-else class="muted">لم يُضف جدول الأعمال بعد.</p>
          <h2 style="margin-top: 16px">الملفات</h2>
          <button v-for="file in v.files" :key="file.id" class="btn file" :disabled="busy" @click="download(file)">
            <span>📎 {{ file.name }}</span><small class="muted">{{ size(file.size) }}</small></button>
          <p v-if="!v.files?.length" class="muted">لا توجد ملفات متاحة حتى الآن. ستظهر هنا عندما يضيفها أمين السر.</p>
          <p v-if="v.expires" class="muted" style="font-size: .76rem; margin-top: 12px">ينتهي هذا الرابط {{ fmtDate(v.expires.slice(0, 10)) }}.</p>
        </div>
      </template>
    </main>
  </div>
</template>

<style scoped>
.ms { min-height: 100vh; background: var(--grad-dark); position: relative; overflow-x: hidden; padding: 24px 14px 60px; }
.glow { position: fixed; inset: 0; pointer-events: none; }
.glow span { position: absolute; width: 50vmax; height: 50vmax; border-radius: 50%; filter: blur(90px); opacity: .3; animation: drift 16s ease-in-out infinite alternate; }
.glow span:first-child { background: #6366f1; top: -20vmax; right: -15vmax; }
.glow span:last-child { background: #e8b04b; bottom: -25vmax; left: -15vmax; opacity: .2; animation-delay: -8s; }
@keyframes drift { to { transform: translate(5vmax, 4vmax) scale(1.08); } }
.wrap { position: relative; z-index: 1; max-width: 760px; margin: 0 auto; display: grid; gap: 14px; }
.top { display: flex; align-items: center; gap: 10px; color: #fff; font-size: 1.1rem; }
.box { padding: 24px; }
.box h1 { margin: 4px 0 6px; font-size: 1.35rem; }
.box h2 { font-size: 1.02rem; margin: 0 0 8px; }
.kicker { color: var(--primary); font-weight: 700; font-size: .82rem; margin: 0; }
.muted { color: var(--muted); }
.txt { white-space: pre-line; margin: 0; }
.facts { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 10px; margin: 14px 0; }
.facts div { background: var(--surface-2, #f6f8f5); border-radius: 12px; padding: 10px 12px; }
.facts dt { font-size: .76rem; color: var(--muted); }
.facts dd { margin: 2px 0 0; font-weight: 600; word-break: break-word; }
.agenda { margin: 0; padding-inline-start: 20px; line-height: 2; }
.file { display: flex; justify-content: space-between; width: 100%; margin-bottom: 6px; gap: 8px; }
.seg { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; margin-bottom: 10px; }
.seg button { border: 1px solid var(--border); background: transparent; border-radius: 12px; padding: 10px; cursor: pointer; font: inherit; color: inherit; }
.seg button.on { background: var(--primary); color: #fff; border-color: var(--primary); font-weight: 700; }
.code { font-size: 1.8rem; letter-spacing: 12px; text-align: center; font-family: ui-monospace, monospace; }
.closed { background: #fef2f2; color: #991b1b; border-radius: 12px; padding: 12px; }
.ok { background: #ecfdf5; color: #047857; border-radius: 12px; padding: 10px 12px; margin-top: 10px; }
</style>
