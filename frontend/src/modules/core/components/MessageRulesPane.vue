<script setup lang="ts">
/** قواعد الإرسال: عند حدث معين (وعند مرحلة معينة إن لزم) يُرسل نموذج معين برسالة نصية أو واتساب */
import { computed, onMounted, reactive, ref } from 'vue';
import { api } from '../../../api';
import { useToast } from '../../../stores/toast';

const props = defineProps<{ smsReady: boolean; waReady: boolean }>();
const emit = defineEmits<{ changed: [] }>();

interface Rule {
  id: string; event: string; eventName: string; stageId: string | null; stageLabel: string | null;
  templateId: string; templateName: string; channel: 'sms' | 'whatsapp'; isActive: boolean; createdByName: string | null;
}
interface EventDef { code: string; name: string; needsStage?: boolean }
interface Catalog { sources: { code: string; name: string; events: EventDef[]; stages: { id: string; label: string }[] }[] }
interface Template { id: string; name: string; waName: string | null; isActive: boolean }

const toast = useToast();
const rules = ref<Rule[]>([]);
const catalog = ref<Catalog | null>(null);
const templates = ref<Template[]>([]);
const loadError = ref('');

async function load() {
  try {
    [rules.value, catalog.value, templates.value] = await Promise.all([
      api<Rule[]>('/messaging/rules'), api<Catalog>('/messaging/catalog'), api<Template[]>('/messaging/templates'),
    ]);
  } catch (e) {
    loadError.value = (e as Error).message;
  }
}
onMounted(load);

const events = computed(() => catalog.value?.sources.flatMap((s) => s.events.map((e) => ({ ...e, source: s }))) ?? []);
const grouped = computed(() => events.value.map((e) => ({ ...e, rules: rules.value.filter((r) => r.event === e.code) })));

const open = ref(false);
const editing = ref<Rule | null>(null);
const formError = ref('');
const saving = ref(false);
const form = reactive({ event: '', stageId: '', templateId: '', channel: 'sms' as 'sms' | 'whatsapp', isActive: true });
const chosen = computed(() => events.value.find((e) => e.code === form.event));
const chosenTemplate = computed(() => templates.value.find((t) => t.id === form.templateId));

function openForm(event?: string, r?: Rule) {
  editing.value = r ?? null;
  formError.value = '';
  Object.assign(form, {
    event: r?.event ?? event ?? events.value[0]?.code ?? '', stageId: r?.stageId ?? '', templateId: r?.templateId ?? '',
    channel: r?.channel ?? (props.smsReady || !props.waReady ? 'sms' : 'whatsapp'), isActive: r?.isActive ?? true,
  });
  open.value = true;
}

async function save() {
  formError.value = '';
  saving.value = true;
  try {
    const json = { event: form.event, stageId: chosen.value?.needsStage ? form.stageId || null : null, templateId: form.templateId, channel: form.channel, isActive: form.isActive };
    if (editing.value) await api(`/messaging/rules/${editing.value.id}`, { method: 'PUT', json });
    else await api('/messaging/rules', { method: 'POST', json });
    toast.success('تم حفظ القاعدة');
    open.value = false;
    await load();
    emit('changed');
  } catch (e) {
    formError.value = (e as Error).message;
  } finally {
    saving.value = false;
  }
}

async function toggle(r: Rule) {
  try {
    await api(`/messaging/rules/${r.id}`, { method: 'PUT', json: { event: r.event, stageId: r.stageId, templateId: r.templateId, channel: r.channel, isActive: !r.isActive } });
    await load();
  } catch (e) {
    toast.error((e as Error).message);
  }
}

async function remove(r: Rule) {
  if (!confirm('حذف هذه القاعدة؟')) return;
  try {
    await api(`/messaging/rules/${r.id}`, { method: 'DELETE' });
    toast.success('حُذفت القاعدة');
    await load();
    emit('changed');
  } catch (e) {
    toast.error((e as Error).message);
  }
}
</script>

