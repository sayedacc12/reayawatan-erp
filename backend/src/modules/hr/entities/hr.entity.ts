import { Column, CreateDateColumn, Entity, Index, PrimaryColumn, PrimaryGeneratedColumn, UpdateDateColumn, ValueTransformer } from 'typeorm';
import type { HrPolicy } from '../hr-policy';

/** PostgreSQL يرجّع numeric كنص؛ نحوله لرقم */
const num: ValueTransformer = {
  to: (v?: number | null) => v,
  from: (v?: string | null) => (v === null || v === undefined ? null : Number(v)),
};
const money = (name: string, nullable = false) => ({
  name, type: 'numeric' as const, precision: 14, scale: 2, transformer: num, nullable, ...(nullable ? {} : { default: 0 }),
});

export type ApprovalStatus = 'draft' | 'approved';
export type PlanStatus = 'draft' | 'submitted' | 'approved' | 'rejected';
export type EmployeeStatus = 'active' | 'terminated';
export type LeaveStatus = 'pending' | 'approved' | 'rejected' | 'cancelled';
export type CardStatus = 'draft' | 'agreed' | 'evaluated' | 'approved';
export const COMPETENCY_KINDS = ['core', 'leadership', 'technical'] as const;
export type CompetencyKind = (typeof COMPETENCY_KINDS)[number];
export const CONTRACT_TYPES = ['fixed', 'indefinite', 'part_time', 'temporary'] as const;
export type ContractType = (typeof CONTRACT_TYPES)[number];
/** نوع العلاقة: موظف على الرواتب، أو متعاون بعقد تعاون (كشف مستقل، بلا تأمينات، وحساب مصروف استشارات) */
export const EMPLOYMENT_KINDS = ['staff', 'contractor'] as const;
export type EmploymentKind = (typeof EMPLOYMENT_KINDS)[number];
/** أساس أجر المتعاون: مبلغ شهري ثابت، أو باليوم، أو بالساعة، أو بالمهمة، أو متطوع بلا أجر (لا يدخل كشف المتعاونين) */
export const PAY_BASES = ['monthly', 'daily', 'hourly', 'task', 'volunteer'] as const;
export type PayBasis = (typeof PAY_BASES)[number];
export const QIWA_STATUSES = ['documented', 'pending', 'not_documented'] as const;
export type QiwaStatus = (typeof QIWA_STATUSES)[number];

/** بدل افتراضي على المرتبة: نسبة من الأساسي أو مبلغ ثابت */
export interface GradeAllowance { code: string; name: string; kind: 'percent' | 'fixed'; value: number }
/** بند من راتب الموظف */
export interface SalaryItem { code: string; name: string; amount: number }
export interface JobKpi { title: string; weight: number; target: string; unit?: string | null }
export interface JobCompetency { competencyId: string; level: number }
export interface CompetencyLevel { level: number; description: string }
export interface CardObjective { title: string; weight: number; target: string; achievement: number | null; note?: string | null }
export interface CardCompetency { competencyId: string; name: string; requiredLevel: number; rating: number | null }

/** مرحلة اعتماد في مسير الرواتب (الدور فارغ = أي مستخدم معه صلاحية اعتماد المسير) */
export interface PayrollStage { name: string; roleId: string | null }
export interface PayrollConfig {
  /** الرواتب المستحقة (الحساب الافتراضي لأي بند ليس له حساب استحقاق خاص) */
  payableAccountId: string | null;
  /** التأمينات الاجتماعية المستحقة (حصة الموظف والشركة) */
  gosiPayableAccountId: string | null;
  /** قديم: انتقل مصروف التأمينات إلى فئات تحميل المصروف (المفتاح gosi) */
  gosiExpenseAccountId?: string | null;
  /** الاستقطاعات الأخرى (السلف والجزاءات) */
  deductionsAccountId: string | null;
  /** سلف الموظفين (فارغ = حساب الاستقطاعات) */
  advancesAccountId?: string | null;
  /** البنك الافتراضي لصرف أي بند ليس له بنك خاص */
  defaultCashAccountId: string | null;
  stages: PayrollStage[];
  /** كشف المتعاونين: مصروف أتعاب التعاون (في حكم الاستشارات لا الرواتب)، ومستحقاتها، والبنك الذي تُصرف منه */
  contractorExpenseAccountId?: string | null;
  contractorPayableAccountId?: string | null;
  contractorCashAccountId?: string | null;
}
/** بند في نموذج إخلاء الطرف ومن المسؤول عن إخلائه */
export interface ClearanceItemDef {
  code: string; name: string; description: string | null;
  approver: 'direct_manager' | 'second_manager' | 'unit_head' | 'top_manager' | 'role' | 'hr';
  level?: number | null; roleId?: string | null;
  /** يسمح للمسؤول بتسجيل مبلغ يُخصم من المستحقات (عهدة مفقودة، مطالبة ...) */
  allowDeduction: boolean;
}
export interface SeparationConfig {
  items: ClearanceItemDef[];
  /** مراحل اعتماد بيان المستحقات (الدور فارغ = أي مستخدم معه صلاحية الاعتماد) */
  stages: PayrollStage[];
  /** مصروف مكافأة نهاية الخدمة أو مخصصها (مدين) */
  eosAccountId: string | null;
  /** مصروف بدل رصيد الإجازات (مدين) */
  leaveAccountId: string | null;
  /** مستحقات أخرى تُضاف يدويًا في البيان (مدين) */
  otherAccountId: string | null;
  /** مستحقات نهاية الخدمة (دائن، فارغ = حساب الرواتب المستحقة في المسير) */
  payableAccountId: string | null;
  /** البنك الافتراضي لصرف المستحقات (فارغ = بنك الرواتب الافتراضي) */
  cashAccountId: string | null;
  /** صرف بدل رصيد الإجازات السنوية المتبقي */
  encashLeave: boolean;
}

export interface DevelopmentConfig {
  stages: PayrollStage[];
  /** أنواع الأنشطة التطويرية المتاحة (تدريب، دورة، إرشاد ...) */
  activityTypes: { code: string; name: string }[];
}
export interface AttendanceConfig {
  enabled: boolean;
  workStart: string;
  workEnd: string;
  /** أيام الراحة الأسبوعية (0 = الأحد ... 5 = الجمعة، 6 = السبت) */
  weekend: number[];
  holidays: { date: string; name: string }[];
  /** مواقع العمل المسموح التسجيل منها بالجوال: المركز ونصف القطر بالمتر */
  sites: AttendanceSite[];
}
export interface AttendanceSite { id: string; name: string; lat: number; lng: number; radius: number }

/**
 * نوع مستند في أرشيف الموظف. hasExpiry: له تاريخ انتهاء يُنبَّه قبله بـ alertDays يومًا.
 * multiple: يقبل أكثر من ملف ساري (مثل الشهادات)، وإلا فالملف الجديد يحل محل السابق ويبقى السابق في السجل.
 * sync: يحدّث تاريخ انتهاء الهوية أو الجواز في ملف الموظف (فتعمل تنبيهاتهما القائمة).
 */
export interface DocumentType {
  code: string; name: string; hasExpiry: boolean; alertDays: number; required: boolean; multiple: boolean; isActive: boolean;
  sync: 'id' | 'passport' | null;
}

/** معيار في نموذج تقييم المقابلة الشخصية: يُقيَّم من 1 إلى 5، ووزنه من مجموع 100 */
export interface InterviewCriterion { code: string; name: string; description: string | null; weight: number }
export interface RecruitmentConfig {
  criteria: InterviewCriterion[];
  /** الحد الأدنى للنتيجة (من 100) لتوصية القبول */
  passScore: number;
  /** الحد الأدنى لعدد أعضاء لجنة المقابلة (لائحة الموارد البشرية: شخصان على الأقل) */
  minCommittee: number;
  /** لا يُضاف موظف أو متعاون جديد إلا من مرشح اعتُمد تعيينه بعد المقابلة */
  requireInterview: boolean;
  updatedByName?: string;
  updatedAt?: string;
  /** النسخة السابقة قبل آخر تعديل (للتدقيق) */
  previous?: Record<string, unknown>;
}

