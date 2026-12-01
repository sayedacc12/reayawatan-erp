<script setup lang="ts">
/* eslint-disable @typescript-eslint/no-explicit-any */
import { computed, onMounted, ref } from 'vue';
import { api } from '../../../api';
import ModulePermissionsPane from '../../../components/ModulePermissionsPane.vue';
import StarterSettings from '../../../components/StarterSettings.vue';
import { useToast } from '../../../stores/toast';
import { addressPayload, billingLookups, emptyAddress, fmtDateTime } from '../lib';
import '../../../shared/module.css';
import '../../procurement/procurement.css';
import '../billing.css';

const toast = useToast();
const lk = ref<any>(null);
const tab = ref<'general' | 'accounts' | 'collections' | 'permissions'>('general');
const busy = ref(false);
const f = ref<any>(null);
function fill(l: any) {
  const s = l.settings;
  f.value = {
    mode: s.mode === 'integrated' ? 'registered' : s.mode, sellerName: s.sellerName ?? '', sellerNameEn: s.sellerNameEn ?? '', vatNumber: s.vatNumber ?? '', idType: s.idType ?? '', idNumber: s.idNumber ?? '',
    address: { ...emptyAddress(), ...(s.address ?? {}) }, vatRate: s.vatRate, receivablesAccountId: s.receivablesAccountId ?? '', vatOutputAccountId: s.vatOutputAccountId ?? '',
    revenueAccountId: s.revenueAccountId ?? '', customerCategoryId: s.customerCategoryId ?? '', analyticId: s.analyticId ?? '', paymentDays: s.paymentDays, terms: s.terms ?? '',
    separateIssuer: s.separateIssuer ?? true, paymentTerm: s.paymentTerm ?? 'net', badDebtAccountId: s.badDebtAccountId ?? '',
    vatEffectiveFrom: s.vatEffectiveFrom ?? '', paymentCashAccountId: s.paymentCashAccountId ?? '',
    reminders: { enabled: !!s.reminders?.enabled, beforeDays: s.reminders?.beforeDays ?? 3, afterDays: (s.reminders?.afterDays ?? [1, 7, 30]).join('، ') },
  };
}
onMounted(async () => {
  try {
    lk.value = await billingLookups(true);
    fill(lk.value);
  } catch (e) {
    toast.error((e as Error).message);
  }
});
const accounts = (nature: string) => (lk.value?.accounts ?? []).filter((a: any) => a.nature === nature);
const registered = computed(() => f.value?.mode === 'registered');
const banks = computed(() => (lk.value?.cashAccounts ?? []).filter((c: any) => c.kind === 'bank'));
const sellerIdTypes = computed(() => Object.fromEntries((lk.value?.sellerIdTypes ?? []).map((k: string) => [k, lk.value.idTypes[k]])));
async function save() {
  busy.value = true;
  try {
    const x = f.value;
    const r = await api<any>('/billing/settings', {
      method: 'PUT',
      json: {
        mode: x.mode, sellerName: x.sellerName || null, sellerNameEn: x.sellerNameEn || null, vatNumber: x.vatNumber || null, idType: x.idType || null, idNumber: x.idNumber || null,
        address: addressPayload(x.address), vatRate: Number(x.vatRate), receivablesAccountId: x.receivablesAccountId || null, vatOutputAccountId: x.vatOutputAccountId || null,
        revenueAccountId: x.revenueAccountId || null, customerCategoryId: x.customerCategoryId || null, analyticId: x.analyticId || null, paymentDays: Number(x.paymentDays), terms: x.terms || null,
        separateIssuer: !!x.separateIssuer, paymentTerm: x.paymentTerm, badDebtAccountId: x.badDebtAccountId || null,
        vatEffectiveFrom: x.vatEffectiveFrom || null, paymentCashAccountId: x.paymentCashAccountId || null,
        reminders: {
          enabled: !!x.reminders.enabled, beforeDays: Number(x.reminders.beforeDays) || 0,
          afterDays: [...new Set(String(x.reminders.afterDays).split(/[^\d]+/).filter(Boolean).map(Number))].sort((a, b) => a - b).slice(0, 6),
        },
      },
    });
    lk.value = r;
    fill(r);
    await billingLookups(true);
    toast.success('حُفظت إعدادات الفوترة');
  } catch (e) {
    toast.error((e as Error).message);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <div v-if="lk && f">
    <div class="page-head">
      <div>
        <h1>إعدادات الفوترة والمبيعات</h1>
        <p class="muted">النظام اختياري. اختر وضع الشركة الضريبي، وأكمل بياناتها كما في شهادة التسجيل، وحدد حسابات القيود في الدليل.</p>
      </div>
    </div>
    <StarterSettings module="billing" />
    <div :class="['pc-check-box', lk.readiness.ready ? 'ok' : 'bad']" style="margin-bottom: 12px">
      {{ lk.readiness.ready ? '✓ النظام جاهز لإصدار الفواتير' : `ينقص لإصدار الفواتير: ${lk.readiness.missing.join('، ')}` }}
    </div>
    <div v-if="lk.readiness.vat?.note" class="alert alert-info">{{ lk.readiness.vat.note }}.</div>
    <div v-if="lk.settings.mode === 'integrated'" class="alert alert-info">الشركة مربوطة مع منصة «فاتورة»، فتُعدّل بياناتها الضريبية من شاشة الربط.</div>
    <div class="pc-tabs">
      <button :class="{ on: tab === 'general' }" @click="tab = 'general'">الشركة والضريبة</button>
      <button :class="{ on: tab === 'accounts' }" @click="tab = 'accounts'">الربط المالي</button>
      <button :class="{ on: tab === 'collections' }" @click="tab = 'collections'">التحصيل والتذكير</button>
      <button :class="{ on: tab === 'permissions' }" @click="tab = 'permissions'">الصلاحيات</button>
      <RouterLink to="/billing/zatca" class="pc-tab-link">الربط مع «فاتورة»</RouterLink>
    </div>
    <form v-if="tab !== 'permissions'" class="card pm-panel" @submit.prevent="save">
      <template v-if="tab === 'general'">
        <p class="pc-sec">وضع الشركة</p>
        <div class="pc-check">
          <label v-for="(l, k) in lk.modes" :key="k" :class="['bl-mode', { on: f.mode === String(k), off: String(k) === 'integrated' }]">
            <input v-model="f.mode" type="radio" :value="String(k)" :disabled="String(k) === 'integrated'" /> <span>{{ l }}</span>
            <small v-if="String(k) === 'integrated'" class="pm-muted">يُفعّل من شاشة الربط مع «فاتورة» بعد الحصول على شهادة الإنتاج</small>
          </label>
        </div>
        <p class="pc-sec">بيانات الشركة في الفاتورة</p>
        <div class="pc-fields">
          <label class="field"><span>الاسم كما في السجل الضريبي</span><input v-model="f.sellerName" class="input" maxlength="250" /></label>
          <label class="field"><span>الاسم بالإنجليزية (اختياري)</span><input v-model="f.sellerNameEn" class="input" maxlength="250" dir="ltr" /></label>
          <label class="field"><span>الرقم الضريبي</span><input v-model="f.vatNumber" class="input" maxlength="20" dir="ltr" placeholder="3xxxxxxxxxxxxx3" :required="registered" /></label>
          <label class="field"><span>نسبة الضريبة الأساسية %</span><input v-model.number="f.vatRate" type="number" min="0" max="100" step="any" class="input" required /></label>
          <label class="field"><span>تاريخ نفاذ التسجيل في الضريبة</span><input v-model="f.vatEffectiveFrom" type="date" class="input" :required="registered" /><small class="pm-muted">كما في شهادة التسجيل. قبله تصدر فواتير عادية بلا ضريبة.</small></label>
          <label class="field"><span>المعرّف الآخر</span><select v-model="f.idType" class="input"><option value="">—</option><option v-for="(l, k) in sellerIdTypes" :key="k" :value="k">{{ l }}</option></select></label>
          <label class="field"><span>رقم المعرّف</span><input v-model="f.idNumber" class="input" maxlength="40" dir="ltr" /></label>
        </div>
        <p class="pc-sec">العنوان الوطني للشركة</p>
        <div class="pc-fields">
          <label class="field"><span>رقم المبنى</span><input v-model="f.address.buildingNo" class="input" maxlength="4" dir="ltr" /></label>
          <label class="field"><span>الشارع</span><input v-model="f.address.street" class="input" maxlength="200" /></label>
          <label class="field"><span>الحي</span><input v-model="f.address.district" class="input" maxlength="120" /></label>
          <label class="field"><span>المدينة</span><input v-model="f.address.city" class="input" maxlength="120" /></label>
          <label class="field"><span>الرمز البريدي</span><input v-model="f.address.postalCode" class="input" maxlength="5" dir="ltr" /></label>
          <label class="field"><span>الرقم الإضافي</span><input v-model="f.address.additionalNo" class="input" maxlength="4" dir="ltr" /></label>
        </div>
        <p class="pc-sec">الفوترة</p>
        <div class="pc-fields">
          <label class="field"><span>الحساب البنكي في الفاتورة للسداد</span><select v-model="f.paymentCashAccountId" class="input"><option value="">لا يظهر حساب بنكي</option><option v-for="c in banks" :key="c.id" :value="c.id">{{ c.name }}{{ c.iban ? ` · ${c.iban}` : '' }}</option></select><small class="pm-muted">اختر الحساب من «البنوك والصناديق» في النظام المالي. يظهر البنك واسم الحساب والآيبان في الفاتورة والإشعار المدين.</small></label>
          <label class="field"><span>شرط الدفع الافتراضي</span><select v-model="f.paymentTerm" class="input"><option v-for="(l, k) in lk.paymentTerms" :key="k" :value="k">{{ l }}</option></select></label>
          <label class="field"><span>مدة السداد الافتراضية (يوم)</span><input v-model.number="f.paymentDays" type="number" min="0" max="365" class="input" required /></label>
          <label class="field wide"><span>شروط تظهر أسفل الفاتورة</span><textarea v-model="f.terms" class="input" rows="2" maxlength="2000" /></label>
        </div>
        <p class="pc-sec">الرقابة الداخلية</p>
        <label class="bl-mode" :class="{ on: f.separateIssuer }"><input v-model="f.separateIssuer" type="checkbox" /> <span>يصدر الفاتورة موظف غير الذي أعدّها (فصل المهام)</span></label>
        <p class="pm-muted" style="font-size: .82rem; margin: 6px 0 0">يُحدد حسب نظام الرقابة الداخلية للشركة. عند إلغائه يستطيع من لديه صلاحية الإصدار أن يصدر ما أعدّه بنفسه، ويبقى ذلك مسجلًا في سجل المستند.</p>
      </template>
      <template v-else-if="tab === 'collections'">
        <p class="pc-sec">تذكير العملاء بالبريد</p>
        <label class="bl-mode" :class="{ on: f.reminders.enabled }"><input v-model="f.reminders.enabled" type="checkbox" /> <span>إرسال تذكير آلي للعملاء الذين لهم بريد في ملفاتهم</span></label>
        <div v-if="f.reminders.enabled" class="pc-fields" style="margin-top: 10px">
          <label class="field"><span>قبل الاستحقاق بـ (يوم)</span><input v-model.number="f.reminders.beforeDays" type="number" min="0" max="60" class="input" /><small class="pm-muted">0 بلا تذكير قبل الاستحقاق</small></label>
          <label class="field"><span>بعد الاستحقاق في الأيام</span><input v-model="f.reminders.afterDays" class="input" placeholder="1، 7، 30" /><small class="pm-muted">مثل: 1، 7، 30 (تذكير واحد لكل قسط في كل مرحلة)</small></label>
        </div>
        <p class="pm-muted" style="font-size: .82rem; margin: 6px 0 0">يُسجل كل تذكير في متابعات العميل. ويمكن التذكير يدويًا بالبريد أو بواتساب من الفاتورة أو من شاشة التحصيل.</p>
        <p class="pc-sec">إعدام الديون</p>
        <div class="pc-fields">
          <label class="field"><span>حساب مصروف الديون المعدومة</span><select v-model="f.badDebtAccountId" class="input"><option value="">اختر…</option><option v-for="a in accounts('expenses')" :key="a.id" :value="a.id">{{ a.code }} · {{ a.name }}</option></select></label>
        </div>
        <p class="pm-muted" style="font-size: .82rem; margin: 6px 0 0">قيد الإعدام عند اعتماده: مدين هذا الحساب، ودائن حساب العملاء. ويعتمد الطلب موظف غير الذي قدّمه.</p>
      </template>
      <template v-else>
        <p class="pm-muted" style="font-size: .86rem">قيد كل فاتورة صادرة: مدين حساب العملاء بالإجمالي، ودائن حساب الإيراد (أو حساب الصنف) وحساب ضريبة المخرجات. والإشعار الدائن عكسه. والتحصيل بسند قبض: مدين البنك أو الصندوق، ودائن حساب العملاء.</p>
        <div class="pc-fields">
          <label class="field"><span>حساب العملاء (الذمم المدينة)</span><select v-model="f.receivablesAccountId" class="input"><option value="">اختر…</option><option v-for="a in accounts('assets')" :key="a.id" :value="a.id">{{ a.code }} · {{ a.name }}</option></select></label>
          <label class="field"><span>حساب ضريبة القيمة المضافة (المخرجات)</span><select v-model="f.vatOutputAccountId" class="input"><option value="">اختر…</option><option v-for="a in accounts('liabilities')" :key="a.id" :value="a.id">{{ a.code }} · {{ a.name }}</option></select></label>
          <label class="field"><span>حساب الإيراد الافتراضي</span><select v-model="f.revenueAccountId" class="input"><option value="">اختر…</option><option v-for="a in accounts('revenue')" :key="a.id" :value="a.id">{{ a.code }} · {{ a.name }}</option></select></label>
          <label class="field"><span>تصنيف العملاء في الشركاء</span><select v-model="f.customerCategoryId" class="input"><option value="">بلا حساب شريك</option><option v-for="c in lk.partnerCategories" :key="c.id" :value="c.id">{{ c.name }}</option></select></label>
          <label v-if="lk.analytics.length" class="field"><span>مركز التكلفة الافتراضي للإيراد</span><select v-model="f.analyticId" class="input"><option value="">—</option><option v-for="a in lk.analytics" :key="a.id" :value="a.id">{{ a.code }} · {{ a.name }}</option></select></label>
        </div>
      </template>
      <div class="modal-actions" style="justify-content: flex-start"><button class="btn btn-primary" :disabled="busy || lk.settings.mode === 'integrated'">حفظ</button></div>
      <details v-if="lk.settings.log?.length" style="margin-top: 12px">
        <summary class="pm-muted">سجل التعديلات</summary>
        <ul class="pc-log" style="margin-top: 8px">
          <li v-for="(x, i) in [...lk.settings.log].reverse().slice(0, 30)" :key="i"><span><b>{{ x.action }}</b> · {{ x.byName }} <small class="pm-muted">{{ fmtDateTime(x.at) }}</small><div v-if="x.note" class="pm-muted" style="font-size: .78rem">{{ x.note }}</div></span></li>
        </ul>
      </details>
    </form>
    <ModulePermissionsPane v-else module="billing" />
  </div>
</template>

<style scoped>
.pc-tab-link { align-self: center; padding: 6px 12px; font-size: .9rem; color: var(--primary); }
.bl-mode { display: flex; gap: 8px; align-items: center; padding: 9px 12px; border: 1px solid var(--border); border-radius: 12px; cursor: pointer; }
.bl-mode.on { border-color: var(--primary); background: var(--surface-2); }
.bl-mode.off { opacity: .6; cursor: not-allowed; }
.bl-mode small { margin-inline-start: auto; }
</style>
