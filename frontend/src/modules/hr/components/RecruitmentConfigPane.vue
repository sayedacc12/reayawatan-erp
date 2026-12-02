<script setup lang="ts">
import { computed, onMounted, reactive } from 'vue';
import { api } from '../../../api';
import { useToast } from '../../../stores/toast';
import type { RecruitmentConfig } from '../recruitment';

/** إعدادات المقابلة الشخصية (QP-HR-01): معايير التقييم وأوزانها، ودرجة النجاح، وحد اللجنة، وشرط المقابلة قبل التعيين */
const toast = useToast();
const f = reactive({
  criteria: [] as { code: string; name: string; description: string; weight: number }[],
  passScore: 70, minCommittee: 2, requireInterview: true, updatedByName: '' as string | undefined, updatedAt: '' as string | undefined, loaded: false,
});
function fill(c: RecruitmentConfig) {
  Object.assign(f, {
    criteria: c.criteria.map((x) => ({ code: x.code, name: x.name, description: x.description ?? '', weight: x.weight })),
    passScore: c.passScore, minCommittee: c.minCommittee, requireInterview: c.requireInterview, updatedByName: c.updatedByName, updatedAt: c.updatedAt, loaded: true,
  });
}
onMounted(async () => {
  try {
    fill(await api<RecruitmentConfig>('/hr/recruitment/config'));
  } catch (e) {
    toast.error((e as Error).message);
  }
});
const total = computed(() => f.criteria.reduce((s, c) => s + (Number(c.weight) || 0), 0));
async function save() {
  try {
    fill(await api<RecruitmentConfig>('/hr/recruitment/config', {
      method: 'PUT',
      json: {
        criteria: f.criteria.map((c) => ({ code: c.code || undefined, name: c.name.trim(), description: c.description.trim() || null, weight: Number(c.weight) })),
        passScore: Number(f.passScore), minCommittee: Number(f.minCommittee), requireInterview: f.requireInterview,
      },
    }));
    toast.success('حُفظت إعدادات المقابلة. تسري على المقابلات التي تُجدول من الآن');
  } catch (e) {
    toast.error((e as Error).message);
  }
}
</script>

<template>
  <section v-if="f.loaded" class="card pm-panel" style="max-width: 900px">
    <h2>المقابلة الشخصية والتعيين <small class="pm-muted">· QP-HR-01 / QF-HR-02</small></h2>
    <p class="pm-muted">
      معايير نموذج تقييم المقابلة وأوزانها (مجموعها 100). يقيّم كل عضو في اللجنة كل معيار من 1 (ضعيف) إلى 5 (ممتاز)، فتُحسب نتيجته من 100، ونتيجة المرشح متوسط نتائج الأعضاء.
      تُنسخ المعايير إلى المقابلة عند جدولتها، فلا يؤثر تعديلها على مقابلة سابقة.
    </p>
    <div class="table-wrap">
      <table class="table">
        <thead><tr><th>المعيار</th><th>ما يُقاس</th><th style="width: 90px">الوزن</th><th style="width: 50px" /></tr></thead>
        <tbody>
          <tr v-for="(c, i) in f.criteria" :key="i">
            <td><input v-model="c.name" class="input" maxlength="150" /></td>
            <td><input v-model="c.description" class="input" maxlength="500" /></td>
            <td><input v-model.number="c.weight" type="number" min="1" max="100" class="input hr-num" /></td>
            <td><button class="btn btn-sm" :disabled="f.criteria.length <= 3" @click="f.criteria.splice(i, 1)">✕</button></td>
          </tr>
        </tbody>
        <tfoot><tr><td colspan="2"><b>المجموع</b></td><td class="hr-num" :style="{ color: total === 100 ? '#10b981' : '#ef4444' }"><b>{{ total }}</b></td><td /></tr></tfoot>
      </table>
    </div>
    <button class="btn btn-sm" :disabled="f.criteria.length >= 15" @click="f.criteria.push({ code: '', name: '', description: '', weight: 5 })">+ معيار</button>
    <div class="hr-fields" style="margin-top: 14px">
      <label class="field"><span>درجة النجاح (من 100)</span><input v-model.number="f.passScore" type="number" min="50" max="95" class="input" /></label>
      <label class="field"><span>أقل عدد لأعضاء لجنة المقابلة</span><input v-model.number="f.minCommittee" type="number" min="2" max="7" class="input" /></label>
    </div>
    <label class="field" style="flex-direction: row; gap: 8px; align-items: center">
      <input v-model="f.requireInterview" type="checkbox" /> لا يُعيَّن موظف أو متعاون إلا من مرشح اعتُمد تعيينه بعد المقابلة الشخصية
    </label>
    <p v-if="f.updatedByName" class="pm-muted">آخر تعديل: {{ f.updatedByName }}{{ f.updatedAt ? ` · ${new Date(f.updatedAt).toLocaleString('ar-SA')}` : '' }}</p>
    <div class="modal-actions"><button class="btn btn-primary" :disabled="total !== 100" @click="save">حفظ</button></div>
  </section>
</template>
