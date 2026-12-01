<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { api } from '../../../api';
import ModulePermissionsPane from '../../../components/ModulePermissionsPane.vue';
import AssetSettingsPane from '../components/AssetSettingsPane.vue';
import { useToast } from '../../../stores/toast';
import SearchSelect from '../../../shared/SearchSelect.vue';
import { docTypes, dt, loadDocTypes, useAccounts, type DocType } from '../lib';
import '../../../shared/module.css';
import '../acc.css';
import StarterSettings from '../../../components/StarterSettings.vue';

interface Category { id: string; name: string; behavior: 'customer' | 'supplier' | 'other'; behaviorLabel: string; partners: number }
interface Settings { analyticLevels: number; warehouseTypes: string[]; paymentCompletion: boolean; chartInstalledAt: string | null; closingAccount: { id: string; code: string; name: string } | null; categories: Category[] }
interface ChartInfo { name: string; accounts: number; postingAccounts: number; levels: number; installedAt: string | null; canInstall: boolean; existingAccounts: number }
interface Stage { id?: string | null; name: string; instructions: string | null; roleId: string | null; pending?: number }

const toast = useToast();
type Tab = 'general' | 'chart' | 'receipt' | 'payment' | 'doctypes' | 'categories' | 'assets' | 'permissions';
const tabs: { key: Tab; label: string }[] = [
  { key: 'general', label: 'عام' }, { key: 'chart', label: 'دليل الشركات الجاهز' }, { key: 'receipt', label: 'مراحل اعتماد القبض' }, { key: 'payment', label: 'مراحل اعتماد الصرف' }, { key: 'doctypes', label: 'أنواع السندات' },
  { key: 'categories', label: 'تصنيفات العملاء والموردين' }, { key: 'assets', label: 'الأصول الثابتة' }, { key: 'permissions', label: 'الصلاحيات' },
];
const tab = ref<Tab>('general');
const s = ref<Settings | null>(null);
const chart = ref<ChartInfo | null>(null);
const roles = ref<{ id: string; name: string }[]>([]);
const stages = ref<Record<'receipt' | 'payment', Stage[]>>({ receipt: [], payment: [] });
const { load: loadAccounts, subOptions } = useAccounts();
const busy = ref(false);
const levels = ref(3);
const closingId = ref<string | null>(null);

async function load() {
  const [st, ch, r, sr, sp] = await Promise.all([
    api<Settings>('/accounting/settings'), api<ChartInfo>('/accounting/chart'),
    api<{ roles: { id: string; name: string }[] }>('/roles/module/accounting').catch(() => ({ roles: [] })),
    api<Stage[]>('/accounting/voucher-stages/receipt'), api<Stage[]>('/accounting/voucher-stages/payment'),
  ]);
  s.value = st; chart.value = ch; roles.value = r.roles; stages.value = { receipt: sr, payment: sp };
  levels.value = st.analyticLevels; closingId.value = st.closingAccount?.id ?? null;
}
onMounted(() => { load(); loadAccounts().catch(() => {}); });

async function patch(json: object, msg = 'تم حفظ الإعدادات') {
  busy.value = true;
  try {
    s.value = await api<Settings>('/accounting/settings', { method: 'PATCH', json });
    toast.success(msg);
  } catch (e) {
    toast.error((e as Error).message);
  } finally {
    busy.value = false;
  }
}

// ---------------- تنصيب الدليل ----------------
const confirmOpen = ref(false);
const typed = ref('');
const installed = ref<{ installed: number; postingAccounts: number } | null>(null);
async function install() {
  busy.value = true;
  try {
    installed.value = await api('/accounting/chart/install', { method: 'POST' });
    confirmOpen.value = false;
    toast.success('تم تنصيب دليل الشركات');
    await load();
    await loadAccounts();
  } catch (e) {
    toast.error((e as Error).message);
  } finally {
    busy.value = false;
  }
}

