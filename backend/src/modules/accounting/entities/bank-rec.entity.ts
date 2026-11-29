import { Column, CreateDateColumn, Entity, Index, JoinColumn, ManyToOne, PrimaryGeneratedColumn, UpdateDateColumn, ValueTransformer } from 'typeorm';
import { CashAccount } from './accounting.entity';

const num: ValueTransformer = {
  to: (v?: number | null) => v,
  from: (v?: string | null) => (v === null || v === undefined ? null : Number(v)),
};
const money = (name: string, nullable = false) => ({
  name, type: 'numeric' as const, precision: 16, scale: 2, transformer: num, nullable, ...(nullable ? {} : { default: 0 }),
});

/** حالة التسوية: مسودة، قيد الاعتماد، معادة للتعديل، معتمدة ومقفلة */
export type BankRecStatus = 'draft' | 'pending' | 'returned' | 'approved';
/** جهة البند: كشف البنك أو دفاتر الجمعية */
export type BankRecSide = 'bank' | 'book';
/**
 * مصدر البند:
 *  statement حركة من كشف البنك (Excel أو يدوي)، ledger حركة من دفاتر حساب البنك (قيد مرحّل)،
 *  opening بند معلق في بداية أول تسوية، carried بند مرحّل من التسوية السابقة،
 *  reversal تغيير على قيد سبق إدراجه (إلغاء أو فك ترحيل أو تعديل مبلغ)، drift فرق في رصيد الدفاتر لا يُعرف قيده (قيد بتاريخ قبل بداية التسويات).
 */
export type BankRecOrigin = 'statement' | 'ledger' | 'opening' | 'carried' | 'reversal' | 'drift';

export const BANK_REC_CATEGORIES = {
  outstanding_cheque: { side: 'book', label: 'شيك صادر لم يُصرف' },
  outstanding_payment: { side: 'book', label: 'حوالة أو صرف لم يظهر في البنك' },
  deposit_transit: { side: 'book', label: 'إيداع في الطريق' },
  book_error: { side: 'book', label: 'خطأ في الدفاتر' },
  bank_charge: { side: 'bank', label: 'رسوم بنكية لم تُسجل' },
  bank_income: { side: 'bank', label: 'عوائد بنكية لم تُسجل' },
  unrecorded_credit: { side: 'bank', label: 'تحويل وارد لم يُسجل' },
  unrecorded_debit: { side: 'bank', label: 'خصم لم يُسجل' },
  returned_cheque: { side: 'bank', label: 'شيك مرتجع' },
  bank_error: { side: 'bank', label: 'خطأ من البنك' },
  other: { side: 'any', label: 'أخرى (اكتب السبب)' },
} as const;
export type BankRecCategory = keyof typeof BANK_REC_CATEGORIES;

/** إعدادات التسويات البنكية لكل جمعية (في acc_settings.bank_rec_config) */
export interface BankRecConfig {
  /** فرق الأيام المسموح في المطابقة الآلية بالمبلغ والتاريخ */
  matchDays?: number;
  /** البند المعلق أقدم من هذا العدد من الأيام يظهر بعلامة حمراء */
  staleItemDays?: number;
  /** الشيك الصادر غير المصروف أقدم من هذا العدد من الأيام يظهر كشيك متقادم */
  staleChequeDays?: number;
  /** تُعد التسوية متأخرة بعد هذا العدد من الأيام من نهاية الشهر دون اعتماد */
  lateDays?: number;
  /** يسمح لمن أعدّ التسوية باعتمادها بنفسه */
  allowSelfApproval?: boolean;
  /** عند إغلاق شهر فيه بنك لم تُعتمد تسويته: warn تنبيه، block منع */
  monthClose?: 'warn' | 'block';
}
export const BANK_REC_DEFAULTS: Required<BankRecConfig> = {
  matchDays: 5, staleItemDays: 60, staleChequeDays: 180, lateDays: 10, allowSelfApproval: true, monthClose: 'warn',
};

