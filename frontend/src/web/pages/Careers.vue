<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue';
import PageHead from '../PageHead.vue';
import { setTitle } from '../parts';
import { visitMeta } from '../site';

/**
 * صفحة التوظيف: الوظائف المعلنة من شؤون الموظفين في النظام، ونموذج التقديم (بيانات المتقدم والسيرة الذاتية PDF)
 * الذي يصل للنظام مرشحًا جديدًا في «التوظيف والمقابلات».
 */
interface Posting { id: string; title: string; summary: string; requirements: string | null; engagement: string; engagementLabel: string; location: string | null; closesOn: string | null }
const EDUCATION = ['ثانوي', 'دبلوم', 'بكالوريوس', 'ماجستير', 'دكتوراه', 'أخرى'];
const postings = ref<Posting[]>([]);
const loaded = ref(false);
const chosen = ref<Posting | null>(null);
const showForm = ref(false);
const blank = () => ({
  fullName: '', email: '', phone: '', city: '', nationality: '', gender: '', education: '', specialization: '', experienceYears: '', currentEmployer: '',
  availability: '', coverLetter: '', relativeDisclosure: '', consent: false, website: '',
});
const f = reactive(blank());
const cv = ref<File | null>(null);
const sending = ref(false);
const ok = ref(false);
const err = ref('');

onMounted(async () => {
  setTitle('التوظيف', 'انضموا إلى فريق رعاية وطن: الوظائف المتاحة ونموذج التقديم بالسيرة الذاتية.');
  try {
    const r = await fetch('/api/public/web/careers');
    if (r.ok) postings.value = (await r.json()).postings ?? [];
  } finally {
    loaded.value = true;
  }
});

function apply(p: Posting | null) {
  chosen.value = p;
  showForm.value = true;
  ok.value = false;
  err.value = '';
  setTimeout(() => document.getElementById('apply')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
}
function pickCv(e: Event) {
  const file = (e.target as HTMLInputElement).files?.[0] ?? null;
  err.value = '';
  if (file && (file.type !== 'application/pdf' || file.size > 5 * 1024 * 1024)) {
    err.value = 'السيرة الذاتية ملف PDF لا يزيد عن 5 ميجابايت';
    cv.value = null;
    return;
  }
  cv.value = file;
}
const fmt = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString('ar-SA-u-ca-gregory', { day: 'numeric', month: 'long', year: 'numeric' });

async function submit() {
  err.value = '';
  if (f.fullName.trim().length < 5 || !f.email.trim()) { err.value = 'اكتبوا الاسم الكامل والبريد الإلكتروني'; return; }
  if (f.phone.trim() && !/^05\d{8}$/.test(f.phone.trim())) { err.value = 'رقم الجوال يبدأ بـ 05 ومكوّن من 10 أرقام'; return; }
  if (!cv.value) { err.value = 'أرفقوا السيرة الذاتية (PDF)'; return; }
  if (!f.consent) { err.value = 'وافقوا على استخدام بياناتكم لغرض التوظيف'; return; }
  const fd = new FormData();
  for (const [k, v] of Object.entries(f)) {
    if (k === 'consent') continue;
    const s = String(v).trim();
    if (s || k === 'website') fd.append(k, s);
  }
  fd.append('consent', 'true');
  if (chosen.value) fd.append('postingId', chosen.value.id);
  fd.append('page', visitMeta().page);
  fd.append('cv', cv.value);
  sending.value = true;
  try {
    const r = await fetch('/api/public/web/careers/apply', { method: 'POST', body: fd });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) {
      const msg = Array.isArray(data.message) ? data.message.join('، ') : data.message;
      throw new Error(r.status === 429 ? 'محاولات كثيرة، انتظروا دقيقة ثم أعيدوا المحاولة' : msg || 'تعذر الإرسال، حاولوا مرة أخرى');
    }
    ok.value = true;
    Object.assign(f, blank());
    cv.value = null;
  } catch (e) {
    err.value = (e as Error).message;
  } finally {
    sending.value = false;
  }
}
</script>

