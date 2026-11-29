import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsDateString, IsIn, IsInt, IsNumber, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, MinLength, ValidateIf,
} from 'class-validator';
import { BANK_REC_CATEGORIES } from './entities/bank-rec.entity';

const trim = () => Transform(({ value }) => (typeof value === 'string' ? value.trim() || null : value));
const Nullable = (): PropertyDecorator => (t, k) => [IsOptional(), ValidateIf((_: unknown, v: unknown) => v !== null && v !== '')].forEach((d) => d(t, k));
const Money = (msg: string): PropertyDecorator => (t, k) => [
  Type(() => Number), IsNumber({ maxDecimalPlaces: 2 }, { message: msg }), Min(-999_999_999_999), Max(999_999_999_999),
].forEach((d) => d(t, k));
const CATEGORIES = Object.keys(BANK_REC_CATEGORIES);

export class BankRecCreateDto {
  @IsUUID('4', { message: 'اختر الحساب البنكي' })
  cashAccountId!: string;

  /** شهر أول تسوية فقط (YYYY-MM)؛ التسويات التالية تأخذ الشهر التالي تلقائيًا */
  @Nullable() @Matches(/^\d{4}-(0[1-9]|1[0-2])$/, { message: 'الشهر غير صحيح' })
  month?: string | null;

  @Nullable() @Money('الرصيد الافتتاحي في الكشف رقم بخانتين عشريتين على الأكثر')
  statementOpening?: number | null;

  @Nullable() @Money('الرصيد الختامي في الكشف رقم بخانتين عشريتين على الأكثر')
  statementClosing?: number | null;
}

export class BankRecHeaderDto {
  @IsOptional() @Money('الرصيد الافتتاحي في الكشف رقم بخانتين عشريتين على الأكثر')
  statementOpening?: number;

  @Nullable() @Money('الرصيد الختامي في الكشف رقم بخانتين عشريتين على الأكثر')
  statementClosing?: number | null;

  @Nullable() @trim() @IsString() @MaxLength(1000)
  note?: string | null;
}

export class BankRecLineDto {
  /** statement حركة كشف، opening بند معلق في بداية أول تسوية */
  @IsIn(['statement', 'opening'], { message: 'نوع البند غير صحيح' })
  origin!: 'statement' | 'opening';

  /** للبنود الافتتاحية: في الدفاتر وليس في البنك (book) أو في البنك وليس في الدفاتر (bank) */
  @Nullable() @IsIn(['bank', 'book'], { message: 'جهة البند غير صحيحة' })
  side?: 'bank' | 'book' | null;

  @IsDateString({ strict: true }, { message: 'تاريخ الحركة غير صحيح' })
  lineDate!: string;

  @trim() @IsString({ message: 'اكتب وصف الحركة' }) @MinLength(2, { message: 'اكتب وصف الحركة' }) @MaxLength(500)
  description!: string;

  @Nullable() @trim() @IsString() @MaxLength(120)
  reference?: string | null;

  /** موجب للإيداع (دائن في كشف البنك)، سالب للسحب */
  @Money('المبلغ رقم بخانتين عشريتين على الأكثر')
  amount!: number;

  @Nullable() @IsIn(CATEGORIES, { message: 'تصنيف البند غير صحيح' })
  category?: string | null;

  @Nullable() @trim() @IsString() @MaxLength(500)
  note?: string | null;
}

export class BankRecLineUpdateDto {
  @IsOptional() @IsDateString({ strict: true }, { message: 'تاريخ الحركة غير صحيح' })
  lineDate?: string;

  @IsOptional() @trim() @IsString() @MinLength(2, { message: 'اكتب وصف الحركة' }) @MaxLength(500)
  description?: string;

  @Nullable() @trim() @IsString() @MaxLength(120)
  reference?: string | null;

  @IsOptional() @Money('المبلغ رقم بخانتين عشريتين على الأكثر')
  amount?: number;

  @Nullable() @IsIn(CATEGORIES, { message: 'تصنيف البند غير صحيح' })
  category?: string | null;

  @Nullable() @trim() @IsString() @MaxLength(500)
  note?: string | null;
}

export class BankRecMatchDto {
  @IsArray() @ArrayMinSize(2, { message: 'اختر بندين على الأقل للمطابقة' }) @ArrayMaxSize(200) @IsUUID('4', { each: true })
  lineIds!: string[];
}

export class BankRecUnmatchDto {
  @IsUUID('4')
  group!: string;
}

export class BankRecNoteDto {
  @Nullable() @trim() @IsString() @MaxLength(1000)
  note?: string | null;
}

export class BankRecReasonDto {
  @trim() @IsString({ message: 'اكتب السبب' }) @MinLength(3, { message: 'اكتب السبب' }) @MaxLength(1000)
  reason!: string;
}

export class BankRecConfigDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(31)
  matchDays?: number;

  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(3650)
  staleItemDays?: number;

  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(3650)
  staleChequeDays?: number;

  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(365)
  lateDays?: number;

  @IsOptional() @IsBoolean()
  allowSelfApproval?: boolean;

  @IsOptional() @IsIn(['warn', 'block'])
  monthClose?: 'warn' | 'block';
}
