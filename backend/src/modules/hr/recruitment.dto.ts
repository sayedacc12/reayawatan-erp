import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize, ArrayMinSize, Equals, IsArray, IsBoolean, IsDateString, IsEmail, IsIn, IsInt, IsObject, IsOptional, IsString, IsUUID,
  Matches, Max, MaxLength, Min, MinLength, ValidateIf, ValidateNested,
} from 'class-validator';
import { CANDIDATE_SOURCES, ENGAGEMENTS } from './entities/hr.entity';

const trim = () => Transform(({ value }) => (typeof value === 'string' ? value.trim() || null : value));
const Nullable = (): PropertyDecorator => (t, k) => [IsOptional(), ValidateIf((_: unknown, v: unknown) => v !== null && v !== '')].forEach((d) => d(t, k));
/** حقول النموذج متعدد الأجزاء تصل نصوصًا: يُحوَّل الرقم والمنطقي قبل التحقق */
const Int = () => Transform(({ value }) => (value === '' || value === null || value === undefined ? null : Number(value)));
const Bool = () => Transform(({ value }) => value === true || value === 'true' || value === '1');

export const EDUCATION_LEVELS = ['ثانوي', 'دبلوم', 'بكالوريوس', 'ماجستير', 'دكتوراه', 'أخرى'] as const;

// ---------------- الإعدادات ----------------

export class CriterionDto {
  @IsOptional() @IsString() @Matches(/^[a-z][a-z0-9_]{0,29}$/)
  code?: string;

  @trim() @IsString() @MinLength(2, { message: 'اكتب اسم المعيار' }) @MaxLength(150)
  name!: string;

  @Nullable() @trim() @IsString() @MaxLength(500)
  description?: string | null;

  @Type(() => Number) @IsInt({ message: 'وزن المعيار رقم صحيح' }) @Min(1, { message: 'وزن المعيار من 1 إلى 100' }) @Max(100, { message: 'وزن المعيار من 1 إلى 100' })
  weight!: number;
}

export class RecruitmentConfigDto {
  @IsArray() @ArrayMinSize(3, { message: 'أضف ثلاثة معايير تقييم على الأقل' }) @ArrayMaxSize(15, { message: 'معايير التقييم 15 معيارًا على الأكثر' })
  @ValidateNested({ each: true }) @Type(() => CriterionDto)
  criteria!: CriterionDto[];

  @Type(() => Number) @IsInt() @Min(50, { message: 'درجة النجاح من 50 إلى 95' }) @Max(95, { message: 'درجة النجاح من 50 إلى 95' })
  passScore!: number;

  @Type(() => Number) @IsInt() @Min(2, { message: 'لجنة المقابلة شخصان على الأقل (لائحة الموارد البشرية)' }) @Max(7)
  minCommittee!: number;

  @IsBoolean()
  requireInterview!: boolean;
}

// ---------------- إعلانات الوظائف ----------------

export class PostingDto {
  @IsUUID('4', { message: 'اختر الوظيفة من الأوصاف الوظيفية' })
  jobId!: string;

  @trim() @IsString() @MinLength(3, { message: 'اكتب عنوان الإعلان' }) @MaxLength(200)
  title!: string;

  @trim() @IsString() @MinLength(10, { message: 'اكتب نبذة عن الوظيفة' }) @MaxLength(3000)
  summary!: string;

  @Nullable() @trim() @IsString() @MaxLength(3000)
  requirements?: string | null;

  @IsIn(ENGAGEMENTS, { message: 'اختر نوع الارتباط' })
  engagement!: (typeof ENGAGEMENTS)[number];

  @Nullable() @trim() @IsString() @MaxLength(120)
  location?: string | null;

  @Nullable() @IsDateString({ strict: true }, { message: 'تاريخ إغلاق التقديم غير صحيح' })
  closesOn?: string | null;

  @IsBoolean()
  isPublished!: boolean;
}

// ---------------- المرشحون ----------------