/** إعدادات الموارد البشرية لكل جمعية: مستويات الهيكل والترقيم */
@Entity('hr_settings')
export class HrSettings {
  @PrimaryColumn({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  /** أسماء مستويات الهيكل التنظيمي بالترتيب من الأعلى للأدنى، مثل: قطاع، إدارة، قسم، وحدة */
  @Column({ name: 'structure_levels', type: 'jsonb', default: () => `'["الإدارة العليا", "إدارة", "قسم", "وحدة"]'` })
  structureLevels!: string[];

  @Column({ name: 'next_employee_no', type: 'int', default: 1 })
  nextEmployeeNo!: number;

  @Column({ name: 'next_job_no', type: 'int', default: 1 })
  nextJobNo!: number;

  /** الربط المحاسبي للرواتب ومراحل اعتماد المسير */
  @Column({ name: 'payroll_config', type: 'jsonb', default: () => `'{}'` })
  payrollConfig!: Partial<PayrollConfig>;

  /** إعدادات الحضور والانصراف: الدوام والعطل وتفعيل الخصم */
  @Column({ name: 'attendance_config', type: 'jsonb', default: () => `'{}'` })
  attendanceConfig!: Partial<AttendanceConfig>;

  /** إخلاء الطرف ونهاية الخدمة: بنود الإخلاء ومسؤولوها، مراحل اعتماد المستحقات، والربط المحاسبي */
  @Column({ name: 'separation_config', type: 'jsonb', default: () => `'{}'` })
  separationConfig!: Partial<SeparationConfig>;

  /** إعدادات خطط التطوير والتدريب: مراحل الاعتماد وأنواع الأنشطة التطويرية */
  @Column({ name: 'development_config', type: 'jsonb', default: () => `'{}'` })
  developmentConfig!: Partial<DevelopmentConfig>;

  /** الاستقطاب والمقابلات: معايير التقييم وأوزانها، درجة النجاح، الحد الأدنى للجنة، واشتراط المقابلة للتعيين */
  @Column({ name: 'recruitment_config', type: 'jsonb', default: () => `'{}'` })
  recruitmentConfig!: Partial<RecruitmentConfig>;

  /** أنواع مستندات أرشيف الموظف (الهوية، العقد الموقع، الشهادات...) وهل لها تاريخ انتهاء ومتى يُنبَّه قبله */
  @Column({ name: 'document_types', type: 'jsonb', nullable: true })
  documentTypes!: DocumentType[] | null;

  /** سجل تعديل أنواع المستندات: من عدّل ومتى، والأنواع قبل التعديل وبعده (آخر 30 تعديلًا) */
  @Column({ name: 'document_types_log', type: 'jsonb', nullable: true })
  documentTypesLog!: { at: string; by: string; byName: string; before: DocumentType[]; after: DocumentType[] }[] | null;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

/** إصدارات لائحة الموارد البشرية: كل حفظ إصدار جديد، والساري هو الأحدث */
@Entity('hr_policy_versions')
@Index('UQ_hr_policy_versions', ['organizationId', 'version'], { unique: true })
export class HrPolicyVersion {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ type: 'int' })
  version!: number;

  @Column({ type: 'jsonb' })
  policy!: HrPolicy;

  @Column({ type: 'varchar', length: 1000, nullable: true })
  note!: string | null;

  /** تاريخ اعتماد اللائحة من مجلس الإدارة أو الجهة المختصة */
  @Column({ name: 'effective_date', type: 'date' })
  effectiveDate!: string;

  @Column({ name: 'approved_by_name', type: 'varchar', length: 200 })
  approvedByName!: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}

/** وحدة في الهيكل التنظيمي (أي مستوى) */
@Entity('hr_units')
@Index('IDX_hr_units_org', ['organizationId', 'parentId'])
export class HrUnit {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ name: 'parent_id', type: 'uuid', nullable: true })
  parentId!: string | null;

  /** رقم المستوى في structureLevels (0 = الأعلى) */
  @Column({ type: 'int' })
  level!: number;

  @Column({ type: 'varchar', length: 30, nullable: true })
  code!: string | null;

  @Column({ type: 'varchar', length: 200 })
  name!: string;

  @Column({ name: 'manager_employee_id', type: 'uuid', nullable: true })
  managerEmployeeId!: string | null;

  /** مركز التكلفة (اسم الحساب التحليلي) لتوجيه قيود الرواتب لاحقًا */
  @Column({ name: 'cost_center', type: 'varchar', length: 200, nullable: true })
  costCenter!: string | null;

  /** الحساب التحليلي في النظام المالي الذي تُحمَّل عليه رواتب موظفي الوحدة (فارغ = حساب الوحدة الأعلى) */
  @Column({ name: 'analytic_account_id', type: 'uuid', nullable: true })
  analyticAccountId!: string | null;

  @Column({ type: 'varchar', length: 1000, nullable: true })
  description!: string | null;

  @Column({ name: 'sort_order', type: 'int', default: 0 })
  sortOrder!: number;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}

/** مرتبة في سلم الرواتب */
@Entity('hr_grades')
@Index('UQ_hr_grades_org_code', ['organizationId', 'code'], { unique: true })
export class HrGrade {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ type: 'varchar', length: 20 })
  code!: string;

  @Column({ type: 'varchar', length: 120 })
  name!: string;

  /** مستوى الهيكل الذي تناسبه المرتبة عادة (اختياري، للعرض والاقتراح) */
  @Column({ name: 'structure_level', type: 'int', nullable: true })
  structureLevel!: number | null;

  @Column(money('min_salary'))
  minSalary!: number;

  @Column(money('max_salary'))
  maxSalary!: number;

  /** عدد الدرجات داخل المرتبة */
  @Column({ type: 'int', default: 1 })
  steps!: number;

  /** نسبة العلاوة السنوية بين الدرجات */
  @Column({ name: 'step_increment', type: 'numeric', precision: 6, scale: 2, transformer: num, default: 0 })
  stepIncrement!: number;

  @Column({ type: 'jsonb', default: () => `'[]'` })
  allowances!: GradeAllowance[];

  @Column({ name: 'sort_order', type: 'int', default: 0 })
  sortOrder!: number;
}

/** جدارة في مكتبة الجدارات */
@Entity('hr_competencies')
export class HrCompetency {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ type: 'varchar', length: 150 })
  name!: string;

  @Column({ type: 'varchar', length: 12 })
  kind!: CompetencyKind;

  @Column({ type: 'varchar', length: 1000, nullable: true })
  description!: string | null;

  /** المستويات السلوكية من 1 إلى 5 */
  @Column({ type: 'jsonb', default: () => `'[]'` })
  levels!: CompetencyLevel[];

  @Column({ name: 'is_active', default: true })
  isActive!: boolean;
}

/** الوظيفة ووصفها الوظيفي */
@Entity('hr_jobs')
@Index('UQ_hr_jobs_org_code', ['organizationId', 'code'], { unique: true })
export class HrJob {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ type: 'varchar', length: 30 })
  code!: string;

  @Column({ type: 'varchar', length: 200 })
  title!: string;

  @Column({ name: 'unit_id', type: 'uuid' })
  unitId!: string;

  @Column({ name: 'grade_id', type: 'uuid', nullable: true })
  gradeId!: string | null;

  @Column({ name: 'reports_to_job_id', type: 'uuid', nullable: true })
  reportsToJobId!: string | null;

  /** فئة تحميل المصروف (إداري، برامج وأنشطة ...): تحدد حسابات مصروف رواتب شاغليها. فارغ = الفئة الافتراضية */
  @Column({ name: 'expense_profile_id', type: 'uuid', nullable: true })
  expenseProfileId!: string | null;

  /** الوظيفة البديلة (الصف الثاني): الوظيفة التي يُعد شاغلها لتولي هذه الوظيفة */
  @Column({ name: 'backup_job_id', type: 'uuid', nullable: true })
  backupJobId!: string | null;

  /** عدد الشواغر المعتمدة لهذه الوظيفة */
  @Column({ type: 'int', default: 1 })
  headcount!: number;

  @Column({ type: 'varchar', length: 2000, nullable: true })
  purpose!: string | null;

  @Column({ type: 'jsonb', default: () => `'[]'` })
  responsibilities!: string[];

  @Column({ type: 'varchar', length: 2000, nullable: true })
  qualifications!: string | null;

  @Column({ name: 'experience_years', type: 'int', default: 0 })
  experienceYears!: number;

  @Column({ type: 'jsonb', default: () => `'[]'` })
  competencies!: JobCompetency[];

  /** مؤشرات الأداء الافتراضية التي تبدأ بها بطاقة الأداء */
  @Column({ type: 'jsonb', default: () => `'[]'` })
  kpis!: JobKpi[];

  /** كود الجودة للوصف الوظيفي (ISO 9001)، مثل QF-HR-JD-001 */
  @Column({ name: 'quality_code', type: 'varchar', length: 40, nullable: true })
  qualityCode!: string | null;

  /** رقم الإصدار: يزيد مع كل إعادة اعتماد */
  @Column({ type: 'int', default: 0 })
  revision!: number;

  @Column({ type: 'varchar', length: 10, default: 'draft' })
  status!: ApprovalStatus;

  @Column({ name: 'approved_at', type: 'timestamptz', nullable: true })
  approvedAt!: Date | null;

  @Column({ name: 'approved_by_name', type: 'varchar', length: 200, nullable: true })
  approvedByName!: string | null;

  @Column({ name: 'is_active', default: true })
  isActive!: boolean;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

/** بند في خطة التعيين السنوية */
@Entity('hr_staffing_plans')
@Index('IDX_hr_staffing_plans_org', ['organizationId', 'year'])
export class HrStaffingPlan {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ type: 'int' })
  year!: number;

  @Column({ name: 'job_id', type: 'uuid' })
  jobId!: string;

  @Column({ type: 'int' })
  count!: number;

  /** شهر التعيين المتوقع (1-12) */
  @Column({ name: 'planned_month', type: 'int' })
  plannedMonth!: number;

  /** مصدر التمويل: موارد ذاتية، مشروع، منحة، تبرع مقيد */
  @Column({ name: 'funding_source', type: 'varchar', length: 20, default: 'own' })
  fundingSource!: string;

  @Column({ name: 'funding_note', type: 'varchar', length: 300, nullable: true })
  fundingNote!: string | null;

  /** تعيين سعودي (يؤثر على التأمينات والتوطين) */
  @Column({ name: 'for_saudi', default: true })
  forSaudi!: boolean;

  @Column({ type: 'varchar', length: 1000, nullable: true })
  justification!: string | null;

  @Column({ type: 'varchar', length: 12, default: 'draft' })
  status!: PlanStatus;

  @Column({ name: 'decision_note', type: 'varchar', length: 1000, nullable: true })
  decisionNote!: string | null;

  @Column({ name: 'decided_by_name', type: 'varchar', length: 200, nullable: true })
  decidedByName!: string | null;

  @Column({ name: 'decided_at', type: 'timestamptz', nullable: true })
  decidedAt!: Date | null;

  @Column({ name: 'created_by_name', type: 'varchar', length: 200 })
  createdByName!: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}

