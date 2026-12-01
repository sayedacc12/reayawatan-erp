<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue';
import { api, openProtectedFile } from '../../../api';
import { useToast } from '../../../stores/toast';
import { fmtDate } from '../lib';

/**
 * أرشيف مستندات الموظف: لكل نوع (الهوية، العقد الموقع، الشهادات، السيرة الذاتية...) ملفاته وتاريخ انتهائه إن وُجد.
 * المستند الجديد لنوع لا يقبل التعدد يحل محل السابق، والحذف بسبب، وكل ذلك يبقى في السجل.
 */
interface Doc {
  id: string; typeCode: string; typeName: string; title: string | null; fileName: string; mime: string; size: number; issueDate: string | null; expiryDate: string | null;
  status: string; expiry: 'valid' | 'expiring' | 'expired' | 'none'; uploadedByName: string; createdAt: string; removedByName: string | null; removedAt: string | null; removeReason: string | null;
}
interface Type { code: string; name: string; hasExpiry: boolean; alertDays: number; required: boolean; multiple: boolean; isActive: boolean; missing: boolean; documents: Doc[] }
const props = defineProps<{ employeeId: string }>();
const toast = useToast();
const data = ref<{ types: Type[]; history: Doc[] } | null>(null);
const base = computed(() => `/hr/employees/${props.employeeId}/documents`);

async function load() {
  try {
    data.value = await api(base.value);
  } catch (e) {
    toast.error((e as Error).message);
  }
}
onMounted(load);

const counts = computed(() => {
  const docs = data.value?.types.flatMap((t) => t.documents) ?? [];
  return {
    docs: docs.length, missing: data.value?.types.filter((t) => t.missing).length ?? 0,
    expired: docs.filter((d) => d.expiry === 'expired').length, expiring: docs.filter((d) => d.expiry === 'expiring').length,
  };
});
const EXPIRY: Record<string, { label: string; color: string }> = {
  valid: { label: 'ساري', color: '#059669' }, expiring: { label: 'ينتهي قريبًا', color: '#d97706' }, expired: { label: 'منتهٍ', color: '#dc2626' }, none: { label: '', color: '' },
};
const kb = (n: number) => (n > 1048576 ? `${(n / 1048576).toFixed(1)} م.ب` : `${Math.max(1, Math.round(n / 1024))} ك.ب`);

const form = reactive({ show: false, type: null as Type | null, title: '', issueDate: '', expiryDate: '', file: null as File | null, busy: false });
function openUpload(t: Type) {
  Object.assign(form, { show: true, type: t, title: '', issueDate: '', expiryDate: '', file: null, busy: false });
}
async function upload() {
  if (!form.type || !form.file) {
    toast.error('اختر الملف');
    return;
  }
  form.busy = true;
  try {
    const fd = new FormData();
    fd.append('typeCode', form.type.code);
    if (form.title.trim()) fd.append('title', form.title.trim());
    if (form.issueDate) fd.append('issueDate', form.issueDate);
    if (form.type.hasExpiry && form.expiryDate) fd.append('expiryDate', form.expiryDate);
    fd.append('file', form.file);
    data.value = await api(base.value, { method: 'POST', body: fd });
    form.show = false;
    toast.success('حُفظ المستند في الأرشيف');
  } catch (e) {
    toast.error((e as Error).message);
  } finally {
    form.busy = false;
  }
}
async function open(d: Doc) {
  try {
    await openProtectedFile(`${base.value}/${d.id}/file`);
  } catch (e) {
    toast.error((e as Error).message);
  }
}
async function remove(d: Doc) {
  const reason = prompt(`سبب حذف «${d.title ?? d.typeName}»؟ (يبقى في سجل الأرشيف)`);
  if (reason === null) return;
  try {
    data.value = await api(`${base.value}/${d.id}/remove`, { method: 'POST', json: { reason } });
    toast.success('حُذف المستند وبقي في السجل');
  } catch (e) {
    toast.error((e as Error).message);
  }
}
</script>