/**
 * التسوية البنكية الشهرية لحساب بنكي واحد. التسويات متسلسلة: لا تُنشأ تسوية شهر قبل اعتماد ما قبله لنفس البنك.
 * التسوية لا تُنشئ أي قيد محاسبي: تقارن وتطابق وترحّل البنود المعلقة فقط.
 */
@Entity('acc_bank_recs')
@Index('UQ_acc_bank_recs_month', ['organizationId', 'cashAccountId', 'month'], { unique: true })
export class BankRec {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ name: 'cash_account_id', type: 'uuid' })
  cashAccountId!: string;

  @ManyToOne(() => CashAccount, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'cash_account_id' })
  cashAccount?: CashAccount;

  /** الشهر بصيغة YYYY-MM */
  @Column({ length: 7 })
  month!: string;

  /** ترتيب التسوية لهذا البنك (1 = أول تسوية) */
  @Column({ type: 'int' })
  seq!: number;

  @Column({ name: 'period_start', type: 'date' })
  periodStart!: string;

  @Column({ name: 'period_end', type: 'date' })
  periodEnd!: string;

  @Column({ name: 'is_first', default: false })
  isFirst!: boolean;

  @Column({ type: 'varchar', length: 12, default: 'draft' })
  status!: BankRecStatus;

  @Column(money('statement_opening'))
  statementOpening!: number;

  /** الرصيد الختامي في كشف البنك (إلزامي قبل الرفع للاعتماد) */
  @Column(money('statement_closing', true))
  statementClosing!: number | null;

  /** رصيد الدفاتر قبل بداية أول تسوية (لأول تسوية فقط) */
  @Column(money('book_opening'))
  bookOpening!: number;

  /** رصيد حساب البنك في الدفاتر في نهاية الشهر وقت الرفع للاعتماد (يُثبت عند الاعتماد) */
  @Column(money('book_closing', true))
  bookClosing!: number | null;

  /** صورة كشف التسوية وقت الاعتماد */
  @Column({ type: 'jsonb', nullable: true })
  snapshot!: Record<string, unknown> | null;

  @Column({ type: 'varchar', length: 1000, nullable: true })
  note!: string | null;

  @Column({ name: 'prepared_by_id', type: 'uuid', nullable: true })
  preparedById!: string | null;

  @Column({ name: 'prepared_by_name', type: 'varchar', length: 200 })
  preparedByName!: string;

  @Column({ name: 'submitted_by_id', type: 'uuid', nullable: true })
  submittedById!: string | null;

  @Column({ name: 'submitted_by_name', type: 'varchar', length: 200, nullable: true })
  submittedByName!: string | null;

  @Column({ name: 'submitted_at', type: 'timestamptz', nullable: true })
  submittedAt!: Date | null;

  @Column({ name: 'approved_by_id', type: 'uuid', nullable: true })
  approvedById!: string | null;

  @Column({ name: 'approved_by_name', type: 'varchar', length: 200, nullable: true })
  approvedByName!: string | null;

  @Column({ name: 'approved_at', type: 'timestamptz', nullable: true })
  approvedAt!: Date | null;

  /** اعتُمدت مرة واحدة على الأقل (فلا تُحذف بعد إعادة فتحها) */
  @Column({ name: 'was_approved', default: false })
  wasApproved!: boolean;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