<template>
  <div>
    <p class="muted small intro">
      اختر الحدث الذي تُرسل عنده الرسالة، ثم النموذج والقناة. يمكن إضافة أكثر من قاعدة للحدث نفسه، ولكل مرحلة من مراحل سير العمل قاعدتها.
      الرسائل التي تحوي بيانات شخصية لا تظهر نصوصها في سجل الرسائل.
    </p>
    <div v-if="loadError" class="alert alert-error">{{ loadError }}</div>
    <div v-if="!templates.length && !loadError" class="alert alert-error">أضف نموذجًا واحدًا على الأقل من تبويب «النماذج» أولًا.</div>

    <p v-if="catalog && !catalog.sources.length" class="muted">لا توجد حاليًا أحداث في الأنظمة تُربط بقواعد إرسال. استخدم النماذج في الإرسال اليدوي من ملفات العملاء والأشخاص.</p>
    <template v-for="src in catalog?.sources ?? []" :key="src.code">
      <h2 class="src">{{ src.name }}</h2>
      <section v-for="e in grouped.filter((g) => g.source.code === src.code)" :key="e.code" class="card ev">
        <div class="ev-head">
          <b>{{ e.name }}</b>
          <button class="btn btn-sm" :disabled="!templates.length" @click="openForm(e.code)">+ قاعدة</button>
        </div>
        <ul v-if="e.rules.length" class="rules">
          <li v-for="r in e.rules" :key="r.id" :class="{ off: !r.isActive }">
            <span v-if="r.stageLabel" class="stage">{{ r.stageLabel }}</span>
            <span>النموذج: <b>{{ r.templateName }}</b></span>
            <span class="badge">{{ r.channel === 'sms' ? 'رسالة نصية' : 'واتساب' }}</span>
            <span v-if="!r.isActive" class="badge badge-muted">موقوفة</span>
            <span class="acts">
              <button class="btn btn-sm" @click="toggle(r)">{{ r.isActive ? 'إيقاف' : 'تفعيل' }}</button>
              <button class="btn btn-sm" @click="openForm(undefined, r)">تعديل</button>
              <button class="btn btn-sm" @click="remove(r)">حذف</button>
            </span>
          </li>
        </ul>
        <p v-else class="muted small none">لا تُرسل رسالة عند هذا الحدث.</p>
      </section>
    </template>

    <Teleport to="body">
      <div v-if="open" class="modal-backdrop" @click.self="open = false" @keydown.esc="open = false">
        <form class="card modal" @submit.prevent="save">
          <h2 style="margin-bottom: 14px">{{ editing ? 'تعديل قاعدة' : 'قاعدة إرسال جديدة' }}</h2>
          <div v-if="formError" class="alert alert-error">{{ formError }}</div>
          <div class="field">
            <label>الحدث</label>
            <select v-model="form.event" class="input" required>
              <option v-for="e in events" :key="e.code" :value="e.code">{{ e.source.name }}: {{ e.name }}</option>
            </select>
          </div>
          <div v-if="chosen?.needsStage" class="field">
            <label>المرحلة</label>
            <select v-model="form.stageId" class="input" required>
              <option value="" disabled>اختر المرحلة</option>
              <option v-for="st in chosen.source.stages" :key="st.id" :value="st.id">{{ st.label }}</option>
            </select>
            <small v-if="!chosen.source.stages.length" class="muted">لا توجد مراحل بعد. أنشئ سير العمل من إعدادات المساعدات الاجتماعية.</small>
          </div>
          <div class="field">
            <label>النموذج</label>
            <select v-model="form.templateId" class="input" required>
              <option value="" disabled>اختر النموذج</option>
              <option v-for="t in templates" :key="t.id" :value="t.id">{{ t.name }}{{ t.isActive ? '' : ' (موقوف)' }}</option>
            </select>
          </div>
          <div class="field" style="flex-direction: row; gap: 20px">
            <label class="check"><input v-model="form.channel" type="radio" value="sms" /> رسالة نصية</label>
            <label class="check"><input v-model="form.channel" type="radio" value="whatsapp" :disabled="!!chosenTemplate && !chosenTemplate.waName" /> واتساب</label>
          </div>
          <small v-if="chosenTemplate && !chosenTemplate.waName" class="muted">للواتساب اربط النموذج بقالب واتساب معتمد من تبويب «النماذج».</small>
          <small v-if="form.channel === 'sms' && !smsReady" class="muted warn">الرسائل النصية غير مفعلة بعد: تُحفظ القاعدة، ولا تُرسل الرسائل حتى تفعّلها من تبويب «الربط بالمزود».</small>
          <small v-if="form.channel === 'whatsapp' && !waReady" class="muted warn">الواتساب غير مفعل بعد: تُحفظ القاعدة، ولا تُرسل الرسائل حتى تفعّله من تبويب «الربط بالمزود».</small>
          <label class="check"><input v-model="form.isActive" type="checkbox" /> القاعدة مفعلة</label>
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
.intro { max-width: 820px; margin-bottom: 12px; }
.src { font-size: 1.05rem; margin: 18px 0 10px; }
.ev { padding: 12px 16px; margin-bottom: 10px; }
.ev-head { display: flex; justify-content: space-between; align-items: center; gap: 10px; }
.rules { list-style: none; padding: 0; margin: 10px 0 0; display: flex; flex-direction: column; gap: 8px; }
.rules li { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; border-top: 1px solid var(--border); padding-top: 8px; }
.rules li.off { opacity: 0.6; }
.stage { background: var(--primary-soft); color: var(--primary); border-radius: 6px; padding: 1px 8px; font-size: 0.85rem; }
.acts { margin-inline-start: auto; display: flex; gap: 4px; }
.none { margin: 6px 0 0; }
.warn { color: var(--danger); display: block; margin-bottom: 8px; }
</style>
