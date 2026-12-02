<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api } from '../../../api';
import CountUp from '../../../shared/CountUp.vue';
import { useSession } from '../../../stores/session';
import { useToast } from '../../../stores/toast';
import { P, fmtDate } from '../lib';
import { CAND_COLOR, EDUCATION, INT_COLOR, REC_COLOR, tag, type CandidateRow, type Lookups } from '../recruitment';
import '../../../shared/module.css';
import '../hr.css';

/**
 * التوظيف والمقابلات الشخصية (QP-HR-01): طلبات صفحة التوظيف بالموقع والمرشحون المضافون من شؤون الموظفين،
 * والمقابلات بلجانها ونتائجها، وإعلانات الوظائف المنشورة في الموقع.
 */
const session = useSession();
const toast = useToast();
const route = useRoute();
const router = useRouter();
type Tab = 'candidates' | 'interviews' | 'postings';
const tab = ref<Tab>((['candidates', 'interviews', 'postings'].includes(String(route.query.tab)) ? route.query.tab : 'candidates') as Tab);
watch(tab, (t) => router.replace({ query: { ...route.query, tab: t } }));
const lk = ref<Lookups | null>(null);
const summary = ref<{ new: number; inProgress: number; pending: number; approved: number } | null>(null);
const candidates = ref<CandidateRow[]>([]);
interface IntRow {
  id: string; interviewNo: number; round: number; interviewDate: string; interviewTime: string | null; candidateId: string; candidateName: string | null; jobTitle: string | null;
  committee: string[]; evaluated: number; members: number; score: number | null; passScore: number; recommendation: string | null; status: string; statusLabel: string;
}
const interviews = ref<IntRow[]>([]);
interface PostingRow {
  id: string; jobId: string; title: string; summary: string; requirements: string | null; engagement: 'staff' | 'contractor'; location: string | null; closesOn: string | null;
  isPublished: boolean; applicants: number; open: boolean;
}
const postings = ref<PostingRow[]>([]);
const status = ref('');
const q = ref('');
const error = ref('');
const canManage = computed(() => session.can(P.recruitment));

async function load() {
  try {
    const [l, s, c, i] = await Promise.all([
      api<Lookups>('/hr/recruitment/lookups'), api<typeof summary.value>('/hr/recruitment/summary'),
      api<CandidateRow[]>(`/hr/recruitment/candidates${status.value ? `?status=${status.value}` : ''}`), api<IntRow[]>('/hr/recruitment/interviews'),
    ]);
    lk.value = l;
    summary.value = s;
    candidates.value = c;
    interviews.value = i;
    if (canManage.value) postings.value = await api<PostingRow[]>('/hr/recruitment/postings');
  } catch (e) {
    error.value = (e as Error).message;
  }
}
onMounted(load);
watch(status, load);
const shown = computed(() => candidates.value.filter((c) => !q.value || `${c.fullName} ${c.email} ${c.candidateNo} ${c.jobTitle ?? ''}`.includes(q.value.trim())));

// ---------------- مرشح جديد (QF-HR-01) لمن لم يتقدم من الموقع
const blank = () => ({
  fullName: '', email: '', phone: '', city: '', nationality: 'سعودي', gender: '' as '' | 'male' | 'female', education: '', specialization: '', experienceYears: '' as number | '',
  currentEmployer: '', availability: '', coverLetter: '', relativeDisclosure: '', jobId: '', engagement: 'staff' as 'staff' | 'contractor', source: 'manual', note: '',
});
const cf = reactive({ show: false, saving: false, data: blank(), cv: null as File | null });
function openCandidate() {
  cf.data = blank();
  cf.cv = null;
  cf.show = true;
}
const nn = (v: string | number | '') => (v === '' ? null : v);
async function createCandidate() {
  cf.saving = true;
  try {
    const d = cf.data;
    const c = await api<{ id: string }>('/hr/recruitment/candidates', {
      method: 'POST',
      json: {
        fullName: d.fullName, email: d.email, phone: nn(d.phone), city: nn(d.city), nationality: nn(d.nationality), gender: nn(d.gender), education: nn(d.education),
        specialization: nn(d.specialization), experienceYears: d.experienceYears === '' ? null : Number(d.experienceYears), currentEmployer: nn(d.currentEmployer),
        availability: nn(d.availability), coverLetter: nn(d.coverLetter), relativeDisclosure: nn(d.relativeDisclosure), jobId: nn(d.jobId), engagement: d.engagement,
        source: d.source, note: nn(d.note),
      },
    });
    if (cf.cv) {
      const fd = new FormData();
      fd.append('cv', cf.cv);
      await api(`/hr/recruitment/candidates/${c.id}/cv`, { method: 'POST', body: fd }).catch((e) => toast.error(`أُضيف المرشح ولم تُرفع السيرة: ${(e as Error).message}`));
    }
    toast.success('أُضيف المرشح. جدولوا مقابلته من صفحته');
    router.push(`/hr/recruitment/candidates/${c.id}`);
  } catch (e) {
    toast.error((e as Error).message);
  } finally {
    cf.saving = false;
  }
}