/** بيانات المتقدم المشتركة بين نموذج الموقع والإضافة من شؤون الموظفين (QF-HR-01) */
export class ApplicantFieldsDto {
  @trim() @IsString() @MinLength(5, { message: 'اكتب الاسم الكامل' }) @MaxLength(200)
  fullName!: string;

  @trim() @IsEmail({}, { message: 'البريد الإلكتروني غير صحيح' }) @MaxLength(200)
  email!: string;

  @Nullable() @trim() @Matches(/^05\d{8}$/, { message: 'رقم الجوال يبدأ بـ 05 ومكوّن من 10 أرقام' })
  phone?: string | null;

  @Nullable() @trim() @IsString() @MaxLength(100)
  city?: string | null;

  @Nullable() @trim() @IsString() @MaxLength(100)
  nationality?: string | null;

  @Nullable() @IsIn(['male', 'female'], { message: 'اختر الجنس' })
  gender?: 'male' | 'female' | null;

  @Nullable() @IsIn(EDUCATION_LEVELS, { message: 'اختر المؤهل العلمي' })
  education?: string | null;

  @Nullable() @trim() @IsString() @MaxLength(200)
  specialization?: string | null;

  @Nullable() @Int() @IsInt({ message: 'سنوات الخبرة رقم صحيح' }) @Min(0) @Max(60)
  experienceYears?: number | null;

  @Nullable() @trim() @IsString() @MaxLength(200)
  currentEmployer?: string | null;

  @Nullable() @trim() @IsString() @MaxLength(100)
  availability?: string | null;

  @Nullable() @trim() @IsString() @MaxLength(3000)
  coverLetter?: string | null;

  @Nullable() @trim() @IsString() @MaxLength(500)
  relativeDisclosure?: string | null;
}

export class CandidateDto extends ApplicantFieldsDto {
  @Nullable() @IsUUID('4', { message: 'الوظيفة غير صحيحة' })
  jobId?: string | null;

  @IsIn(ENGAGEMENTS, { message: 'اختر نوع الارتباط' })
  engagement!: (typeof ENGAGEMENTS)[number];

  @IsIn(CANDIDATE_SOURCES.filter((s) => s !== 'website'), { message: 'اختر مصدر الترشيح' })
  source!: Exclude<(typeof CANDIDATE_SOURCES)[number], 'website'>;

  @Nullable() @trim() @IsString() @MaxLength(1000)
  note?: string | null;
}

/** تعديل بيانات المرشح من شؤون الموظفين (المصدر لا يتغير) */
export class CandidateUpdateDto extends ApplicantFieldsDto {
  @Nullable() @IsUUID('4', { message: 'الوظيفة غير صحيحة' })
  jobId?: string | null;

  @IsIn(ENGAGEMENTS, { message: 'اختر نوع الارتباط' })
  engagement!: (typeof ENGAGEMENTS)[number];

  @Nullable() @trim() @IsString() @MaxLength(1000)
  note?: string | null;
}

export class CandidateStatusDto {
  @IsIn(['screening', 'rejected', 'withdrawn', 'new'], { message: 'الحالة غير صحيحة' })
  status!: 'screening' | 'rejected' | 'withdrawn' | 'new';

  @Nullable() @trim() @IsString() @MaxLength(1000)
  note?: string | null;
}

/** نموذج التقديم في صفحة التوظيف بالموقع (multipart مع السيرة الذاتية) */
export class ApplyDto extends ApplicantFieldsDto {
  /** إعلان الوظيفة، أو فارغ للطلب العام */
  @Nullable() @IsUUID('4')
  postingId?: string | null;

  @Bool() @Equals(true, { message: 'وافقوا على استخدام بياناتكم لغرض التوظيف' })
  consent!: boolean;

  /** حقل مخفي لاصطياد البرامج الآلية */
  @IsOptional() @IsString() @MaxLength(200)
  website?: string;

  @IsOptional() @IsString() @MaxLength(300)
  page?: string;
}

// ---------------- المقابلات ----------------

export class MemberDto {
  @Nullable() @IsUUID('4', { message: 'عضو اللجنة غير صحيح' })
  employeeId?: string | null;