/** الموظف وعقده وراتبه */
@Entity('hr_employees')
@Index('UQ_hr_employees_org_no', ['organizationId', 'employeeNo'], { unique: true })
@Index('UQ_hr_employees_org_nid', ['organizationId', 'nationalId'], { unique: true })
@Index('UQ_hr_employees_user', ['userId'], { unique: true, where: '"user_id" IS NOT NULL' })
export class HrEmployee {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  /** حساب الدخول المربوط بالموظف: به يدخل الخدمة الذاتية ويعتمد طلبات فريقه */
  @Column({ name: 'user_id', type: 'uuid', nullable: true })
  userId!: string | null;

  @Column({ name: 'employee_no', type: 'int' })
  employeeNo!: number;

  @Column({ name: 'full_name', type: 'varchar', length: 200 })
  fullName!: string;

  /** رقم الهوية الوطنية أو الإقامة */
  /** فارغ = لم يُدخل بعد (ملفات أُدرجت تلقائيًا ويكملها شؤون الموظفين) */
  @Column({ name: 'national_id', type: 'varchar', length: 20, nullable: true })
  nationalId!: string | null;

  @Column({ type: 'varchar', length: 100 })
  nationality!: string;

  @Column({ name: 'is_saudi', default: true })
  isSaudi!: boolean;

  @Column({ type: 'varchar', length: 6 })
  gender!: 'male' | 'female';

  @Column({ name: 'birth_date', type: 'date', nullable: true })
  birthDate!: string | null;

  @Column({ type: 'varchar', length: 20, nullable: true })
  phone!: string | null;

  @Column({ type: 'varchar', length: 200, nullable: true })
  email!: string | null;

  @Column({ name: 'unit_id', type: 'uuid' })
  unitId!: string;

  @Column({ name: 'job_id', type: 'uuid' })
  jobId!: string;

  @Column({ name: 'grade_id', type: 'uuid', nullable: true })
  gradeId!: string | null;

  @Column({ type: 'int', default: 1 })
  step!: number;

  @Column({ name: 'manager_id', type: 'uuid', nullable: true })
  managerId!: string | null;

  @Column({ name: 'hire_date', type: 'date' })
  hireDate!: string;

  // ---- نوع العلاقة ----
  @Column({ name: 'employment_kind', type: 'varchar', length: 12, default: 'staff' })
  employmentKind!: EmploymentKind;

  /** للمتعاون: أساس الأجر وقيمته (شهريًا أو لليوم أو للساعة أو للمهمة) */
  @Column({ name: 'pay_basis', type: 'varchar', length: 10, nullable: true })
  payBasis!: PayBasis | null;

  @Column(money('pay_rate', true))
  payRate!: number | null;

  // ---- العقد ----
  @Column({ name: 'contract_type', type: 'varchar', length: 12, default: 'fixed' })
  contractType!: ContractType;

  @Column({ name: 'contract_start', type: 'date' })
  contractStart!: string;

  @Column({ name: 'contract_end', type: 'date', nullable: true })
  contractEnd!: string | null;

  @Column({ name: 'probation_end', type: 'date', nullable: true })
  probationEnd!: string | null;

  @Column({ name: 'qiwa_status', type: 'varchar', length: 16, default: 'pending' })
  qiwaStatus!: QiwaStatus;

  // ---- الراتب ----
  @Column(money('basic_salary'))
  basicSalary!: number;

  /** البدلات: السكن والنقل وغيرها */
  @Column({ type: 'jsonb', default: () => `'[]'` })
  allowances!: SalaryItem[];

  /** سبب الراتب خارج حدود المرتبة (إن وُجد) */
  @Column({ name: 'salary_exception', type: 'varchar', length: 500, nullable: true })
  salaryException!: string | null;

  @Column({ type: 'varchar', length: 34, nullable: true })
  iban!: string | null;

  // ---- الحضور ----
  /** رقم الموظف في جهاز البصمة (فارغ = رقمه الوظيفي) */
  @Column({ name: 'attendance_code', type: 'varchar', length: 30, nullable: true })
  attendanceCode!: string | null;

  /** معفى من البصمة (لا يُخصم عليه غياب أو تأخير) */
  @Column({ name: 'attendance_exempt', default: false })
  attendanceExempt!: boolean;

  /** يُسمح له بتسجيل الحضور والانصراف من جواله داخل نطاق مواقع العمل */
  @Column({ name: 'mobile_attendance', default: false })
  mobileAttendance!: boolean;

  // ---- التأمينات ----
  @Column({ name: 'gosi_number', type: 'varchar', length: 20, nullable: true })
  gosiNumber!: string | null;

  /** تاريخ أول تسجيل في التأمينات (يحدد نسبة المعاشات حسب النظام الجديد) */
  @Column({ name: 'gosi_first_registration', type: 'date', nullable: true })
  gosiFirstRegistration!: string | null;

  // ---- المستندات ----
  @Column({ name: 'id_expiry', type: 'date', nullable: true })
  idExpiry!: string | null;

  @Column({ name: 'passport_expiry', type: 'date', nullable: true })
  passportExpiry!: string | null;

  /** الصورة الشخصية: مفتاح الملف ونوعه ووقت رفعها (يُستخدم لتحديث الصورة المخزنة في المتصفح) */
  @Column({ name: 'photo_key', type: 'varchar', length: 200, nullable: true, select: false })
  photoKey!: string | null;

  @Column({ name: 'photo_mime', type: 'varchar', length: 40, nullable: true })
  photoMime!: string | null;

  @Column({ name: 'photo_at', type: 'timestamptz', nullable: true })
  photoAt!: Date | null;

  // ---- الإجازات ----
  /** الأرصدة الافتتاحية عند بدء استخدام النظام: { annual: 12 } */
  @Column({ name: 'leave_opening', type: 'jsonb', default: () => `'{}'` })
  leaveOpening!: Record<string, number>;

  @Column({ name: 'leave_opening_date', type: 'date', nullable: true })
  leaveOpeningDate!: string | null;

  // ---- الحالة ----
  @Column({ type: 'varchar', length: 12, default: 'active' })
  status!: EmployeeStatus;

  @Column({ name: 'termination_date', type: 'date', nullable: true })
  terminationDate!: string | null;

  @Column({ name: 'termination_reason', type: 'varchar', length: 30, nullable: true })
  terminationReason!: string | null;

  @Column({ name: 'termination_note', type: 'varchar', length: 1000, nullable: true })
  terminationNote!: string | null;

  /** مكافأة نهاية الخدمة المحسوبة عند الإنهاء */
  @Column(money('eos_amount', true))
  eosAmount!: number | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

/** طلب إجازة */
@Entity('hr_leave_requests')
@Index('IDX_hr_leave_requests_emp', ['organizationId', 'employeeId', 'startDate'])
export class HrLeaveRequest {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ name: 'employee_id', type: 'uuid' })
  employeeId!: string;

  @Column({ name: 'leave_type', type: 'varchar', length: 30 })
  leaveType!: string;

  /** طلب الخدمة الذاتية الذي أنشأ الإجازة (يتبع مسار اعتماده) */
  @Column({ name: 'request_id', type: 'uuid', nullable: true })
  requestId!: string | null;

  @Column({ name: 'start_date', type: 'date' })
  startDate!: string;

  @Column({ name: 'end_date', type: 'date' })
  endDate!: string;

  @Column({ type: 'int' })
  days!: number;

  @Column({ type: 'varchar', length: 1000, nullable: true })
  note!: string | null;

  @Column({ type: 'varchar', length: 12, default: 'pending' })
  status!: LeaveStatus;

  @Column({ name: 'decision_note', type: 'varchar', length: 1000, nullable: true })
  decisionNote!: string | null;

  @Column({ name: 'decided_by_name', type: 'varchar', length: 200, nullable: true })
  decidedByName!: string | null;

  @Column({ name: 'decided_at', type: 'timestamptz', nullable: true })
  decidedAt!: Date | null;

  @Column({ name: 'created_by_name', type: 'varchar', length: 200 })
  createdByName!: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}

/** بطاقة الأداء المستهدف وتقييمها لسنة واحدة */
@Entity('hr_performance_cards')
@Index('UQ_hr_performance_cards', ['organizationId', 'employeeId', 'year'], { unique: true })
export class HrPerformanceCard {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ name: 'employee_id', type: 'uuid' })
  employeeId!: string;

  @Column({ type: 'int' })
  year!: number;

  @Column({ type: 'varchar', length: 12, default: 'draft' })
  status!: CardStatus;

  @Column({ type: 'jsonb', default: () => `'[]'` })
  objectives!: CardObjective[];

  @Column({ type: 'jsonb', default: () => `'[]'` })
  competencies!: CardCompetency[];

  /** وزن الأهداف من النتيجة (والباقي للجدارات)، يؤخذ من اللائحة عند الإنشاء */
  @Column({ name: 'objectives_weight', type: 'int', default: 70 })
  objectivesWeight!: number;

  @Column({ name: 'objectives_score', type: 'numeric', precision: 6, scale: 2, transformer: num, nullable: true })
  objectivesScore!: number | null;

  @Column({ name: 'competencies_score', type: 'numeric', precision: 6, scale: 2, transformer: num, nullable: true })
  competenciesScore!: number | null;

  @Column({ name: 'final_score', type: 'numeric', precision: 6, scale: 2, transformer: num, nullable: true })
  finalScore!: number | null;

  @Column({ type: 'varchar', length: 40, nullable: true })
  rating!: string | null;

  @Column({ name: 'manager_note', type: 'varchar', length: 2000, nullable: true })
  managerNote!: string | null;

  @Column({ name: 'employee_note', type: 'varchar', length: 2000, nullable: true })
  employeeNote!: string | null;

  @Column({ name: 'agreed_at', type: 'timestamptz', nullable: true })
  agreedAt!: Date | null;

  @Column({ name: 'evaluated_by_name', type: 'varchar', length: 200, nullable: true })
  evaluatedByName!: string | null;

  @Column({ name: 'evaluated_at', type: 'timestamptz', nullable: true })
  evaluatedAt!: Date | null;

  @Column({ name: 'approved_by_name', type: 'varchar', length: 200, nullable: true })
  approvedByName!: string | null;

  @Column({ name: 'approved_at', type: 'timestamptz', nullable: true })
  approvedAt!: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}

