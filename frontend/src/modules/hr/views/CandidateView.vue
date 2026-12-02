<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue';
import { useRouter } from 'vue-router';
import { api, downloadProtectedFile } from '../../../api';
import { useSession } from '../../../stores/session';
import { useToast } from '../../../stores/toast';
import { P, fmtDate, todayStr } from '../lib';
import { CAND_COLOR, EDUCATION, INT_COLOR, REC_COLOR, tag, type Candidate, type Lookups } from '../recruitment';
import '../../../shared/module.css';
import '../hr.css';

/** ملف المرشح (QF-HR-01): بياناته وسيرته، والفرز، وجدولة المقابلة بلجنتها، ثم التعيين بعد الاعتماد */
const props = defineProps<{ id: string }>();
const session = useSession();
const toast = useToast();
const router = useRouter();
const c = ref<Candidate | null>(null);
const lk = ref<Lookups | null>(null);
const error = ref('');
const busy = ref(false);
const canManage = computed(() => session.can(P.recruitment));

async function load() {
  try {
    const [cand, l] = await Promise.all([api<Candidate>(`/hr/recruitment/candidates/${props.id}`), api<Lookups>('/hr/recruitment/lookups')]);
    c.value = cand;
    lk.value = l;
  } catch (e) {
    error.value = (e as Error).message;
  }
}
onMounted(load);

const run = async (fn: () => Promise<unknown>, ok: string) => {
  busy.value = true;
  try {
    await fn();
    toast.success(ok);
  } catch (e) {
    toast.error((e as Error).message);
  } finally {
    busy.value = false;
  }
};

// ---------------- السيرة الذاتية
const downloadCv = () => downloadProtectedFile(`/hr/recruitment/candidates/${props.id}/cv`, c.value?.cvName ?? 'cv.pdf').catch((e) => toast.error((e as Error).message));
function uploadCv(ev: Event) {
  const file = (ev.target as HTMLInputElement).files?.[0];
  if (!file) return;
  const fd = new FormData();
  fd.append('cv', file);
  run(async () => { c.value = await api<Candidate>(`/hr/recruitment/candidates/${props.id}/cv`, { method: 'POST', body: fd }); }, 'رُفعت السيرة الذاتية');
}

// ---------------- تغيير الحالة (الفرز)
const ACTIONS: Record<string, { v: 'screening' | 'rejected' | 'withdrawn' | 'new'; l: string }[]> = {
  new: [{ v: 'screening', l: 'نقل إلى الفرز' }, { v: 'rejected', l: 'عدم قبول' }, { v: 'withdrawn', l: 'انسحب المرشح' }],
  screening: [{ v: 'rejected', l: 'عدم قبول' }, { v: 'withdrawn', l: 'انسحب المرشح' }, { v: 'new', l: 'إرجاع إلى جديد' }],
  on_hold: [{ v: 'screening', l: 'إعادة إلى الفرز' }, { v: 'rejected', l: 'عدم قبول' }, { v: 'withdrawn', l: 'انسحب المرشح' }],
  approved: [{ v: 'withdrawn', l: 'اعتذر عن التعيين' }],
  rejected: [{ v: 'screening', l: 'إعادة إلى الفرز' }],
  withdrawn: [{ v: 'screening', l: 'إعادة إلى الفرز' }],
};
const actions = computed(() => (c.value ? ACTIONS[c.value.status] ?? [] : []));
const openInterview = computed(() => c.value?.interviews.some((i) => ['scheduled', 'pending'].includes(i.status)) ?? false);
const st = reactive({ show: false, status: '' as 'screening' | 'rejected' | 'withdrawn' | 'new', label: '', note: '' });
function askStatus(a: { v: typeof st.status; l: string }) {
  Object.assign(st, { show: true, status: a.v, label: a.l, note: '' });
}
function setStatus() {
  run(async () => {
    c.value = await api<Candidate>(`/hr/recruitment/candidates/${props.id}/status`, { method: 'POST', json: { status: st.status, note: st.note.trim() || null } });
    st.show = false;
  }, 'تغيّرت حالة المرشح');
}

