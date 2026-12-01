<script setup lang="ts">
/**
 * زر «إرسال رسالة» في ملفات الأشخاص: رسالة نصية أو واتساب من حساب الجمعية لدى المزود.
 * يظهر لمن يملك صلاحية الإرسال وعند وجود رقم جوال. تكلفة الرسالة على حساب الجمعية.
 */
import { computed, ref } from 'vue';
import { api } from '../api';
import { useSession } from '../stores/session';
import { useToast } from '../stores/toast';

const props = defineProps<{ phone: string | null | undefined; name?: string | null; label?: string; btnClass?: string }>();
const session = useSession();
const toast = useToast();
const visible = computed(() => !!props.phone && session.can('core.messaging.send'));

const open = ref(false);
const status = ref<{ sms: boolean; whatsapp: boolean; waGeneral: boolean } | null>(null);
interface Option { id: string; name: string; body: string; hasWhatsapp: boolean }
const options = ref<Option[]>([]);
const orgName = ref('');
const templateId = ref('');
const picked = computed(() => options.value.find((o) => o.id === templateId.value) ?? null);
/** واتساب بقالب النموذج المعتمد: النص ثابت كما اعتمدته Meta */
const fixedWa = computed(() => channel.value === 'whatsapp' && !!picked.value?.hasWhatsapp);
const waBlocked = computed(() => channel.value === 'whatsapp' && !fixedWa.value && !status.value?.waGeneral);
function pick() {
  if (!picked.value) return;
  body.value = picked.value.body.replace(/\{\s*الاسم\s*\}/g, props.name ?? '').replace(/\{\s*اسم الجمعية\s*\}/g, orgName.value);
}
const channel = ref<'sms' | 'whatsapp'>('sms');
const body = ref('');
const error = ref('');
const sending = ref(false);

/** عدد الرسائل المحتسبة: العربي 70 حرفًا للرسالة الواحدة و67 لكل جزء من الطويلة، والإنجليزي 160 و153 */
const segments = computed(() => {
  const len = [...body.value].length;
  if (!len) return 0;
  const gsm = /^[\x20-\x7E\n\r]*$/.test(body.value);
  const [single, multi] = gsm ? [160, 153] : [70, 67];
  return len <= single ? 1 : Math.ceil(len / multi);
});

async function show() {
  error.value = '';
  body.value = props.name ? `السلام عليكم ${props.name}،\n` : '';
  templateId.value = '';
  open.value = true;
  try {
    const [st, opts] = await Promise.all([
      api<{ sms: boolean; whatsapp: boolean; waGeneral: boolean }>('/messaging/status'),
      api<{ orgName: string; items: Option[] }>('/messaging/template-options'),
    ]);
    status.value = st;
    options.value = opts.items;
    orgName.value = opts.orgName;
    if (!status.value.sms && status.value.whatsapp) channel.value = 'whatsapp';
  } catch (e) {
    error.value = (e as Error).message;
  }
}

async function send() {
  error.value = '';
  sending.value = true;
  try {
    await api('/messaging/send', { method: 'POST', json: { channel: channel.value, to: props.phone, toName: props.name ?? undefined, body: body.value.trim(), ...(templateId.value ? { templateId: templateId.value } : {}) } });
    toast.success('أُضيفت الرسالة للإرسال، وتظهر نتيجتها في سجل الرسائل');
    open.value = false;
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    sending.value = false;
  }
}
</script>

<template>
  <template v-if="visible">
    <button type="button" :class="['btn', btnClass]" @click="show">{{ label ?? 'إرسال رسالة' }}</button>
    <Teleport to="body">
    <div v-if="open" class="modal-backdrop send-msg" @click.self="open = false" @keydown.esc="open = false">
      <form class="card modal" role="dialog" aria-modal="true" aria-label="إرسال رسالة" @submit.prevent="send">
        <h2 style="margin-bottom: 6px">رسالة إلى {{ name ?? 'المستلم' }}</h2>
        <p class="muted small" dir="ltr" style="text-align: right">{{ phone }}</p>
        <div v-if="error" class="alert alert-error">{{ error }}</div>
        <div v-if="status && !status.sms && !status.whatsapp" class="alert alert-error">
          لم تُضبط الرسائل في الجمعية بعد. يضبطها مدير النظام من «الإعدادات ← الرسائل النصية والواتساب».
        </div>
        <template v-else-if="status">
          <div class="field" style="flex-direction: row; gap: 20px">
            <label class="check"><input v-model="channel" type="radio" value="sms" :disabled="!status.sms" /> رسالة نصية</label>
            <label class="check"><input v-model="channel" type="radio" value="whatsapp" :disabled="!status.whatsapp" /> واتساب</label>
          </div>
          <div v-if="options.length" class="field">
            <label>نموذج جاهز (اختياري)</label>
            <select v-model="templateId" class="input" @change="pick">
              <option value="">بدون نموذج: أكتب الرسالة بنفسي</option>
              <option v-for="o in options" :key="o.id" :value="o.id">{{ o.name }}</option>
            </select>
          </div>
          <div class="field">
            <label>نص الرسالة</label>
            <textarea v-model="body" class="input" rows="5" maxlength="1000" required :readonly="fixedWa" />
            <small v-if="channel === 'sms'" class="muted">{{ [...body].length }} حرفًا · تُحتسب {{ segments }} {{ segments > 2 ? 'رسائل' : 'رسالة' }} من رصيد الجمعية</small>
            <small v-else-if="fixedWa" class="muted">يُرسل بقالب واتساب المعتمد لهذا النموذج، فلا يمكن تعديل نصه هنا.</small>
            <small v-else-if="waBlocked" class="muted warn">لإرسال نص حر بالواتساب يلزم «القالب العام» في الإعدادات، أو اختر نموذجًا مربوطًا بقالب واتساب.</small>
            <small v-else class="muted">تُرسل داخل القالب العام المعتمد للجمعية في واتساب.</small>
          </div>
          <div class="modal-actions">
            <button class="btn btn-primary" :disabled="sending || !body.trim() || waBlocked">إرسال</button>
            <button type="button" class="btn" @click="open = false">إلغاء</button>
          </div>
        </template>
        <p v-else class="muted">جارٍ التحميل…</p>
      </form>
    </div>
    </Teleport>
  </template>
</template>

<style scoped>
.send-msg .modal { color: var(--text); text-align: start; }
.warn { color: var(--danger); }
</style>
