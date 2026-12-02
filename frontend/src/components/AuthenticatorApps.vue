<script setup lang="ts">
/** روابط ورموز QR لتنزيل تطبيق الرموز (Google Authenticator) على الجوال */
defineProps<{ dark?: boolean }>();
const APPS = [
  { key: 'android', label: 'أندرويد (Google Play)', url: 'https://play.google.com/store/apps/details?id=com.google.android.apps.authenticator2' },
  { key: 'iphone', label: 'آيفون (App Store)', url: 'https://apps.apple.com/app/google-authenticator/id388497605' },
];
</script>

<template>
  <div :class="['apps', { dark }]">
    <p class="apps-title">نزّل تطبيق Google Authenticator: امسح الرمز بكاميرا جوالك، أو افتح الرابط من الجوال.</p>
    <div class="apps-grid">
      <a v-for="a in APPS" :key="a.key" :href="a.url" target="_blank" rel="noopener noreferrer" class="app">
        <img :src="`/authenticator/${a.key}.svg`" :alt="`رمز QR لتنزيل التطبيق على ${a.label}`" width="112" height="112" />
        <span>{{ a.label }}</span>
      </a>
    </div>
    <p class="apps-note">يصلح أيضًا Microsoft Authenticator أو أي تطبيق رموز آخر.</p>
  </div>
</template>

<style scoped>
.apps { margin: 8px 0 14px; padding: 12px; border: 1px solid var(--border); border-radius: 12px; background: var(--surface-2); }
.apps.dark { background: rgba(255, 255, 255, .06); border-color: rgba(255, 255, 255, .15); }
.apps-title { margin: 0 0 10px; font-size: .9rem; line-height: 1.7; }
.apps-grid { display: flex; flex-wrap: wrap; gap: 14px; justify-content: center; }
.app { display: grid; justify-items: center; gap: 6px; text-decoration: none; color: inherit; font-size: .86rem; font-weight: 600; }
.app img { background: #fff; padding: 4px; border-radius: 8px; }
.app:hover span { text-decoration: underline; }
.apps-note { margin: 10px 0 0; font-size: .8rem; opacity: .8; text-align: center; }
</style>
