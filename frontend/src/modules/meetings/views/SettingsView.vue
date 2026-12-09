<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue';
import { useRoute } from 'vue-router';
import { api } from '../../../api';
import { useToast } from '../../../stores/toast';
import ModulePermissionsPane from '../../../components/ModulePermissionsPane.vue';
import '../../../shared/module.css';
import '../../comms/comms.css';
import '../meetings.css';
import StarterSettings from '../../../components/StarterSettings.vue';

const route = useRoute();
const toast = useToast();
const tab = ref<'general' | 'permissions'>(route.query.tab === 'permissions' ? 'permissions' : 'general');
const f = reactive({ signDays: 5, taskDays: 30, defaultQuorum: 51, minutesFooter: '', notifyEnabled: true, remindDays: 1, signRemind: true, inviteLinkDays: 7 });
const busy = ref(false);
const error = ref('');
onMounted(async () => {
  try {
    const s = await api<typeof f & { minutesFooter: string | null }>('/meetings/settings');
    Object.assign(f, { ...s, minutesFooter: s.minutesFooter ?? '' });
  } catch (e) {
    error.value = (e as Error).message;
  }
});
async function save() {
  busy.value = true;
  try {
    await api('/meetings/settings', { method: 'PUT', json: { ...f, minutesFooter: f.minutesFooter || null } });
    toast.success('حُفظت الإعدادات');
  } catch (e) {
    toast.error((e as Error).message);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <div>
    <section class="pm-hero mt-hero">
      <p class="pm-kicker">الاجتماعات واللجان</p>
      <h1>الإعدادات</h1>
      <p class="pm-sub">مهلة توقيع المحاضر، والموعد الافتراضي لتنفيذ التوصيات، والنصاب الافتراضي، والدعوات والتذكيرات، وتذييل المحاضر، وصلاحيات النظام.</p>
    </section>
    <StarterSettings module="meetings" />
    <div class="pm-tabs">
      <button :class="['pm-tab', { on: tab === 'general' }]" @click="tab = 'general'">عام</button>
      <button :class="['pm-tab', { on: tab === 'permissions' }]" @click="tab = 'permissions'">الصلاحيات</button>
    </div>
    <div v-if="error" class="alert alert-error">{{ error }}</div>
    <form v-if="tab === 'general'" class="card pm-panel" style="max-width: 720px" @submit.prevent="save">
      <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(190px, 1fr)); gap: 0 12px">
        <label class="field"><span>مهلة توقيع المحضر (يوم)</span><input v-model.number="f.signDays" type="number" min="1" max="60" class="input" /></label>
        <label class="field"><span>موعد تنفيذ التوصية إن لم يُحدد (يوم)</span><input v-model.number="f.taskDays" type="number" min="1" max="365" class="input" /></label>
        <label class="field"><span>النصاب الافتراضي للجهات الجديدة (%)</span><input v-model.number="f.defaultQuorum" type="number" min="1" max="100" class="input" /></label>
      </div>
      <p class="cm-sec" style="margin-top: 6px">الإشعارات خارج النظام</p>
      <label class="field" style="flex-direction: row; align-items: center; gap: 8px"><input v-model="f.notifyEnabled" type="checkbox" /><span>إرسال الدعوات وتغيير الموعد والإلغاء وطلبات توقيع المحضر بالبريد</span></label>
      <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(190px, 1fr)); gap: 0 12px">
        <label class="field"><span>التذكير قبل الاجتماع (يوم، 0 = بلا تذكير)</span><input v-model.number="f.remindDays" type="number" min="0" max="7" class="input" :disabled="!f.notifyEnabled" /></label>
        <label class="field" style="flex-direction: row; align-items: center; gap: 8px; margin-top: 22px"><input v-model="f.signRemind" type="checkbox" :disabled="!f.notifyEnabled" /><span>التذكير قبل انتهاء مهلة التوقيع بيوم</span></label>
      </div>
      <p class="pm-muted" style="font-size: .8rem; margin: 0 0 10px">
        تصل الرسائل بالبريد لمن له بريد. ولإرسالها بالرسائل النصية أو الواتساب أيضًا، فعّل أحداث «دعوات الاجتماعات» و«التذكير بالاجتماع» و«رابط توقيع المحضر» من
        <RouterLink to="/settings/messaging">إعدادات الرسائل</RouterLink>.
        يُرسل لمن هو خارج النظام رابط التوقيع ورمز التحقق كلٌّ في رسالة منفصلة، ومن لا بريد له ولا جوال يصدر له أمين السر الرابط يدويًا كما هو الآن.
      </p>
      <p class="cm-sec" style="margin-top: 6px">صفحة الدعوة للمدعوين</p>
      <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(190px, 1fr)); gap: 0 12px">
        <label class="field"><span>صلاحية رابط الدعوة بعد تاريخ الاجتماع (يوم)</span><input v-model.number="f.inviteLinkDays" type="number" min="0" max="60" class="input" /></label>
      </div>
      <p class="pm-muted" style="font-size: .8rem; margin: 0 0 10px">
        يصل مع الدعوة رابط شخصي لكل مدعو ليس له حساب في النظام (الأعضاء والمدعوون من الخارج)، أما الموظفون فيفتحون الاجتماع من حساباتهم. يفتح الرابط صفحة فيها الموعد وجدول الأعمال والملفات التي اخترت إظهارها، ويؤكد منها المدعو حضوره.
        الاجتماع السري يطلب رمز تحقق يصل إلى بريد المدعو أو جواله. ويُسجل من فتح الصفحة ومن نزّل كل ملف.
      </p>
      <label class="field"><span>تذييل المحضر المطبوع</span><textarea v-model="f.minutesFooter" class="input" rows="3" placeholder="مثال: يُحفظ هذا المحضر لدى أمانة المجلس، ويمكن التحقق منه برمز التحقق" /></label>
      <div class="alert" style="background: #eef2ff; color: #3730a3">
        <b>كيف يُؤمَّن التوقيع الإلكتروني؟</b><br />
        يُجمَّد نص المحضر عند إصداره وتُحسب له بصمة SHA-256. مستخدمو النظام يوقّعون بإعادة إدخال كلمة المرور، ومن خارجه برابط شخصي ورمز من 6 أرقام يُحفظان مشفّرين.
        يُوقف التوقيع 15 دقيقة بعد 5 محاولات خاطئة، ويُسجَّل وقت كل توقيع وعنوانه، ويمكن لأي أحد التحقق من المحضر برمز التحقق المطبوع عليه.
      </div>
      <div class="modal-actions"><button class="btn btn-primary" :disabled="busy">حفظ</button></div>
    </form>
    <ModulePermissionsPane v-else module="meetings" />
  </div>
</template>