// ---------------- إعلانات الوظائف (صفحة التوظيف بالموقع)
const pf = reactive({ show: false, id: '', jobId: '', title: '', summary: '', requirements: '', engagement: 'staff' as 'staff' | 'contractor', location: 'الرياض', closesOn: '', isPublished: true });
function openPosting(p?: PostingRow) {
  Object.assign(pf, p
    ? { show: true, id: p.id, jobId: p.jobId, title: p.title, summary: p.summary, requirements: p.requirements ?? '', engagement: p.engagement, location: p.location ?? '', closesOn: p.closesOn ?? '', isPublished: p.isPublished }
    : { show: true, id: '', jobId: '', title: '', summary: '', requirements: '', engagement: 'staff', location: 'الرياض', closesOn: '', isPublished: true });
}
watch(() => pf.jobId, (id) => { if (!pf.id && !pf.title) pf.title = lk.value?.jobs.find((j) => j.id === id)?.title ?? ''; });
async function savePosting() {
  try {
    const json = { jobId: pf.jobId, title: pf.title, summary: pf.summary, requirements: pf.requirements || null, engagement: pf.engagement, location: pf.location || null, closesOn: pf.closesOn || null, isPublished: pf.isPublished };
    await api(pf.id ? `/hr/recruitment/postings/${pf.id}` : '/hr/recruitment/postings', { method: pf.id ? 'PUT' : 'POST', json });
    toast.success(pf.isPublished ? 'حُفظ الإعلان وظهر في صفحة التوظيف بالموقع' : 'حُفظ الإعلان (غير منشور)');
    pf.show = false;
    await load();
  } catch (e) {
    toast.error((e as Error).message);
  }
}
async function removePosting(p: PostingRow) {
  if (!confirm(`حذف إعلان «${p.title}»؟`)) return;
  try {
    await api(`/hr/recruitment/postings/${p.id}`, { method: 'DELETE' });
    await load();
  } catch (e) {
    toast.error((e as Error).message);
  }
}
const STATUSES = computed(() => [{ v: '', l: 'كل الحالات' }, ...Object.entries(lk.value?.statuses ?? {}).map(([v, l]) => ({ v, l }))]);
</script>

