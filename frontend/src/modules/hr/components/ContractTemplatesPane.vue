<script setup lang="ts">
import { nextTick, onMounted, reactive, ref } from 'vue';
import { api } from '../../../api';
import { useToast } from '../../../stores/toast';
import { fmtDate } from '../lib';

/**
 * نماذج العقود: نموذجان جاهزان (عقد العمل الموحد على هيكل منصة قوى، وعقد المتعاون)، وتستطيع الجمعية تعديل بنودهما
 * وإضافة بنود ونماذج جديدة. المتغيرات مثل {{اسم الموظف}} تُعبّأ من ملف الموظف عند طباعة العقد.
 */
interface Clause { id?: string; title: string; body: string }
interface Tpl {
  id: string; name: string; kind: 'staff' | 'contractor'; kindLabel: string; description: string | null; clauses: Clause[];
  signatoryName: string | null; signatoryTitle: string | null; city: string | null; officialKey: string | null;
  isDefault: boolean; isActive: boolean; version: number; updatedByName: string | null; updatedAt: string;
  history: { at: string; actorName: string; action: string; version: number }[];
}
interface ListRes { templates: Tpl[]; variables: { group: string; names: string[] }[]; kinds: Record<string, string> }

const ACTION: Record<string, string> = { create: 'إنشاء', update: 'تعديل', restore: 'استرجاع النص الجاهز', archive: 'إيقاف', activate: 'إعادة تفعيل' };
const toast = useToast();
const data = ref<ListRes | null>(null);
const busy = ref(false);

async function load() {
  try {
    data.value = await api<ListRes>('/hr/contract-templates');
  } catch (e) {
    toast.error((e as Error).message);
  }
}
onMounted(load);

const editing = ref<Tpl | null>(null);
const form = reactive({
  show: false, name: '', kind: 'staff' as 'staff' | 'contractor', description: '', signatoryName: '', signatoryTitle: '', city: '', isDefault: false,
  clauses: [] as Clause[],
});
const open = ref<number | null>(0);

function openNew() {
  editing.value = null;
  Object.assign(form, { show: true, name: '', kind: 'staff', description: '', signatoryName: '', signatoryTitle: '', city: '', isDefault: false, clauses: [{ title: 'البند الأول', body: '' }] });
  open.value = 0;
}
function openEdit(t: Tpl) {
  editing.value = t;
  Object.assign(form, {
    show: true, name: t.name, kind: t.kind, description: t.description ?? '', signatoryName: t.signatoryName ?? '', signatoryTitle: t.signatoryTitle ?? '',
    city: t.city ?? '', isDefault: t.isDefault, clauses: t.clauses.map((c) => ({ ...c })),
  });
  open.value = null;
}

function addClause() {
  form.clauses.push({ title: `البند ${form.clauses.length + 1}`, body: '' });
  open.value = form.clauses.length - 1;
}
function move(i: number, d: number) {
  const j = i + d;
  if (j < 0 || j >= form.clauses.length) return;
  [form.clauses[i], form.clauses[j]] = [form.clauses[j], form.clauses[i]];
  open.value = j;
}
function removeClause(i: number) {
  if (!confirm(`حذف «${form.clauses[i].title}»؟`)) return;
  form.clauses.splice(i, 1);
  open.value = null;
}

/** إدراج المتغير في موضع المؤشر داخل نص البند المفتوح */
const areas = ref<Record<number, HTMLTextAreaElement | null>>({});
function insertVar(name: string) {
  if (open.value === null) {
    toast.error('افتح البند الذي تريد إضافة المتغير إليه أولًا');
    return;
  }
  const i = open.value;
  const el = areas.value[i];
  const token = `{{${name}}}`;
  const c = form.clauses[i];
  const at = el ? el.selectionStart : c.body.length;
  const end = el ? el.selectionEnd : c.body.length;
  c.body = c.body.slice(0, at) + token + c.body.slice(end);
  nextTick(() => {
    if (!el) return;
    el.focus();
    el.selectionStart = el.selectionEnd = at + token.length;
  });
}

async function save() {
  busy.value = true;
  try {
    const body = {
      name: form.name.trim(), kind: form.kind, description: form.description.trim() || null, signatoryName: form.signatoryName.trim() || null,
      signatoryTitle: form.signatoryTitle.trim() || null, city: form.city.trim() || null, isDefault: form.isDefault,
      clauses: form.clauses.map((c) => ({ ...(c.id ? { id: c.id } : {}), title: c.title.trim(), body: c.body })),
    };
    if (editing.value) await api(`/hr/contract-templates/${editing.value.id}`, { method: 'PUT', json: body });
    else await api('/hr/contract-templates', { method: 'POST', json: body });
    form.show = false;
    toast.success('حُفظ نموذج العقد');
    await load();
  } catch (e) {
    toast.error((e as Error).message);
  } finally {
    busy.value = false;
  }
}

