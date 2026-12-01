<script setup lang="ts">
/**
 * مكتبة نماذج الرسائل: تكتب الجمعية أي عدد من النماذج، بخانات تُملأ تلقائيًا مثل {اسم المستفيد}.
 * للواتساب يُربط النموذج بقالب معتمد من Meta، ومتغيراته {{1}} {{2}} هي الخانات بترتيب ظهورها في النص.
 */
import { computed, onMounted, reactive, ref } from 'vue';
import { api } from '../../../api';
import { useToast } from '../../../stores/toast';

defineProps<{ waReady: boolean }>();
const emit = defineEmits<{ changed: [] }>();

interface Template {
  id: string; name: string; body: string; waName: string | null; waLanguage: string | null; isActive: boolean;
  placeholders: string[]; usedBy: number; updatedByName: string | null; updatedAt: string;
}
interface Catalog { general: string[]; sources: { code: string; name: string; placeholders: string[] }[] }

const toast = useToast();
const items = ref<Template[]>([]);
const catalog = ref<Catalog | null>(null);
const loadError = ref('');

async function load() {
  try {
    [items.value, catalog.value] = await Promise.all([api<Template[]>('/messaging/templates'), api<Catalog>('/messaging/catalog')]);
  } catch (e) {
    loadError.value = (e as Error).message;
  }
}
onMounted(load);

// ---- النموذج المفتوح للإضافة أو التعديل ----
const editing = ref<Template | null>(null);
const open = ref(false);
const formError = ref('');
const saving = ref(false);
const form = reactive({ name: '', body: '', waName: '', waLanguage: 'ar', isActive: true });
const bodyEl = ref<HTMLTextAreaElement | null>(null);

function openForm(t?: Template) {
  editing.value = t ?? null;
  formError.value = '';
  Object.assign(form, { name: t?.name ?? '', body: t?.body ?? '', waName: t?.waName ?? '', waLanguage: t?.waLanguage ?? 'ar', isActive: t?.isActive ?? true });
  open.value = true;
}

/** يضع الخانة مكان المؤشر في النص */
function insert(p: string) {
  const el = bodyEl.value;
  const tag = `{${p}}`;
  if (!el) { form.body += tag; return; }
  const [a, b] = [el.selectionStart ?? form.body.length, el.selectionEnd ?? form.body.length];
  form.body = form.body.slice(0, a) + tag + form.body.slice(b);
  requestAnimationFrame(() => { el.focus(); el.setSelectionRange(a + tag.length, a + tag.length); });
}

const used = computed(() => [...form.body.matchAll(/\{([^{}\n]{1,40})\}/g)].map((m) => m[1].trim()));

async function save() {
  formError.value = '';
  saving.value = true;
  try {
    const json = {
      name: form.name.trim(), body: form.body.trim(), isActive: form.isActive,
      waName: form.waName.trim() || null, waLanguage: form.waName.trim() ? form.waLanguage.trim() || 'ar' : null,
    };
    if (editing.value) await api(`/messaging/templates/${editing.value.id}`, { method: 'PUT', json });
    else await api('/messaging/templates', { method: 'POST', json });
    toast.success(editing.value ? 'تم حفظ النموذج' : 'أُضيف النموذج');
    open.value = false;
    await load();
    emit('changed');
  } catch (e) {
    formError.value = (e as Error).message;
  } finally {
    saving.value = false;
  }
}

async function remove(t: Template) {
  if (!confirm(`حذف النموذج «${t.name}»؟`)) return;
  try {
    await api(`/messaging/templates/${t.id}`, { method: 'DELETE' });
    toast.success('حُذف النموذج');
    await load();
    emit('changed');
  } catch (e) {
    toast.error((e as Error).message);
  }
}
</script>

