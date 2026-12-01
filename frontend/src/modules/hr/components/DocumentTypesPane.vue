<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { api } from '../../../api';
import { useToast } from '../../../stores/toast';

/** أنواع مستندات أرشيف الموظف: الاسم، وهل له تاريخ انتهاء ومتى يُنبَّه قبله، وهل هو مطلوب، وهل يقبل أكثر من ملف */
interface DocType { code?: string; name: string; hasExpiry: boolean; alertDays: number; required: boolean; multiple: boolean; isActive: boolean; documents?: number; sync?: string | null }
const toast = useToast();
const rows = ref<DocType[]>([]);
const busy = ref(false);

async function load() {
  try {
    rows.value = await api<DocType[]>('/hr/document-types');
  } catch (e) {
    toast.error((e as Error).message);
  }
}
onMounted(load);

function add() {
  rows.value.push({ name: '', hasExpiry: false, alertDays: 30, required: false, multiple: false, isActive: true, documents: 0 });
}
function del(i: number) {
  const r = rows.value[i];
  if (r.documents) {
    toast.error('لهذا النوع مستندات محفوظة، أوقفه بدلًا من حذفه');
    return;
  }
  rows.value.splice(i, 1);
}
async function save() {
  busy.value = true;
  try {
    rows.value = await api<DocType[]>('/hr/document-types', {
      method: 'PUT',
      json: { types: rows.value.map(({ documents: _d, sync: _s, ...t }) => ({ ...t, name: t.name.trim(), alertDays: Number(t.alertDays) || 0 })) },
    });
    toast.success('حُفظت أنواع المستندات');
  } catch (e) {
    toast.error((e as Error).message);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <section class="card pm-panel">
    <div class="pm-row-head">
      <div>
        <h2>أرشيف مستندات الموظفين</h2>
        <p class="pm-muted">أنواع المستندات التي تُحفظ في ملف كل موظف. حدد هل للمستند تاريخ انتهاء، وكم يومًا قبله يصلك التنبيه في لوحة الموارد البشرية وجرس المهام. «مطلوب» يُظهر تنبيهًا في ملف الموظف إن لم يُرفع.</p>
      </div>
      <button class="btn hr-glow" @click="add">+ نوع مستند</button>
    </div>
    <div class="dt-table">
      <table class="table">
        <thead>
          <tr><th>اسم المستند</th><th>له تاريخ انتهاء</th><th>التنبيه قبل (يوم)</th><th>مطلوب</th><th>أكثر من ملف</th><th>مفعّل</th><th>المحفوظ</th><th /></tr>
        </thead>
        <tbody>
          <tr v-for="(r, i) in rows" :key="r.code ?? `new${i}`" :style="{ opacity: r.isActive ? 1 : 0.55 }">
            <td><input v-model="r.name" class="input" maxlength="100" placeholder="مثل: شهادة الصحة" style="min-width: 200px" /></td>
            <td><input v-model="r.hasExpiry" type="checkbox" /></td>
            <td><input v-model.number="r.alertDays" type="number" min="0" max="365" class="input" style="width: 90px" :disabled="!r.hasExpiry" /></td>
            <td><input v-model="r.required" type="checkbox" /></td>
            <td><input v-model="r.multiple" type="checkbox" /></td>
            <td><input v-model="r.isActive" type="checkbox" /></td>
            <td>{{ r.documents ?? 0 }}</td>
            <td><button class="btn btn-sm" :disabled="!!r.documents" title="حذف" @click="del(i)">✕</button></td>
          </tr>
        </tbody>
      </table>
    </div>
    <div class="modal-actions"><button class="btn btn-primary" :disabled="busy" @click="save">حفظ</button></div>
  </section>
</template>

<style scoped>
.dt-table { overflow-x: auto; }
.dt-table td { vertical-align: middle; }
</style>