async function duplicate(t: Tpl) {
  try {
    const copy = await api<Tpl>(`/hr/contract-templates/${t.id}/duplicate`, { method: 'POST' });
    toast.success('أُضيفت نسخة جديدة، عدّلها كما تريد');
    await load();
    openEdit(copy);
  } catch (e) {
    toast.error((e as Error).message);
  }
}
async function toggle(t: Tpl) {
  if (t.isActive && !confirm(`إيقاف «${t.name}»؟ لن يظهر عند طباعة العقود، ويمكن إعادة تفعيله لاحقًا.`)) return;
  try {
    await api(`/hr/contract-templates/${t.id}/status`, { method: 'POST', json: { isActive: !t.isActive } });
    toast.success(t.isActive ? 'أُوقف النموذج' : 'فُعّل النموذج');
    await load();
  } catch (e) {
    toast.error((e as Error).message);
  }
}
async function restore() {
  const t = editing.value;
  if (!t?.officialKey || !confirm('استرجاع بنود النص الجاهز كما جاءت أول مرة؟ ستُستبدل البنود الحالية، وتبقى في سجل النموذج.')) return;
  try {
    const r = await api<Tpl>(`/hr/contract-templates/${t.id}/restore`, { method: 'POST' });
    toast.success('استُرجع النص الجاهز');
    await load();
    openEdit(r);
  } catch (e) {
    toast.error((e as Error).message);
  }
}
</script>

<template>
  <section class="card pm-panel">
    <div class="pm-row-head">
      <div>
        <h2>نماذج العقود</h2>
        <p class="pm-muted">
          نموذجان جاهزان: «عقد العمل الموحد» للموظف النظامي مبني على هيكل عقد منصة قوى وأحكام نظام العمل بعد تعديلاته النافذة في 19 فبراير 2025م،
          و«عقد التعاون» للمتعاون. عدّل البنود أو أضف بنودًا ونماذج جديدة. الكلمات بين القوسين مثل <b v-text="'{{اسم الموظف}}'" /> تُعبّأ تلقائيًا من ملف الموظف عند طباعة العقد،
          والأرقام مثل ساعات العمل ومدة الإشعار تُقرأ من <RouterLink to="/hr/policy" class="pm-link">لائحة الموارد البشرية</RouterLink>.
        </p>
      </div>
      <button class="btn hr-glow" @click="openNew">+ نموذج جديد</button>
    </div>
    <p class="hr-mini">العقد الموثّق في منصة قوى هو المرجع النظامي، وهذه نسخة الجمعية للتوقيع والحفظ في ملف الموظف. يُنصح بمراجعة أي بند تضيفه مع المستشار القانوني.</p>

    <div v-if="data" style="display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 380px), 1fr)); gap: 14px">
      <article v-for="t in data.templates" :key="t.id" class="card pm-panel" :style="{ margin: 0, minWidth: 0, opacity: t.isActive ? 1 : 0.6 }">
        <div class="pm-row-head">
          <div style="min-width: 0">
            <h3 style="margin: 0">{{ t.name }}</h3>
            <p style="margin: 6px 0 0; display: flex; gap: 6px; flex-wrap: wrap">
              <span class="pm-tag">{{ t.kindLabel }}</span>
              <span v-if="t.isDefault" class="pm-tag" style="background: #10b98122; color: #059669">الافتراضي</span>
              <span v-if="t.officialKey" class="pm-tag" style="background: #0ea5e922; color: #0369a1">نص جاهز</span>
              <span v-if="!t.isActive" class="pm-tag" style="background: #ef444422; color: #b91c1c">موقوف</span>
            </p>
          </div>
        </div>
        <p v-if="t.description" class="pm-muted" style="margin: 8px 0 0">{{ t.description }}</p>
        <p class="hr-mini">{{ t.clauses.length }} بندًا · الإصدار {{ t.version }}<template v-if="t.updatedByName"> · آخر تعديل: {{ t.updatedByName }} {{ fmtDate(t.updatedAt) }}</template></p>
        <div style="display: flex; gap: 6px; flex-wrap: wrap">
          <button class="btn btn-sm btn-primary" @click="openEdit(t)">تعديل البنود</button>
          <button class="btn btn-sm" @click="duplicate(t)">نسخة جديدة منه</button>
          <button class="btn btn-sm" @click="toggle(t)">{{ t.isActive ? 'إيقاف' : 'إعادة تفعيل' }}</button>
        </div>
      </article>
    </div>
    <p v-else class="pm-muted">جارٍ التحميل…</p>

    <div v-if="form.show" class="modal-backdrop" @click.self="form.show = false">
      <form class="card modal ct-modal" @submit.prevent="save">
        <h2>{{ editing ? editing.name : 'نموذج عقد جديد' }}</h2>
        <div class="pm-grid2">
          <label class="field"><span>اسم النموذج</span><input v-model="form.name" class="input" required maxlength="150" placeholder="مثل: عقد عمل بدوام جزئي" /></label>
          <label class="field"><span>لمن هذا العقد؟</span>
            <select v-model="form.kind" class="input"><option value="staff">موظف نظامي</option><option value="contractor">متعاون</option></select>
          </label>
        </div>
        <label class="field"><span>وصف مختصر</span><input v-model="form.description" class="input" maxlength="500" placeholder="متى يُستخدم هذا النموذج" /></label>
        <div class="pm-grid2">
          <label class="field"><span>يوقّع عن الجمعية</span><input v-model="form.signatoryName" class="input" maxlength="200" placeholder="الاسم" /></label>
          <label class="field"><span>صفته</span><input v-model="form.signatoryTitle" class="input" maxlength="200" placeholder="مثل: المدير التنفيذي" /></label>
        </div>
        <div class="pm-grid2">
          <label class="field"><span>مدينة العقد ومقر العمل</span><input v-model="form.city" class="input" maxlength="100" placeholder="مثل: الرياض" /></label>
          <label class="field" style="align-self: end"><span><input v-model="form.isDefault" type="checkbox" /> النموذج الافتراضي لهذا النوع عند الطباعة</span></label>
        </div>

        <div class="ct-layout">
          <div style="min-width: 0">
            <div class="hr-sec">البنود ({{ form.clauses.length }})</div>
            <div v-for="(c, i) in form.clauses" :key="i" class="ct-clause" :class="{ on: open === i }">
              <div class="ct-head">
                <button type="button" class="ct-title" @click="open = open === i ? null : i">{{ i + 1 }}. {{ c.title || 'بند بلا عنوان' }}</button>
                <button type="button" class="btn btn-sm" :disabled="i === 0" title="لأعلى" @click="move(i, -1)">▲</button>
                <button type="button" class="btn btn-sm" :disabled="i === form.clauses.length - 1" title="لأسفل" @click="move(i, 1)">▼</button>
                <button type="button" class="btn btn-sm" :disabled="form.clauses.length === 1" title="حذف" @click="removeClause(i)">✕</button>
              </div>
              <template v-if="open === i">
                <label class="field"><span>عنوان البند</span><input v-model="c.title" class="input" required maxlength="200" /></label>
                <label class="field"><span>نص البند (كل سطر فقرة)</span>
                  <textarea :ref="(el) => (areas[i] = el as HTMLTextAreaElement | null)" v-model="c.body" class="input" rows="7" required maxlength="6000" />
                </label>
              </template>
            </div>
            <button type="button" class="btn btn-sm" :disabled="form.clauses.length >= 60" @click="addClause">+ بند جديد</button>
          </div>
          <aside class="ct-vars">
            <div class="hr-sec">المتغيرات</div>
            <p class="hr-mini" style="margin-top: 0">افتح بندًا ثم اضغط المتغير ليُضاف في موضع المؤشر.</p>
            <div v-for="g in data?.variables ?? []" :key="g.group" style="margin-bottom: 10px">
              <b style="font-size: .85rem">{{ g.group }}</b>
              <div style="display: flex; flex-wrap: wrap; gap: 4px; margin-top: 4px">
                <button v-for="n in g.names" :key="n" type="button" class="ct-chip" @click="insertVar(n)">{{ n }}</button>
              </div>
            </div>
          </aside>
        </div>

        <details v-if="editing?.history.length" style="margin-top: 12px">
          <summary class="pm-muted" style="cursor: pointer">سجل التعديلات ({{ editing.history.length }})</summary>
          <table class="table" style="margin-top: 6px">
            <tbody>
              <tr v-for="(h, i) in editing.history" :key="i"><td>{{ ACTION[h.action] ?? h.action }}</td><td>الإصدار {{ h.version }}</td><td>{{ h.actorName }}</td><td>{{ fmtDate(h.at) }}</td></tr>
            </tbody>
          </table>
        </details>

        <div class="modal-actions">
          <button class="btn btn-primary" :disabled="busy">حفظ</button>
          <button v-if="editing?.officialKey" type="button" class="btn" @click="restore">استرجاع النص الجاهز</button>
          <button type="button" class="btn" @click="form.show = false">إلغاء</button>
        </div>
      </form>
    </div>
  </section>
