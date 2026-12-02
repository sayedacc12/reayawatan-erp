export interface RoleRef { id: string; name: string }
export interface UserRow {
  id: string;
  fullName: string;
  email: string;
  isActive: boolean;
  isSuperadmin: boolean;
  lastLoginAt: string | null;
  roles: RoleRef[];
  /** طريقة التحقق بخطوتين إن فعّله المستخدم */
  twoFactor?: 'totp' | 'sms' | null;
  /** مُلزَم بالتحقق بخطوتين (بإعداد الجمعية أو بعينه) */
  twoFactorRequired?: boolean;
}
export interface RoleRow {
  id: string;
  name: string;
  description: string | null;
  permissions: string[];
  userCount: number;
}
export interface ModuleInfo {
  code: string;
  name: string;
  description?: string;
  permissions: { code: string; name: string }[];
  /** للوحدات اللي ليها شاشة إعدادات: صلاحياتها بتتدار من جوه الوحدة */
  settingsPath?: string | null;
}