/** بند من بنود الراتب (الأساسي والبدلات): يُعرَّف مرة واحدة، وله حساب استحقاق وبنك صرف. حساب المصروف في فئة تحميل المصروف للوظيفة */
@Entity('hr_allowance_types')
@Index('UQ_hr_allowance_types_code', ['organizationId', 'code'], { unique: true })
export class HrAllowanceType {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ length: 30 })
  code!: string;

  @Column({ length: 120 })
  name!: string;

  /** القيمة الافتراضية عند إضافته لمرتبة: نسبة من الأساسي أو مبلغ ثابت */
  @Column({ name: 'default_kind', type: 'varchar', length: 10, default: 'fixed' })
  defaultKind!: 'percent' | 'fixed';

  @Column({ name: 'default_value', type: 'numeric', precision: 12, scale: 2, transformer: num, default: 0 })
  defaultValue!: number;

  /** حساب الاستحقاق (فارغ = حساب الرواتب المستحقة العام) */
  @Column({ name: 'payable_account_id', type: 'uuid', nullable: true })
  payableAccountId!: string | null;

  /** البنك الذي يُصرف منه هذا البند (فارغ = البنك الافتراضي للرواتب) */
  @Column({ name: 'cash_account_id', type: 'uuid', nullable: true })
  cashAccountId!: string | null;

  /** الأساسي بند نظامي لا يُحذف ولا يُضاف للمراتب كبدل */
  @Column({ name: 'is_system', default: false })
  isSystem!: boolean;

  @Column({ name: 'is_active', default: true })
  isActive!: boolean;

  @Column({ name: 'sort_order', type: 'int', default: 0 })
  sortOrder!: number;
}

/**
 * فئة تحميل المصروف: مجموعة حسابات مصروف لبنود الراتب (والمفتاح gosi لحصة الشركة في التأمينات).
 * تُختار في الوصف الوظيفي، فموظفو الإدارة يُحمَّلون على المصاريف الإدارية وموظفو الأنشطة على مصاريف البرامج.
 */
export interface ExpenseProfileSnapshot { name: string; accounts: Record<string, string>; analyticAccountId: string | null; isDefault: boolean }
export interface ExpenseProfileChange { at: string; actorId: string; actorName: string; action: 'create' | 'update'; before: ExpenseProfileSnapshot | null; after: ExpenseProfileSnapshot }

@Entity('hr_expense_profiles')
@Index('UQ_hr_expense_profiles_name', ['organizationId', 'name'], { unique: true })
export class HrExpenseProfile {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ length: 100 })
  name!: string;

  @Column({ type: 'varchar', length: 300, nullable: true })
  description!: string | null;

  /** رمز البند ← حساب المصروف */
  @Column({ type: 'jsonb', default: () => `'{}'` })
  accounts!: Record<string, string>;

  /** الحساب التحليلي لنوع المصروف من النظام المالي؛ إن لم يُحدد يُستخدم الحساب التحليلي للوحدة */
  @Column({ name: 'analytic_account_id', type: 'uuid', nullable: true })
  analyticAccountId!: string | null;

  /** سجل التعديلات: من عدّل ومتى، والحسابات قبل التعديل وبعده */
  @Column({ type: 'jsonb', default: () => `'[]'` })
  history!: ExpenseProfileChange[];

  /** الفئة الافتراضية للوظائف التي لم تُحدد لها فئة */
  @Column({ name: 'is_default', default: false })
  isDefault!: boolean;

  @Column({ name: 'sort_order', type: 'int', default: 0 })
  sortOrder!: number;
}

/** جهاز بصمة مسجل: يرسل البصمات مباشرة للنظام برقمه التسلسلي */
@Entity('hr_attendance_devices')
@Index('UQ_hr_attendance_devices_serial', ['serialNumber'], { unique: true })
export class HrAttendanceDevice {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ length: 120 })
  name!: string;

  @Column({ type: 'varchar', length: 60, nullable: true })
  brand!: string | null;

  @Column({ name: 'serial_number', length: 60 })
  serialNumber!: string;

  @Column({ type: 'varchar', length: 200, nullable: true })
  location!: string | null;

  @Column({ name: 'is_active', default: true })
  isActive!: boolean;

  @Column({ name: 'last_seen_at', type: 'timestamptz', nullable: true })
  lastSeenAt!: Date | null;

  @Column({ name: 'punch_count', type: 'int', default: 0 })
  punchCount!: number;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}

export type PunchSource = 'device' | 'excel' | 'text' | 'manual' | 'mobile';

/** بصمة حضور أو انصراف: من الجهاز مباشرة، أو من ملف مرفوع، أو مدخلة يدويًا */
@Entity('hr_attendance_punches')
@Index('UQ_hr_attendance_punches', ['organizationId', 'attendanceCode', 'punchDate', 'punchTime'], { unique: true })
@Index('IDX_hr_attendance_punches_emp', ['organizationId', 'employeeId', 'punchDate'])
export class HrAttendancePunch {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  /** فارغ إذا لم يُعرف صاحب الرقم وقت الاستلام (يُربط عند تسجيل الرقم للموظف) */
  @Column({ name: 'employee_id', type: 'uuid', nullable: true })
  employeeId!: string | null;

  @Column({ name: 'attendance_code', length: 30 })
  attendanceCode!: string;

  @Column({ name: 'punch_date', type: 'date' })
  punchDate!: string;

  /** الوقت HH:MM:SS بتوقيت الشركة */
  @Column({ name: 'punch_time', length: 8 })
  punchTime!: string;

  @Column({ type: 'varchar', length: 10 })
  source!: PunchSource;

  @Column({ name: 'device_id', type: 'uuid', nullable: true })
  deviceId!: string | null;

  @Column({ name: 'import_id', type: 'uuid', nullable: true })
  importId!: string | null;

  @Column({ type: 'varchar', length: 300, nullable: true })
  note!: string | null;

  @Column({ name: 'created_by_name', type: 'varchar', length: 200, nullable: true })
  createdByName!: string | null;

  /** التسجيل من الجوال: الموقع ودقته والمسافة عن أقرب موقع عمل (بالمتر) */
  @Column({ type: 'numeric', precision: 9, scale: 6, nullable: true })
  latitude!: string | null;

  @Column({ type: 'numeric', precision: 9, scale: 6, nullable: true })
  longitude!: string | null;

  @Column({ type: 'int', nullable: true })
  accuracy!: number | null;

  @Column({ type: 'int', nullable: true })
  distance!: number | null;

  /** عنوان الشبكة ومتصفح الجهاز عند التسجيل من الجوال (للتحقق عند الشك) */
  @Column({ name: 'client_ip', type: 'varchar', length: 64, nullable: true })
  clientIp!: string | null;

  @Column({ name: 'user_agent', type: 'varchar', length: 300, nullable: true })
  userAgent!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}

export type MarkKind = 'present' | 'absent' | 'leave' | 'late';

/**
 * حالة يوم من كشف الحضور الشهري (نموذج Excel من المنصة): غياب أو إجازة أو دقائق تأخير.
 * الأيام التي لا علامة لها في كشف مرفوع تُعد حضورًا. تُحذف علامات الموظف في الشهر عند رفع كشف أحدث له.
 */
@Entity('hr_attendance_marks')
@Index('UQ_hr_attendance_marks', ['organizationId', 'employeeId', 'markDate'], { unique: true, where: 'superseded_by IS NULL' })
@Index('IDX_hr_attendance_marks_import', ['organizationId', 'importId'])
export class HrAttendanceMark {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ name: 'employee_id', type: 'uuid' })
  employeeId!: string;

  @Column({ name: 'mark_date', type: 'date' })
  markDate!: string;

  @Column({ type: 'varchar', length: 10 })
  kind!: MarkKind;

  @Column({ type: 'int', default: 0 })
  minutes!: number;

  @Column({ name: 'import_id', type: 'uuid' })
  importId!: string;

  /** الكشف الأحدث الذي حل محل هذه العلامة (لا تُحذف، فيعود بها التراجع عن الكشف الأحدث) */
  @Column({ name: 'superseded_by', type: 'uuid', nullable: true })
  supersededBy!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}