</template>

<style scoped>
.ct-modal { max-width: 1040px; width: calc(100vw - 32px); max-height: calc(100vh - 40px); overflow: auto; }
.ct-layout { display: grid; grid-template-columns: minmax(0, 1fr) 260px; gap: 16px; margin-top: 8px; }
@media (max-width: 760px) { .ct-layout { grid-template-columns: 1fr; } }
.ct-clause { border: 1px solid var(--border, #e2e8f0); border-radius: 10px; padding: 8px 10px; margin-bottom: 8px; }
.ct-clause.on { border-color: #14b8a6; box-shadow: 0 0 0 3px #14b8a622; }
.ct-head { display: flex; gap: 4px; align-items: center; }
.ct-title { flex: 1; min-width: 0; text-align: start; background: none; border: 0; font: inherit; font-weight: 600; cursor: pointer; color: inherit; padding: 4px 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ct-clause textarea { font-family: inherit; line-height: 1.8; resize: vertical; }
.ct-vars { position: sticky; top: 0; align-self: start; }
.ct-chip { border: 1px solid #99f6e4; background: #f0fdfa; color: #0f766e; border-radius: 999px; padding: 2px 9px; font: inherit; font-size: .78rem; cursor: pointer; }
.ct-chip:hover { background: #ccfbf1; }
</style>
