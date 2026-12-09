<script setup lang="ts">
import { computed, ref } from 'vue';
import { hasArabic } from '../validation';

/**
 * حقل كلمة مرور بنفس سلوك شاشة دخول الموظفين:
 * زر «إظهار / إخفاء»، وتنبيه فوري إن كانت لوحة المفاتيح على العربية، ومنع التصحيح التلقائي والحروف الكبيرة في الجوال.
 */
const model = defineModel<string>({ required: true });
const props = withDefaults(defineProps<{ autocomplete?: string; invalid?: boolean | string | null; required?: boolean; autofocus?: boolean }>(), {
  autocomplete: 'current-password', invalid: false, required: true, autofocus: false,
});
const show = ref(false);
const arabic = computed(() => hasArabic(model.value ?? ''));
</script>

<template>
  <div class="pw">
    <input
      v-model="model" :type="show ? 'text' : 'password'" :class="['input', { invalid: !!props.invalid || arabic }]" dir="ltr"
      :autocomplete="autocomplete" :required="required" :autofocus="autofocus" autocapitalize="off" autocorrect="off" spellcheck="false"
    />
    <button type="button" class="eye" :aria-label="show ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور'" :aria-pressed="show" @click="show = !show">
      {{ show ? 'إخفاء' : 'إظهار' }}
    </button>
  </div>
  <small v-if="arabic" class="kb-hint" role="status">⌨️ لوحة المفاتيح على اللغة العربية، غيّرها إلى الإنجليزية (Alt + Shift)</small>
</template>

<style scoped>
.pw { position: relative; }
.pw .input { width: 100%; padding-left: 62px; }
.eye { position: absolute; left: 6px; top: 50%; transform: translateY(-50%); background: none; border: 0; color: var(--muted); font: inherit; font-size: .82rem; cursor: pointer; padding: 4px 8px; border-radius: 6px; }
.eye:hover { color: var(--ink, inherit); background: var(--surface-2); }
.kb-hint { color: #b45309; font-size: .84rem; }
</style>