/** سجل ملف حضور مرفوع: بصمات (Excel أو نصي من الجهاز) أو كشف حضور شهري من نموذج المنصة */
@Entity('hr_attendance_imports')
export class HrAttendanceImport {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ name: 'file_name', length: 250 })
  fileName!: string;

  @Column({ type: 'varchar', length: 10 })
  format!: 'excel' | 'text';

  /** punches = بصمات خام، sheet = كشف حضور شهري من نموذج المنصة */
  @Column({ type: 'varchar', length: 10, default: 'punches' })
  kind!: 'punches' | 'sheet';

  /** شهر الكشف (YYYY-MM) والموظفون الذين شملهم (لكشوف الحضور الشهرية) */
  @Column({ type: 'varchar', length: 7, nullable: true })
  month!: string | null;

  @Column({ name: 'employee_ids', type: 'jsonb', default: () => `'[]'` })
  employeeIds!: string[];

  @Column({ name: 'reverted_at', type: 'timestamptz', nullable: true })
  revertedAt!: Date | null;

  @Column({ name: 'reverted_by_name', type: 'varchar', length: 200, nullable: true })
  revertedByName!: string | null;

  @Column({ name: 'created_by_id', type: 'uuid', nullable: true })
  createdById!: string | null;

  @Column({ name: 'reverted_by_id', type: 'uuid', nullable: true })
  revertedById!: string | null;

  @Column({ type: 'int' })
  rows!: number;

  @Column({ type: 'int' })
  added!: number;

  @Column({ type: 'int' })
  duplicates!: number;

  @Column({ type: 'int', default: 0 })
  invalid!: number;

  @Column({ name: 'unknown_codes', type: 'jsonb', default: () => `'[]'` })
  unknownCodes!: string[];

  @Column({ name: 'date_from', type: 'date', nullable: true })
  dateFrom!: string | null;

  @Column({ name: 'date_to', type: 'date', nullable: true })
  dateTo!: string | null;

  @Column({ name: 'created_by_name', length: 200 })
  createdByName!: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}

export type PayrollRunStatus = 'draft' | 'pending' | 'returned' | 'approved' | 'cancelled';
/** مبلغ بند من بنود الراتب في سطر المسير */
export interface RunItem { code: string; name: string; full: number; earned: number }
/** سطر موظف في كشف الرواتب (لقطة ثابتة وقت الإعداد، تُعاد عند إعادة الاحتساب قبل الاعتماد) */
export interface RunLine {
  employeeId: string; employeeNo: number; fullName: string; isSaudi: boolean; unitId: string; unitName: string; jobTitle: string; iban: string | null;
  /** فئة تحميل المصروف من وظيفة الموظف (فارغ في الكشوف القديمة = الفئة الافتراضية) */
  expenseProfileId?: string | null;
  items: RunItem[]; gross: number; workedDays: number; ratio: number; dailyWage: number;
  unpaidDays: number; unpaidDeduction: number;
  /** الحضور: محسوب من البصمات، ويمكن تعديله يدويًا قبل الرفع */
  attendance: { tracked: boolean; absentDays: number; lateMinutes: number; missingOut: number; overridden: boolean };
  absenceDeduction: number; lateDeduction: number;
  additions: { code: string; amount: number; note: string | null }[];
  otherDeduction: number; otherDeductionNote: string | null;
  /** سطر متعاون: أساس الأجر وقيمته وعدد الوحدات (أيام أو ساعات أو مهام) وملاحظة المسؤول */
  contract?: { basis: PayBasis; rate: number; units: number; manualUnits: boolean; note: string | null };
  /** أقساط السلف المستردة في هذا الشهر (تُسجل عند الاعتماد النهائي) */
  advanceDeduction?: number; advances?: { advanceId: string; amount: number }[];
  earned: number; gosiEmployee: number; gosiEmployer: number; totalDeductions: number; net: number; employerCost: number;
}
/** تغيير في قيمة من قيم سطر الكشف: قبل وبعد */
export interface RunChange { field: string; label: string; before: number | string | null; after: number | string | null }
export interface RunHistory { action: string; stageName: string | null; note: string | null; actorName: string; actorId?: string; at: string; employeeId?: string; reason?: string | null; changes?: RunChange[] }

/** كشف رواتب شهر: يُعد ثم يمر بمراحل الاعتماد، وعند الاعتماد النهائي يصدر قيده المحاسبي ثم سندات الصرف */
@Entity('hr_payroll_runs')
@Index('UQ_hr_payroll_runs_month', ['organizationId', 'month', 'kind'], { unique: true, where: `status <> 'cancelled'` })
export class HrPayrollRun {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  /** staff = كشف رواتب الموظفين، contractors = كشف المتعاونين المستقل */
  @Column({ type: 'varchar', length: 12, default: 'staff' })
  kind!: 'staff' | 'contractors';

  /** YYYY-MM */
  @Column({ length: 7 })
  month!: string;

  @Column({ type: 'varchar', length: 12, default: 'draft' })
  status!: PayrollRunStatus;

  /** ترتيب المرحلة الحالية في مراحل الاعتماد (أثناء الانتظار) */
  @Column({ name: 'stage_index', type: 'int', nullable: true })
  stageIndex!: number | null;

  @Column({ type: 'jsonb', default: () => `'[]'` })
  lines!: RunLine[];

  @Column({ type: 'jsonb', default: () => `'{}'` })
  totals!: Record<string, number>;

  @Column({ type: 'jsonb', default: () => `'[]'` })
  warnings!: string[];

  @Column({ type: 'jsonb', default: () => `'[]'` })
  history!: RunHistory[];

  /** قيد استحقاق الرواتب في النظام المالي */
  @Column({ name: 'entry_id', type: 'uuid', nullable: true })
  entryId!: string | null;

  /** سندات الصرف المنشأة في النظام المالي */
  @Column({ name: 'voucher_ids', type: 'jsonb', default: () => `'[]'` })
  voucherIds!: string[];

  @Column({ name: 'created_by_name', length: 200 })
  createdByName!: string;

  @Column({ name: 'approved_at', type: 'timestamptz', nullable: true })
  approvedAt!: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

// ---------------- التطوير والتدريب والصف الثاني ----------------

export type DevPlanStatus = 'draft' | 'pending' | 'returned' | 'approved' | 'completed' | 'cancelled';
export type DevItemStatus = 'planned' | 'in_progress' | 'done' | 'cancelled';
/** بند في خطة التطوير: جدارة فيها فجوة (أو مهارة إضافية) ونشاط لسدها بمستهدف وموعد */
export interface DevItem {
  id: string; competencyId: string | null; name: string;
  /** المستوى المطلوب في الوصف الوظيفي، والمستوى الفعلي من آخر تقييم (أو يُعدل يدويًا)، والمستوى المستهدف */
  requiredLevel: number | null; currentLevel: number | null; targetLevel: number | null;
  activityType: string; activity: string; provider: string | null; dueDate: string | null; cost: number; hours: number;
  status: DevItemStatus; achievedLevel: number | null; note: string | null;
}
export interface DevHistory { action: string; stageName: string | null; note: string | null; actorName: string; at: string }

/** خطة تطوير وتدريب لموظف: فردية لسد فجوة جدارات وظيفته، أو للصف الثاني لإعداده لوظيفة أخرى */
@Entity('hr_dev_plans')
export class HrDevPlan {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ type: 'int' })
  serial!: number;

  @Column({ name: 'employee_id', type: 'uuid' })
  employeeId!: string;

  /** وظيفة الموظف وقت إعداد الخطة */
  @Column({ name: 'job_id', type: 'uuid', nullable: true })
  jobId!: string | null;

  @Column({ type: 'varchar', length: 12, default: 'individual' })
  kind!: 'individual' | 'succession';

  /** في خطط الصف الثاني: الوظيفة التي يُعد لها الموظف */
  @Column({ name: 'target_job_id', type: 'uuid', nullable: true })
  targetJobId!: string | null;

  @Column({ type: 'int' })
  year!: number;

  @Column({ length: 200 })
  title!: string;

  /** مستهدفات الخطة العامة */
  @Column({ type: 'jsonb', default: () => `'[]'` })
  goals!: string[];

  @Column({ type: 'jsonb', default: () => `'[]'` })
  items!: DevItem[];

  @Column({ type: 'varchar', length: 12, default: 'draft' })
  status!: DevPlanStatus;

  @Column({ name: 'stage_index', type: 'int', nullable: true })
  stageIndex!: number | null;

  @Column({ type: 'jsonb', default: () => `'[]'` })
  history!: DevHistory[];

  @Column({ name: 'created_by_name', length: 200 })
  createdByName!: string;

  @Column({ name: 'approved_at', type: 'timestamptz', nullable: true })
  approvedAt!: Date | null;

  @Column({ name: 'completed_at', type: 'timestamptz', nullable: true })
  completedAt!: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

export const READINESS = ['now', '1y', '2y'] as const;
export type Readiness = (typeof READINESS)[number];

/** موظف مرشح في الصف الثاني لوظيفة، مع جاهزيته وخطة إعداده */
@Entity('hr_succession_candidates')
@Index('UQ_hr_succession_candidates', ['organizationId', 'jobId', 'employeeId'], { unique: true })
export class HrSuccessionCandidate {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ name: 'job_id', type: 'uuid' })
  jobId!: string;

  @Column({ name: 'employee_id', type: 'uuid' })
  employeeId!: string;

  @Column({ type: 'varchar', length: 4, default: '1y' })
  readiness!: Readiness;

  @Column({ type: 'varchar', length: 500, nullable: true })
  note!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}

// ---------------- الخدمة الذاتية: أنواع الطلبات والطلبات والسلف ----------------

