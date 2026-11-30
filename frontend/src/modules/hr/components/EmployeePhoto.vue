<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { token } from '../../../api';
import { photoCache } from '../photos';

/**
 * صورة الموظف الشخصية، وإن لم توجد فالحرفان الأولان من اسمه. الصورة تُطلب من الخادم بصلاحية المستخدم
 * (شؤون الموظفين، أو الموظف نفسه، أو مديره)، وتُحفظ في الذاكرة بحسب وقت رفعها فلا تُحمَّل مرتين.
 */
const props = withDefaults(defineProps<{ employeeId?: string | null; photoAt?: string | Date | null; name: string; size?: number; radius?: string }>(), {
  employeeId: null, photoAt: null, size: 40, radius: '50%',
});

const cache = photoCache();
const url = ref<string | null>(null);
let alive = true;
onBeforeUnmount(() => (alive = false));

watch(() => [props.employeeId, String(props.photoAt ?? '')], async ([id, at]) => {
  url.value = null;
  if (!id || !at) return;
  const key = `${id}:${at}`;
  if (!cache.has(key)) {
    cache.set(key, fetch(`/api/hr/employees/${id}/photo`, { headers: { Authorization: `Bearer ${token.get() ?? ''}` } })
      .then(async (r) => (r.ok ? URL.createObjectURL(await r.blob()) : null)).catch(() => null));
  }
  const u = await cache.get(key)!;
  if (alive) url.value = u;
}, { immediate: true });

const initials = computed(() => props.name.trim().split(/\s+/).slice(0, 2).map((w) => w.charAt(0)).join(' '));
const style = computed(() => ({ width: `${props.size}px`, height: `${props.size}px`, borderRadius: props.radius, fontSize: `${Math.max(11, props.size * 0.34)}px` }));
</script>

<template>
  <img v-if="url" :src="url" :alt="name" class="emp-photo" :style="style" />
  <span v-else class="emp-photo emp-initials" :style="style" aria-hidden="true">{{ initials }}</span>
</template>

<style scoped>
.emp-photo { flex-shrink: 0; object-fit: cover; display: inline-grid; place-items: center; vertical-align: middle; border: 2px solid rgba(255,255,255,.85); box-shadow: 0 4px 12px rgba(15,23,42,.15); }
.emp-initials { color: #fff; font-weight: 700; background: linear-gradient(135deg, #f472b6, #a78bfa 55%, #2dd4bf); }
</style>