/** بند في التسوية: حركة كشف أو حركة دفاتر أو بند معلق مرحّل. المبلغ موجب للإيداع (مدين حساب البنك) وسالب للسحب */
@Entity('acc_bank_rec_lines')
@Index('IDX_acc_bank_rec_lines_rec', ['organizationId', 'recId'])
@Index('IDX_acc_bank_rec_lines_entry_line', ['organizationId', 'cashAccountId', 'entryLineId'])
export class BankRecLine {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ name: 'rec_id', type: 'uuid' })
  recId!: string;

  @ManyToOne(() => BankRec, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'rec_id' })
  rec?: BankRec;

  @Column({ name: 'cash_account_id', type: 'uuid' })
  cashAccountId!: string;

  @Column({ type: 'varchar', length: 4 })
  side!: BankRecSide;

  @Column({ type: 'varchar', length: 10 })
  origin!: BankRecOrigin;

  @Column({ name: 'line_date', type: 'date' })
  lineDate!: string;

  @Column({ type: 'varchar', length: 500 })
  description!: string;

  @Column({ type: 'varchar', length: 120, nullable: true })
  reference!: string | null;

  @Column(money('amount'))
  amount!: number;

  @Column({ name: 'entry_line_id', type: 'uuid', nullable: true })
  entryLineId!: string | null;

  @Column({ name: 'entry_id', type: 'uuid', nullable: true })
  entryId!: string | null;

  @Column({ name: 'voucher_id', type: 'uuid', nullable: true })
  voucherId!: string | null;

  /** البند الأصلي لسلسلة الترحيل (null = هذا البند هو الأصل) */
  @Column({ name: 'root_id', type: 'uuid', nullable: true })
  rootId!: string | null;

  /** البند الذي رُحّل منه هذا البند في التسوية السابقة */
  @Column({ name: 'carried_from_id', type: 'uuid', nullable: true })
  carriedFromId!: string | null;

  /** شهر نشأة البند (للأعمار والتقارير) */
  @Column({ name: 'origin_month', length: 7 })
  originMonth!: string;

  /** لبنود reversal: بند الدفاتر الأصلي الذي تغيّر قيده */
  @Column({ name: 'adjusts_line_id', type: 'uuid', nullable: true })
  adjustsLineId!: string | null;

  @Column({ name: 'match_group', type: 'uuid', nullable: true })
  matchGroup!: string | null;

  @Column({ name: 'match_kind', type: 'varchar', length: 8, nullable: true })
  matchKind!: 'auto' | 'manual' | null;

  @Column({ type: 'varchar', length: 20, nullable: true })
  category!: BankRecCategory | null;

  @Column({ type: 'varchar', length: 500, nullable: true })
  note!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}

/** سجل إجراءات التسوية: من فعل ماذا ومتى، مع القيم قبل وبعد */
@Entity('acc_bank_rec_actions')
@Index('IDX_acc_bank_rec_actions_rec', ['organizationId', 'recId'])
export class BankRecAction {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ name: 'rec_id', type: 'uuid' })
  recId!: string;

  @ManyToOne(() => BankRec, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'rec_id' })
  rec?: BankRec;

  @Column({ type: 'varchar', length: 20 })
  action!: string;

  @Column({ type: 'varchar', length: 1000, nullable: true })
  note!: string | null;

  @Column({ type: 'jsonb', nullable: true })
  details!: Record<string, unknown> | null;

  @Column({ name: 'actor_id', type: 'uuid', nullable: true })
  actorId!: string | null;

  @Column({ name: 'actor_name', type: 'varchar', length: 200 })
  actorName!: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}

/** ملف كشف البنك الأصلي (PDF أو صورة) للتوثيق */
@Entity('acc_bank_rec_files')
@Index('IDX_acc_bank_rec_files_rec', ['organizationId', 'recId'])
export class BankRecFile {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ name: 'rec_id', type: 'uuid' })
  recId!: string;

  @ManyToOne(() => BankRec, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'rec_id' })
  rec?: BankRec;

  @Column({ name: 'file_key', length: 120 })
  fileKey!: string;

  @Column({ name: 'file_name', length: 200 })
  fileName!: string;

  @Column({ name: 'file_mime', length: 60 })
  fileMime!: string;

  @Column({ name: 'file_size', type: 'int', default: 0 })
  fileSize!: number;

  @Column({ name: 'uploaded_by_id', type: 'uuid', nullable: true })
  uploadedById!: string | null;

  @Column({ name: 'uploaded_by_name', type: 'varchar', length: 200 })
  uploadedByName!: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}

export const BANK_REC_ENTITIES = [BankRec, BankRecLine, BankRecAction, BankRecFile];