<template>
  <div>
    <section class="pm-hero hr-hero">
      <div>
        <p class="pm-kicker">شؤون الموظفين · QP-HR-01</p>
        <h1>التوظيف والمقابلات الشخصية</h1>
        <p class="pm-sub">تصل طلبات صفحة «التوظيف» في الموقع هنا، ويضيف شؤون الموظفين من لم يتقدم من الموقع. لكل مرشح مقابلة بلجنة من شخصين على الأقل ونموذج تقييم بمعايير مكتوبة، ثم توصية اللجنة واعتماد التعيين، وبعدها يُنشأ ملف الموظف أو المتعاون.</p>
      </div>
      <div class="pm-actions">
        <button v-if="canManage" class="btn hr-glow" @click="openCandidate">+ مرشح جديد</button>
        <button v-if="canManage" class="btn" @click="openPosting()">+ إعلان وظيفة</button>
        <RouterLink v-if="session.can(P.settings)" to="/hr/settings?tab=recruitment" class="btn hr-ghost">معايير التقييم</RouterLink>
        <RouterLink v-if="session.can('hr.reports.read')" to="/hr/reports" class="btn hr-ghost">سجل المرشحين QR-HR-01</RouterLink>
      </div>
      <div v-if="summary" class="pm-kpis">
        <div class="pm-kpi" style="--a: #0ea5e9; --i: 0"><span>طلبات جديدة</span><strong><CountUp :value="summary.new" /></strong></div>
        <div class="pm-kpi" style="--a: #f59e0b; --i: 1"><span>قيد الفرز والمقابلة</span><strong><CountUp :value="summary.inProgress" /></strong></div>
        <div class="pm-kpi" style="--a: #f97316; --i: 2"><span>بانتظار اعتماد التعيين</span><strong><CountUp :value="summary.pending" /></strong></div>
        <div class="pm-kpi" style="--a: #10b981; --i: 3"><span>معتمدون للتعيين</span><strong><CountUp :value="summary.approved" /></strong></div>
      </div>
    </section>
    <div v-if="error" class="alert alert-error">{{ error }}</div>
    <p v-if="lk?.config.requireInterview" class="alert alert-success">التعيين يكون من مرشح اعتُمد تعيينه بعد المقابلة الشخصية: افتح المرشح المعتمد واضغط «تعيين» لإنشاء ملفه.</p>

    <div class="hr-tabs">
      <button :class="['hr-tab', { on: tab === 'candidates' }]" @click="tab = 'candidates'">المرشحون والطلبات</button>
      <button :class="['hr-tab', { on: tab === 'interviews' }]" @click="tab = 'interviews'">المقابلات</button>
      <button v-if="canManage" :class="['hr-tab', { on: tab === 'postings' }]" @click="tab = 'postings'">إعلانات الوظائف في الموقع</button>
    </div>

    <section v-if="tab === 'candidates'" class="card pm-panel">
      <div class="hr-toolbar">
        <select v-model="status" class="input"><option v-for="s in STATUSES" :key="s.v" :value="s.v">{{ s.l }}</option></select>
        <span class="grow" />
        <input v-model="q" class="input" placeholder="بحث بالاسم أو البريد أو الرقم أو الوظيفة" />
      </div>
      <div class="table-wrap">
        <table class="table">
          <thead><tr><th>الرقم</th><th>المرشح</th><th>الوظيفة</th><th>المصدر</th><th>المؤهل والخبرة</th><th>تاريخ الطلب</th><th>النتيجة</th><th>الحالة</th></tr></thead>
          <tbody>
            <tr v-for="c in shown" :key="c.id" class="hr-row-click" @click="router.push(`/hr/recruitment/candidates/${c.id}`)">
              <td class="hr-num">{{ c.candidateNo }}</td>
              <td>{{ c.fullName }} <small v-if="c.hasCv" class="pm-muted">· سيرة ذاتية</small><br /><small class="pm-muted" dir="ltr">{{ c.email }}</small></td>
              <td>{{ c.jobTitle ?? 'طلب توظيف عام' }}</td>
              <td>{{ c.sourceLabel }}</td>
              <td>{{ c.education ?? '—' }}<template v-if="c.experienceYears !== null"> · {{ c.experienceYears }} سنوات</template></td>
              <td>{{ fmtDate(c.createdAt) }}</td>
              <td class="hr-num">{{ c.score === null ? '—' : `${c.score} / 100` }}</td>
              <td><span class="pm-tag" :style="tag(CAND_COLOR[c.status])">{{ c.statusLabel }}</span></td>
            </tr>
          </tbody>
        </table>
        <p v-if="lk && !shown.length" class="pm-empty">لا يوجد مرشحون</p>
      </div>
    </section>

    <section v-else-if="tab === 'interviews'" class="card pm-panel">
      <div class="table-wrap">
        <table class="table">
          <thead><tr><th>الرقم</th><th>التاريخ</th><th>المرشح</th><th>الوظيفة</th><th>اللجنة</th><th>التقييمات</th><th>النتيجة</th><th>التوصية</th><th>الحالة</th></tr></thead>
          <tbody>
            <tr v-for="i in interviews" :key="i.id" class="hr-row-click" @click="router.push(`/hr/recruitment/interviews/${i.id}`)">
              <td class="hr-num">{{ i.interviewNo }}<small v-if="i.round > 1" class="pm-muted"> · جولة {{ i.round }}</small></td>
              <td>{{ fmtDate(i.interviewDate) }} <small class="pm-muted">{{ i.interviewTime ?? '' }}</small></td>
              <td>{{ i.candidateName }}</td>
              <td>{{ i.jobTitle }}</td>
              <td><small>{{ i.committee.join('، ') }}</small></td>
              <td class="hr-num">{{ i.evaluated }} / {{ i.members }}</td>
              <td class="hr-num" :style="{ color: i.score !== null && i.score < i.passScore ? '#ef4444' : undefined }">{{ i.score === null ? '—' : i.score }}</td>
              <td><span v-if="i.recommendation" class="pm-tag" :style="tag(REC_COLOR[i.recommendation])">{{ lk?.recommendations[i.recommendation] }}</span></td>
              <td><span class="pm-tag" :style="tag(INT_COLOR[i.status])">{{ i.statusLabel }}</span></td>
            </tr>
          </tbody>
        </table>
        <p v-if="lk && !interviews.length" class="pm-empty">لا توجد مقابلات. تُجدول المقابلة من صفحة المرشح.</p>
      </div>
    </section>

    <section v-else class="card pm-panel">
      <p class="pm-muted">الإعلان المنشور يظهر في صفحة «التوظيف» بالموقع حتى تاريخ إغلاقه، ويتقدم الزائر عليه بنموذج بياناته وسيرته الذاتية فيصل هنا مرشحًا جديدًا. «طلب توظيف عام» متاح دائمًا لمن لا يجد وظيفة معلنة.</p>
      <div class="table-wrap">
        <table class="table">
          <thead><tr><th>الإعلان</th><th>النوع</th><th>المكان</th><th>آخر يوم للتقديم</th><th>المتقدمون</th><th>الحالة</th><th /></tr></thead>
          <tbody>
            <tr v-for="p in postings" :key="p.id">
              <td><b>{{ p.title }}</b><br /><small class="pm-muted">{{ lk?.jobs.find((j) => j.id === p.jobId)?.title }}</small></td>
              <td>{{ lk?.engagements[p.engagement] }}</td>
              <td>{{ p.location ?? '—' }}</td>
              <td>{{ p.closesOn ? fmtDate(p.closesOn) : 'حتى الإغلاق' }}</td>
              <td class="hr-num">{{ p.applicants }}</td>
              <td><span class="pm-tag" :style="tag(p.open ? '#10b981' : '#94a3b8')">{{ p.open ? 'منشور ومفتوح' : p.isPublished ? 'انتهى التقديم' : 'غير منشور' }}</span></td>
              <td style="white-space: nowrap"><button class="btn btn-sm" @click="openPosting(p)">تعديل</button> <button v-if="!p.applicants" class="btn btn-sm" @click="removePosting(p)">حذف</button></td>
            </tr>
          </tbody>
        </table>
        <p v-if="!postings.length" class="pm-empty">لا توجد إعلانات. أضيفوا إعلانًا ليظهر في صفحة التوظيف بالموقع.</p>
      </div>
    </section>

    <div v-if="cf.show" class="modal-backdrop" @click.self="cf.show = false">
      <form class="card modal modal-wide" style="max-width: 860px" @submit.prevent="createCandidate">
        <h2>مرشح جديد <small class="pm-muted">· نموذج بيانات المرشح QF-HR-01</small></h2>
        <p class="pm-muted">لمن لم يتقدم من صفحة التوظيف بالموقع: ترشيح، أو منصة توظيف، أو سيرة وصلت بالبريد.</p>
        <div class="hr-sec">البيانات الشخصية</div>
        <div class="hr-fields">
          <label class="field" style="grid-column: span 2"><span>الاسم الكامل</span><input v-model="cf.data.fullName" class="input" required minlength="5" maxlength="200" /></label>
          <label class="field"><span>البريد الإلكتروني</span><input v-model="cf.data.email" type="email" class="input" dir="ltr" required /></label>
          <label class="field"><span>الجوال</span><input v-model="cf.data.phone" class="input hr-code" placeholder="05xxxxxxxx" /></label>
          <label class="field"><span>المدينة</span><input v-model="cf.data.city" class="input" /></label>
          <label class="field"><span>الجنسية</span><input v-model="cf.data.nationality" class="input" /></label>
          <label class="field"><span>الجنس</span><select v-model="cf.data.gender" class="input"><option value="">—</option><option value="male">ذكر</option><option value="female">أنثى</option></select></label>
        </div>
        <div class="hr-sec">المؤهل والخبرة</div>
        <div class="hr-fields">
          <label class="field"><span>المؤهل العلمي</span><select v-model="cf.data.education" class="input"><option value="">—</option><option v-for="x in EDUCATION" :key="x">{{ x }}</option></select></label>
          <label class="field"><span>التخصص</span><input v-model="cf.data.specialization" class="input" /></label>
          <label class="field"><span>سنوات الخبرة</span><input v-model.number="cf.data.experienceYears" type="number" min="0" max="60" class="input" /></label>
          <label class="field"><span>جهة العمل الحالية</span><input v-model="cf.data.currentEmployer" class="input" /></label>
          <label class="field"><span>موعد المباشرة المتاح</span><input v-model="cf.data.availability" class="input" placeholder="فوري، بعد شهر ..." /></label>
          <label class="field"><span>السيرة الذاتية (PDF حتى 5 ميجابايت)</span><input type="file" accept="application/pdf" class="input" @change="cf.cv = ($event.target as HTMLInputElement).files?.[0] ?? null" /></label>
        </div>
        <div class="hr-sec">الترشيح</div>
        <div class="hr-fields">
          <label class="field" style="grid-column: span 2"><span>الوظيفة المرشح لها</span>
            <select v-model="cf.data.jobId" class="input"><option value="">تُحدد لاحقًا</option><option v-for="j in lk?.jobs ?? []" :key="j.id" :value="j.id">{{ j.code }} · {{ j.title }}</option></select>
          </label>
          <label class="field"><span>نوع الارتباط</span><select v-model="cf.data.engagement" class="input"><option value="staff">موظف</option><option value="contractor">متعاون</option></select></label>
          <label class="field"><span>مصدر الترشيح</span>
            <select v-model="cf.data.source" class="input"><option value="manual">إضافة من شؤون الموظفين</option><option value="referral">ترشيح</option><option value="platform">منصة توظيف</option><option value="other">أخرى</option></select>
          </label>
          <label class="field" style="grid-column: 1 / -1"><span>الإفصاح عن قرابة لعضو مجلس أو للمدير التنفيذي أو لمسؤول في الشركة</span><input v-model="cf.data.relativeDisclosure" class="input" placeholder="لا يوجد" /></label>
          <label class="field" style="grid-column: 1 / -1"><span>ملاحظة</span><textarea v-model="cf.data.note" class="input" rows="2" /></label>
        </div>
        <div class="modal-actions"><button type="button" class="btn" @click="cf.show = false">إلغاء</button><button class="btn btn-primary" :disabled="cf.saving">إضافة المرشح</button></div>
      </form>
    </div>

    <div v-if="pf.show" class="modal-backdrop" @click.self="pf.show = false">
      <form class="card modal" style="max-width: 680px" @submit.prevent="savePosting">
        <h2>{{ pf.id ? 'تعديل إعلان الوظيفة' : 'إعلان وظيفة في صفحة التوظيف' }}</h2>
        <label class="field"><span>الوظيفة (من الأوصاف الوظيفية)</span>
          <select v-model="pf.jobId" class="input" required><option value="" disabled>اختر الوظيفة</option><option v-for="j in lk?.jobs ?? []" :key="j.id" :value="j.id">{{ j.code }} · {{ j.title }}</option></select>
        </label>
        <label class="field"><span>عنوان الإعلان</span><input v-model="pf.title" class="input" required maxlength="200" /></label>
        <label class="field"><span>نبذة عن الوظيفة ومهامها</span><textarea v-model="pf.summary" class="input" rows="4" required minlength="10" maxlength="3000" /></label>
        <label class="field"><span>المتطلبات (المؤهل والخبرة)</span><textarea v-model="pf.requirements" class="input" rows="3" maxlength="3000" /></label>
        <div class="hr-fields">
          <label class="field"><span>نوع الارتباط</span><select v-model="pf.engagement" class="input"><option value="staff">موظف</option><option value="contractor">متعاون</option></select></label>
          <label class="field"><span>المكان</span><input v-model="pf.location" class="input" /></label>
          <label class="field"><span>آخر يوم للتقديم</span><input v-model="pf.closesOn" type="date" class="input" /></label>
        </div>
        <label class="field" style="flex-direction: row; gap: 8px; align-items: center"><input v-model="pf.isPublished" type="checkbox" /> منشور في صفحة التوظيف بالموقع</label>
        <div class="modal-actions"><button type="button" class="btn" @click="pf.show = false">إلغاء</button><button class="btn btn-primary">حفظ الإعلان</button></div>
      </form>
    </div>
  </div>
</template>
