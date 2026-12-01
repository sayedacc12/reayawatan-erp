<script setup lang="ts">
import { ref } from 'vue';

/**
 * تأكيد إصدار كلمة مرور مؤقتة، مع خيار إرسالها إلى بريد صاحب الحساب.
 * الكلمة تظهر للمسؤول بعد الإصدار في كل الأحوال، فإن لم يصل البريد يسلّمها بنفسه.
 */
const props = defineProps<{ name: string; email?: string | null; note?: string; busy?: boolean }>();
const emit = defineEmits<{ confirm: [sendEmail: boolean]; close: [] }>();
const sendEmail = ref(!!props.email);
</script>

<template>
  <div class="modal-backdrop" @click.self="emit('close')">
    <form class="card modal itc" @submit.prevent="emit('confirm', sendEmail)">
      <h2>كلمة مرور مؤقتة لـ {{ name }}</h2>
      <p class="muted">تتوقف كلمة مروره الحالية وتنتهي جلساته المفتوحة فورًا. الكلمة الجديدة صالحة 24 ساعة، ويُطلب منه تغييرها عند أول دخول.</p>
      <p v-if="note" class="alert itc-note">{{ note }}</p>
      <label v-if="email" class="check itc-check">
        <input v-model="sendEmail" type="checkbox" />
        <span>إرسالها إلى بريده <bdi dir="ltr">{{ email }}</bdi></span>
      </label>
      <p v-else class="muted itc-small">لا يوجد بريد مسجل لهذا الحساب، فسلّمها له بنفسك.</p>
      <div class="modal-actions">
        <button class="btn btn-primary" :disabled="busy">{{ busy ? 'جارٍ الإصدار...' : 'إصدار' }}</button>
        <button type="button" class="btn" @click="emit('close')">إلغاء</button>
      </div>
    </form>
  </div>
</template>

<style scoped>
.itc { max-width: 480px; }
.itc h2 { font-size: 1.1rem; margin-bottom: 10px; }
.itc-note { font-size: .9rem; background: #fef3c7; color: #92400e; }
.itc-check { display: flex; align-items: center; gap: 8px; margin: 12px 0; }
.itc-small { font-size: .85rem; }
</style>
