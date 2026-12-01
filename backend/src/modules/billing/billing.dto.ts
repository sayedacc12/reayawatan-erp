import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsEmail, IsIn, IsInt, IsISO8601, IsNumber, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, MinLength, ValidateNested,
} from 'class-validator';
import {
  BILLING_MODES, CUSTOMER_KINDS, DOC_KINDS, DOC_STATUS, DOC_TYPES, FOLLOWUP_KINDS, ID_TYPES, ITEM_KINDS, PAYMENT_TERMS, QUOTE_STATUS, VAT_CATEGORIES, ZATCA_ENVS,
} from './entities/billing.entity';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const trim = () => Transform(({ value }) => (typeof value === 'string' ? value.trim() || null : value));
const digits = () => Transform(({ value }) => (typeof value === 'string' ? value.replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d))).replace(/\s+/g, '') || null : value));

export class AddressDto {
  @IsOptional() @IsString() @MaxLength(200) @trim() street?: string | null;
  @IsOptional() @digits() @Matches(/^\d{4}$/, { message: 'رقم المبنى 4 أرقام' }) buildingNo?: string | null;
  @IsOptional() @digits() @Matches(/^\d{4}$/, { message: 'الرقم الإضافي 4 أرقام' }) additionalNo?: string | null;
  @IsOptional() @IsString() @MaxLength(120) @trim() district?: string | null;
  @IsOptional() @IsString() @MaxLength(120) @trim() city?: string | null;
  @IsOptional() @digits() @Matches(/^\d{5}$/, { message: 'الرمز البريدي 5 أرقام' }) postalCode?: string | null;
  @IsOptional() @IsString() @Matches(/^[A-Z]{2}$/, { message: 'رمز الدولة حرفان مثل SA' }) country?: string | null;
}

const money = (max = 1_000_000_000) => (t: object, k: string) => {
  IsNumber({ maxDecimalPlaces: 2 }, { message: 'المبلغ رقم بخانتين عشريتين على الأكثر' })(t, k);
  Min(0)(t, k);
  Max(max)(t, k);
};

export class RemindersDto {
  @IsBoolean() enabled!: boolean;
  @IsInt() @Min(0) @Max(30) beforeDays!: number;
  @IsArray() @ArrayMaxSize(6) @IsInt({ each: true }) @Min(1, { each: true }) @Max(365, { each: true }) afterDays!: number[];
}

/** شروط الدفع في الفاتورة أو عرض السعر أو ملف العميل */
export class TermsDto {
  @IsOptional() @IsIn(Object.keys(PAYMENT_TERMS)) paymentTerm?: keyof typeof PAYMENT_TERMS;
  @IsOptional() @IsInt() @Min(0) @Max(365) paymentDays?: number;
  @IsOptional() @IsInt() @Min(1) @Max(60) installmentCount?: number;
  @IsOptional() @IsInt() @Min(1) @Max(12) installmentMonths?: number;
}

export class BillingSettingsDto {
  @IsIn(Object.keys(BILLING_MODES).filter((m) => m !== 'integrated'), { message: 'الربط مع منصة «فاتورة» يُفعّل من شاشة الربط بعد اكتماله' }) mode!: 'off' | 'unregistered' | 'registered';
  @IsOptional() @IsString() @MaxLength(250) @trim() sellerName?: string | null;
  @IsOptional() @IsString() @MaxLength(250) @trim() sellerNameEn?: string | null;
  @IsOptional() @digits() @Matches(/^3\d{13}3$/, { message: 'الرقم الضريبي 15 رقمًا يبدأ بـ 3 وينتهي بـ 3' }) vatNumber?: string | null;
  @IsOptional() @IsIn(Object.keys(ID_TYPES)) idType?: keyof typeof ID_TYPES | null;
  @IsOptional() @IsString() @MaxLength(40) @digits() idNumber?: string | null;
  @IsOptional() @ValidateNested() @Type(() => AddressDto) address?: AddressDto | null;
  @IsNumber() @Min(0) @Max(100) vatRate!: number;
  /** تاريخ نفاذ التسجيل في الضريبة كما في الشهادة (فارغ: نافذ دائمًا) */
  @IsOptional() @Matches(/^20\d{2}-\d{2}-\d{2}$/, { message: 'تاريخ نفاذ التسجيل بصيغة YYYY-MM-DD' }) @IsISO8601({ strict: true }, { message: 'تاريخ نفاذ التسجيل غير صحيح' }) vatEffectiveFrom?: string | null;
  /** الحساب البنكي المطبوع في الفاتورة للسداد */
  @IsOptional() @IsUUID() paymentCashAccountId?: string | null;
  @IsOptional() @IsUUID() receivablesAccountId?: string | null;
  @IsOptional() @IsUUID() vatOutputAccountId?: string | null;
  @IsOptional() @IsUUID() revenueAccountId?: string | null;
  @IsOptional() @IsUUID() customerCategoryId?: string | null;
  @IsOptional() @IsUUID() analyticId?: string | null;
  @IsInt() @Min(0) @Max(365) paymentDays!: number;
  @IsOptional() @IsBoolean() separateIssuer?: boolean;
  @IsOptional() @IsString() @MaxLength(2000) @trim() terms?: string | null;
  @IsOptional() @IsUUID() badDebtAccountId?: string | null;
  @IsOptional() @IsIn(Object.keys(PAYMENT_TERMS)) paymentTerm?: keyof typeof PAYMENT_TERMS;
  @IsOptional() @ValidateNested() @Type(() => RemindersDto) reminders?: RemindersDto;
}

