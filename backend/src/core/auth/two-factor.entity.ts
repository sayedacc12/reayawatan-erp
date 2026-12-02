import { Column, CreateDateColumn, Entity, Index, PrimaryColumn, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';

export type TwoFactorMethod = 'totp' | 'sms';

/**
 * التحقق بخطوتين لمستخدم واحد. بلا enabled_at = بدأ التفعيل ولم يؤكده بعد (لا يؤثر على الدخول).
 * سر تطبيق الرموز مشفر، ورموز الاستعادة ورمز الرسالة النصية محفوظة hash فقط.
 */
@Entity('user_two_factor')
export class UserTwoFactor {
  @PrimaryColumn({ name: 'user_id', type: 'uuid' })
  userId!: string;

  @Column({ type: 'varchar', length: 8 })
  method!: TwoFactorMethod;

  @Column({ name: 'totp_secret', type: 'text', nullable: true, select: false })
  totpSecret!: string | null;

  /** جوال الرسائل النصية بالصيغة الدولية (966...) */
  @Column({ type: 'varchar', length: 20, nullable: true })
  phone!: string | null;

  @Column({ name: 'enabled_at', type: 'timestamptz', nullable: true })
  enabledAt!: Date | null;

  /** آخر خطوة زمنية قُبلت من تطبيق الرموز: يمنع استعمال الرمز نفسه مرتين */
  @Column({ name: 'last_totp_step', type: 'bigint', nullable: true })
  lastTotpStep!: string | null;

  @Column({ name: 'sms_code_hash', type: 'varchar', length: 64, nullable: true, select: false })
  smsCodeHash!: string | null;

  @Column({ name: 'sms_code_expires_at', type: 'timestamptz', nullable: true })
  smsCodeExpiresAt!: Date | null;

  @Column({ name: 'sms_sent_at', type: 'timestamptz', nullable: true })
  smsSentAt!: Date | null;

  @Column({ name: 'sms_window_start', type: 'timestamptz', nullable: true })
  smsWindowStart!: Date | null;

  @Column({ name: 'sms_window_count', type: 'int', default: 0 })
  smsWindowCount!: number;

  /** رمز البريد الذي يشترطه إكمال التفعيل (hash فقط) */
  @Column({ name: 'email_code_hash', type: 'varchar', length: 64, nullable: true, select: false })
  emailCodeHash!: string | null;

  @Column({ name: 'email_code_expires_at', type: 'timestamptz', nullable: true })
  emailCodeExpiresAt!: Date | null;

  @Column({ name: 'email_sent_at', type: 'timestamptz', nullable: true })
  emailSentAt!: Date | null;

  /** hash رموز الاستعادة غير المستعملة */
  @Column({ name: 'recovery_codes', type: 'jsonb', default: () => `'[]'`, select: false })
  recoveryCodes!: string[];

  @Column({ name: 'failed_attempts', type: 'int', default: 0 })
  failedAttempts!: number;

  @Column({ name: 'locked_until', type: 'timestamptz', nullable: true })
  lockedUntil!: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

/** جهاز وثّقه صاحبه بعد التحقق بخطوتين: لا يُطلب فيه الرمز حتى expires_at */
@Entity('user_trusted_devices')
export class UserTrustedDevice {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Index('IDX_user_trusted_devices_user')
  @Column({ name: 'user_id', type: 'uuid' })
  userId!: string;

  @Column({ name: 'token_hash', type: 'varchar', length: 64, select: false })
  tokenHash!: string;

  @Column({ type: 'varchar', length: 120 })
  label!: string;

  @Column({ type: 'varchar', length: 64, nullable: true })
  ip!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @Column({ name: 'last_used_at', type: 'timestamptz', nullable: true })
  lastUsedAt!: Date | null;

  @Column({ name: 'expires_at', type: 'timestamptz' })
  expiresAt!: Date;

  @Column({ name: 'revoked_at', type: 'timestamptz', nullable: true })
  revokedAt!: Date | null;

  @Column({ name: 'revoked_by_name', type: 'varchar', length: 200, nullable: true })
  revokedByName!: string | null;
}

export type AuthEventAction =
  | 'login' | 'login_trusted_device' | 'two_factor_failed' | 'two_factor_locked' | 'recovery_used'
  | 'two_factor_enabled' | 'two_factor_disabled' | 'two_factor_reset' | 'recovery_regenerated'
  | 'device_trusted' | 'device_revoked' | 'two_factor_required' | 'two_factor_not_required'
  | 'two_factor_policy_changed';

/** سجل الدخول وأحداث التحقق بخطوتين لكل مستخدم */
@Entity('user_auth_events')
@Index('IDX_user_auth_events_user_at', ['userId', 'createdAt'])
export class UserAuthEvent {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'user_id', type: 'uuid' })
  userId!: string;

  @Column({ type: 'varchar', length: 32 })
  action!: AuthEventAction;

  @Column({ type: 'varchar', length: 200, nullable: true })
  detail!: string | null;

  @Column({ type: 'varchar', length: 120, nullable: true })
  device!: string | null;

  @Column({ type: 'varchar', length: 64, nullable: true })
  ip!: string | null;

  @Column({ name: 'by_user_id', type: 'uuid', nullable: true })
  byUserId!: string | null;

  @Column({ name: 'by_name', type: 'varchar', length: 200, nullable: true })
  byName!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}


/** إلزام التحقق بخطوتين لكل مستخدمي الجمعية (غياب الصف = لا إلزام) */
@Entity('org_two_factor_policy')
export class OrgTwoFactorPolicy {
  @PrimaryColumn({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ name: 'require_all', default: false })
  requireAll!: boolean;

  @Column({ name: 'updated_by_name', type: 'varchar', length: 200, nullable: true })
  updatedByName!: string | null;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

/** مستخدم ألزمه مدير الجمعية بالتحقق بخطوتين */
@Entity('user_two_factor_required')
export class UserTwoFactorRequired {
  @PrimaryColumn({ name: 'user_id', type: 'uuid' })
  userId!: string;

  @Index('IDX_user_two_factor_required_org')
  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ name: 'required_by_user_id', type: 'uuid', nullable: true })
  requiredByUserId!: string | null;

  @Column({ name: 'required_by_name', type: 'varchar', length: 200, nullable: true })
  requiredByName!: string | null;

  /** ألزمه مدير النظام: لا يلغيه إلا مدير نظام */
  @Column({ name: 'required_by_superadmin', default: false })
  requiredBySuperadmin!: boolean;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}

export const TWO_FACTOR_ENTITIES = [UserTwoFactor, UserTrustedDevice, UserAuthEvent, OrgTwoFactorPolicy, UserTwoFactorRequired];