  /** اسم العضو من خارج النظام (يُتجاهل إن اختير موظف) */
  @Nullable() @trim() @IsString() @MaxLength(200)
  name?: string | null;

  @Nullable() @trim() @IsString() @MaxLength(150)
  title?: string | null;

  @IsIn(['chair', 'member'])
  role!: 'chair' | 'member';
}

export class InterviewDto {
  @IsUUID('4', { message: 'اختر المرشح' })
  candidateId!: string;

  @Nullable() @IsUUID('4', { message: 'الوظيفة غير صحيحة' })
  jobId?: string | null;

  @IsDateString({ strict: true }, { message: 'اختر تاريخ المقابلة' })
  interviewDate!: string;

  @Nullable() @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, { message: 'وقت المقابلة غير صحيح' })
  interviewTime?: string | null;

  @IsIn(['in_person', 'remote', 'phone'], { message: 'اختر طريقة المقابلة' })
  mode!: 'in_person' | 'remote' | 'phone';

  @Nullable() @trim() @IsString() @MaxLength(200)
  location?: string | null;

  @IsArray() @ArrayMinSize(1, { message: 'حدد أعضاء لجنة المقابلة' }) @ArrayMaxSize(7, { message: 'لجنة المقابلة 7 أعضاء على الأكثر' })
  @ValidateNested({ each: true }) @Type(() => MemberDto)
  committee!: MemberDto[];
}

export class EvaluationDto {
  @IsString() @Matches(/^[a-z0-9]{4,12}$/)
  memberKey!: string;

  /** درجة كل معيار من 1 إلى 5 بمفتاح رمز المعيار */
  @IsObject({ message: 'قيّم كل المعايير' })
  scores!: Record<string, number>;

  @Nullable() @trim() @IsString() @MaxLength(1000)
  strengths?: string | null;

  @Nullable() @trim() @IsString() @MaxLength(1000)
  weaknesses?: string | null;

  @IsIn(['accept', 'reject', 'hold'], { message: 'اختر توصية العضو' })
  recommendation!: 'accept' | 'reject' | 'hold';

  @Nullable() @trim() @IsString() @MaxLength(1000)
  note?: string | null;

  @Equals(true, { message: 'يلزم إقرار عضو اللجنة بعدم وجود قرابة أو مصلحة مع المرشح، وإلا يتنحى عن التقييم' })
  noConflict!: boolean;
}

export class ChecksDto {
  @IsBoolean() qualifications!: boolean;
  @IsBoolean() experience!: boolean;
  @IsBoolean() noLegalBar!: boolean;
  @IsBoolean() noRelative!: boolean;
}

export class RecommendDto {
  @IsIn(['accept', 'reject', 'hold'], { message: 'اختر توصية اللجنة' })
  recommendation!: 'accept' | 'reject' | 'hold';

  @trim() @IsString() @MinLength(5, { message: 'اكتب مبررات توصية اللجنة' }) @MaxLength(2000)
  note!: string;

  @ValidateNested() @Type(() => ChecksDto)
  checks!: ChecksDto;
}

export class InterviewDecisionDto {
  @IsIn(['accept', 'reject', 'hold', 'return'], { message: 'اختر القرار' })
  decision!: 'accept' | 'reject' | 'hold' | 'return';

  @Nullable() @trim() @IsString() @MaxLength(2000)
  note?: string | null;

  @Nullable() @trim() @IsString() @MaxLength(100)
  boardDecisionRef?: string | null;
}

export class CancelDto {
  @trim() @IsString() @MinLength(3, { message: 'اكتب سبب الإلغاء' }) @MaxLength(1000)
  note!: string;
}

export class CandidateQueryDto {
  @IsOptional() @IsIn(['new', 'screening', 'interview', 'pending', 'approved', 'rejected', 'on_hold', 'hired', 'withdrawn'])
  status?: string;
}

export class InterviewQueryDto {
  @IsOptional() @IsIn(['scheduled', 'pending', 'approved', 'rejected', 'on_hold', 'cancelled'])
  status?: string;
}