<template>
  <PageHead title="التوظيف" lead="نبحث عن كفاءات تؤمن بأثر القطاع غير الربحي والقطاع الصحي. اطلعوا على الوظائف المتاحة وقدّموا بياناتكم وسيرتكم الذاتية، وسيتواصل معكم فريق الموارد البشرية إن ناسبت الوظيفة." :crumbs="[{ l: 'التوظيف' }]" />
  <section class="band"><div class="wrap">
    <div class="sec-head"><h2>الوظائف المتاحة</h2></div>
    <p v-if="loaded && !postings.length" class="note">لا توجد وظائف معلنة حاليًا. يمكنكم تقديم طلب توظيف عام ونحفظه لفرص قادمة.</p>
    <div class="grid" style="display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 20px">
      <article v-for="p in postings" :key="p.id" class="card" style="display: grid; gap: 10px; align-content: start">
        <h3 style="margin: 0">{{ p.title }}</h3>
        <div class="tag-row"><span class="tag">{{ p.engagementLabel }}</span><span v-if="p.location" class="tag">{{ p.location }}</span></div>
        <p style="white-space: pre-line; margin: 0">{{ p.summary }}</p>
        <template v-if="p.requirements"><b>المتطلبات</b><p class="note" style="white-space: pre-line; margin: 0">{{ p.requirements }}</p></template>
        <p v-if="p.closesOn" class="note" style="margin: 0">آخر يوم للتقديم: {{ fmt(p.closesOn) }}</p>
        <button class="btn btn-primary" type="button" @click="apply(p)">قدّم على الوظيفة</button>
      </article>
      <article class="card" style="display: grid; gap: 10px; align-content: start">
        <h3 style="margin: 0">طلب توظيف عام</h3>
        <p class="note" style="margin: 0">لم تجدوا وظيفة مناسبة؟ أرسلوا بياناتكم وسيرتكم الذاتية في مجالات خدماتنا، ونتواصل معكم عند توفر فرصة.</p>
        <button class="btn" type="button" @click="apply(null)">قدّم طلبًا عامًا</button>
      </article>
    </div>
  </div></section>

  <section v-if="showForm" id="apply" class="band alt"><div class="wrap two-col">
    <div v-if="ok" class="card ok-box" role="status">
      <h2>استلمنا طلبكم</h2>
      <p>شكرًا لاهتمامكم بالعمل في رعاية وطن. يراجع فريق الموارد البشرية الطلبات، ويتواصل مع من تتوافق بياناته مع متطلبات الوظيفة لتحديد موعد المقابلة.</p>
    </div>
    <form v-else class="card" novalidate @submit.prevent="submit">
      <h2>نموذج التقديم <small class="note">· {{ chosen ? chosen.title : 'طلب توظيف عام' }}</small></h2>
      <div class="field"><label for="c-name">الاسم الكامل <span class="req">*</span></label><input id="c-name" v-model="f.fullName" class="input" required maxlength="200" autocomplete="name" /></div>
      <div class="frow">
        <div class="field"><label for="c-email">البريد الإلكتروني <span class="req">*</span></label><input id="c-email" v-model="f.email" type="email" class="input" dir="ltr" required maxlength="200" autocomplete="email" /></div>
        <div class="field"><label for="c-phone">الجوال</label><input id="c-phone" v-model="f.phone" class="input" dir="ltr" inputmode="tel" placeholder="05xxxxxxxx" autocomplete="tel" /></div>
      </div>
      <div class="frow">
        <div class="field"><label for="c-city">المدينة</label><input id="c-city" v-model="f.city" class="input" maxlength="100" /></div>
        <div class="field"><label for="c-nat">الجنسية</label><input id="c-nat" v-model="f.nationality" class="input" maxlength="100" /></div>
        <div class="field"><label for="c-gender">الجنس</label><select id="c-gender" v-model="f.gender" class="input"><option value="">—</option><option value="male">ذكر</option><option value="female">أنثى</option></select></div>
      </div>
      <div class="frow">
        <div class="field"><label for="c-edu">المؤهل العلمي</label><select id="c-edu" v-model="f.education" class="input"><option value="">—</option><option v-for="x in EDUCATION" :key="x">{{ x }}</option></select></div>
        <div class="field"><label for="c-spec">التخصص</label><input id="c-spec" v-model="f.specialization" class="input" maxlength="200" /></div>
        <div class="field"><label for="c-exp">سنوات الخبرة</label><input id="c-exp" v-model="f.experienceYears" type="number" min="0" max="60" class="input" /></div>
      </div>
      <div class="frow">
        <div class="field"><label for="c-emp">جهة العمل الحالية</label><input id="c-emp" v-model="f.currentEmployer" class="input" maxlength="200" /></div>
        <div class="field"><label for="c-av">موعد المباشرة المتاح</label><input id="c-av" v-model="f.availability" class="input" maxlength="100" placeholder="فوري، بعد شهر ..." /></div>
      </div>
      <div class="field"><label for="c-cover">نبذة عنكم ولماذا تناسبكم الوظيفة</label><textarea id="c-cover" v-model="f.coverLetter" class="input" maxlength="3000" /></div>
      <div class="field"><label for="c-rel">هل لكم قرابة بأحد أعضاء مجلس المديرين أو المدير التنفيذي أو موظفي الشركة؟ اذكروا الاسم وصلة القرابة</label><input id="c-rel" v-model="f.relativeDisclosure" class="input" maxlength="500" placeholder="لا يوجد" /></div>
      <div class="field"><label for="c-cv">السيرة الذاتية (PDF حتى 5 ميجابايت) <span class="req">*</span></label><input id="c-cv" type="file" accept="application/pdf" class="input" required @change="pickCv" /></div>
      <div class="hp" aria-hidden="true"><label for="c-web">الموقع</label><input id="c-web" v-model="f.website" tabindex="-1" autocomplete="off" /></div>
      <label class="note" style="display: flex; gap: 8px; align-items: flex-start"><input v-model="f.consent" type="checkbox" /> أوافق على استخدام بياناتي وسيرتي الذاتية لغرض التوظيف في رعاية وطن فقط، وحفظها مدة الاحتفاظ بسجلات التوظيف.</label>
      <p v-if="err" class="err">{{ err }}</p>
      <button class="btn btn-primary" type="submit" :disabled="sending">{{ sending ? 'جارٍ الإرسال…' : 'إرسال الطلب' }}</button>
    </form>
    <aside style="display: grid; gap: 20px; align-content: start">
      <div class="side-box"><h3>كيف نختار</h3><ol class="note" style="padding-inline-start: 18px; margin: 0">
        <li>نراجع الطلبات وفق متطلبات الوصف الوظيفي.</li>
        <li>نجري مقابلة شخصية بلجنة من شخصين على الأقل وبمعايير تقييم مكتوبة.</li>
        <li>توصي اللجنة، ثم يُعتمد التعيين ونتواصل معكم.</li>
      </ol></div>
      <div class="side-box"><h3>خصوصية بياناتكم</h3><p class="note">لا نطلب رقم الهوية في هذه المرحلة. تُحفظ بياناتكم وسيرتكم في نظامنا الداخلي ولا يطلع عليها إلا فريق الموارد البشرية ولجنة المقابلة.</p></div>
    </aside>
  </div></section>
</template>
