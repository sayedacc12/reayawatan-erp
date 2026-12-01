import { Column, CreateDateColumn, Entity, Index, PrimaryColumn, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';

export const SMS_PROVIDERS = ['taqnyat', 'msegat', 'unifonic'] as const;
export type SmsProvider = (typeof SMS_PROVIDERS)[number];
export const SMS_PROVIDER_NAMES: Record<SmsProvider, string> = { taqnyat: 'تقنيات (Taqnyat)', msegat: 'Msegat', unifonic: 'يونيفونك (Unifonic)' };

export const CHANNELS = ['sms', 'whatsapp'] as const;
export type Channel = (typeof CHANNELS)[number];

export const MESSAGE_STATUSES = ['queued', 'sending', 'sent', 'failed', 'skipped'] as const;
export type MessageStatus = (typeof MESSAGE_STATUSES)[number];

/** الإشعارات التي يرسلها النظام تلقائيًا، وتختار الجمعية لكل منها: موقوف أو رسالة نصية أو واتساب */
export const MESSAGING_EVENTS = {
  beneficiaryRequest: {
    name: 'حالة طلب المستفيد (اعتماد أو رفض أو إعادة لاستكمال البيانات)',
    /** متغيرات قالب واتساب بالترتيب: {{1}} {{2}} {{3}} */
    params: ['اسم المستفيد', 'رقم الطلب', 'الحالة'],
  },
  meetingInvite: {
    name: 'دعوات الاجتماعات وتغيير موعدها أو إلغاؤها',
    params: ['اسم المدعو', 'عنوان الاجتماع', 'الموعد أو التغيير'],
  },
  meetingReminder: {
    name: 'التذكير بالاجتماع وبمهلة توقيع المحضر',
    params: ['اسم المدعو', 'عنوان الاجتماع', 'الموعد أو آخر موعد للتوقيع'],
  },
  minutesSign: {
    name: 'رابط توقيع المحضر ورمز التحقق لمن هو خارج النظام (كل منهما في رسالة)',
    params: ['اسم الحاضر', 'عنوان الاجتماع', 'رابط التوقيع أو رمز التحقق'],
  },
} as const;
export type MessagingEvent = keyof typeof MESSAGING_EVENTS;
export type EventChannel = 'off' | Channel;

/** قالب واتساب معتمد من Meta: اسمه ولغته كما في حساب واتساب للأعمال */
export interface WaTemplate { name: string; language: string }

export interface EventSetting { channel: EventChannel; template: WaTemplate | null }

/**
 * إعدادات الرسائل النصية والواتساب لكل جمعية (صف واحد). الجمعية تربط حسابها الخاص لدى المزود وتدفع تكلفته.
 * الأسرار (مفتاح المزود ورمز واتساب) تُحفظ مشفرة في *_secret ولا تُعاد للواجهة أبدًا، ويظهر منها آخر 4 خانات فقط.
 */
@Entity('org_messaging_settings')
export class OrgMessagingSettings {
  @PrimaryColumn({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ name: 'sms_enabled', default: false })
  smsEnabled!: boolean;

  @Column({ name: 'sms_provider', type: 'varchar', length: 20, nullable: true })
  smsProvider!: SmsProvider | null;

  /** اسم المرسل المعتمد لدى المزود (يظهر للمستلم بدل الرقم) */
  @Column({ name: 'sms_sender', type: 'varchar', length: 20, nullable: true })
  smsSender!: string | null;

  /** اسم مستخدم الحساب (Msegat فقط) */
  @Column({ name: 'sms_username', type: 'varchar', length: 100, nullable: true })
  smsUsername!: string | null;

  /** مفتاح المزود مشفرًا (رمز تقنيات، أو apiKey في Msegat، أو AppSid في يونيفونك) */
  @Column({ name: 'sms_secret', type: 'text', nullable: true })
  smsSecret!: string | null;

  @Column({ name: 'sms_secret_hint', type: 'varchar', length: 8, nullable: true })
  smsSecretHint!: string | null;

  @Column({ name: 'wa_enabled', default: false })
  waEnabled!: boolean;

  /** معرف رقم الهاتف في WhatsApp Business (Phone number ID) */
  @Column({ name: 'wa_phone_number_id', type: 'varchar', length: 40, nullable: true })
  waPhoneNumberId!: string | null;

  /** رمز الوصول الدائم مشفرًا (System user access token) */
  @Column({ name: 'wa_secret', type: 'text', nullable: true })
  waSecret!: string | null;

  @Column({ name: 'wa_secret_hint', type: 'varchar', length: 8, nullable: true })
  waSecretHint!: string | null;

  /** القالب العام للرسائل اليدوية: قالب معتمد فيه متغير واحد {{1}} يوضع فيه نص الرسالة */
  @Column({ name: 'wa_general_template', type: 'jsonb', nullable: true })
  waGeneralTemplate!: WaTemplate | null;

  /** الحد الأعلى للرسائل المرسلة في 24 ساعة (حماية من الإرسال الخاطئ واستهلاك الرصيد) */
  @Column({ name: 'daily_limit', type: 'int', default: 200 })
  dailyLimit!: number;

  @Column({ type: 'jsonb', default: () => `'{}'` })
  events!: Partial<Record<MessagingEvent, EventSetting>>;

  /** سجل تغييرات الإعدادات (من غيّر ماذا ومتى). لا يحوي أي سر: يُسجَّل فقط أن المفتاح استُبدل أو حُذف */
  @Column({ type: 'jsonb', default: () => `'[]'` })
  history!: { at: string; by: string; byId: string; changes: Record<string, { from: unknown; to: unknown }>; secrets: string[]; note?: string }[];

  @Column({ name: 'updated_by_name', type: 'varchar', length: 200, nullable: true })
  updatedByName!: string | null;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

/**
 * صندوق الرسائل الصادرة (نصية وواتساب) لكل جمعية: كل رسالة تُحفظ أولًا ثم يرسلها العامل مع إعادة المحاولة.
 * هو نفسه سجل الرسائل الذي تراه الجمعية: لمن، والنص، والحالة، وعدد الرسائل المحتسبة.
 */
@Entity('message_outbox')
@Index('IDX_message_outbox_due', ['status', 'nextAttemptAt'])
@Index('IDX_message_outbox_org', ['organizationId', 'createdAt'])
export class OutboundMessage {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ type: 'varchar', length: 10 })
  channel!: Channel;

  /** المزود وقت الإنشاء (للسجل) */
  @Column({ type: 'varchar', length: 20, nullable: true })
  provider!: string | null;

  /** الرقم بالصيغة الدولية بلا + (مثل 9665xxxxxxxx) */
  @Column({ name: 'to_phone', type: 'varchar', length: 20 })
  toPhone!: string;

  /** اسم المستلم للعرض في السجل */
  @Column({ name: 'to_name', type: 'varchar', length: 200, nullable: true })
  toName!: string | null;

  @Column({ type: 'text', nullable: true })
  body!: string | null;

  /** قالب واتساب ومتغيراته (للواتساب فقط) */
  @Column({ type: 'jsonb', nullable: true })
  template!: (WaTemplate & { params: string[] }) | null;

  /** نوع الرسالة: test, manual, beneficiaryRequest ... */
  @Column({ type: 'varchar', length: 40 })
  kind!: string;

  /** عدد الرسائل المحتسبة لدى المزود (الرسالة النصية الطويلة تُقسم لأكثر من رسالة) */
  @Column({ type: 'int', default: 1 })
  segments!: number;

  @Column({ default: false })
  sensitive!: boolean;

  @Index('UQ_message_outbox_dedupe', { unique: true })
  @Column({ name: 'dedupe_key', type: 'varchar', length: 200, nullable: true })
  dedupeKey!: string | null;

  @Column({ type: 'varchar', length: 16, default: 'queued' })
  status!: MessageStatus;

  @Column({ type: 'int', default: 0 })
  attempts!: number;

  @Column({ name: 'last_error', type: 'varchar', length: 500, nullable: true })
  lastError!: string | null;

  /** رقم الرسالة لدى المزود */
  @Column({ name: 'provider_message_id', type: 'varchar', length: 120, nullable: true })
  providerMessageId!: string | null;

  @Column({ name: 'next_attempt_at', type: 'timestamptz', default: () => 'now()' })
  nextAttemptAt!: Date;

  @Column({ name: 'sent_at', type: 'timestamptz', nullable: true })
  sentAt!: Date | null;

  @Column({ name: 'created_by', type: 'uuid', nullable: true })
  createdBy!: string | null;

  @Column({ name: 'created_by_name', type: 'varchar', length: 200, nullable: true })
  createdByName!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}

