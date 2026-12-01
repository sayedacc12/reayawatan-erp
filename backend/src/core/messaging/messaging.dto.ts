import { Type } from 'class-transformer';
import {
  IsBoolean, IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, MinLength, ValidateNested,
} from 'class-validator';
import { CHANNELS, Channel, MESSAGE_STATUSES, SMS_PROVIDERS, SmsProvider } from './messaging.entity';

/** اسم قالب واتساب: حروف إنجليزية صغيرة وأرقام وشرطة سفلية (كما يقبله Meta) */
const TEMPLATE_NAME = /^[a-z0-9_]{1,512}$/;
/** رمز اللغة مثل ar أو en_US */
const LANG = /^[a-z]{2,3}(_[A-Z]{2})?$/;

export class WaTemplateDto {
  @IsString() @Matches(TEMPLATE_NAME, { message: 'اسم القالب بحروف إنجليزية صغيرة وأرقام وشرطة سفلية فقط، كما يظهر في حساب واتساب للأعمال' })
  name!: string;

  @IsString() @Matches(LANG, { message: 'رمز اللغة مثل ar أو en_US' })
  language!: string;
}

export class EventSettingDto {
  @IsIn(['off', ...CHANNELS], { message: 'قناة الإشعار غير معروفة' })
  channel!: 'off' | Channel;

  @IsOptional() @ValidateNested() @Type(() => WaTemplateDto)
  template?: WaTemplateDto | null;
}

export class EventsDto {
  @IsOptional() @ValidateNested() @Type(() => EventSettingDto)
  beneficiaryRequest?: EventSettingDto;

  @IsOptional() @ValidateNested() @Type(() => EventSettingDto)
  meetingInvite?: EventSettingDto;

  @IsOptional() @ValidateNested() @Type(() => EventSettingDto)
  meetingReminder?: EventSettingDto;

  @IsOptional() @ValidateNested() @Type(() => EventSettingDto)
  minutesSign?: EventSettingDto;
}

/**
 * حفظ الإعدادات. الأسرار اختيارية: تُرسل فقط عند إدخال قيمة جديدة، وتركها فارغة يبقي المحفوظ.
 * clearSmsSecret / clearWaSecret تحذف المحفوظ.
 */
export class MessagingSettingsDto {
  @IsBoolean() smsEnabled!: boolean;

  @IsOptional() @IsIn([...SMS_PROVIDERS], { message: 'مزود الرسائل غير مدعوم' })
  smsProvider?: SmsProvider | null;

  @IsOptional() @IsString() @MaxLength(11, { message: 'اسم المرسل لا يزيد على 11 حرفًا' })
  @Matches(/^[A-Za-z0-9 .\-&]*$/, { message: 'اسم المرسل بحروف إنجليزية وأرقام كما اعتمده المزود' })
  smsSender?: string | null;

  @IsOptional() @IsString() @MaxLength(100)
  smsUsername?: string | null;

  @IsOptional() @IsString() @MinLength(8, { message: 'مفتاح المزود قصير، تأكد من نسخه كاملًا' }) @MaxLength(500)
  @Matches(/^\S+$/, { message: 'مفتاح المزود لا يحتوي مسافات' })
  smsSecret?: string;

  @IsOptional() @IsBoolean() clearSmsSecret?: boolean;

  @IsBoolean() waEnabled!: boolean;

  @IsOptional() @IsString() @Matches(/^\d{5,30}$/, { message: 'معرف رقم الهاتف (Phone number ID) أرقام فقط' })
  waPhoneNumberId?: string | null;

  @IsOptional() @IsString() @MinLength(20, { message: 'رمز الوصول قصير، تأكد من نسخه كاملًا' }) @MaxLength(1000)
  @Matches(/^\S+$/, { message: 'رمز الوصول لا يحتوي مسافات' })
  waToken?: string;

  @IsOptional() @IsBoolean() clearWaToken?: boolean;

  @IsOptional() @ValidateNested() @Type(() => WaTemplateDto)
  waGeneralTemplate?: WaTemplateDto | null;

  @IsInt() @Min(1) @Max(10000)
  dailyLimit!: number;

  @ValidateNested() @Type(() => EventsDto)
  events!: EventsDto;
}

export class SendMessageDto {
  @IsIn([...CHANNELS], { message: 'اختر رسالة نصية أو واتساب' })
  channel!: Channel;

  @IsString() @MaxLength(30)
  to!: string;

  @IsOptional() @IsString() @MaxLength(200)
  toName?: string;

  @IsString() @MinLength(2, { message: 'اكتب نص الرسالة' }) @MaxLength(1000, { message: 'نص الرسالة لا يزيد على 1000 حرف' })
  body!: string;

  /** نموذج مختار (للواتساب يُرسل قالبه المعتمد إن وُجد) */
  @IsOptional() @IsUUID('all', { message: 'النموذج غير صحيح' })
  templateId?: string;
}

export class MessageTemplateDto {
  @IsString() @MinLength(2, { message: 'اكتب اسم النموذج' }) @MaxLength(120)
  name!: string;

  @IsString() @MinLength(2, { message: 'اكتب نص النموذج' }) @MaxLength(1000, { message: 'نص النموذج لا يزيد على 1000 حرف' })
  body!: string;

  @IsOptional() @IsString() @Matches(TEMPLATE_NAME, { message: 'اسم قالب واتساب بحروف إنجليزية صغيرة وأرقام وشرطة سفلية فقط' })
  waName?: string | null;

  @IsOptional() @IsString() @Matches(LANG, { message: 'رمز اللغة مثل ar أو en_US' })
  waLanguage?: string | null;

  @IsOptional() @IsBoolean() isActive?: boolean;
}

export class MessageRuleDto {
  @IsString() @MaxLength(60)
  event!: string;

  @IsOptional() @IsUUID('all', { message: 'المرحلة غير صحيحة' })
  stageId?: string | null;

  @IsUUID('all', { message: 'اختر النموذج' })
  templateId!: string;

  @IsIn([...CHANNELS], { message: 'اختر رسالة نصية أو واتساب' })
  channel!: Channel;

  @IsOptional() @IsBoolean() isActive?: boolean;
}

export class TestMessageDto {
  @IsIn([...CHANNELS], { message: 'اختر رسالة نصية أو واتساب' })
  channel!: Channel;

  @IsString() @MaxLength(30)
  to!: string;
}

export class MessagesQuery {
  @IsOptional() @IsIn([...CHANNELS]) channel?: Channel;
  @IsOptional() @IsIn([...MESSAGE_STATUSES]) status?: (typeof MESSAGE_STATUSES)[number];
  @IsOptional() @IsString() @MaxLength(30) q?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(1000) page?: number;
}