/** سلوك نوع الطلب في النظام: إجازة، استئذان، خروج وعودة، خطاب (تعريف راتب وغيره)، سلفة، أو طلب عام بحقول مخصصة */
export const REQUEST_KINDS = ['leave', 'permission', 'exit_reentry', 'letter', 'advance', 'resignation', 'general'] as const;
export type RequestKind = (typeof REQUEST_KINDS)[number];
export type RequestStatus = 'pending' | 'returned' | 'approved' | 'rejected' | 'cancelled';
/** خطوة اعتماد: المدير المباشر، مدير المدير، رئيس الوحدة في مستوى معيّن من الهيكل، أعلى الهيكل، دور، أو شؤون الموظفين */
export const APPROVER_KINDS = ['direct_manager', 'second_manager', 'unit_head', 'top_manager', 'role', 'hr'] as const;
export type ApproverKind = (typeof APPROVER_KINDS)[number];
export interface ApprovalStepDef { kind: ApproverKind; name: string; level?: number | null; roleId?: string | null }
export type FieldKind = 'text' | 'textarea' | 'number' | 'date' | 'time' | 'select' | 'checkbox';
export interface RequestField { key: string; label: string; type: FieldKind; required: boolean; options?: string[]; hint?: string | null }
export interface LetterTemplate { id: string; name: string; body: string; withSalary: boolean }
export interface PermissionKind { code: string; name: string; maxHours: number | null }
/** القيود المرنة لكل نوع طلب (تُضبط من الإعدادات) */
export interface RequestRules {
  gender: 'male' | 'female' | null;
  nationality: 'all' | 'saudi' | 'non_saudi';
  minServiceMonths: number;
  /** أقصى عدد أيام يُسمح فيها بتاريخ سابق لليوم (0 = لا يقبل تاريخًا سابقًا) */
  allowPastDays: number;
  /** أقل مدة بالأيام بين تقديم الطلب وتاريخ بدايته (إشعار مسبق) */
  minNoticeDays: number;
  /** أبعد تاريخ يمكن الطلب له من اليوم (فارغ = بلا حد) */
  maxFutureDays: number | null;
  maxPerMonth: number | null;
  maxPerYear: number | null;
  /** لا يُقدَّم طلب جديد من النوع نفسه وآخر قيد الاعتماد */
  oneOpen: boolean;
  attachment: 'none' | 'optional' | 'required';
  attachmentHint: string | null;
  // الاستئذان
  maxHoursPerMonth: number | null;
  // السلف
  maxSalaryMultiple: number | null;
  maxInstallments: number | null;
}
export interface RequestStep {
  kind: ApproverKind; name: string; roleId: string | null;
  /** الموظف المعتمد (للخطوات المبنية على الهيكل) */
  approverEmployeeId: string | null; approverName: string | null;
  status: 'waiting' | 'approved' | 'returned' | 'rejected' | 'skipped';
  actorName: string | null; onBehalf: boolean; note: string | null; at: string | null;
}
export interface RequestAttachment { id: string; key: string; name: string; mime: string; size: number; uploadedByName: string; at: string }
export interface RequestHistory { action: string; note: string | null; actorName: string; at: string }

@Entity('hr_request_types')
@Index('UQ_hr_request_types_code', ['organizationId', 'code'], { unique: true })
export class HrRequestType {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ type: 'varchar', length: 40 })
  code!: string;

  @Column({ type: 'varchar', length: 150 })
  name!: string;

  @Column({ type: 'varchar', length: 16 })
  kind!: RequestKind;

  /** مجموعة العرض في قائمة الطلبات: إجازات، استئذانات، خطابات، مالية، أخرى */
  @Column({ type: 'varchar', length: 60, default: 'أخرى' })
  category!: string;

  @Column({ type: 'varchar', length: 500, nullable: true })
  description!: string | null;

  /** لون البطاقة في قائمة الطلبات */
  @Column({ type: 'varchar', length: 9, default: '#6366f1' })
  color!: string;

  /** حقول إضافية يعبئها الموظف */
  @Column({ type: 'jsonb', default: () => `'[]'` })
  fields!: RequestField[];

  @Column({ type: 'jsonb', default: () => `'[]'` })
  approval!: ApprovalStepDef[];

  @Column({ type: 'jsonb', default: () => `'{}'` })
  rules!: Partial<RequestRules>;

  /** أنواع الإجازات (من اللائحة) التي يغطيها طلب الإجازة */
  @Column({ name: 'leave_types', type: 'jsonb', default: () => `'[]'` })
  leaveTypes!: string[];

  /** أنواع الاستئذان */
  @Column({ name: 'permission_kinds', type: 'jsonb', default: () => `'[]'` })
  permissionKinds!: PermissionKind[];

  /** نماذج الخطابات (تعريف بالراتب وغيره) */
  @Column({ type: 'jsonb', default: () => `'[]'` })
  templates!: LetterTemplate[];

  @Column({ name: 'is_active', default: true })
  isActive!: boolean;

  @Column({ name: 'sort_order', type: 'int', default: 0 })
  sortOrder!: number;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

@Entity('hr_requests')
@Index('UQ_hr_requests_no', ['organizationId', 'requestNo'], { unique: true })
@Index('IDX_hr_requests_emp', ['organizationId', 'employeeId', 'status'])
export class HrRequest {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ name: 'request_no', type: 'int' })
  requestNo!: number;

  @Column({ name: 'type_id', type: 'uuid' })
  typeId!: string;

  @Column({ type: 'varchar', length: 16 })
  kind!: RequestKind;

  @Column({ name: 'type_name', type: 'varchar', length: 150 })
  typeName!: string;

  @Column({ name: 'employee_id', type: 'uuid' })
  employeeId!: string;

  /** بيانات الطلب: الحقول الأساسية حسب النوع والحقول الإضافية */
  @Column({ type: 'jsonb', default: () => `'{}'` })
  data!: Record<string, unknown>;

  /** ملخص بسطر واحد يظهر في القوائم */
  @Column({ type: 'varchar', length: 300 })
  summary!: string;

  /** تاريخ بداية الطلب (للإجازات والاستئذان والسفر) لترتيب القوائم والقيود */
  @Column({ name: 'start_date', type: 'date', nullable: true })
  startDate!: string | null;

  @Column({ type: 'varchar', length: 12, default: 'pending' })
  status!: RequestStatus;

  @Column({ type: 'jsonb', default: () => `'[]'` })
  steps!: RequestStep[];

  @Column({ name: 'step_index', type: 'int', nullable: true })
  stepIndex!: number | null;

  @Column({ type: 'jsonb', default: () => `'[]'` })
  attachments!: RequestAttachment[];

  @Column({ type: 'jsonb', default: () => `'[]'` })
  history!: RequestHistory[];

  /** نتيجة الاعتماد: نص الخطاب ورقمه، أو رقم السلفة */
  @Column({ type: 'jsonb', nullable: true })
  result!: Record<string, unknown> | null;

  @Column({ name: 'leave_id', type: 'uuid', nullable: true })
  leaveId!: string | null;

  @Column({ name: 'created_by_name', type: 'varchar', length: 200 })
  createdByName!: string;

  @Column({ name: 'decided_at', type: 'timestamptz', nullable: true })
  decidedAt!: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

/** سلفة موظف معتمدة: تُسترد بأقساط شهرية من مسير الرواتب */
@Entity('hr_advances')
@Index('IDX_hr_advances_emp', ['organizationId', 'employeeId'])
export class HrAdvance {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ name: 'employee_id', type: 'uuid' })
  employeeId!: string;

  @Column({ name: 'request_id', type: 'uuid', nullable: true })
  requestId!: string | null;

  @Column(money('amount'))
  amount!: number;

  @Column({ type: 'int' })
  installments!: number;

  @Column(money('installment_amount'))
  installmentAmount!: number;

  /** أول شهر يُخصم فيه القسط YYYY-MM */
  @Column({ name: 'start_month', length: 7 })
  startMonth!: string;

  @Column({ type: 'varchar', length: 12, default: 'active' })
  status!: 'active' | 'cancelled';

  @Column({ type: 'varchar', length: 500, nullable: true })
  reason!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}

/** قسط مسترد من سلفة عبر كشف رواتب معتمد */
@Entity('hr_advance_repayments')
@Index('IDX_hr_advance_repayments', ['advanceId'])
export class HrAdvanceRepayment {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ name: 'advance_id', type: 'uuid' })
  advanceId!: string;

  @Column({ name: 'run_id', type: 'uuid', nullable: true })
  runId!: string | null;

  @Column({ length: 7 })
  month!: string;

  @Column(money('amount'))
  amount!: number;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}

export type SeparationStatus = 'clearance' | 'settlement' | 'approved' | 'paid' | 'cancelled';
export interface ClearanceItem {
  code: string; name: string; description: string | null; kind: ClearanceItemDef['approver']; roleId: string | null;
  approverEmployeeId: string | null; approverName: string | null; allowDeduction: boolean;
  status: 'pending' | 'cleared' | 'blocked'; deduction: number; note: string | null; actorName: string | null; onBehalf: boolean; at: string | null;
}
export interface SettlementAdjustment { kind: 'addition' | 'deduction'; label: string; amount: number }
export interface Settlement {
  /** متعاون بعقد تعاون: لا مكافأة نهاية خدمة ولا تعويض إجازات */
  contractor?: boolean;
  eos: { amount: number; fullAmount: number; factor: number; wage: number; years: number; months: number; days: number; explanation: string; reasonLabel: string };
  leaveDays: number; dailyWage: number; leaveEncashment: number;
  advances: { advanceId: string; remaining: number }[]; advancesTotal: number;
  clearanceDeductions: number; adjustments: SettlementAdjustment[];
  gross: number; deductions: number; net: number;
  computedAt: string; computedById: string; computedByName: string;
}
export interface SeparationHistory { action: string; note: string | null; actorName: string; at: string; stageName?: string | null }

