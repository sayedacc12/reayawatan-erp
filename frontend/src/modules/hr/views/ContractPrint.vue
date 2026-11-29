<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { api } from '../../../api';
import '../self/ess.css';

/** عقد الموظف معبأً من نموذج العقد المختار، للمراجعة والطباعة أو الحفظ PDF */
interface ContractRes {
  template: { id: string; name: string; kind: string; kindLabel: string; version: number; mismatch: boolean };
  templates: { id: string; name: string; kindLabel: string }[];
  organizationName: string;
  employee: { id: string; fullName: string; employeeNo: number; employmentKind: string; qiwaStatus: string };
  signatoryName: string | null; signatoryTitle: string | null;
  clauses: { title: string; paragraphs: string[] }[];
  missing: string[];
}
const props = defineProps<{ id: string }>();
const c = ref<ContractRes | null>(null);
const error = ref('');
const templateId = ref('');

async function load() {
  try {
    error.value = '';
    c.value = await api<ContractRes>(`/hr/employees/${props.id}/contract${templateId.value ? `?templateId=${templateId.value}` : ''}`);
    templateId.value = c.value.template.id;
  } catch (e) {
    error.value = (e as Error).message;
  }
}
onMounted(load);
const print = () => window.print();
</script>

<template>
  <div>
    <div class="ess-actions no-print" style="margin-bottom: 14px; display: flex; gap: 8px; flex-wrap: wrap; align-items: center">
      <RouterLink :to="`/hr/employees/${id}`" class="btn btn-sm">→ العودة لملف الموظف</RouterLink>
      <select v-if="c" v-model="templateId" class="input" style="width: auto; min-width: 240px" @change="load">
        <option v-for="t in c.templates" :key="t.id" :value="t.id">{{ t.name }} ({{ t.kindLabel }})</option>
      </select>
      <button v-if="c" class="btn btn-sm btn-primary" @click="print">🖨️ طباعة أو حفظ PDF</button>
      <RouterLink to="/hr/settings?tab=contracts" class="btn btn-sm">تعديل نماذج العقود</RouterLink>
    </div>
    <div v-if="error" class="alert alert-error">{{ error }}</div>
    <template v-else-if="c">
      <div class="no-print">
        <p v-if="c.template.mismatch" class="alert alert-error">هذا النموذج مخصص لـ«{{ c.template.kindLabel }}»، والموظف {{ c.employee.employmentKind === 'contractor' ? 'متعاون' : 'موظف نظامي' }}. تأكد أنه النموذج المناسب.</p>
        <p v-if="c.missing.length" class="alert" style="background: #fffbeb; color: #92400e; border: 1px solid #fde68a">
          بيانات ناقصة ستظهر نقاطًا في العقد: {{ c.missing.join('، ') }}. أكملها من ملف الموظف أو من هوية الجمعية أو من إعداد النموذج.
        </p>
      </div>
      <article class="ess-letter ct-print">
        <header>
          <div>
            <h2>{{ c.organizationName }}</h2>
            <p style="margin: 4px 0 0; color: #475569">{{ c.template.name }}</p>
          </div>
          <div class="meta">
            <div>الموظف: <b>{{ c.employee.fullName }}</b></div>
            <div>الرقم الوظيفي: {{ c.employee.employeeNo }}</div>
          </div>
        </header>
        <section v-for="(cl, i) in c.clauses" :key="i" class="ct-clause">
          <h3>{{ cl.title }}</h3>
          <p v-for="(p, j) in cl.paragraphs" :key="j">{{ p }}</p>
        </section>
        <footer class="ct-sign">
          <div>
            <div>الطرف الأول</div>
            <b>{{ c.organizationName }}</b>
            <div>{{ c.signatoryName ?? '' }}<template v-if="c.signatoryTitle"> ({{ c.signatoryTitle }})</template></div>
            <div>التوقيع: ....................</div>
          </div>
          <div>
            <div>الطرف الثاني</div>
            <b>{{ c.employee.fullName }}</b>
            <div>&nbsp;</div>
            <div>التوقيع: ....................</div>
          </div>
        </footer>
      </article>
    </template>
    <p v-else class="pm-muted">جارٍ تجهيز العقد…</p>
  </div>
</template>

<style scoped>
.ct-print .ct-clause { break-inside: avoid; margin-bottom: 14px; }
.ct-print h3 { font-size: 1rem; color: #0f766e; margin: 0 0 6px; }
.ct-print p { margin: 0 0 6px; line-height: 2; font-size: 1rem; text-align: justify; }
.ct-sign { margin-top: 50px; display: flex !important; justify-content: space-between !important; gap: 20px; break-inside: avoid; }
.ct-sign > div { text-align: center; min-width: 220px; line-height: 2; }
@media print { :global(.sidebar) { display: none !important; } }
</style>