<template>
  <section class="card pm-panel">
    <div class="pm-row-head">
      <div>
        <h2>أرشيف المستندات</h2>
        <p class="pm-muted">صورة الهوية والعقد الموقع والشهادات والسيرة الذاتية وغيرها. أنواع المستندات وتنبيهات انتهائها من <RouterLink to="/hr/settings?tab=documents" class="pm-link">إعدادات الموارد البشرية</RouterLink>.</p>
      </div>
    </div>
    <template v-if="data">
      <div class="ar-stats">
        <span><b>{{ counts.docs }}</b> مستند</span>
        <span v-if="counts.missing" style="color: #dc2626"><b>{{ counts.missing }}</b> مطلوب غير مرفوع</span>
        <span v-if="counts.expired" style="color: #dc2626"><b>{{ counts.expired }}</b> منتهٍ</span>
        <span v-if="counts.expiring" style="color: #d97706"><b>{{ counts.expiring }}</b> ينتهي قريبًا</span>
      </div>
      <div class="ar-grid">
        <article v-for="t in data.types" :key="t.code" class="ar-type" :class="{ missing: t.missing }">
          <div class="ar-head">
            <div>
              <b>{{ t.name }}</b>
              <div class="ar-tags">
                <span v-if="t.required" class="pm-tag">مطلوب</span>
                <span v-if="t.hasExpiry" class="pm-tag">له تاريخ انتهاء</span>
                <span v-if="t.multiple" class="pm-tag">أكثر من ملف</span>
                <span v-if="t.missing" class="pm-tag" style="background: #fee2e2; color: #b91c1c">لم يُرفع</span>
              </div>
            </div>
            <button v-if="t.isActive" class="btn btn-sm btn-primary" @click="openUpload(t)">{{ t.documents.length && !t.multiple ? 'تحديث' : '+ رفع' }}</button>
          </div>
          <p v-if="!t.documents.length" class="pm-muted" style="margin: 6px 0 0">لا يوجد ملف.</p>
          <div v-for="d in t.documents" :key="d.id" class="ar-doc">
            <button class="ar-file" :title="d.fileName" @click="open(d)">{{ d.mime === 'application/pdf' ? '📄' : '🖼️' }} {{ d.title ?? d.fileName }}</button>
            <div class="pm-muted ar-meta">
              <span v-if="d.expiryDate" :style="{ color: EXPIRY[d.expiry].color, fontWeight: 600 }">ينتهي {{ fmtDate(d.expiryDate) }} · {{ EXPIRY[d.expiry].label }}</span>
              <span v-if="d.issueDate">صدر {{ fmtDate(d.issueDate) }}</span>
              <span>{{ kb(d.size) }} · رفعه {{ d.uploadedByName }} {{ fmtDate(d.createdAt) }}</span>
            </div>
            <button class="btn btn-sm" title="حذف" @click="remove(d)">✕</button>
          </div>
        </article>
      </div>
      <details v-if="data.history.length" style="margin-top: 14px">
        <summary class="pm-muted" style="cursor: pointer">سجل المستندات السابقة والمحذوفة ({{ data.history.length }})</summary>
        <table class="table" style="margin-top: 6px">
          <thead><tr><th>النوع</th><th>الملف</th><th>الحالة</th><th>بواسطة</th><th>السبب</th></tr></thead>
          <tbody>
            <tr v-for="d in data.history" :key="d.id">
              <td>{{ d.typeName }}</td>
              <td><button class="ar-file" @click="open(d)">{{ d.title ?? d.fileName }}</button></td>
              <td>{{ d.status === 'replaced' ? 'استُبدل' : 'حُذف' }} {{ fmtDate(d.removedAt) }}</td>
              <td>{{ d.removedByName }}</td>
              <td>{{ d.removeReason }}</td>
            </tr>
          </tbody>
        </table>
      </details>
    </template>
    <p v-else class="pm-muted">جارٍ التحميل…</p>

    <div v-if="form.show && form.type" class="modal-backdrop" @click.self="form.show = false">
      <form class="card modal" style="max-width: 520px" @submit.prevent="upload">
        <h2>{{ form.type.name }}</h2>
        <p v-if="!form.type.multiple && form.type.documents.length" class="pm-muted" style="margin-top: 0">سيحل الملف الجديد محل الحالي، ويبقى الحالي في السجل.</p>
        <label class="field"><span>الملف (PDF أو صورة، حتى 10 ميجابايت)</span>
          <input type="file" class="input" accept="application/pdf,image/png,image/jpeg,image/webp" required @change="form.file = ($event.target as HTMLInputElement).files?.[0] ?? null" />
        </label>
        <label class="field"><span>وصف (اختياري)</span><input v-model="form.title" class="input" maxlength="200" :placeholder="form.type.multiple ? 'مثل: بكالوريوس خدمة اجتماعية' : ''" /></label>
        <div class="pm-grid2">
          <label class="field"><span>تاريخ الإصدار (اختياري)</span><input v-model="form.issueDate" type="date" class="input" /></label>
          <label v-if="form.type.hasExpiry" class="field"><span>تاريخ الانتهاء</span><input v-model="form.expiryDate" type="date" class="input" required /></label>
        </div>
        <p v-if="form.type.hasExpiry" class="hr-mini">ستصلك تنبيهات قبل الانتهاء بـ {{ form.type.alertDays }} يومًا في لوحة الموارد البشرية وجرس المهام.</p>
        <div class="modal-actions"><button class="btn btn-primary" :disabled="form.busy">حفظ</button><button type="button" class="btn" @click="form.show = false">إلغاء</button></div>
      </form>
    </div>
  </section>
</template>

<style scoped>
.ar-stats { display: flex; gap: 16px; flex-wrap: wrap; margin-bottom: 12px; font-size: .9rem; }
.ar-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 340px), 1fr)); gap: 12px; }
.ar-type { border: 1px solid var(--border, #e2e8f0); border-radius: 14px; padding: 12px 14px; min-width: 0; }
.ar-type.missing { border-color: #fca5a5; background: #fef2f2; }
.ar-head { display: flex; justify-content: space-between; gap: 8px; align-items: flex-start; }
.ar-tags { display: flex; gap: 4px; flex-wrap: wrap; margin-top: 4px; }
.ar-tags .pm-tag { font-size: .72rem; }
.ar-doc { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 2px 8px; align-items: center; border-top: 1px dashed var(--border, #e2e8f0); padding-top: 8px; margin-top: 8px; }
.ar-meta { grid-column: 1; display: flex; flex-direction: column; font-size: .78rem; }
.ar-doc .btn { grid-row: 1 / span 2; grid-column: 2; }
.ar-file { background: none; border: 0; padding: 0; font: inherit; font-weight: 600; color: #0f766e; cursor: pointer; text-align: start; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
</style>
