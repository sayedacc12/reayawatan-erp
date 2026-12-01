<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { api } from '../api';

/**
 * ملف عمل المستخدم: المؤشرات التي يملكها، والمهام التي تنتظره، وطلباته المفتوحة في كل الأنظمة.
 * يُستخدم في لوحة المستخدم (/tasks/workload) وفي شاشة المستخدمين (/users/:id/workload).
 */
interface Item {
  id: string; title: string; subtitle?: string | null; link: string; at?: string | null; group?: string | null;
  urgent?: boolean; confidential?: boolean; code?: string | null; target?: string | null; actual?: string | null;
  status?: string | null; statusLabel?: string | null; returned?: boolean;
}
interface Group { module: string; name: string; color: string; count: number; hidden?: boolean; hiddenCount?: number; items: Item[] }
interface Part { total: number; groups: Group[] }
interface Workload { tasks: Part; kpis: Part; requests: Part }

const props = withDefaults(defineProps<{ url: string; self?: boolean; compact?: boolean }>(), { self: false, compact: false });
const emit = defineEmits<{ (e: 'navigate'): void }>();
const data = ref<Workload | null>(null);
const error = ref('');
const tab = ref<'kpis' | 'tasks' | 'requests'>('kpis');

async function load() {
  data.value = null;
  error.value = '';
  try {
    data.value = await api<Workload>(props.url);
    // يبدأ بأول قسم فيه عناصر
    const order: ('kpis' | 'tasks' | 'requests')[] = ['kpis', 'tasks', 'requests'];
    tab.value = order.find((k) => data.value![k].total) ?? 'kpis';
  } catch (e) {
    error.value = (e as Error).message;
  }
}
onMounted(load);
watch(() => props.url, load);

const TABS = computed(() => [
  { key: 'kpis' as const, label: props.self ? 'مؤشراتي' : 'المؤشرات التي يملكها', icon: '🎯' },
  { key: 'tasks' as const, label: props.self ? 'مهامي' : 'مهام العمل عليه', icon: '🔔' },
  { key: 'requests' as const, label: props.self ? 'طلباتي المفتوحة' : 'طلباته المفتوحة', icon: '📋' },
]);
const EMPTY = computed(() => ({
  kpis: props.self ? 'لا توجد مؤشرات باسمك. تظهر هنا مؤشرات الخطط وأهداف الجودة ومؤشرات المخاطر ومؤشرات وظيفتك.' : 'لا توجد مؤشرات باسم هذا المستخدم.',
  tasks: props.self ? 'لا توجد مهام بانتظارك.' : 'لا توجد مهام أو اعتمادات بانتظاره.',
  requests: props.self ? 'لا توجد طلبات مفتوحة لك.' : 'لا توجد طلبات مفتوحة له.',
}));
const STATUS: Record<string, [string, string]> = { good: ['على المسار', 'wl-good'], warn: ['يحتاج متابعة', 'wl-warn'], bad: ['متأخر', 'wl-bad'] };
const current = computed(() => data.value?.[tab.value]);
</script>

