import { defineStore } from 'pinia';
import { api, token } from '../api';
import { resetPhotos } from '../modules/hr/photos';

const ORG_KEY = 'erp.org';
/** رموز الأجهزة الموثوقة في هذا المتصفح (حتى 5 حسابات): لا يُطلب فيها رمز التحقق بخطوتين 30 يومًا */
const DEVICE_KEY = 'erp.trustedDevices';

function deviceTokens(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(DEVICE_KEY) ?? '[]');
    return Array.isArray(v) ? v.filter((x) => typeof x === 'string').slice(0, 5) : [];
  } catch {
    return [];
  }
}

function rememberDevice(t: string) {
  try {
    localStorage.setItem(DEVICE_KEY, JSON.stringify([t, ...deviceTokens().filter((x) => x !== t)].slice(0, 5)));
  } catch {
    /* المتصفح يمنع التخزين: يُطلب الرمز في كل دخول */
  }
}

/** الدخول بكلمة مرور صحيحة لحساب فعّل التحقق بخطوتين: يبقى الرمز */
export interface TwoFactorChallenge {
  token: string;
  method: 'totp' | 'sms';
  phoneHint: string | null;
  smsProblem: string | null;
}
/** نظام شركة واحدة: شاشة دخول واحدة لبوابة الموظفين */
export function loginPath() {
  return '/login';
}

export interface SessionUser {
  id: string;
  fullName: string;
  email: string;
  username: string | null;
  organizationId: string | null;
  organizationName: string | null;
  organizationSlug: string | null;
  isSuperadmin: boolean;
  isPlatformAdmin: boolean;
  permissions: string[];
  /** دخل بكلمة مرور مؤقتة: يغيّرها قبل استخدام النظام */
  mustChangePassword?: boolean;
  /** جمعيته ألزمته بالتحقق بخطوتين ولم يفعّله بعد */
  mustSetupTwoFactor?: boolean;
}
export interface AppEntry {
  code: string;
  name: string;
  description?: string;
  icon?: string;
  menu: { label: string; path: string; group?: string }[];
}
/** الشاشات المسموحة والمحجوبة عن الشركة (فارغة = كل الشاشات مسموحة) */
interface ScreenAccess { allowed: string[]; hidden: string[] }
interface SessionPayload {
  user: SessionUser;
  apps: AppEntry[];
  screens?: ScreenAccess;
}

export const useSession = defineStore('session', {
  state: () => ({ user: null as SessionUser | null, apps: [] as AppEntry[], screens: { allowed: [], hidden: [] } as ScreenAccess, loaded: false }),
  getters: {
    isLoggedIn: (s) => !!s.user,
  },
  actions: {
    can(permission?: string) {
      if (!permission) return true;
      return !!this.user && this.user.permissions.includes(permission);
    },
    /** هل المسار تابع لشاشة محجوبة؟ (أطول مسار شاشة يطابق بداية المسار هو المرجع) */
    screenHidden(path: string) {
      const { allowed, hidden } = this.screens;
      if (!hidden.length) return false;
      const match = (p: string) => path === p || path.startsWith(`${p}/`);
      const best = [...allowed, ...hidden].filter(match).sort((a, b) => b.length - a.length)[0];
      return !!best && hidden.includes(best);
    },
    /**
     * login: البريد الإلكتروني أو اسم المستخدم. organization: slug صفحة دخول الشركة.
     * يعيد null عند اكتمال الدخول، أو تحدّي التحقق بخطوتين إن كان الحساب يطلب رمزًا.
     */
    async login(login: string, password: string, organization?: string): Promise<TwoFactorChallenge | null> {
      const tokens = deviceTokens();
      const res = await api<(SessionPayload & { accessToken: string }) | { twoFactor: TwoFactorChallenge }>('/auth/login', {
        method: 'POST',
        json: { login, password, organization, ...(tokens.length ? { deviceTokens: tokens } : {}) },
      });
      if ('twoFactor' in res) return res.twoFactor;
      this.start(res);
      return null;
    },
    /** الخطوة الثانية: الرمز، ومع «تذكّر هذا الجهاز» يُحفظ رمز الجهاز. يعيد true إن استُعمل رمز استعادة */
    async loginTwoFactor(challenge: string, code: string, remember: boolean) {
      const res = await api<SessionPayload & { accessToken: string; deviceToken: string | null; usedRecovery: boolean }>('/auth/login/two-factor', {
        method: 'POST',
        json: { token: challenge, code, remember },
      });
      if (res.deviceToken) rememberDevice(res.deviceToken);
      this.start(res);
      return res.usedRecovery;
    },
    start(res: SessionPayload & { accessToken: string }) {
      token.set(res.accessToken);
      if (res.user.organizationSlug) localStorage.setItem(ORG_KEY, res.user.organizationSlug);
      else localStorage.removeItem(ORG_KEY);
      this.apply(res);
    },
    async restore() {
      if (this.loaded) return;
      this.loaded = true;
      if (!token.get()) return;
      try {
        this.apply(await api<SessionPayload>('/auth/me'));
      } catch {
        token.clear();
      }
    },
    async refresh() {
      this.apply(await api<SessionPayload>('/auth/me'));
    },
    apply(p: SessionPayload) {
      this.user = p.user;
      this.apps = p.apps;
      this.screens = p.screens ?? { allowed: [], hidden: [] };
    },
    logout() {
      token.clear();
      resetPhotos();
      this.user = null;
      this.apps = [];
      this.screens = { allowed: [], hidden: [] };
    },
  },
});