/**
 * نموذج رسالة تكتبه الجمعية: نص فيه خانات تُملأ تلقائيًا مثل {اسم المستفيد}.
 * للواتساب يُربط النموذج بقالب معتمد من Meta، ومتغيراته {{1}} {{2}} ... هي الخانات بترتيب ظهورها في النص.
 */
@Entity('message_templates')
@Index('IDX_message_templates_org', ['organizationId', 'name'])
export class MessageTemplate {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ length: 120 })
  name!: string;

  @Column({ type: 'text' })
  body!: string;

  /** اسم قالب واتساب المعتمد ولغته (اختياري) */
  @Column({ name: 'wa_name', type: 'varchar', length: 512, nullable: true })
  waName!: string | null;

  @Column({ name: 'wa_language', type: 'varchar', length: 10, nullable: true })
  waLanguage!: string | null;

  @Column({ name: 'is_active', default: true })
  isActive!: boolean;

  @Column({ name: 'updated_by_name', type: 'varchar', length: 200, nullable: true })
  updatedByName!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

/** قاعدة إرسال: عند حدث معين (وعند مرحلة معينة إن لزم) يُرسل نموذج معين بقناة معينة */
@Entity('message_rules')
@Index('IDX_message_rules_event', ['organizationId', 'event'])
export class MessageRule {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  /** رمز الحدث، مثل beneficiaryRequest.approved */
  @Column({ type: 'varchar', length: 60 })
  event!: string;

  /** المرحلة (لحدث «الوصول إلى مرحلة» فقط) */
  @Column({ name: 'stage_id', type: 'uuid', nullable: true })
  stageId!: string | null;

  @Column({ name: 'template_id', type: 'uuid' })
  templateId!: string;

  @Column({ type: 'varchar', length: 10 })
  channel!: Channel;

  @Column({ name: 'is_active', default: true })
  isActive!: boolean;

  @Column({ name: 'created_by_name', type: 'varchar', length: 200, nullable: true })
  createdByName!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}

export const MESSAGING_ENTITIES = [OrgMessagingSettings, OutboundMessage, MessageTemplate, MessageRule];