// ---------------- مراحل الاعتماد ----------------
async function saveStages(kind: 'receipt' | 'payment') {
  busy.value = true;
  try {
    stages.value[kind] = await api<Stage[]>(`/accounting/voucher-stages/${kind}`, {
      method: 'PUT', json: { stages: stages.value[kind].map((x) => ({ id: x.id || null, name: x.name, instructions: x.instructions || null, roleId: x.roleId || null })) },
    });
    toast.success('تم حفظ مراحل الاعتماد');
  } catch (e) {
    toast.error((e as Error).message);
  } finally {
    busy.value = false;
  }
}
function move(list: Stage[], i: number, d: number) {
  const [x] = list.splice(i, 1);
  list.splice(i + d, 0, x);
}

// ---------------- أنواع السندات الخاصة بالشركة ----------------
loadDocTypes(true);
const newType = ref({ name: '', description: '' });
const editing = ref<{ id: string; name: string; description: string } | null>(null);
async function typeCall(path: string, method: string, json?: object, msg?: string) {
  busy.value = true;
  try {
    await api(path, { method, json });
    await loadDocTypes(true);
    if (msg) toast.success(msg);
    return true;
  } catch (e) {
    toast.error((e as Error).message);
    return false;
  } finally {
    busy.value = false;
  }
}
async function addType() {
  if (await typeCall('/accounting/document-types', 'POST', { name: newType.value.name, description: newType.value.description || null }, `أُضيف «${newType.value.name}» تحت العمليات`)) newType.value = { name: '', description: '' };
}
async function saveType() {
  const e = editing.value!;
  if (await typeCall(`/accounting/document-types/${e.id}`, 'PATCH', { name: e.name, description: e.description || null }, 'تم الحفظ')) editing.value = null;
}
const toggleType = (d: DocType) => typeCall(`/accounting/document-types/${d.id}`, 'PATCH', { name: d.name, description: d.description, isActive: !d.isActive }, d.isActive ? 'أُوقف النوع' : 'فُعّل النوع');
async function removeType(d: DocType) {
  if (!confirm(`حذف نوع السند «${d.name}»؟`)) return;
  await typeCall(`/accounting/document-types/${d.id}`, 'DELETE', undefined, 'حُذف النوع');
}

// ---------------- التصنيفات ----------------
const newCat = ref({ name: '', behavior: 'customer' as Category['behavior'] });
async function addCat() {
  try {
    await api('/accounting/categories', { method: 'POST', json: newCat.value });
    newCat.value = { name: '', behavior: 'customer' };
    await load();
  } catch (e) {
    toast.error((e as Error).message);
  }
}
async function removeCat(c: Category) {
  if (!confirm(`حذف التصنيف «${c.name}»؟`)) return;
  try {
    await api(`/accounting/categories/${c.id}`, { method: 'DELETE' });
    await load();
  } catch (e) {
    toast.error((e as Error).message);
  }
}
const kindStages = computed(() => (tab.value === 'receipt' || tab.value === 'payment' ? stages.value[tab.value] : []));
</script>