// ---------------- تعديل البيانات
const ef = reactive({ show: false, d: {} as Record<string, string | number | null> });
function openEdit() {
  const x = c.value!;
  ef.d = {
    fullName: x.fullName, email: x.email, phone: x.phone ?? '', city: x.city ?? '', nationality: x.nationality ?? '', gender: x.gender ?? '', education: x.education ?? '',
    specialization: x.specialization ?? '', experienceYears: x.experienceYears ?? '', currentEmployer: x.currentEmployer ?? '', availability: x.availability ?? '',
    coverLetter: x.coverLetter ?? '', relativeDisclosure: x.relativeDisclosure ?? '', jobId: x.jobId ?? '', engagement: x.engagement, note: x.note ?? '',
  };
  ef.show = true;
}
function saveEdit() {
  const n = (v: unknown) => (v === '' || v === undefined ? null : v);
  const d = ef.d;
  run(async () => {
    c.value = await api<Candidate>(`/hr/recruitment/candidates/${props.id}`, {
      method: 'PUT',
      json: {
        fullName: d.fullName, email: d.email, phone: n(d.phone), city: n(d.city), nationality: n(d.nationality), gender: n(d.gender), education: n(d.education),
        specialization: n(d.specialization), experienceYears: d.experienceYears === '' || d.experienceYears === null ? null : Number(d.experienceYears),
        currentEmployer: n(d.currentEmployer), availability: n(d.availability), coverLetter: n(d.coverLetter), relativeDisclosure: n(d.relativeDisclosure),
        jobId: n(d.jobId), engagement: d.engagement, note: n(d.note),
      },
    });
    ef.show = false;
  }, 'حُفظت بيانات المرشح');
}

// ---------------- جدولة مقابلة بلجنتها
interface MemberForm { employeeId: string; name: string; title: string; role: 'chair' | 'member' }
const sf = reactive({ show: false, jobId: '', interviewDate: todayStr(), interviewTime: '10:00', mode: 'in_person' as 'in_person' | 'remote' | 'phone', location: 'مقر الشركة', committee: [] as MemberForm[] });
const canSchedule = computed(() => !!c.value && ['new', 'screening', 'on_hold'].includes(c.value.status) && !openInterview.value);
function openSchedule() {
  const min = lk.value?.config.minCommittee ?? 2;
  Object.assign(sf, {
    show: true, jobId: c.value?.jobId ?? '', interviewDate: todayStr(), interviewTime: '10:00', mode: 'in_person', location: 'مقر الشركة',
    committee: Array.from({ length: min }, (_, i) => ({ employeeId: '', name: '', title: '', role: i === 0 ? 'chair' : 'member' })),
  });
}
function setChair(i: number) {
  sf.committee.forEach((m, j) => { m.role = i === j ? 'chair' : 'member'; });
}
function schedule() {
  run(async () => {
    const r = await api<{ id: string }>('/hr/recruitment/interviews', {
      method: 'POST',
      json: {
        candidateId: props.id, jobId: sf.jobId || null, interviewDate: sf.interviewDate, interviewTime: sf.interviewTime || null, mode: sf.mode, location: sf.location.trim() || null,
        committee: sf.committee.map((m) => ({ employeeId: m.employeeId || null, name: m.employeeId ? null : m.name.trim() || null, title: m.title.trim() || null, role: m.role })),
      },
    });
    sf.show = false;
    router.push(`/hr/recruitment/interviews/${r.id}`);
  }, 'جُدولت المقابلة. يعبّئ كل عضو في اللجنة نموذج التقييم بعد المقابلة');
}

const canHire = computed(() => c.value?.status === 'approved' && !c.value.employeeId && session.can(P.employees));
const g = (v: string | number | null | undefined) => (v === null || v === undefined || v === '' ? '—' : v);
</script>

