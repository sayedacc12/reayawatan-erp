<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue';
import { api, downloadProtectedFile } from '../../../api';
import { useSession } from '../../../stores/session';
import { useToast } from '../../../stores/toast';
import { P, fmtDate } from '../lib';
import { CAND_COLOR, INT_COLOR, REC_COLOR, SCALE, memberTotal, tag, type Interview, type Member } from '../recruitment';
import '../../../shared/module.css';
import '../hr.css';

/**
 * المقابلة الشخصية: نموذج تقييم كل عضو في اللجنة (QF-HR-02)، ثم محضر اللجنة وتوصيتها مع التحقق قبل التعيين،
 * ثم اعتماد صاحب الصلاحية (QF-HR-03). تُعرض بيانات المرشح والوظيفة كاملة قبل القرار.
 */
const props = defineProps<{ id: string }>();
const session = useSession();
const toast = useToast();
const iv = ref<Interview | null>(null);
const error = ref('');
const busy = ref(false);
const canManage = computed(() => session.can(P.recruitment));

async function load() {
  try {
    iv.value = await api<Interview>(`/hr/recruitment/interviews/${props.id}`);
  } catch (e) {
    error.value = (e as Error).message;
  }
}
onMounted(load);
async function post(path: string, json: unknown, ok: string) {
  busy.value = true;
  try {
    iv.value = await api<Interview>(`/hr/recruitment/interviews/${props.id}/${path}`, { method: 'POST', json });
    toast.success(ok);
    return true;
  } catch (e) {
    toast.error((e as Error).message);
    return false;
  } finally {
    busy.value = false;
  }
}
const evalOf = (m: Member) => iv.value?.evaluations.find((e) => e.memberKey === m.key) ?? null;
const evaluated = computed(() => iv.value?.committee.filter((m) => evalOf(m)).length ?? 0);
const allEvaluated = computed(() => !!iv.value && evaluated.value === iv.value.committee.length);
const recLabel: Record<string, string> = { accept: 'قبول', reject: 'عدم قبول', hold: 'تعليق' };

// ---------------- نموذج تقييم عضو (QF-HR-02)
const ef = reactive({
  show: false, member: null as Member | null, scores: {} as Record<string, number>, strengths: '', weaknesses: '',
  recommendation: '' as '' | 'accept' | 'reject' | 'hold', note: '', noConflict: false,
});
function openEval(m: Member) {
  const e = evalOf(m);
  Object.assign(ef, {
    show: true, member: m, scores: { ...(e?.scores ?? {}) }, strengths: e?.strengths ?? '', weaknesses: e?.weaknesses ?? '',
    recommendation: e?.recommendation ?? '', note: e?.note ?? '', noConflict: !!e,
  });
}
const efTotal = computed(() => (iv.value ? memberTotal(iv.value.criteria, ef.scores) : 0));
const efComplete = computed(() => !!iv.value && iv.value.criteria.every((c) => ef.scores[c.code]));
async function saveEval() {
  if (!ef.member) return;
  const ok = await post('evaluations', {
    memberKey: ef.member.key, scores: ef.scores, strengths: ef.strengths.trim() || null, weaknesses: ef.weaknesses.trim() || null,
    recommendation: ef.recommendation, note: ef.note.trim() || null, noConflict: ef.noConflict,
  }, `حُفظ تقييم ${ef.member.name}`);
  if (ok) ef.show = false;
}

// ---------------- توصية اللجنة
const rf = reactive({ show: false, recommendation: '' as '' | 'accept' | 'reject' | 'hold', note: '', checks: { qualifications: false, experience: false, noLegalBar: false, noRelative: false } });
const CHECKS = [
  { k: 'qualifications', l: 'تحققت اللجنة من المؤهلات العلمية المطلوبة للوظيفة' },
  { k: 'experience', l: 'تحققت اللجنة من الخبرات العملية المطلوبة' },
  { k: 'noLegalBar', l: 'لا يوجد مانع نظامي من التعيين' },
  { k: 'noRelative', l: 'لا توجد قرابة حتى الدرجة الثانية لعضو مجلس أو للمدير التنفيذي أو لمسؤول له علاقة بالوظيفة' },
] as const;
function openRec() {
  const passed = (iv.value?.score ?? 0) >= (iv.value?.passScore ?? 0);
  Object.assign(rf, { show: true, recommendation: passed ? 'accept' : 'reject', note: '', checks: { qualifications: false, experience: false, noLegalBar: false, noRelative: false } });
}
async function saveRec() {
  if (await post('recommend', { recommendation: rf.recommendation, note: rf.note.trim(), checks: rf.checks }, 'رُفعت توصية اللجنة للاعتماد')) rf.show = false;
}

