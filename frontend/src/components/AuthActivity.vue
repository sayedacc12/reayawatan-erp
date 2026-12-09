<script setup lang="ts">
/** الأجهزة الموثوقة وسجل الدخول لحساب واحد (في «حسابي» وفي شاشة المستخدمين لمدير الجمعية) */
export interface TrustedDevice { id: string; label: string; ip: string | null; createdAt: string; lastUsedAt: string | null; expiresAt: string }
export interface AuthEvent { id: string; action: string; detail: string | null; device: string | null; ip: string | null; byName: string | null; createdAt: string }

defineProps<{ devices: TrustedDevice[]; events: AuthEvent[]; busyId?: string | null }>();
const emit = defineEmits<{ revoke: [id: string] }>();

const ACTIONS: Record<string, string> = {
  login: 'دخول',
  login_trusted_device: 'دخول من جهاز موثوق',
  two_factor_failed: 'رمز تحقق خاطئ',
  two_factor_locked: 'إيقاف مؤقت بعد محاولات خاطئة',
  recovery_used: 'دخول برمز استعادة',
  two_factor_enabled: 'تفعيل التحقق بخطوتين',
  two_factor_disabled: 'إلغاء التحقق بخطوتين',
  two_factor_reset: 'إلغاء التحقق بخطوتين من المسؤول',
  recovery_regenerated: 'رموز استعادة جديدة',
  device_trusted: 'توثيق جهاز',
  device_revoked: 'إلغاء جهاز موثوق',
};
const WARN = new Set(['two_factor_failed', 'two_factor_locked', 'two_factor_reset', 'recovery_used']);

const fmt = (d: string | null) =>
  d ? new Date(d).toLocaleString('ar-SA-u-ca-gregory-nu-latn', { dateStyle: 'medium', timeStyle: 'short' }) : '—';
</script>

<template>
  <div>
    <h3 class="sub">الأجهزة الموثوقة</h3>
    <p v-if="!devices.length" class="muted small">لا توجد أجهزة موثوقة. عند الدخول بالتحقق بخطوتين يمكن اختيار «تذكّر هذا الجهاز» فلا يُطلب الرمز فيه 30 يومًا.</p>
    <div v-else class="table-wrap">
      <table class="table">
        <thead><tr><th>الجهاز</th><th>آخر استخدام</th><th>العنوان</th><th>ينتهي</th><th /></tr></thead>
        <tbody>
          <tr v-for="d in devices" :key="d.id">
            <td>{{ d.label }}</td>
            <td>{{ fmt(d.lastUsedAt ?? d.createdAt) }}</td>
            <td dir="ltr">{{ d.ip ?? '—' }}</td>
            <td>{{ fmt(d.expiresAt) }}</td>
            <td><button type="button" class="btn btn-sm btn-danger" :disabled="busyId === d.id" @click="emit('revoke', d.id)">إلغاء</button></td>
          </tr>
        </tbody>
      </table>
    </div>

    <h3 class="sub">سجل الدخول</h3>
    <p v-if="!events.length" class="muted small">لا يوجد سجل بعد.</p>
    <div v-else class="table-wrap">
      <table class="table">
        <thead><tr><th>الوقت</th><th>الحدث</th><th>الجهاز</th><th>العنوان</th></tr></thead>
        <tbody>
          <tr v-for="e in events" :key="e.id">
            <td>{{ fmt(e.createdAt) }}</td>
            <td>
              <span :class="{ warn: WARN.has(e.action) }">{{ ACTIONS[e.action] ?? e.action }}</span>
              <small v-if="e.byName" class="muted"> · بواسطة {{ e.byName }}</small>
              <small v-if="e.detail" class="muted"> · {{ e.detail }}</small>
            </td>
            <td>{{ e.device ?? '—' }}</td>
            <td dir="ltr">{{ e.ip ?? '—' }}</td>
          </tr>
        </tbody>
      </table>
    </div>
  </div>
</template>

<style scoped>
.sub { font-size: 1rem; margin: 20px 0 8px; }
.small { font-size: .88rem; }
.warn { color: var(--danger); font-weight: 600; }
</style>
