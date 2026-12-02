<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { api } from '../../../api';
import { useSession } from '../../../stores/session';
import { fmtDate, hijri, todayStr } from '../lib';
import { SCALE, type Interview, type Member } from '../recruitment';
import '../self/ess.css';

/** نماذج المقابلة للطباعة أو الحفظ PDF: تقييم كل عضو (QF-HR-02) ومحضر اللجنة وتوصيتها واعتماد التعيين (QF-HR-03) */
const props = defineProps<{ id: string }>();
const session = useSession();
const iv = ref<Interview | null>(null);
const error = ref('');
onMounted(async () => {
  try {
    iv.value = await api<Interview>(`/hr/recruitment/interviews/${props.id}`);
  } catch (e) {
    error.value = (e as Error).message;
  }
});
const evalOf = (m: Member) => iv.value?.evaluations.find((e) => e.memberKey === m.key) ?? null;
const REC: Record<string, string> = { accept: 'قبول', reject: 'عدم قبول', hold: 'تعليق' };
const CHECKS = [
  { k: 'qualifications', l: 'المؤهلات العلمية المطلوبة للوظيفة' },
  { k: 'experience', l: 'الخبرات العملية المطلوبة' },
  { k: 'noLegalBar', l: 'عدم وجود مانع نظامي من التعيين' },
  { k: 'noRelative', l: 'عدم وجود قرابة حتى الدرجة الثانية لعضو مجلس أو للمدير التنفيذي أو لمسؤول له علاقة بالوظيفة' },
] as const;
const orgName = computed(() => session.user?.organizationName ?? '');
const print = () => window.print();
</script>