// ---------------- الاعتماد
const df = reactive({ decision: '' as '' | 'accept' | 'reject' | 'hold' | 'return', note: '', boardDecisionRef: '' });
const noteRequired = computed(() => df.decision === 'return' || (!!df.decision && df.decision !== iv.value?.recommendation));
async function decide() {
  const ok = await post('decision', { decision: df.decision, note: df.note.trim() || null, boardDecisionRef: df.boardDecisionRef.trim() || null }, 'سُجل القرار');
  if (ok) Object.assign(df, { decision: '', note: '', boardDecisionRef: '' });
}

// ---------------- إلغاء
async function cancel() {
  const note = prompt('سبب إلغاء المقابلة (يعود المرشح إلى الفرز):');
  if (note && note.trim().length >= 3) await post('cancel', { note: note.trim() }, 'أُلغيت المقابلة');
}
const downloadCv = () => downloadProtectedFile(`/hr/recruitment/candidates/${iv.value!.candidate.id}/cv`, `cv-${iv.value!.candidate.candidateNo}.pdf`).catch((e) => toast.error((e as Error).message));
const g = (v: string | number | null | undefined) => (v === null || v === undefined || v === '' ? '—' : v);
</script>

<template>
  <div>
    <div v-if="error" class="alert alert-error">{{ error }}</div>
    <template v-if="iv">
      <section class="pm-hero hr-hero">
        <div>
          <p class="pm-kicker"><RouterLink to="/hr/recruitment?tab=interviews" class="pm-link">التوظيف والمقابلات</RouterLink> · مقابلة رقم {{ iv.interviewNo }}<template v-if="iv.round > 1"> · الجولة {{ iv.round }}</template></p>
          <h1>مقابلة {{ iv.candidate.fullName }}</h1>
          <p class="pm-sub">{{ iv.job?.title }} · {{ fmtDate(iv.interviewDate) }} {{ iv.interviewTime ?? '' }} · {{ iv.modeLabel }}<template v-if="iv.location"> · {{ iv.location }}</template></p>
          <span class="pm-tag" :style="tag(INT_COLOR[iv.status])">{{ iv.statusLabel }}</span>
        </div>
        <div class="pm-actions">
          <RouterLink :to="`/hr/recruitment/interviews/${iv.id}/print`" class="btn hr-glow">طباعة النماذج QF-HR-02 / 03</RouterLink>
          <RouterLink :to="`/hr/recruitment/candidates/${iv.candidate.id}`" class="btn">ملف المرشح</RouterLink>
          <button v-if="canManage && ['scheduled', 'pending'].includes(iv.status)" class="btn hr-ghost" :disabled="busy" @click="cancel">إلغاء المقابلة</button>
        </div>
        <div class="pm-kpis">
          <div class="pm-kpi" style="--a: #6366f1; --i: 0"><span>التقييمات المدخلة</span><strong>{{ evaluated }} / {{ iv.committee.length }}</strong></div>
          <div class="pm-kpi" :style="{ '--a': iv.score !== null && iv.score < iv.passScore ? '#ef4444' : '#10b981', '--i': 1 }"><span>نتيجة المقابلة</span><strong>{{ iv.score ?? '—' }}</strong></div>
          <div class="pm-kpi" style="--a: #f59e0b; --i: 2"><span>درجة النجاح</span><strong>{{ iv.passScore }}</strong></div>
        </div>
      </section>

      <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(320px, 1fr)); gap: 16px">
        <section class="card pm-panel">
          <h2>المرشح</h2>
          <dl class="hr-dl">
            <dt>الحالة</dt><dd><span class="pm-tag" :style="tag(CAND_COLOR[iv.candidate.status])">{{ iv.candidate.statusLabel }}</span></dd>
            <dt>المؤهل والتخصص</dt><dd>{{ g(iv.candidate.education) }} · {{ g(iv.candidate.specialization) }}</dd>
            <dt>سنوات الخبرة</dt><dd class="hr-num">{{ g(iv.candidate.experienceYears) }}</dd>
            <dt>جهة العمل الحالية</dt><dd>{{ g(iv.candidate.currentEmployer) }}</dd>
            <dt>الجنسية والمدينة</dt><dd>{{ g(iv.candidate.nationality) }} · {{ g(iv.candidate.city) }}</dd>
            <dt>نوع الارتباط</dt><dd>{{ iv.candidate.engagementLabel }} · المصدر: {{ iv.candidate.sourceLabel }}</dd>
            <dt>الإفصاح عن قرابة</dt><dd :style="{ color: iv.candidate.relativeDisclosure ? '#b45309' : undefined }">{{ iv.candidate.relativeDisclosure ?? 'لا يوجد' }}</dd>
            <dt>السيرة الذاتية</dt><dd><button v-if="iv.candidate.hasCv" class="btn btn-sm" @click="downloadCv">تنزيل</button><span v-else class="pm-muted">لم تُرفع</span></dd>
          </dl>
        </section>
        <section class="card pm-panel">
          <h2>الوظيفة <small class="pm-muted">{{ iv.job?.code }}<template v-if="iv.job?.qualityCode"> · {{ iv.job.qualityCode }}</template></small></h2>
          <dl class="hr-dl">
            <dt>المسمى</dt><dd>{{ iv.job?.title }}</dd>
            <dt>الغرض</dt><dd>{{ g(iv.job?.purpose) }}</dd>
            <dt>المؤهل المطلوب</dt><dd>{{ g(iv.job?.qualifications) }}</dd>
            <dt>الخبرة المطلوبة</dt><dd>{{ iv.job?.experienceYears ?? 0 }} سنوات</dd>
          </dl>
        </section>
      </div>

      <section class="card pm-panel">
        <h2>لجنة المقابلة وتقييم الأعضاء <small class="pm-muted">· QF-HR-02</small></h2>
        <div class="table-wrap">
          <table class="table">
            <thead>
              <tr><th>العضو</th><th v-for="c in iv.criteria" :key="c.code" :title="c.description ?? ''">{{ c.name }}<br /><small class="pm-muted">{{ c.weight }}%</small></th><th>النتيجة</th><th>توصية العضو</th><th /></tr>
            </thead>
            <tbody>
              <tr v-for="m in iv.committee" :key="m.key">
                <td><b>{{ m.name }}</b><span v-if="m.role === 'chair'" class="pm-tag" style="margin-inline-start: 6px">الرئيس</span><br /><small class="pm-muted">{{ m.title ?? '' }}</small></td>
                <td v-for="c in iv.criteria" :key="c.code" class="hr-num">{{ evalOf(m)?.scores[c.code] ?? '—' }}</td>
                <td class="hr-num"><b>{{ evalOf(m)?.total ?? '—' }}</b></td>
                <td><span v-if="evalOf(m)" class="pm-tag" :style="tag(REC_COLOR[evalOf(m)!.recommendation])">{{ recLabel[evalOf(m)!.recommendation] }}</span></td>
                <td><button v-if="canManage && iv.status === 'scheduled'" class="btn btn-sm" @click="openEval(m)">{{ evalOf(m) ? 'تعديل' : 'إدخال التقييم' }}</button></td>
              </tr>
            </tbody>
          </table>
        </div>
        <div v-for="m in iv.committee.filter((x) => evalOf(x)?.strengths || evalOf(x)?.weaknesses || evalOf(x)?.note)" :key="`n${m.key}`" class="pm-muted" style="margin-top: 8px">
          <b>{{ m.name }}:</b>
          <template v-if="evalOf(m)?.strengths"> نقاط القوة: {{ evalOf(m)?.strengths }}.</template>
          <template v-if="evalOf(m)?.weaknesses"> جوانب التحسين: {{ evalOf(m)?.weaknesses }}.</template>
          <template v-if="evalOf(m)?.note"> {{ evalOf(m)?.note }}</template>
        </div>
        <div v-if="canManage && iv.status === 'scheduled'" class="modal-actions">
          <span v-if="!allEvaluated" class="pm-muted">ترفع التوصية بعد إدخال تقييم كل الأعضاء</span>
          <button class="btn btn-primary" :disabled="!allEvaluated || busy" @click="openRec">محضر اللجنة وتوصيتها</button>
        </div>
      </section>

      <section v-if="iv.recommendation" class="card pm-panel">
        <h2>توصية اللجنة <small class="pm-muted">· QF-HR-03</small></h2>
        <p><span class="pm-tag" :style="tag(REC_COLOR[iv.recommendation])">{{ iv.recommendationLabel }}</span> بنتيجة {{ iv.score }} من 100 · {{ iv.recommendedByName }} · {{ iv.recommendedAt ? fmtDate(iv.recommendedAt) : '' }}</p>
        <p style="white-space: pre-line">{{ iv.recommendationNote }}</p>
        <ul v-if="iv.checks" style="list-style: none; padding: 0">
          <li v-for="ch in CHECKS" :key="ch.k">{{ iv.checks[ch.k] ? '✔' : '✖' }} {{ ch.l }}</li>
        </ul>
      </section>

      <section v-if="iv.status === 'pending' && iv.canDecide" class="card pm-panel" style="border: 2px solid #f97316">
        <h2>اعتماد التعيين</h2>
        <p class="pm-muted">
          حسب لائحة الصلاحيات: يعتمد المدير التنفيذي التعيين على وظيفة معتمدة في الهيكل، ويعتمد مجلس المديرين تعيين من يرتبط بالمدير التنفيذي مباشرة (اذكروا رقم قرار المجلس).
          لا يُعتمد التعيين إلا بتوصية قبول من اللجنة.
        </p>
        <div class="hr-fields">
          <label class="field"><span>القرار</span>
            <select v-model="df.decision" class="input">
              <option value="" disabled>اختر</option>
              <option value="accept" :disabled="iv.recommendation !== 'accept'">اعتماد التعيين</option>
              <option value="reject">عدم القبول</option>
              <option value="hold">تعليق (قائمة احتياط)</option>
              <option value="return">إعادة للجنة</option>
            </select>
          </label>
          <label class="field"><span>رقم قرار المجلس (إن لزم)</span><input v-model="df.boardDecisionRef" class="input" maxlength="100" /></label>
          <label class="field" style="grid-column: 1 / -1"><span>{{ noteRequired ? 'سبب القرار (مطلوب لأنه يخالف التوصية أو يعيدها)' : 'ملاحظة' }}</span><textarea v-model="df.note" class="input" rows="2" :required="noteRequired" /></label>
        </div>
        <div class="modal-actions"><button class="btn btn-primary" :disabled="!df.decision || busy || (noteRequired && !df.note.trim())" @click="decide">تسجيل القرار</button></div>
      </section>
      <p v-else-if="iv.status === 'pending'" class="alert alert-success">التوصية بانتظار اعتماد المدير التنفيذي (أو مجلس المديرين لمن يرتبط بالمدير التنفيذي مباشرة).</p>

      <section v-if="iv.decidedByName" class="card pm-panel">
        <h2>القرار</h2>
        <p><span class="pm-tag" :style="tag(INT_COLOR[iv.status])">{{ iv.statusLabel }}</span> · {{ iv.decidedByName }} · {{ iv.decidedAt ? fmtDate(iv.decidedAt) : '' }}<template v-if="iv.boardDecisionRef"> · قرار المجلس {{ iv.boardDecisionRef }}</template></p>
        <p v-if="iv.decisionNote" style="white-space: pre-line">{{ iv.decisionNote }}</p>
        <RouterLink v-if="iv.status === 'approved' && !iv.candidate.employeeId && session.can(P.employees)" :to="`/hr/employees?candidate=${iv.candidate.id}`" class="btn btn-primary">تعيين وإنشاء الملف</RouterLink>
      </section>

      <section class="card pm-panel">
        <h2>سجل الإجراءات</h2>
        <ul class="hr-timeline">
          <li v-for="(h, i) in [...iv.history].reverse()" :key="i"><b>{{ h.actionLabel }}</b> · {{ h.actorName }} · <small class="pm-muted">{{ new Date(h.at).toLocaleString('ar-SA') }}</small><div v-if="h.note" class="pm-muted">{{ h.note }}</div></li>
        </ul>
      </section>

      <!-- نموذج تقييم عضو -->
      <div v-if="ef.show && ef.member" class="modal-backdrop" @click.self="ef.show = false">
        <form class="card modal modal-wide" style="max-width: 900px" @submit.prevent="saveEval">
          <h2>نموذج تقييم المقابلة الشخصية <small class="pm-muted">· QF-HR-02 · {{ ef.member.name }}</small></h2>
          <p class="pm-muted">قيّم كل معيار من 1 إلى 5: {{ SCALE.map((s) => `${s.v} ${s.l}`).join('، ') }}.</p>
          <div class="table-wrap">
            <table class="table">
              <thead><tr><th>المعيار</th><th>الوزن</th><th v-for="s in SCALE" :key="s.v" style="text-align: center">{{ s.v }}<br /><small class="pm-muted">{{ s.l }}</small></th></tr></thead>
              <tbody>
                <tr v-for="c in iv.criteria" :key="c.code">
                  <td><b>{{ c.name }}</b><br /><small class="pm-muted">{{ c.description }}</small></td>
                  <td class="hr-num">{{ c.weight }}%</td>
                  <td v-for="s in SCALE" :key="s.v" style="text-align: center"><input v-model.number="ef.scores[c.code]" type="radio" :name="`s-${c.code}`" :value="s.v" required /></td>
                </tr>
              </tbody>
            </table>
          </div>
          <p><b>نتيجة العضو: {{ efTotal }} من 100</b> <small class="pm-muted">(درجة النجاح {{ iv.passScore }})</small></p>
          <div class="hr-fields">
            <label class="field"><span>نقاط القوة</span><textarea v-model="ef.strengths" class="input" rows="2" maxlength="1000" /></label>
            <label class="field"><span>جوانب التحسين</span><textarea v-model="ef.weaknesses" class="input" rows="2" maxlength="1000" /></label>
            <label class="field"><span>توصية العضو</span>
              <select v-model="ef.recommendation" class="input" required><option value="" disabled>اختر</option><option value="accept">قبول</option><option value="reject">عدم قبول</option><option value="hold">تعليق</option></select>
            </label>
            <label class="field"><span>ملاحظة</span><input v-model="ef.note" class="input" maxlength="1000" /></label>
          </div>
          <label class="field" style="flex-direction: row; gap: 8px; align-items: center">
            <input v-model="ef.noConflict" type="checkbox" required /> أقر بأنه لا توجد قرابة ولا مصلحة بيني وبين المرشح، وإلا أتنحى عن التقييم
          </label>
          <div class="modal-actions"><button type="button" class="btn" @click="ef.show = false">إلغاء</button><button class="btn btn-primary" :disabled="busy || !efComplete || !ef.noConflict">حفظ التقييم</button></div>
        </form>
      </div>

      <!-- توصية اللجنة -->
      <div v-if="rf.show" class="modal-backdrop" @click.self="rf.show = false">
        <form class="card modal" style="max-width: 700px" @submit.prevent="saveRec">
          <h2>محضر لجنة المقابلة وتوصيتها <small class="pm-muted">· QF-HR-03</small></h2>
          <p>نتيجة المقابلة <b>{{ iv.score }}</b> من 100 (درجة النجاح {{ iv.passScore }}). توصيات الأعضاء: {{ iv.committee.map((m) => `${m.name}: ${recLabel[evalOf(m)?.recommendation ?? ''] ?? '—'}`).join('، ') }}.</p>
          <label class="field"><span>توصية اللجنة</span>
            <select v-model="rf.recommendation" class="input" required>
              <option value="accept" :disabled="(iv.score ?? 0) < iv.passScore">قبول وتعيين</option><option value="reject">عدم قبول</option><option value="hold">تعليق (قائمة احتياط)</option>
            </select>
          </label>
          <div class="hr-sec">التحقق قبل التعيين (لائحة الموارد البشرية)</div>
          <label v-for="ch in CHECKS" :key="ch.k" class="field" style="flex-direction: row; gap: 8px; align-items: center"><input v-model="rf.checks[ch.k]" type="checkbox" /> {{ ch.l }}</label>
          <label class="field"><span>مبررات التوصية</span><textarea v-model="rf.note" class="input" rows="3" required minlength="5" maxlength="2000" /></label>
          <div class="modal-actions"><button type="button" class="btn" @click="rf.show = false">إلغاء</button><button class="btn btn-primary" :disabled="busy">رفع التوصية للاعتماد</button></div>
        </form>
      </div>
    </template>
  </div>
</template>