export class CustomerDto {
  @IsIn(Object.keys(CUSTOMER_KINDS)) kind!: keyof typeof CUSTOMER_KINDS;
  @IsString() @MinLength(2, { message: 'اكتب اسم العميل' }) @MaxLength(250) @trim() name!: string;
  @IsOptional() @IsString() @MaxLength(250) @trim() nameEn?: string | null;
  @IsOptional() @digits() @Matches(/^3\d{13}3$/, { message: 'الرقم الضريبي للعميل 15 رقمًا يبدأ بـ 3 وينتهي بـ 3' }) vatNumber?: string | null;
  @IsOptional() @IsIn(Object.keys(ID_TYPES)) idType?: keyof typeof ID_TYPES | null;
  @IsOptional() @IsString() @MaxLength(40) @digits() idNumber?: string | null;
  @IsOptional() @ValidateNested() @Type(() => AddressDto) address?: AddressDto | null;
  @IsOptional() @digits() @Matches(/^(05\d{8}|01[1-7]\d{7}|9200\d{5}|\+?\d{8,15})$/, { message: 'رقم الهاتف غير صحيح' }) phone?: string | null;
  @IsOptional() @IsEmail({}, { message: 'البريد الإلكتروني غير صحيح' }) @MaxLength(200) email?: string | null;
  @IsOptional() @IsBoolean() isActive?: boolean;
  @IsOptional() @IsString() @MaxLength(1000) @trim() notes?: string | null;
  @IsOptional() @IsIn(Object.keys(PAYMENT_TERMS)) paymentTerm?: keyof typeof PAYMENT_TERMS | null;
  @IsOptional() @IsInt() @Min(0) @Max(365) paymentDays?: number | null;
  @IsOptional() @money() creditLimit?: number | null;
  @IsOptional() @IsUUID() salespersonId?: string | null;
}

export class ItemDto {
  @IsOptional() @IsString() @MaxLength(30) @Matches(/^[A-Za-z0-9-]*$/, { message: 'رمز الصنف حروف إنجليزية وأرقام فقط' }) @trim() code?: string | null;
  @IsString() @MinLength(2, { message: 'اكتب اسم الصنف أو الخدمة' }) @MaxLength(250) @trim() name!: string;
  @IsOptional() @IsString() @MaxLength(250) @trim() nameEn?: string | null;
  @IsIn(Object.keys(ITEM_KINDS)) kind!: keyof typeof ITEM_KINDS;
  @IsOptional() @IsString() @MaxLength(40) @trim() unit?: string | null;
  @IsNumber({ maxDecimalPlaces: 2 }, { message: 'السعر رقم بخانتين عشريتين على الأكثر' }) @Min(0) @Max(100_000_000) price!: number;
  @IsIn(Object.keys(VAT_CATEGORIES)) vatCategory!: keyof typeof VAT_CATEGORIES;
  @IsOptional() @IsString() @MaxLength(20) reasonCode?: string | null;
  @IsOptional() @IsUUID() revenueAccountId?: string | null;
  @IsOptional() @IsBoolean() isActive?: boolean;
}

export class DocLineDto {
  @IsOptional() @IsUUID() itemId?: string | null;
  /** السطر المقابل في الفاتورة الأصلية (للإشعار الدائن) */
  @IsOptional() @IsUUID() refLineId?: string | null;
  @IsOptional() @IsString() @MaxLength(500) @trim() description?: string | null;
  @IsOptional() @IsString() @MaxLength(40) @trim() unit?: string | null;
  @IsNumber({ maxDecimalPlaces: 3 }, { message: 'الكمية رقم بثلاث خانات عشرية على الأكثر' }) @Min(0.001, { message: 'الكمية أكبر من صفر' }) @Max(10_000_000) qty!: number;
  @IsNumber({ maxDecimalPlaces: 2 }, { message: 'السعر رقم بخانتين عشريتين على الأكثر' }) @Min(0) @Max(100_000_000) unitPrice!: number;
  @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }, { message: 'الخصم رقم بخانتين عشريتين على الأكثر' }) @Min(0) @Max(100_000_000) discount?: number;
  /** الفئة الضريبية للسطر (تُؤخذ من الصنف إن لم تُحدد) */
  @IsOptional() @IsIn(Object.keys(VAT_CATEGORIES)) category?: keyof typeof VAT_CATEGORIES;
  @IsOptional() @IsString() @MaxLength(20) reasonCode?: string | null;
}