<template>
  <div>
    <div class="ess-actions no-print" style="margin-bottom: 14px">
      <RouterLink :to="`/hr/recruitment/interviews/${id}`" class="btn btn-sm">→ العودة للمقابلة</RouterLink>
      <button v-if="iv" class="btn btn-sm btn-primary" @click="print">🖨️ طباعة أو حفظ PDF</button>
    </div>
    <div v-if="error" class="alert alert-error">{{ error }}</div>
    <template v-else-if="iv">
      <!-- QF-HR-02 لكل عضو -->
      <article v-for="m in iv.committee" :key="m.key" class="ess-letter iv-print">
        <header>
          <div>
            <h2>{{ orgName }}</h2>
            <p style="margin: 4px 0 0; color: #475569">نموذج تقييم المقابلة الشخصية · QF-HR-02</p>
          </div>
          <div class="meta">
            <div>رقم المقابلة: <b>{{ iv.interviewNo }}</b><template v-if="iv.round > 1"> (الجولة {{ iv.round }})</template></div>
            <div>التاريخ: {{ fmtDate(iv.interviewDate) }} {{ iv.interviewTime ?? '' }}</div>
            <div>الموافق: {{ hijri(iv.interviewDate) }}</div>
          </div>
        </header>
        <table class="sp-grid">
          <tr><th>المرشح</th><td>{{ iv.candidate.fullName }} (رقم {{ iv.candidate.candidateNo }})</td><th>الوظيفة</th><td>{{ iv.job?.title }} <small>{{ iv.job?.code }}</small></td></tr>
          <tr><th>المؤهل</th><td>{{ iv.candidate.education ?? '—' }} · {{ iv.candidate.specialization ?? '' }}</td><th>الخبرة</th><td>{{ iv.candidate.experienceYears ?? '—' }} سنوات</td></tr>
          <tr><th>عضو اللجنة</th><td>{{ m.name }}<template v-if="m.role === 'chair'"> (رئيس اللجنة)</template></td><th>الصفة</th><td>{{ m.title ?? '—' }}</td></tr>
          <tr><th>طريقة المقابلة</th><td>{{ iv.modeLabel }}</td><th>المكان</th><td>{{ iv.location ?? '—' }}</td></tr>
        </table>
        <h3>التقييم <small>(1 {{ SCALE[0].l }} … 5 {{ SCALE[4].l }})</small></h3>
        <table class="sp-table">
          <thead><tr><th>#</th><th>المعيار</th><th>الوزن</th><th v-for="s in SCALE" :key="s.v" class="c">{{ s.v }}</th></tr></thead>
          <tbody>
            <tr v-for="(c, i) in iv.criteria" :key="c.code">
              <td>{{ i + 1 }}</td>
              <td>{{ c.name }}<br /><small style="color: #64748b">{{ c.description }}</small></td>
              <td class="c">{{ c.weight }}%</td>
              <td v-for="s in SCALE" :key="s.v" class="c">{{ evalOf(m)?.scores[c.code] === s.v ? '●' : '○' }}</td>
            </tr>
            <tr class="sum"><td colspan="3">النتيجة من 100 (درجة النجاح {{ iv.passScore }})</td><td colspan="5" class="c">{{ evalOf(m)?.total ?? '' }}</td></tr>
          </tbody>
        </table>
        <table class="sp-grid" style="margin-top: 10px">
          <tr><th>نقاط القوة</th><td>{{ evalOf(m)?.strengths ?? '' }}</td></tr>
          <tr><th>جوانب التحسين</th><td>{{ evalOf(m)?.weaknesses ?? '' }}</td></tr>
          <tr><th>توصية العضو</th><td>{{ evalOf(m) ? REC[evalOf(m)!.recommendation] : '☐ قبول   ☐ عدم قبول   ☐ تعليق' }}</td></tr>
          <tr><th>ملاحظة</th><td>{{ evalOf(m)?.note ?? '' }}</td></tr>
        </table>
        <p class="sp-note">{{ evalOf(m) ? '✔' : '☐' }} أقر بأنه لا توجد قرابة ولا مصلحة بيني وبين المرشح، وإلا تنحيت عن التقييم.</p>
        <div class="sp-foot"><div>عضو اللجنة<br />{{ m.name }}<br />التوقيع: ..................</div><div v-if="evalOf(m)">أُدخل في النظام<br />{{ evalOf(m)!.enteredByName }}<br />{{ fmtDate(evalOf(m)!.at) }}</div></div>
      </article>

      <!-- QF-HR-03 -->
      <article class="ess-letter iv-print">
        <header>
          <div>
            <h2>{{ orgName }}</h2>
            <p style="margin: 4px 0 0; color: #475569">محضر لجنة المقابلة وتوصيتها واعتماد التعيين · QF-HR-03</p>
          </div>
          <div class="meta">
            <div>رقم المقابلة: <b>{{ iv.interviewNo }}</b></div>
            <div>تاريخ الطباعة: {{ fmtDate(todayStr()) }}</div>
            <div>الموافق: {{ hijri(todayStr()) }}</div>
          </div>
        </header>
        <h3>أولًا: بيانات المقابلة</h3>
        <table class="sp-grid">
          <tr><th>المرشح</th><td>{{ iv.candidate.fullName }}</td><th>الوظيفة</th><td>{{ iv.job?.title }}</td></tr>
          <tr><th>نوع الارتباط</th><td>{{ iv.candidate.engagementLabel }}</td><th>مصدر الطلب</th><td>{{ iv.candidate.sourceLabel }}</td></tr>
          <tr><th>تاريخ المقابلة</th><td>{{ fmtDate(iv.interviewDate) }} {{ iv.interviewTime ?? '' }}</td><th>الطريقة</th><td>{{ iv.modeLabel }}</td></tr>
        </table>
        <h3>ثانيًا: نتائج أعضاء اللجنة</h3>
        <table class="sp-table">
          <thead><tr><th>العضو</th><th>الصفة</th><th class="c">النتيجة</th><th>التوصية</th><th>التوقيع</th></tr></thead>
          <tbody>
            <tr v-for="m in iv.committee" :key="m.key">
              <td>{{ m.name }}<template v-if="m.role === 'chair'"> (الرئيس)</template></td><td>{{ m.title ?? '' }}</td>
              <td class="c">{{ evalOf(m)?.total ?? '' }}</td><td>{{ evalOf(m) ? REC[evalOf(m)!.recommendation] : '' }}</td><td class="sig" />
            </tr>
            <tr class="sum"><td colspan="2">نتيجة المقابلة (متوسط الأعضاء) · درجة النجاح {{ iv.passScore }}</td><td class="c">{{ iv.score ?? '' }}</td><td colspan="2" /></tr>
          </tbody>
        </table>
        <h3>ثالثًا: التحقق قبل التعيين</h3>
        <table class="sp-table">
          <tbody><tr v-for="ch in CHECKS" :key="ch.k"><td>{{ iv.checks ? (iv.checks[ch.k] ? '✔' : '✖') : '☐' }}</td><td>{{ ch.l }}</td></tr></tbody>
        </table>
        <p class="sp-note">إفصاح المرشح عن القرابة: {{ iv.candidate.relativeDisclosure ?? 'لا يوجد' }}</p>
        <h3>رابعًا: توصية اللجنة</h3>
        <table class="sp-grid">
          <tr><th>التوصية</th><td>{{ iv.recommendationLabel ?? '☐ قبول وتعيين   ☐ عدم قبول   ☐ تعليق' }}</td></tr>
          <tr><th>المبررات</th><td style="white-space: pre-line">{{ iv.recommendationNote ?? '' }}</td></tr>
          <tr><th>رفعها</th><td>{{ iv.recommendedByName ?? '' }} {{ iv.recommendedAt ? `· ${fmtDate(iv.recommendedAt)}` : '' }}</td></tr>
        </table>
        <h3>خامسًا: اعتماد صاحب الصلاحية</h3>
        <table class="sp-grid">
          <tr><th>القرار</th><td>{{ iv.decidedByName ? iv.statusLabel : '☐ اعتماد التعيين   ☐ عدم القبول   ☐ تعليق   ☐ إعادة للجنة' }}</td></tr>
          <tr><th>الملاحظة</th><td>{{ iv.decisionNote ?? '' }}</td></tr>
          <tr><th>رقم قرار المجلس</th><td>{{ iv.boardDecisionRef ?? '(لمن يرتبط بالمدير التنفيذي مباشرة)' }}</td></tr>
          <tr><th>المعتمد والتاريخ</th><td>{{ iv.decidedByName ?? '' }} {{ iv.decidedAt ? `· ${fmtDate(iv.decidedAt)}` : '' }}</td></tr>
        </table>
        <div class="sp-foot"><div>رئيس لجنة المقابلة<br />{{ iv.committee.find((m) => m.role === 'chair')?.name }}<br />التوقيع: ..................</div><div>المدير التنفيذي<br /><br />التوقيع: ..................</div></div>
      </article>
    </template>
  </div>
</template>

<style scoped>
.iv-print { margin-bottom: 24px; min-height: auto; }
.iv-print h3 { font-size: 1rem; color: #164e38; margin: 22px 0 8px; }
.iv-print h3 small { color: #64748b; font-weight: 500; }
.sp-grid, .sp-table { width: 100%; border-collapse: collapse; font-size: .9rem; }
.sp-grid th, .sp-grid td, .sp-table th, .sp-table td { border: 1px solid #cbd5e1; padding: 6px 8px; text-align: start; vertical-align: top; }
.sp-grid th, .sp-table thead th { background: #f1f5f9; font-weight: 600; width: auto; }
.sp-table .c { text-align: center; white-space: nowrap; }
.sp-table .sum td { font-weight: 600; background: #f8fafc; }
.sp-table .sig { width: 140px; }
.sp-note { font-size: .85rem; color: #475569; margin: 8px 0 0; }
.sp-foot { margin-top: 40px; display: flex; justify-content: space-between; gap: 20px; }
.sp-foot > div { text-align: center; min-width: 200px; line-height: 2; }
@media print { :global(.sidebar) { display: none !important; } .iv-print { break-after: page; box-shadow: none; } }
</style>
