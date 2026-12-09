<script setup lang="ts">
/** قائمة أسماء المالكين المقترحة (مستخدمو النظام وموظفو الجمعية ودليل الموظفين) لحقول «المالك» النصية */
import { onMounted, ref } from 'vue';
import { loadLookups, personHint, type Person } from '../lib';

defineProps<{ id: string }>();
const people = ref<Person[]>([]);
onMounted(async () => {
  people.value = (await loadLookups().catch(() => null))?.people ?? [];
});
</script>

<template>
  <datalist :id="id"><option v-for="p in people" :key="p.name" :value="p.name">{{ personHint(p) }}</option></datalist>
</template>