/** ملف إنهاء خدمة موظف: إخلاء الطرف، ثم بيان المستحقات واعتماده، ثم القيد وسند الصرف */
@Entity('hr_separations')
@Index('UQ_hr_separations_no', ['organizationId', 'separationNo'], { unique: true })
@Index('IDX_hr_separations_emp', ['organizationId', 'employeeId'])
export class HrSeparation {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ name: 'separation_no', type: 'int' })
  separationNo!: number;

  @Column({ name: 'employee_id', type: 'uuid' })
  employeeId!: string;

  @Column({ length: 30 })
  reason!: string;

  @Column({ name: 'last_working_day', type: 'date' })
  lastWorkingDay!: string;

  @Column({ name: 'notice_date', type: 'date', nullable: true })
  noticeDate!: string | null;

  /** طلب الاستقالة من الخدمة الذاتية إن بدأ الملف منه */
  @Column({ name: 'request_id', type: 'uuid', nullable: true })
  requestId!: string | null;

  @Column({ type: 'varchar', length: 1000, nullable: true })
  note!: string | null;

  @Column({ length: 20, default: 'clearance' })
  status!: SeparationStatus;

  @Column({ type: 'jsonb', default: () => `'[]'` })
  items!: ClearanceItem[];

  @Column({ type: 'jsonb', nullable: true })
  settlement!: Settlement | null;

  @Column({ name: 'stage_index', type: 'int', nullable: true })
  stageIndex!: number | null;

  @Column({ name: 'entry_id', type: 'uuid', nullable: true })
  entryId!: string | null;

  @Column({ name: 'voucher_id', type: 'uuid', nullable: true })
  voucherId!: string | null;

  @Column({ type: 'jsonb', default: () => `'[]'` })
  history!: SeparationHistory[];

  @Column({ name: 'created_by_id', type: 'uuid', nullable: true })
  createdById!: string | null;

  @Column({ name: 'created_by_name', length: 150 })
  createdByName!: string;

  @Column({ name: 'approved_at', type: 'timestamptz', nullable: true })
  approvedAt!: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

/**
 * نموذج عقد: بنود بعناوين ونصوص فيها متغيرات مثل {{اسم الموظف}} تُعبّأ من ملف الموظف والشركة واللائحة عند الطباعة.
 * يأتي لكل شركة نموذجان جاهزان (عقد العمل الموحد على هيكل منصة قوى، وعقد المتعاون) تعدّلهما وتضيف غيرهما.
 * kind: لمن يصلح النموذج (staff موظف نظامي، contractor متعاون). officialKey: النص الرسمي الذي بُني منه (للاسترجاع).
 */
export const CONTRACT_TEMPLATE_KINDS = ['staff', 'contractor'] as const;
export type ContractTemplateKind = (typeof CONTRACT_TEMPLATE_KINDS)[number];
export interface ContractClause { id: string; title: string; body: string }
export interface ContractTemplateSnapshot {
  name: string; kind: ContractTemplateKind; description: string | null; clauses: ContractClause[];
  signatoryName: string | null; signatoryTitle: string | null; city: string | null; isDefault: boolean; isActive: boolean;
}
export interface ContractTemplateChange {
  at: string; actorId: string; actorName: string;
  action: 'create' | 'update' | 'restore' | 'archive' | 'activate';
  version: number; before: ContractTemplateSnapshot | null;
}

@Entity('hr_contract_templates')
@Index('UQ_hr_contract_templates_name', ['organizationId', 'name'], { unique: true })
export class HrContractTemplate {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ length: 150 })
  name!: string;

  @Column({ type: 'varchar', length: 12 })
  kind!: ContractTemplateKind;

  @Column({ type: 'varchar', length: 500, nullable: true })
  description!: string | null;

  @Column({ type: 'jsonb', default: () => `'[]'` })
  clauses!: ContractClause[];

  /** من يوقّع عن الشركة وصفته، ومدينة تحرير العقد */
  @Column({ name: 'signatory_name', type: 'varchar', length: 200, nullable: true })
  signatoryName!: string | null;

  @Column({ name: 'signatory_title', type: 'varchar', length: 200, nullable: true })
  signatoryTitle!: string | null;

  @Column({ type: 'varchar', length: 100, nullable: true })
  city!: string | null;

  @Column({ name: 'official_key', type: 'varchar', length: 30, nullable: true })
  officialKey!: string | null;

  /** النموذج المقترح أولًا لهذا النوع عند طباعة عقد موظف */
  @Column({ name: 'is_default', default: false })
  isDefault!: boolean;

  @Column({ name: 'is_active', default: true })
  isActive!: boolean;

  @Column({ type: 'int', default: 1 })
  version!: number;

  /** سجل التعديلات: من عدّل ومتى، والنموذج قبل التعديل */
  @Column({ type: 'jsonb', default: () => `'[]'` })
  history!: ContractTemplateChange[];

  @Column({ name: 'updated_by_name', type: 'varchar', length: 200, nullable: true })
  updatedByName!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

/**
 * مستند في أرشيف الموظف: صورة الهوية، العقد الموقع، الشهادات، السيرة الذاتية، وأي نوع تضيفه الشركة.
 * لا يُحذف نهائيًا: الحذف يحتاج سببًا ويبقى في السجل، والمستند البديل يحل محل السابق (status replaced).
 */
export type EmployeeDocStatus = 'active' | 'replaced' | 'deleted';

@Entity('hr_employee_documents')
@Index('IX_hr_employee_documents_emp', ['organizationId', 'employeeId'])
export class HrEmployeeDocument {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ name: 'employee_id', type: 'uuid' })
  employeeId!: string;

  @Column({ name: 'type_code', type: 'varchar', length: 40 })
  typeCode!: string;

  /** وصف اختياري مثل: بكالوريوس خدمة اجتماعية */
  @Column({ type: 'varchar', length: 200, nullable: true })
  title!: string | null;

  @Column({ name: 'file_key', type: 'varchar', length: 200, select: false })
  fileKey!: string;

  @Column({ name: 'file_name', type: 'varchar', length: 200 })
  fileName!: string;

  @Column({ type: 'varchar', length: 40 })
  mime!: string;

  @Column({ type: 'int' })
  size!: number;

  @Column({ name: 'issue_date', type: 'date', nullable: true })
  issueDate!: string | null;

  @Column({ name: 'expiry_date', type: 'date', nullable: true })
  expiryDate!: string | null;

  @Column({ type: 'varchar', length: 10, default: 'active' })
  status!: EmployeeDocStatus;

  @Column({ name: 'uploaded_by_name', type: 'varchar', length: 200 })
  uploadedByName!: string;

  @Column({ name: 'uploaded_by', type: 'uuid', nullable: true })
  uploadedBy!: string | null;

  @Column({ name: 'removed_by', type: 'uuid', nullable: true })
  removedBy!: string | null;

  @Column({ name: 'removed_by_name', type: 'varchar', length: 200, nullable: true })
  removedByName!: string | null;

  @Column({ name: 'removed_at', type: 'timestamptz', nullable: true })
  removedAt!: Date | null;

  @Column({ name: 'remove_reason', type: 'varchar', length: 300, nullable: true })
  removeReason!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}

/** سجل استيراد الموظفين من Excel: من استورد ومتى، وأي ملف، ومن أُضيف، وأي حسابات دخول رُبطت */
@Entity('hr_employee_imports')
@Index('IDX_hr_employee_imports_org', ['organizationId', 'createdAt'])
export class HrEmployeeImport {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ name: 'file_name', type: 'varchar', length: 250 })
  fileName!: string;

  /** بصمة SHA-256 للملف المرفوع */
  @Column({ name: 'file_sha256', type: 'varchar', length: 64 })
  fileSha256!: string;

  @Column({ name: 'created_by_id', type: 'uuid' })
  createdById!: string;

  @Column({ name: 'created_by_name', type: 'varchar', length: 200 })
  createdByName!: string;

  @Column({ name: 'employee_ids', type: 'jsonb', default: () => `'[]'` })
  employeeIds!: string[];

  /** الموظفون المتخطون لأن أرقام هوياتهم مسجلة مسبقًا (رقم الصف فقط) */
  @Column({ name: 'skipped_rows', type: 'jsonb', default: () => `'[]'` })
  skippedRows!: number[];

  /** ربط حسابات الدخول: الموظف وحسابه */
  @Column({ type: 'jsonb', default: () => `'[]'` })
  links!: { employeeId: string; userId: string }[];

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}

// ---------------- الاستقطاب والمقابلات الشخصية ----------------

export const ENGAGEMENTS = ['staff', 'contractor'] as const;
export type Engagement = (typeof ENGAGEMENTS)[number];
export const CANDIDATE_SOURCES = ['website', 'manual', 'referral', 'platform', 'other'] as const;
export type CandidateSource = (typeof CANDIDATE_SOURCES)[number];
export type CandidateStatus = 'new' | 'screening' | 'interview' | 'pending' | 'approved' | 'rejected' | 'on_hold' | 'hired' | 'withdrawn';
export type InterviewStatus = 'scheduled' | 'pending' | 'approved' | 'rejected' | 'on_hold' | 'cancelled';
export type Recommendation = 'accept' | 'reject' | 'hold';
export interface RecruitmentHistory { action: string; note: string | null; actorName: string; at: string }