<template>
  <div>
    <div v-if="error" class="alert alert-error">{{ error }}</div>
    <template v-if="c && lk">
      <section class="pm-hero hr-hero">
        <div>
          <p class="pm-kicker"><RouterLink to="/hr/recruitment" class="pm-link">التوظيف والمقابلات</RouterLink> · مرشح رقم {{ c.candidateNo }} · QF-HR-01</p>
          <h1>{{ c.fullName }}</h1>
          <p class="pm-sub">
            {{ c.jobTitle ?? 'طلب توظيف عام (الوظيفة لم تُحدد)' }} · {{ c.engagementLabel }} · المصدر: {{ c.sourceLabel }}<template v-if="c.postingTitle"> (إعلان «{{ c.postingTitle }}»)</template>
          </p>
          <span class="pm-tag" :style="tag(CAND_COLOR[c.status])">{{ c.statusLabel }}</span>
        </div>
        <div class="pm-actions">
          <RouterLink v-if="canHire" :to="`/hr/employees?candidate=${c.id}`" class="btn hr-glow">تعيين وإنشاء ملف {{ c.engagement === 'contractor' ? 'المتعاون' : 'الموظف' }}</RouterLink>
          <RouterLink v-if="c.employee" :to="`/hr/employees/${c.employee.id}`" class="btn hr-glow">ملف الموظف رقم {{ c.employee.employeeNo }}</RouterLink>
          <button v-if="canManage && canSchedule" class="btn hr-glow" @click="openSchedule">جدولة مقابلة</button>
          <button v-if="canManage && c.status !== 'hired'" class="btn" @click="openEdit">تعديل البيانات</button>
          <template v-if="canManage && !openInterview">
            <button v-for="a in actions" :key="a.v" class="btn hr-ghost" :disabled="busy" @click="askStatus(a)">{{ a.l }}</button>
          </template>
        </div>
      </section>

      <p v-if="c.status === 'approved' && !c.employeeId && !session.can(P.employees)" class="alert alert-success">اعتُمد تعيين المرشح. يُنشئ ملفه من يملك صلاحية إدارة الموظفين.</p>

      <div class="hr-grid-2" style="display: grid; grid-template-columns: repeat(auto-fit, minmax(320px, 1fr)); gap: 16px">
        <section class="card pm-panel">
          <h2>البيانات الشخصية والتواصل</h2>
          <dl class="hr-dl">
            <dt>البريد</dt><dd dir="ltr" style="text-align: end">{{ c.email }}</dd>
            <dt>الجوال</dt><dd class="hr-num">{{ g(c.phone) }}</dd>
            <dt>المدينة</dt><dd>{{ g(c.city) }}</dd>
            <dt>الجنسية</dt><dd>{{ g(c.nationality) }}</dd>
            <dt>الجنس</dt><dd>{{ c.gender === 'male' ? 'ذكر' : c.gender === 'female' ? 'أنثى' : '—' }}</dd>
            <dt>تاريخ الطلب</dt><dd>{{ fmtDate(c.createdAt) }} <small class="pm-muted">· {{ c.createdByName }}</small></dd>
            <dt>الموافقة على استخدام البيانات</dt><dd>{{ c.consentAt ? fmtDate(c.consentAt) : 'أُضيف من شؤون الموظفين' }}</dd>
          </dl>
        </section>
        <section class="card pm-panel">
          <h2>المؤهل والخبرة</h2>
          <dl class="hr-dl">
            <dt>المؤهل العلمي</dt><dd>{{ g(c.education) }}</dd>
            <dt>التخصص</dt><dd>{{ g(c.specialization) }}</dd>
            <dt>سنوات الخبرة</dt><dd class="hr-num">{{ g(c.experienceYears) }}</dd>
            <dt>جهة العمل الحالية</dt><dd>{{ g(c.currentEmployer) }}</dd>
            <dt>موعد المباشرة المتاح</dt><dd>{{ g(c.availability) }}</dd>
            <dt>الإفصاح عن قرابة</dt><dd :style="{ color: c.relativeDisclosure ? '#b45309' : undefined }">{{ c.relativeDisclosure ?? 'لا يوجد' }}</dd>
            <dt>السيرة الذاتية</dt>
            <dd>
              <button v-if="c.hasCv" class="btn btn-sm" @click="downloadCv">تنزيل {{ c.cvName ?? 'السيرة' }}</button>
              <span v-else class="pm-muted">لم تُرفع</span>
              <label v-if="canManage && c.status !== 'hired'" class="btn btn-sm" style="margin-inline-start: 6px">{{ c.hasCv ? 'استبدال' : 'رفع PDF' }}<input type="file" accept="application/pdf" hidden @change="uploadCv" /></label>
            </dd>
          </dl>
        </section>
      </div>

      <section v-if="c.coverLetter || c.note" class="card pm-panel">
        <template v-if="c.coverLetter"><h2>نبذة المتقدم</h2><p style="white-space: pre-line">{{ c.coverLetter }}</p></template>
        <template v-if="c.note"><h2>ملاحظة شؤون الموظفين</h2><p style="white-space: pre-line">{{ c.note }}</p></template>
      </section>

      <section class="card pm-panel">
        <h2>المقابلات الشخصية <small class="pm-muted">· QF-HR-02 و QF-HR-03</small></h2>
        <div class="table-wrap">
          <table class="table">
            <thead><tr><th>الرقم</th><th>الجولة</th><th>التاريخ</th><th>الوظيفة</th><th>النتيجة</th><th>توصية اللجنة</th><th>الحالة</th></tr></thead>
            <tbody>
              <tr v-for="i in c.interviews" :key="i.id" class="hr-row-click" @click="router.push(`/hr/recruitment/interviews/${i.id}`)">
                <td class="hr-num">{{ i.interviewNo }}</td>
                <td class="hr-num">{{ i.round }}</td>
                <td>{{ fmtDate(i.interviewDate) }}</td>
                <td>{{ i.jobTitle }}</td>
                <td class="hr-num">{{ i.score === null ? '—' : `${i.score} / 100` }}</td>
                <td><span v-if="i.recommendation" class="pm-tag" :style="tag(REC_COLOR[i.recommendation])">{{ lk.recommendations[i.recommendation] }}</span></td>
                <td><span class="pm-tag" :style="tag(INT_COLOR[i.status])">{{ i.statusLabel }}</span></td>
              </tr>
            </tbody>
          </table>
          <p v-if="!c.interviews.length" class="pm-empty">لم تُجدول مقابلة بعد.</p>
        </div>
      </section>

      <section class="card pm-panel">
        <h2>سجل الإجراءات</h2>
        <ul class="hr-timeline">
          <li v-for="(h, i) in [...c.history].reverse()" :key="i"><b>{{ h.actionLabel }}</b> · {{ h.actorName }} · <small class="pm-muted">{{ new Date(h.at).toLocaleString('ar-SA') }}</small><div v-if="h.note" class="pm-muted">{{ h.note }}</div></li>
        </ul>
      </section>

      <!-- تغيير الحالة -->
      <div v-if="st.show" class="modal-backdrop" @click.self="st.show = false">
        <form class="card modal" style="max-width: 520px" @submit.prevent="setStatus">
          <h2>{{ st.label }}</h2>
          <label class="field"><span>{{ st.status === 'rejected' ? 'سبب عدم القبول (يُحفظ في السجل)' : 'ملاحظة' }}</span><textarea v-model="st.note" class="input" rows="3" :required="st.status === 'rejected'" maxlength="1000" /></label>
          <div class="modal-actions"><button type="button" class="btn" @click="st.show = false">إلغاء</button><button class="btn btn-primary" :disabled="busy">تأكيد</button></div>
        </form>
      </div>

      <!-- تعديل البيانات -->
      <div v-if="ef.show" class="modal-backdrop" @click.self="ef.show = false">
        <form class="card modal modal-wide" style="max-width: 860px" @submit.prevent="saveEdit">
          <h2>تعديل بيانات المرشح</h2>
          <div class="hr-fields">
            <label class="field" style="grid-column: span 2"><span>الاسم الكامل</span><input v-model="ef.d.fullName" class="input" required minlength="5" /></label>
            <label class="field"><span>البريد الإلكتروني</span><input v-model="ef.d.email" type="email" class="input" dir="ltr" required /></label>
            <label class="field"><span>الجوال</span><input v-model="ef.d.phone" class="input hr-code" placeholder="05xxxxxxxx" /></label>
            <label class="field"><span>المدينة</span><input v-model="ef.d.city" class="input" /></label>
            <label class="field"><span>الجنسية</span><input v-model="ef.d.nationality" class="input" /></label>
            <label class="field"><span>الجنس</span><select v-model="ef.d.gender" class="input"><option value="">—</option><option value="male">ذكر</option><option value="female">أنثى</option></select></label>
            <label class="field"><span>المؤهل العلمي</span><select v-model="ef.d.education" class="input"><option value="">—</option><option v-for="x in EDUCATION" :key="x">{{ x }}</option></select></label>
            <label class="field"><span>التخصص</span><input v-model="ef.d.specialization" class="input" /></label>
            <label class="field"><span>سنوات الخبرة</span><input v-model.number="ef.d.experienceYears" type="number" min="0" max="60" class="input" /></label>
            <label class="field"><span>جهة العمل الحالية</span><input v-model="ef.d.currentEmployer" class="input" /></label>
            <label class="field"><span>موعد المباشرة المتاح</span><input v-model="ef.d.availability" class="input" /></label>
            <label class="field" style="grid-column: span 2"><span>الوظيفة المرشح لها</span>
              <select v-model="ef.d.jobId" class="input"><option value="">تُحدد لاحقًا</option><option v-for="j in lk.jobs" :key="j.id" :value="j.id">{{ j.code }} · {{ j.title }}</option></select>
            </label>
            <label class="field"><span>نوع الارتباط</span><select v-model="ef.d.engagement" class="input"><option value="staff">موظف</option><option value="contractor">متعاون</option></select></label>
            <label class="field" style="grid-column: 1 / -1"><span>الإفصاح عن قرابة</span><input v-model="ef.d.relativeDisclosure" class="input" placeholder="لا يوجد" /></label>
            <label class="field" style="grid-column: 1 / -1"><span>نبذة المتقدم</span><textarea v-model="ef.d.coverLetter" class="input" rows="3" /></label>
            <label class="field" style="grid-column: 1 / -1"><span>ملاحظة</span><textarea v-model="ef.d.note" class="input" rows="2" /></label>
          </div>
          <div class="modal-actions"><button type="button" class="btn" @click="ef.show = false">إلغاء</button><button class="btn btn-primary" :disabled="busy">حفظ</button></div>
        </form>
      </div>

      <!-- جدولة مقابلة -->
      <div v-if="sf.show" class="modal-backdrop" @click.self="sf.show = false">
        <form class="card modal modal-wide" style="max-width: 860px" @submit.prevent="schedule">
          <h2>جدولة مقابلة شخصية <small class="pm-muted">· {{ c.fullName }}</small></h2>
          <div class="hr-fields">
            <label class="field" style="grid-column: span 2"><span>الوظيفة</span>
              <select v-model="sf.jobId" class="input" required><option value="" disabled>اختر الوظيفة</option><option v-for="j in lk.jobs" :key="j.id" :value="j.id">{{ j.code }} · {{ j.title }}</option></select>
            </label>
            <label class="field"><span>التاريخ</span><input v-model="sf.interviewDate" type="date" class="input" required /></label>
            <label class="field"><span>الوقت</span><input v-model="sf.interviewTime" type="time" class="input" /></label>
            <label class="field"><span>طريقة المقابلة</span>
              <select v-model="sf.mode" class="input"><option v-for="(l, v) in lk.modes" :key="v" :value="v">{{ l }}</option></select>
            </label>
            <label class="field" style="grid-column: span 2"><span>المكان أو رابط الاجتماع</span><input v-model="sf.location" class="input" maxlength="200" /></label>
          </div>
          <div class="hr-sec">لجنة المقابلة <small class="pm-muted">(شخصان على الأقل، ورئيس واحد. الحد الأدنى في الإعدادات: {{ lk.config.minCommittee }})</small></div>
          <div v-for="(m, i) in sf.committee" :key="i" class="hr-fields" style="align-items: end">
            <label class="field"><span>من الموظفين</span>
              <select v-model="m.employeeId" class="input"><option value="">— من خارج النظام —</option><option v-for="e in lk.employees" :key="e.id" :value="e.id">{{ e.fullName }}</option></select>
            </label>
            <label v-if="!m.employeeId" class="field"><span>الاسم</span><input v-model="m.name" class="input" required maxlength="200" /></label>
            <label class="field"><span>الصفة</span><input v-model="m.title" class="input" maxlength="150" placeholder="تلقائيًا من الوظيفة" /></label>
            <label class="field" style="flex-direction: row; gap: 6px; align-items: center"><input type="radio" :checked="m.role === 'chair'" @change="setChair(i)" /> رئيس اللجنة</label>
            <button type="button" class="btn btn-sm" :disabled="sf.committee.length <= lk.config.minCommittee" @click="sf.committee.splice(i, 1)">✕</button>
          </div>
          <button type="button" class="btn btn-sm" :disabled="sf.committee.length >= 7" @click="sf.committee.push({ employeeId: '', name: '', title: '', role: 'member' })">+ عضو</button>
          <p class="pm-muted" style="margin-top: 10px">يُقر كل عضو عند التقييم بعدم وجود قرابة أو مصلحة مع المرشح، ومن لديه تعارض يُستبدل قبل المقابلة.</p>
          <div class="modal-actions"><button type="button" class="btn" @click="sf.show = false">إلغاء</button><button class="btn btn-primary" :disabled="busy">جدولة المقابلة</button></div>
        </form>
      </div>
    </template>
  </div>
</template>