/** فاتورة أو إشعار دائن أو مدين */
export class DocDto extends TermsDto {
  @IsIn(Object.keys(DOC_KINDS)) kind!: keyof typeof DOC_KINDS;
  /** نوع الفاتورة (يُحدد آليًا من وضع الشركة ونوع العميل إن لم يُرسل) */
  @IsOptional() @IsIn(Object.keys(DOC_TYPES)) docType?: keyof typeof DOC_TYPES;
  @IsOptional() @IsUUID() customerId?: string | null;
  /** اسم المشتري للفاتورة المبسطة بلا عميل مسجل */
  @IsOptional() @IsString() @MaxLength(250) @trim() buyerName?: string | null;
  @IsOptional() @IsUUID() refId?: string | null;
  @IsOptional() @IsString() @MaxLength(500) @trim() reason?: string | null;
  @IsOptional() @Matches(DATE, { message: 'تاريخ التوريد غير صحيح' }) @IsISO8601({ strict: true }, { message: 'تاريخ التوريد غير صحيح' }) supplyDate?: string | null;
  @IsOptional() @Matches(DATE, { message: 'تاريخ الاستحقاق غير صحيح' }) dueDate?: string | null;
  @IsOptional() @IsUUID() analyticId?: string | null;
  @IsOptional() @IsUUID() salespersonId?: string | null;
  @IsArray() @ArrayMinSize(1, { message: 'أضف سطرًا واحدًا على الأقل' }) @ArrayMaxSize(300) @ValidateNested({ each: true }) @Type(() => DocLineDto) lines!: DocLineDto[];
  @IsOptional() @IsString() @MaxLength(2000) @trim() notes?: string | null;
}

/** عرض سعر: سطور مثل الفاتورة، وصلاحية بالأيام */
export class QuotationDto extends TermsDto {
  @IsOptional() @IsUUID() customerId?: string | null;
  @IsOptional() @IsString() @MaxLength(250) @trim() buyerName?: string | null;
  @IsOptional() @IsIn(['standard', 'simplified', 'nontax']) docType?: 'standard' | 'simplified' | 'nontax';
  @IsOptional() @Matches(DATE, { message: 'تاريخ انتهاء العرض غير صحيح' }) validUntil?: string | null;
  @IsOptional() @IsUUID() salespersonId?: string | null;
  @IsArray() @ArrayMinSize(1, { message: 'أضف سطرًا واحدًا على الأقل' }) @ArrayMaxSize(300) @ValidateNested({ each: true }) @Type(() => DocLineDto) lines!: DocLineDto[];
  @IsOptional() @IsString() @MaxLength(2000) @trim() notes?: string | null;
}

export class QuoteStatusDto {
  @IsIn(['sent', 'accepted', 'rejected', 'cancelled']) status!: 'sent' | 'accepted' | 'rejected' | 'cancelled';
  @IsOptional() @IsString() @MaxLength(500) @trim() note?: string | null;
}

export class QuoteListQueryDto {
  @IsOptional() @IsIn(Object.keys(QUOTE_STATUS)) status?: string;
  @IsOptional() @IsUUID() customer?: string;
  @IsOptional() @IsString() @MaxLength(100) q?: string;
}

export class FollowupDto {
  @IsUUID() customerId!: string;
  @IsOptional() @IsUUID() documentId?: string | null;
  @IsIn(Object.keys(FOLLOWUP_KINDS).filter((k) => k !== 'reminder')) kind!: string;
  @IsString() @MinLength(2, { message: 'اكتب ما تم في المتابعة' }) @MaxLength(1000) @trim() note!: string;
  @IsOptional() @Matches(DATE, { message: 'تاريخ الوعد غير صحيح' }) promiseDate?: string | null;
  @IsOptional() @money() promiseAmount?: number | null;
  @IsOptional() @Matches(DATE, { message: 'تاريخ المتابعة التالية غير صحيح' }) nextDate?: string | null;
}

/** تحصيل دفعة واحدة من العميل وتوزيعها على فواتيره (بالأقدم استحقاقًا إن لم يُحدد التوزيع) */
export class AllocationDto {
  @IsUUID() documentId!: string;
  @IsNumber({ maxDecimalPlaces: 2 }) @Min(0.01) @Max(1_000_000_000) amount!: number;
}