<template>
  <div>
    <div class="pane-head">
      <p class="muted small">
        اكتب نماذج الرسائل التي تستخدمها الجمعية، ثم اربطها بالأحداث من تبويب «قواعد الإرسال»، أو اخترها عند إرسال رسالة يدوية.
        الكلمات بين القوسين { } تُستبدل تلقائيًا بالبيانات الفعلية.
      </p>
      <button class="btn btn-primary" @click="openForm()">+ نموذج جديد</button>
    </div>
    <div v-if="loadError" class="alert alert-error">{{ loadError }}</div>
    <div v-if="items.length" class="tpl-grid">
      <article v-for="t in items" :key="t.id" :class="['card', 'tpl', { off: !t.isActive }]">
        <div class="tpl-head">
          <h3>{{ t.name }}</h3>
          <span v-if="!t.isActive" class="badge badge-muted">موقوف</span>
          <span v-if="t.waName" class="badge badge-success" dir="ltr">WhatsApp: {{ t.waName }}</span>
        </div>
        <p class="tpl-body">{{ t.body }}</p>
        <div class="tpl-foot">
          <span class="muted small">{{ t.usedBy ? `مستخدم في ${t.usedBy} ${t.usedBy > 2 ? 'قواعد' : 'قاعدة'}` : 'غير مرتبط بقاعدة' }}</span>
          <span>
            <button class="btn btn-sm" @click="openForm(t)">تعديل</button>
            <button v-if="!t.usedBy" class="btn btn-sm" @click="remove(t)">حذف</button>
          </span>
        </div>
      </article>
    </div>
    <div v-else-if="!loadError" class="card empty">
      <p>لا توجد نماذج بعد.</p>
      <p class="muted small">مثال: «{اسم المستفيد}، تم اعتماد طلبك رقم {رقم الطلب} في {اسم المشروع}. {اسم الجمعية}»</p>
    </div>

    <Teleport to="body">
      <div v-if="open" class="modal-backdrop" @click.self="open = false" @keydown.esc="open = false">
        <form class="card modal modal-wide" @submit.prevent="save">
          <h2 style="margin-bottom: 14px">{{ editing ? 'تعديل نموذج' : 'نموذج جديد' }}</h2>
          <div v-if="formError" class="alert alert-error">{{ formError }}</div>
          <div class="field"><label>اسم النموذج</label><input v-model="form.name" class="input" maxlength="120" required placeholder="مثل: اعتماد الطلب" /></div>
          <div class="field">
            <label>نص الرسالة</label>
            <textarea ref="bodyEl" v-model="form.body" class="input" rows="5" maxlength="1000" required />
            <small class="muted">{{ [...form.body].length }} / 1000 حرف</small>
          </div>
          <div v-if="catalog" class="chips">
            <span class="muted small">أضف خانة:</span>
            <button v-for="p in catalog.general" :key="p" type="button" class="chip" @click="insert(p)">{{ p }}</button>
            <template v-for="src in catalog.sources" :key="src.code">
              <span class="muted small">{{ src.name }}:</span>
              <button v-for="p in src.placeholders" :key="p" type="button" class="chip" @click="insert(p)">{{ p }}</button>
            </template>
          </div>
          <p class="muted small">النماذج التي فيها خانات الطلبات تصلح للإشعارات التلقائية فقط. وللإرسال اليدوي استخدم {الاسم} و{اسم الجمعية}.</p>

          <fieldset class="wa">
            <legend>واتساب (اختياري)</legend>
            <p class="muted small">
              اكتب اسم القالب المعتمد لهذا النموذج في حساب واتساب للأعمال. اكتب نص القالب في Meta مثل هذا النص، وضع {{ '{' + '{1}' + '}' }} مكان أول خانة، و{{ '{' + '{2}' + '}' }} مكان الثانية، وهكذا.
            </p>
            <p v-if="used.length" class="small">ترتيب المتغيرات: <span v-for="(p, i) in used" :key="i">{{ '{' + '{' + (i + 1) + '}' + '}' }} = {{ p }}{{ i < used.length - 1 ? '، ' : '' }}</span></p>
            <div class="wa-row">
              <input v-model="form.waName" class="input" dir="ltr" placeholder="template_name" />
              <input v-model="form.waLanguage" class="input lang" dir="ltr" placeholder="ar" maxlength="6" />
            </div>
          </fieldset>
          <label class="check"><input v-model="form.isActive" type="checkbox" /> النموذج مفعل</label>
          <div class="modal-actions">
            <button class="btn btn-primary" :disabled="saving">حفظ</button>
            <button type="button" class="btn" @click="open = false">إلغاء</button>
          </div>
        </form>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.pane-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; margin-bottom: 14px; }
.pane-head p { max-width: 720px; margin: 0; }
.tpl-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(300px, 1fr)); gap: 12px; }
.tpl { padding: 14px 16px; display: flex; flex-direction: column; gap: 8px; }
.tpl.off { opacity: 0.65; }
.tpl-head { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.tpl-head h3 { font-size: 1rem; margin: 0; margin-inline-end: auto; }
.tpl-body { white-space: pre-line; font-size: 0.92rem; margin: 0; background: var(--surface-2); border-radius: 8px; padding: 10px; }
.tpl-foot { display: flex; justify-content: space-between; align-items: center; gap: 8px; }
.empty { padding: 24px; text-align: center; }
.chips { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; margin-bottom: 6px; }
.chip { border: 1px solid var(--border); background: var(--surface-2); border-radius: 999px; padding: 2px 10px; font: inherit; font-size: 0.82rem; cursor: pointer; }
.chip:hover { border-color: var(--primary); color: var(--primary); }
.wa { border: 1px solid var(--border); border-radius: 10px; padding: 10px 14px; margin: 10px 0; }
.wa legend { padding: 0 6px; font-weight: 600; }
.wa-row { display: flex; gap: 8px; }
.wa-row .lang { max-width: 90px; }
@media (max-width: 640px) { .pane-head { flex-direction: column; } }
</style>