<template>
  <div class="wl" :class="{ compact }">
    <div v-if="error" class="alert alert-error">{{ error }}</div>
    <div v-else-if="!data" class="wl-loading">جارٍ التحميل…</div>
    <template v-else>
      <div class="wl-tabs" role="tablist">
        <button v-for="t in TABS" :key="t.key" type="button" role="tab" :aria-selected="tab === t.key" :class="['wl-tab', { on: tab === t.key }]" @click="tab = t.key">
          <span aria-hidden="true">{{ t.icon }}</span> {{ t.label }} <b>{{ data[t.key].total }}</b>
        </button>
      </div>
      <p v-if="!current!.groups.length" class="wl-empty">{{ EMPTY[tab] }}</p>
      <section v-for="g in current!.groups" :key="g.module" class="wl-group" :style="{ '--c': g.color }">
        <h3><span class="dot" />{{ g.name }} <small>{{ g.count }}</small></h3>
        <p v-if="g.hidden" class="wl-hidden">{{ g.count }} عنصر في هذا النظام. لا تظهر تفاصيلها لأنك لا تملك صلاحية عرضها.</p>
        <template v-for="it in g.items" :key="it.id">
          <component :is="it.link ? 'RouterLink' : 'div'" :to="it.link || undefined" class="wl-item" @click="it.link && emit('navigate')">
            <span class="tx">
              <b><span v-if="it.code" class="wl-code">{{ it.code }}</span> {{ it.title }}</b>
              <small v-if="tab === 'kpis'">
                {{ it.group }}{{ it.target ? ` · المستهدف ${it.target}` : '' }}{{ it.actual ? ` · الفعلي ${it.actual}` : '' }}
              </small>
              <small v-else-if="it.subtitle || it.group">{{ [it.group, it.subtitle].filter(Boolean).join(' · ') }}</small>
            </span>
            <span class="tags">
              <span v-if="tab === 'kpis' && it.status && STATUS[it.status]" :class="['wl-pill', STATUS[it.status][1]]">{{ STATUS[it.status][0] }}</span>
              <span v-else-if="tab === 'kpis'" class="wl-pill">{{ it.statusLabel ?? 'بلا قراءة' }}</span>
              <span v-if="tab === 'requests'" :class="['wl-pill', it.returned ? 'wl-warn' : '']">{{ it.status }}</span>
              <span v-if="it.urgent" class="wl-pill wl-bad">عاجل</span>
              <span v-if="it.confidential" class="wl-pill">🔒 سري</span>
            </span>
          </component>
        </template>
        <p v-if="!g.hidden && g.hiddenCount" class="wl-more">ويوجد {{ g.hiddenCount }} عنصر آخر لا تظهر تفاصيله لأنك لا تملك صلاحية عرضه.</p>
        <p v-else-if="!g.hidden && g.hiddenCount === undefined && g.count > g.items.length" class="wl-more">ويوجد {{ g.count - g.items.length }} عنصر آخر.</p>
      </section>
    </template>
  </div>
</template>

<style scoped>
.wl-loading, .wl-empty { color: var(--muted); padding: 14px 4px; }
.wl-tabs { display: flex; gap: 6px; flex-wrap: wrap; margin-bottom: 12px; }
.wl-tab { display: inline-flex; align-items: center; gap: 6px; padding: 7px 12px; border-radius: 999px; border: 1px solid var(--border); background: var(--surface); color: var(--text); cursor: pointer; font: inherit; font-size: .9rem; }
.wl-tab b { min-width: 22px; padding: 0 6px; border-radius: 999px; background: var(--surface-2); font-size: .8rem; text-align: center; }
.wl-tab.on { border-color: var(--primary); background: color-mix(in srgb, var(--primary) 10%, var(--surface)); color: var(--primary); }
.wl-tab.on b { background: var(--primary); color: #fff; }
.wl-group { margin-bottom: 12px; }
.wl-group h3 { display: flex; align-items: center; gap: 8px; font-size: .95rem; margin: 0 0 6px; }
.wl-group h3 small { color: var(--muted); font-weight: 400; }
.wl-group .dot { width: 10px; height: 10px; border-radius: 50%; background: var(--c); }
.wl-item { display: flex; align-items: center; gap: 10px; justify-content: space-between; padding: 9px 12px; margin-bottom: 5px; border-radius: 10px; border: 1px solid var(--border); border-inline-start: 3px solid var(--c); background: var(--surface-2); color: var(--text); }
a.wl-item:hover { border-color: var(--c); }
.wl-item .tx { display: flex; flex-direction: column; min-width: 0; }
.wl-item .tx small { color: var(--muted); font-size: .8rem; }
.wl-item .tags { display: flex; gap: 4px; flex-shrink: 0; flex-wrap: wrap; justify-content: flex-end; }
.wl-code { font-family: monospace; font-size: .8rem; color: var(--muted); }
.wl-pill { display: inline-block; padding: 1px 9px; border-radius: 999px; font-size: .76rem; background: var(--surface); border: 1px solid var(--border); white-space: nowrap; }
.wl-good { background: #dcfce7; color: #166534; border-color: transparent; }
.wl-warn { background: #fef3c7; color: #92400e; border-color: transparent; }
.wl-bad { background: #fee2e2; color: #991b1b; border-color: transparent; }
.wl-hidden, .wl-more { color: var(--muted); font-size: .85rem; margin: 2px 0 6px; }
.compact .wl-item { padding: 7px 10px; }
@media (max-width: 600px) { .wl-item { flex-direction: column; align-items: flex-start; } .wl-item .tags { justify-content: flex-start; } }
</style>