<template>
  <div>
    <section class="pm-hero ac-hero">
      <div>
        <p class="pm-kicker">النظام المالي</p>
        <h1>إعدادات النظام المالي</h1>
        <p class="pm-sub">دليل الحسابات، مستويات التحليلي، حساب إقفال النتائج، مراحل اعتماد السندات، التصنيفات، والصلاحيات.</p>
      </div>
    </section>
    <StarterSettings module="accounting" />
    <div class="pm-tabs">
      <button v-for="t in tabs" :key="t.key" :class="['pm-tab', { on: tab === t.key }]" @click="tab = t.key">{{ t.label }}</button>
    </div>

    <template v-if="s && chart">
      <section v-if="tab === 'general'" class="card pm-panel">
        <h2>إعدادات عامة</h2>
        <div class="field-row">
          <label class="field"><span>مستويات الحسابات التحليلية</span>
            <select v-model.number="levels" class="input"><option :value="2">مستويان (رئيسي ← فرعي)</option><option :value="3">ثلاثة مستويات</option></select>
          </label>
          <label class="field" style="grid-column: span 2"><span>حساب إقفال النتائج (من حسابات حقوق الملكية)</span>
            <SearchSelect v-model="closingId" :options="subOptions((a) => a.nature === 'net_assets')" :selected-label="s.closingAccount ? `${s.closingAccount.code} ${s.closingAccount.name}` : ''" placeholder="ابحث في حقوق الملكية" />
          </label>
        </div>
        <p class="pm-muted">عند فتح سنة جديدة لا تُرحَّل أرصدة الإيرادات والمصروفات، وتُقفل نتيجتها (الفائض أو العجز) في هذا الحساب.</p>
        <div class="modal-actions"><button class="btn btn-primary" :disabled="busy" @click="patch({ analyticLevels: levels, closingAccountId: closingId })">حفظ</button></div>
      </section>
      <section v-if="tab === 'general'" class="card pm-panel">
        <h2>مرحلة إتمام الصرف لسندات الصرف</h2>
        <label class="pc-toggle">
          <input type="checkbox" :checked="s.paymentCompletion" :disabled="busy"
            @change="patch({ paymentCompletion: ($event.target as HTMLInputElement).checked }, ($event.target as HTMLInputElement).checked ? 'فُعّلت مرحلة إتمام الصرف' : 'أُوقفت مرحلة إتمام الصرف')" />
          <b>تفعيل مرحلة «إتمام الصرف»</b>
        </label>
        <p class="pm-muted">عند التفعيل: سند الصرف المعتمد نهائيًا لا يتحول إلى قيد مرحّل إلا بعد إرفاق مستند يؤكد الصرف من البنك، وتظهر مهمة للمحاسب في جرس المهام.
          يُستثنى السند الآجل، والسند الذي حدد له المحاسب «لا يوجد مستند إتمام صرف». الإيقاف لا يمس السندات التي تنتظر الإتمام الآن.</p>
      </section>

      <section v-if="tab === 'chart'" class="card pm-panel chartbox">
        <div class="chart-hero">
          <div class="book">📘</div>
          <div>
            <h2 style="justify-content: flex-start">{{ chart.name }}</h2>
            <p class="pm-muted">{{ chart.accounts.toLocaleString('en') }} حسابًا، منها {{ chart.postingAccounts }} حسابًا فرعيًا للتسجيل في المستوى {{ chart.levels }}. تُنشأ معه مراكز التكلفة حسب أنشطة الشركة، ويُضبط حساب الإقفال على «الأرباح المبقاة».</p>
          </div>
        </div>
        <ul class="facts">
          <li>دليل مصمم لشركة خدمات استشارية وتدريبية: البنوك والعملاء والموردون وضريبة القيمة المضافة وإيرادات الخدمات وتكاليف المشاريع والمصاريف العمومية وحقوق الملكية، والحسابات الفرعية كلها في المستوى السادس.</li>
          <li>حسابات المصروفات الفرعية تتطلب حسابًا تحليليًا (مركز تكلفة) في كل قيد.</li>
          <li>التنصيب متاح في بداية الإعداد فقط والدليل فارغ، ويمكن بعده إضافة حسابات خاصة بالشركة.</li>
        </ul>
        <div v-if="chart.installedAt" class="alert alert-success">تم تنصيب دليل الشركات في {{ dt(chart.installedAt) }}.</div>
        <div v-else-if="!chart.canInstall" class="alert alert-error">بدأت الشركة دليلًا خاصًا ({{ chart.existingAccounts }} حساب يدويًا أو بالاستيراد)، فتوقف زر الدليل الجاهز حتى لا يختلط الدليلان.</div>
        <button v-else class="btn ac-glow big" :disabled="busy" @click="confirmOpen = true; typed = ''">تنصيب دليل الشركات الجاهز</button>
        <div v-if="installed" class="alert alert-success" style="margin-top: 10px">نُصّب {{ installed.installed }} حسابًا. <RouterLink to="/accounting/accounts" class="pm-link">افتح الدليل المحاسبي</RouterLink></div>
      </section>

      <section v-if="tab === 'receipt' || tab === 'payment'" class="card pm-panel">
        <h2>مراحل اعتماد {{ tab === 'receipt' ? 'سندات القبض' : 'سندات الصرف' }}</h2>
        <p class="pm-muted">يمر السند على المراحل بالترتيب، وفي كل مرحلة: موافقة أو رفض أو إرجاع للتعديل. الموافقة في آخر مرحلة تحوّل السند إلى قيد مرحّل. بدون مراحل يُعتمد السند مباشرة ممن لديه صلاحية اعتماد السندات.
          <template v-if="tab === 'payment'"> صاحب قرار المرحلة الأخيرة هو المعتمد النهائي، وهو وحده من يعيد سند الصرف للمسودة أو يلغيه.</template></p>
        <TransitionGroup name="list" tag="div">
          <div v-for="(x, i) in kindStages" :key="x.id ?? `n${i}`" class="stage">
            <span class="num">{{ i + 1 }}</span>
            <div class="grow">
              <div class="field-row">
                <input v-model="x.name" class="input" placeholder="اسم المرحلة (مثل: المراجع المالي)" />
                <select v-model="x.roleId" class="input"><option :value="null">أي مستخدم معه صلاحية اعتماد السندات</option><option v-for="r in roles" :key="r.id" :value="r.id">الدور: {{ r.name }}</option></select>
              </div>
              <input v-model="x.instructions" class="input" placeholder="تعليمات للمعتمد (اختياري)" style="margin-top: 6px" />
              <small v-if="x.pending" class="pm-muted">{{ x.pending }} سند ينتظر في هذه المرحلة</small>
            </div>
            <div class="ops">
              <button class="btn btn-sm" :disabled="i === 0" @click="move(kindStages, i, -1)">▲</button>
              <button class="btn btn-sm" :disabled="i === kindStages.length - 1" @click="move(kindStages, i, 1)">▼</button>
              <button class="btn btn-sm btn-danger" @click="kindStages.splice(i, 1)">✕</button>
            </div>
          </div>
        </TransitionGroup>
        <button class="btn btn-sm" @click="kindStages.push({ name: '', instructions: null, roleId: null })">+ إضافة مرحلة</button>
        <div class="modal-actions"><button class="btn btn-primary" :disabled="busy" @click="saveStages(tab as 'receipt' | 'payment')">حفظ المراحل</button></div>
      </section>

      <section v-if="tab === 'doctypes'" class="card pm-panel">
        <h2>أنواع السندات الخاصة بالشركة</h2>
        <p class="pm-muted">أضف أنواع سندات خاصة بشركتكم (مثل: سند عهدة، سند صرف عيني، إشعار مدين). يظهر كل نوع مفعّل تلقائيًا في القائمة الجانبية تحت «العمليات»،
          ويُسجَّل مثل قيد اليومية بتسلسل أرقام مستقل يبدأ من 1 كل سنة، ويدخل في الترحيل وإغلاق الفترات ومحضر جرد السندات. النوع المستخدم لا يُحذف بل يُوقف.</p>
        <table class="table">
          <thead><tr><th>النوع</th><th>الوصف</th><th>السندات</th><th>الحالة</th><th></th></tr></thead>
          <tbody>
            <tr v-for="d in docTypes" :key="d.id">
              <template v-if="editing?.id === d.id">
                <td><input v-model="editing.name" class="input" /></td>
                <td><input v-model="editing.description" class="input" /></td>
                <td>{{ d.entries }}</td><td></td>
                <td class="acts"><button class="btn btn-sm btn-primary" :disabled="busy || editing.name.length < 3" @click="saveType">حفظ</button><button class="btn btn-sm" @click="editing = null">إلغاء</button></td>
              </template>
              <template v-else>
                <td><b>{{ d.name }}</b></td><td class="pm-muted">{{ d.description || '—' }}</td><td>{{ d.entries }}</td>
                <td><span class="pm-pill" :style="{ '--c': d.isActive ? '#10b981' : '#94a3b8' }">{{ d.isActive ? 'مفعّل' : 'موقوف' }}</span></td>
                <td class="acts">
                  <button class="btn btn-sm" @click="editing = { id: d.id, name: d.name, description: d.description ?? '' }">تعديل</button>
                  <button class="btn btn-sm" :disabled="busy" @click="toggleType(d)">{{ d.isActive ? 'إيقاف' : 'تفعيل' }}</button>
                  <button v-if="!d.entries" class="btn btn-sm btn-danger" :disabled="busy" @click="removeType(d)">حذف</button>
                </td>
              </template>
            </tr>
            <tr v-if="!docTypes.length"><td colspan="5" class="pm-empty">لا توجد أنواع سندات خاصة بعد. الأنواع الأساسية (قيد يومية، قبض، صرف، تسوية، افتتاحي) موجودة دائمًا.</td></tr>
          </tbody>
        </table>
        <div class="ac-toolbar" style="margin-top: 10px">
          <input v-model="newType.name" class="input grow" placeholder="اسم نوع السند (مثل: سند عهدة)" />
          <input v-model="newType.description" class="input grow" placeholder="وصف مختصر (اختياري)" />
          <button class="btn btn-primary" :disabled="busy || newType.name.trim().length < 3" @click="addType">إضافة</button>
        </div>
      </section>

      <section v-if="tab === 'categories'" class="card pm-panel">
        <h2>تصنيفات العملاء والموردين</h2>
        <table class="table">
          <thead><tr><th>التصنيف</th><th>السلوك</th><th>عدد الشركاء</th><th></th></tr></thead>
          <tbody>
            <tr v-for="c in s.categories" :key="c.id"><td>{{ c.name }}</td><td>{{ c.behaviorLabel }}</td><td>{{ c.partners }}</td><td><button v-if="!c.partners" class="btn btn-sm btn-danger" @click="removeCat(c)">حذف</button></td></tr>
          </tbody>
        </table>
        <div class="ac-toolbar" style="margin-top: 10px">
          <input v-model="newCat.name" class="input grow" placeholder="اسم التصنيف (مثل: متبرعون عينيون)" />
          <select v-model="newCat.behavior" class="input"><option value="customer">عملاء (حساب مدينين وحد ائتماني)</option><option value="supplier">موردون (حساب دائنين)</option><option value="other">تصنيف آخر</option></select>
          <button class="btn btn-primary" :disabled="!newCat.name" @click="addCat">إضافة</button>
        </div>
      </section>

      <AssetSettingsPane v-if="tab === 'assets'" />
      <ModulePermissionsPane v-if="tab === 'permissions'" module="accounting" />
    </template>

    <div v-if="confirmOpen" class="modal-backdrop" @click.self="confirmOpen = false">
      <div class="card modal">
        <h2>تأكيد تنصيب دليل الشركات</h2>
        <p>سيُضاف إلى الدليل المحاسبي <b>{{ chart?.accounts.toLocaleString('en') }}</b> حسابًا من «{{ chart?.name }}»، ومراكز التكلفة الخمسة حسب أنشطة الشركة. لا يمكن تنصيبه مرة أخرى بعد ذلك.</p>
        <label class="field"><span>للتأكيد اكتب: تنصيب</span><input v-model="typed" class="input" /></label>
        <div class="modal-actions">
          <button class="btn btn-primary" :disabled="busy || typed.trim() !== 'تنصيب'" @click="install">{{ busy ? 'جارٍ التنصيب...' : 'نعم، نصّب الدليل' }}</button>
          <button class="btn" @click="confirmOpen = false">إلغاء</button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.chartbox { position: relative; overflow: hidden; }