/** عضو لجنة المقابلة: موظف في النظام أو شخص من خارجه */
export interface CommitteeMember { key: string; employeeId: string | null; name: string; title: string | null; role: 'chair' | 'member' }
/** تقييم عضو لجنة واحد (نموذج QF-HR-02) */
export interface MemberEvaluation {
  memberKey: string;
  scores: Record<string, number>;
  /** النتيجة من 100 بالأوزان */
  total: number;
  strengths: string | null;
  weaknesses: string | null;
  recommendation: Recommendation;
  note: string | null;
  /** إقرار العضو بعدم وجود قرابة أو مصلحة مع المرشح */
  noConflict: true;
  enteredByName: string;
  at: string;
}
/** التحقق قبل التعيين (لائحة الموارد البشرية، الاستقطاب والاختيار) */
export interface HiringChecks { qualifications: boolean; experience: boolean; noLegalBar: boolean; noRelative: boolean }

/** إعلان وظيفة يُنشر في صفحة التوظيف بالموقع */
@Entity('hr_job_postings')
@Index('IDX_hr_job_postings_org', ['organizationId', 'isPublished'])
export class HrJobPosting {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ name: 'job_id', type: 'uuid' })
  jobId!: string;

  @Column({ type: 'varchar', length: 200 })
  title!: string;

  @Column({ type: 'varchar', length: 3000 })
  summary!: string;

  @Column({ type: 'varchar', length: 3000, nullable: true })
  requirements!: string | null;

  @Column({ type: 'varchar', length: 12, default: 'staff' })
  engagement!: Engagement;

  @Column({ type: 'varchar', length: 120, nullable: true })
  location!: string | null;

  /** آخر يوم للتقديم (فارغ = مفتوح حتى الإغلاق) */
  @Column({ name: 'closes_on', type: 'date', nullable: true })
  closesOn!: string | null;

  @Column({ name: 'is_published', default: false })
  isPublished!: boolean;

  @Column({ name: 'created_by_name', type: 'varchar', length: 200 })
  createdByName!: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

/** المرشح: متقدم من صفحة التوظيف بالموقع، أو مضاف من شؤون الموظفين */
@Entity('hr_candidates')
@Index('UQ_hr_candidates_no', ['organizationId', 'candidateNo'], { unique: true })
@Index('IDX_hr_candidates_status', ['organizationId', 'status'])
export class HrCandidate {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ name: 'candidate_no', type: 'int' })
  candidateNo!: number;

  @Column({ name: 'full_name', type: 'varchar', length: 200 })
  fullName!: string;

  @Column({ type: 'varchar', length: 200 })
  email!: string;

  @Column({ type: 'varchar', length: 20, nullable: true })
  phone!: string | null;

  @Column({ type: 'varchar', length: 100, nullable: true })
  city!: string | null;

  @Column({ type: 'varchar', length: 100, nullable: true })
  nationality!: string | null;

  @Column({ type: 'varchar', length: 6, nullable: true })
  gender!: 'male' | 'female' | null;

  @Column({ type: 'varchar', length: 40, nullable: true })
  education!: string | null;

  @Column({ type: 'varchar', length: 200, nullable: true })
  specialization!: string | null;

  @Column({ name: 'experience_years', type: 'int', nullable: true })
  experienceYears!: number | null;

  @Column({ name: 'current_employer', type: 'varchar', length: 200, nullable: true })
  currentEmployer!: string | null;

  /** متى يستطيع المباشرة (فوري، شهر ...) */
  @Column({ type: 'varchar', length: 100, nullable: true })
  availability!: string | null;

  @Column({ name: 'cover_letter', type: 'varchar', length: 3000, nullable: true })
  coverLetter!: string | null;

  /** إفصاح المتقدم عن قرابة لعضو مجلس أو للمدير التنفيذي أو لمسؤول في الشركة */
  @Column({ name: 'relative_disclosure', type: 'varchar', length: 500, nullable: true })
  relativeDisclosure!: string | null;

  @Column({ type: 'varchar', length: 12, default: 'manual' })
  source!: CandidateSource;

  @Column({ name: 'posting_id', type: 'uuid', nullable: true })
  postingId!: string | null;

  /** الوظيفة المرشح لها (فارغة في الطلب العام حتى تحددها شؤون الموظفين) */
  @Column({ name: 'job_id', type: 'uuid', nullable: true })
  jobId!: string | null;

  @Column({ type: 'varchar', length: 12, default: 'staff' })
  engagement!: Engagement;

  @Column({ name: 'cv_key', type: 'varchar', length: 200, nullable: true })
  cvKey!: string | null;

  @Column({ name: 'cv_name', type: 'varchar', length: 200, nullable: true })
  cvName!: string | null;

  @Column({ type: 'varchar', length: 12, default: 'new' })
  status!: CandidateStatus;

  @Column({ type: 'varchar', length: 1000, nullable: true })
  note!: string | null;

  /** ملف الموظف الذي أُنشئ عند التعيين */
  @Column({ name: 'employee_id', type: 'uuid', nullable: true })
  employeeId!: string | null;

  /** موافقة المتقدم على معالجة بياناته لغرض التوظيف (نظام حماية البيانات الشخصية) */
  @Column({ name: 'consent_at', type: 'timestamptz', nullable: true })
  consentAt!: Date | null;

  @Column({ type: 'jsonb', default: () => `'[]'` })
  history!: RecruitmentHistory[];

  @Column({ name: 'created_by_name', type: 'varchar', length: 200 })
  createdByName!: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

/** المقابلة الشخصية: لجنتها، ونموذج تقييمها (QF-HR-02)، وتوصيتها (QF-HR-03)، واعتماد التعيين */
@Entity('hr_interviews')
@Index('UQ_hr_interviews_no', ['organizationId', 'interviewNo'], { unique: true })
@Index('IDX_hr_interviews_candidate', ['organizationId', 'candidateId'])
export class HrInterview {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ name: 'interview_no', type: 'int' })
  interviewNo!: number;

  @Column({ name: 'candidate_id', type: 'uuid' })
  candidateId!: string;

  @Column({ name: 'job_id', type: 'uuid' })
  jobId!: string;

  /** رقم الجولة للمرشح نفسه (مقابلة ثانية بعد التعليق مثلًا) */
  @Column({ type: 'int', default: 1 })
  round!: number;

  @Column({ name: 'interview_date', type: 'date' })
  interviewDate!: string;

  @Column({ name: 'interview_time', type: 'varchar', length: 5, nullable: true })
  interviewTime!: string | null;

  @Column({ type: 'varchar', length: 10, default: 'in_person' })
  mode!: 'in_person' | 'remote' | 'phone';

  @Column({ type: 'varchar', length: 200, nullable: true })
  location!: string | null;

  @Column({ type: 'jsonb', default: () => `'[]'` })
  committee!: CommitteeMember[];

  /** معايير التقييم كما كانت عند إنشاء المقابلة (لا تتغير بتعديل الإعدادات لاحقًا) */
  @Column({ type: 'jsonb', default: () => `'[]'` })
  criteria!: InterviewCriterion[];

  @Column({ name: 'pass_score', type: 'int' })
  passScore!: number;

  @Column({ type: 'jsonb', default: () => `'[]'` })
  evaluations!: MemberEvaluation[];

  /** متوسط نتائج أعضاء اللجنة من 100 */
  @Column({ type: 'numeric', precision: 5, scale: 2, nullable: true, transformer: num })
  score!: number | null;

  @Column({ type: 'varchar', length: 6, nullable: true })
  recommendation!: Recommendation | null;

  @Column({ name: 'recommendation_note', type: 'varchar', length: 2000, nullable: true })
  recommendationNote!: string | null;

  @Column({ type: 'jsonb', nullable: true })
  checks!: HiringChecks | null;

  @Column({ name: 'recommended_by_name', type: 'varchar', length: 200, nullable: true })
  recommendedByName!: string | null;

  @Column({ name: 'recommended_at', type: 'timestamptz', nullable: true })
  recommendedAt!: Date | null;

  @Column({ type: 'varchar', length: 10, default: 'scheduled' })
  status!: InterviewStatus;

  @Column({ name: 'decision_note', type: 'varchar', length: 2000, nullable: true })
  decisionNote!: string | null;

  /** رقم قرار مجلس المديرين إن كانت الوظيفة مما يعتمده المجلس */
  @Column({ name: 'board_decision_ref', type: 'varchar', length: 100, nullable: true })
  boardDecisionRef!: string | null;

  @Column({ name: 'decided_by_id', type: 'uuid', nullable: true })
  decidedById!: string | null;

  @Column({ name: 'decided_by_name', type: 'varchar', length: 200, nullable: true })
  decidedByName!: string | null;

  @Column({ name: 'decided_at', type: 'timestamptz', nullable: true })
  decidedAt!: Date | null;

  @Column({ type: 'jsonb', default: () => `'[]'` })
  history!: RecruitmentHistory[];

  @Column({ name: 'created_by_name', type: 'varchar', length: 200 })
  createdByName!: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

export const HR_ENTITIES = [
  HrJobPosting, HrCandidate, HrInterview,
  HrEmployeeDocument, HrContractTemplate, HrSeparation, HrRequestType, HrRequest, HrAdvance, HrAdvanceRepayment,
  HrExpenseProfile, HrDevPlan, HrSuccessionCandidate, HrAllowanceType, HrAttendanceDevice, HrAttendancePunch, HrAttendanceImport, HrAttendanceMark, HrPayrollRun, HrEmployeeImport,
  HrSettings, HrPolicyVersion, HrUnit, HrGrade, HrCompetency, HrJob, HrStaffingPlan, HrEmployee, HrLeaveRequest, HrPerformanceCard,
];
