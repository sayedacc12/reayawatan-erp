<script setup lang="ts">
import { useRouter } from 'vue-router';
import { appHome } from '../site/domain';
import BrandMark from '../components/BrandMark.vue';
import TwoFactorPanel from '../components/TwoFactorPanel.vue';
import { loginPath, useSession } from '../stores/session';

/** جمعيتك ألزمتك بالتحقق بخطوتين: يفعّله المستخدم قبل استخدام النظام */
const session = useSession();
const router = useRouter();

async function done() {
  await session.refresh();
  router.replace(appHome());
}

function logout() {
  const to = loginPath();
  session.logout();
  router.replace(to);
}
</script>

<template>
  <div class="tfs">
    <div class="tfs-box">
      <div class="tfs-head">
        <BrandMark :size="40" />
        <div>
          <h1>فعّل التحقق بخطوتين</h1>
          <p class="muted">
            {{ session.user?.organizationName ?? 'الشركة' }} تُلزم حسابك بالتحقق بخطوتين لحمايته. فعّله الآن مرة واحدة، ثم تابع عملك كالمعتاد.
          </p>
        </div>
      </div>
      <TwoFactorPanel forced @enabled="done" />
      <button type="button" class="btn logout" @click="logout">خروج</button>
    </div>
  </div>
</template>

<style scoped>
.tfs { min-height: 100vh; display: grid; place-items: center; padding: 24px 16px; background: radial-gradient(1000px 600px at 90% -10%, rgba(45,212,191,.16), transparent 60%), var(--bg); }
.tfs-box { width: 100%; max-width: 640px; }
.tfs-head { display: flex; gap: 12px; align-items: flex-start; }
.tfs-head h1 { margin: 0 0 4px; font-size: 1.3rem; }
.logout { margin-top: 12px; }
</style>