export class CustomerReceiptDto {
  @IsUUID() customerId!: string;
  @Matches(DATE, { message: 'تاريخ السند غير صحيح' }) date!: string;
  @IsIn(['cash', 'transfer', 'card']) method!: 'cash' | 'transfer' | 'card';
  @IsUUID() cashAccountId!: string;
  @IsNumber({ maxDecimalPlaces: 2 }, { message: 'المبلغ رقم بخانتين عشريتين على الأكثر' }) @Min(0.01) @Max(1_000_000_000) amount!: number;
  @IsOptional() @IsArray() @ArrayMaxSize(100) @ValidateNested({ each: true }) @Type(() => AllocationDto) allocations?: AllocationDto[];
  @IsOptional() @IsString() @MaxLength(500) @trim() note?: string | null;
}

export class WriteoffDto {
  @IsNumber({ maxDecimalPlaces: 2 }, { message: 'المبلغ رقم بخانتين عشريتين على الأكثر' }) @Min(0.01) @Max(1_000_000_000) amount!: number;
  @IsString() @MinLength(5, { message: 'اكتب سبب إعدام الدين' }) @MaxLength(1000) @trim() reason!: string;
}

export class DecisionDto {
  @IsBoolean() approve!: boolean;
  @IsOptional() @IsString() @MaxLength(1000) @trim() note?: string | null;
}

export class TargetRowDto {
  @IsOptional() @IsUUID() userId?: string | null;
  @IsInt() @Min(1) @Max(12) month!: number;
  @money() sales!: number;
  @money() collection!: number;
}

export class TargetsDto {
  @IsInt() @Min(2000) @Max(2100) year!: number;
  @IsArray() @ArrayMaxSize(1200) @ValidateNested({ each: true }) @Type(() => TargetRowDto) rows!: TargetRowDto[];
}

export class YearQueryDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(2000) @Max(2100) year?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(12) month?: number;
}

export class IssueDto {
  /** تاريخ الإصدار (افتراضيًا اليوم). لا يُقبل تاريخ آخر بعد الربط مع منصة «فاتورة» */
  @IsOptional() @Matches(DATE, { message: 'تاريخ الإصدار غير صحيح' }) date?: string | null;
}

export class CollectDto {
  @Matches(DATE, { message: 'تاريخ السند غير صحيح' }) date!: string;
  @IsIn(['cash', 'transfer', 'card']) method!: 'cash' | 'transfer' | 'card';
  @IsUUID() cashAccountId!: string;
  @IsNumber({ maxDecimalPlaces: 2 }, { message: 'المبلغ رقم بخانتين عشريتين على الأكثر' }) @Min(0.01) @Max(1_000_000_000) amount!: number;
  @IsOptional() @IsString() @MaxLength(500) @trim() note?: string | null;
}

export class DocListQueryDto {
  @IsOptional() @IsIn(Object.keys(DOC_STATUS)) status?: string;
  @IsOptional() @IsIn(Object.keys(DOC_KINDS)) kind?: string;
  @IsOptional() @IsIn(Object.keys(DOC_TYPES)) docType?: string;
  @IsOptional() @IsUUID() customer?: string;
  @IsOptional() @IsString() @MaxLength(100) q?: string;
  @IsOptional() @Matches(DATE) from?: string;
  @IsOptional() @Matches(DATE) to?: string;
  /** pending = بانتظار الإصدار، open = غير محصلة، overdue = متأخرة */
  @IsOptional() @IsIn(['pending', 'open', 'overdue', 'drafts']) view?: string;
}

export class CustomerListQueryDto {
  @IsOptional() @IsString() @MaxLength(100) q?: string;
  @IsOptional() @IsIn(Object.keys(CUSTOMER_KINDS)) kind?: string;
  @IsOptional() @IsIn(['active', 'stopped']) status?: string;
}

export class StatementQueryDto {
  @IsOptional() @Matches(DATE) from?: string;
  @IsOptional() @Matches(DATE) to?: string;
}

export class AsOfQueryDto {
  @IsOptional() @Matches(DATE) asOf?: string;
}

export class ReasonDto {
  @IsString() @MinLength(3, { message: 'اكتب السبب' }) @MaxLength(500) @trim() reason!: string;
}

export class ZatcaEnvDto {
  @IsIn(Object.keys(ZATCA_ENVS)) env!: keyof typeof ZATCA_ENVS;
}

export class ZatcaOnboardDto {
  @IsOptional() @IsString() @Matches(/^\d{6}$/, { message: 'رمز التحقق (OTP) 6 أرقام' }) otp?: string;
}

export class ZatcaSendingDto extends ReasonDto {
  @IsBoolean() on!: boolean;
}

export class AgingQueryDto {
  @IsOptional() @Matches(DATE) asOf?: string;
  @IsOptional() @IsUUID() salesperson?: string;
}

export class WriteoffListQueryDto {
  @IsOptional() @IsIn(['pending', 'approved', 'rejected']) status?: string;
}