.chart-hero { display: flex; gap: 18px; align-items: center; margin-bottom: 10px; }
.book { font-size: 3rem; width: 86px; height: 86px; flex: 0 0 86px; display: grid; place-items: center; border-radius: 24px; background: linear-gradient(135deg, #e0f2fe, #ccfbf1); animation: ac-float 4s ease-in-out infinite; box-shadow: 0 10px 30px rgba(14,165,233,.25); }
.facts { margin: 0 0 16px; padding-inline-start: 20px; color: var(--muted); line-height: 1.9; }
.big { padding: 12px 26px; font-size: 1.05rem; }
.stage { display: flex; gap: 12px; align-items: flex-start; border: 1px solid var(--border); border-radius: 14px; padding: 12px; margin-bottom: 10px; background: var(--surface); }
.stage .num { width: 32px; height: 32px; flex: 0 0 32px; border-radius: 50%; display: grid; place-items: center; font-weight: 800; color: #fff; background: var(--grad); box-shadow: 0 0 12px rgba(20,184,166,.4); }
.stage .grow { flex: 1; }
.stage .ops { display: flex; gap: 4px; }
.list-move, .list-enter-active, .list-leave-active { transition: all .3s var(--ease); }
.list-enter-from, .list-leave-to { opacity: 0; transform: translateX(-20px); }
.acts { display: flex; gap: 6px; justify-content: flex-end; }
.pc-toggle { display: flex; align-items: center; gap: 8px; cursor: pointer; margin-bottom: 6px; }
</style>
