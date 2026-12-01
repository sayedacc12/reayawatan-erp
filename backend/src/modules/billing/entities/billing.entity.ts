import { Column, CreateDateColumn, Entity, Index, PrimaryColumn, PrimaryGeneratedColumn, UpdateDateColumn, ValueTransformer } from 'typeorm';

const num: ValueTransformer = {
  to: (v?: number | null) => v,
  from: (v?: string | null) => (v === null || v === undefined ? null : Number(v)),
};
const money = (name: string) => ({ name, type: 'numeric' as const, precision: 16, scale: 2, transformer: num, default: 0 });

// ---------------- القوائم الثابتة ----------------

/**
 * وضع الشركة في الفوترة:
 * - off: النظام غير مفعّل، ولا تصدر فواتير.
 * - unregistered: غير مسجلة في ضريبة القيمة المضافة، فتصدر فواتير عادية بلا ضريبة.
 * - registered: مسجلة، فتصدر فواتير ضريبية برمز QR (المرحلة الأولى) دون إرسال للهيئة.
 * - integrated: مربوطة بمنصة «فاتورة» (المرحلة الثانية)، ويُفعّل بعد اكتمال الربط.
 */
export const BILLING_MODES = {
  off: 'غير مفعّل', unregistered: 'غير مسجلة في ضريبة القيمة المضافة', registered: 'مسجلة في الضريبة (فواتير إلكترونية برمز QR)', integrated: 'مربوطة بمنصة «فاتورة»',
} as const;
export type BillingMode = keyof typeof BILLING_MODES;

/** نوع المعرّف الآخر للبائع أو المشتري حسب قائمة الهيئة */
export const ID_TYPES = {
  CRN: 'السجل التجاري', MOM: 'ترخيص وزارة الموارد البشرية', MLS: 'ترخيص وزارة الشؤون البلدية', SAG: 'ترخيص الاستثمار', '700': 'الرقم الموحد (700)', OTH: 'معرّف آخر (مثل ترخيص الشركة)',
  NAT: 'الهوية الوطنية', IQA: 'الإقامة', PAS: 'جواز السفر', GCC: 'هوية مواطن خليجي', TIN: 'الرقم المميز',
} as const;
export type IdType = keyof typeof ID_TYPES;
/** معرفات البائع (المنشأة) المسموحة */
export const SELLER_ID_TYPES: IdType[] = ['CRN', 'MOM', 'MLS', 'SAG', '700', 'OTH'];

/** فئات ضريبة القيمة المضافة حسب الهيئة */
export const VAT_CATEGORIES = { S: 'خاضع بالنسبة الأساسية', Z: 'خاضع بنسبة صفر', E: 'معفى من الضريبة', O: 'خارج نطاق الضريبة' } as const;
export type VatCategory = keyof typeof VAT_CATEGORIES;

/** أسباب الإعفاء والنسبة الصفرية وخارج النطاق (قائمة الهيئة) */
export const VAT_REASONS: Record<string, { category: VatCategory; label: string }> = {
  'VATEX-SA-29': { category: 'E', label: 'الخدمات المالية' },
  'VATEX-SA-29-7': { category: 'E', label: 'عقد تأمين على الحياة' },
  'VATEX-SA-30': { category: 'E', label: 'التوريدات العقارية (التأجير السكني)' },
  'VATEX-SA-32': { category: 'Z', label: 'صادرات السلع من المملكة' },
  'VATEX-SA-33': { category: 'Z', label: 'صادرات الخدمات من المملكة' },
  'VATEX-SA-34-1': { category: 'Z', label: 'النقل الدولي للسلع' },
  'VATEX-SA-34-2': { category: 'Z', label: 'النقل الدولي للركاب' },
  'VATEX-SA-34-3': { category: 'Z', label: 'خدمات مرتبطة بالنقل الدولي للركاب' },
  'VATEX-SA-34-4': { category: 'Z', label: 'توريد وسائل النقل المؤهلة' },
  'VATEX-SA-34-5': { category: 'Z', label: 'خدمات مرتبطة بنقل السلع أو الركاب' },
  'VATEX-SA-35': { category: 'Z', label: 'الأدوية والمعدات الطبية' },
  'VATEX-SA-36': { category: 'Z', label: 'المعادن المؤهلة' },
  'VATEX-SA-EDU': { category: 'Z', label: 'الخدمات التعليمية الخاصة للمواطنين' },
  'VATEX-SA-HEA': { category: 'Z', label: 'الخدمات الصحية الخاصة للمواطنين' },
  'VATEX-SA-MLTRY': { category: 'Z', label: 'توريد السلع العسكرية المؤهلة' },
  'VATEX-SA-OOS': { category: 'O', label: 'خارج نطاق الضريبة' },
};

export const ITEM_KINDS = { product: 'منتج', service: 'خدمة' } as const;
export type ItemKind = keyof typeof ITEM_KINDS;

export const CUSTOMER_KINDS = { individual: 'فرد', business: 'منشأة' } as const;
export type CustomerKind = keyof typeof CUSTOMER_KINDS;

export const DOC_KINDS = { invoice: 'فاتورة', credit_note: 'إشعار دائن', debit_note: 'إشعار مدين' } as const;
export type DocKind = keyof typeof DOC_KINDS;

/**
 * نوع الفاتورة:
 * - standard: فاتورة ضريبية للمنشآت (B2B)، وفي المرحلة الثانية تُرسل للهيئة قبل تسليمها.
 * - simplified: فاتورة ضريبية مبسطة للأفراد (B2C)، وفي المرحلة الثانية تُبلّغ خلال 24 ساعة.
 * - nontax: فاتورة عادية لجمعية غير مسجلة في الضريبة.
 */
export const DOC_TYPES = { standard: 'فاتورة ضريبية', simplified: 'فاتورة ضريبية مبسطة', nontax: 'فاتورة' } as const;
export type DocType = keyof typeof DOC_TYPES;

/** دورة المستند: مسودة ← بانتظار الإصدار ← صادرة (لا تُعدل ولا تُحذف بعدها، والتصحيح بإشعار) ← محصلة جزئيًا أو بالكامل */
export const DOC_STATUS = {
  draft: 'مسودة', pending: 'بانتظار الإصدار', issued: 'صادرة', partial: 'محصلة جزئيًا', paid: 'محصلة', cancelled: 'ملغاة',
} as const;
export type DocStatus = keyof typeof DOC_STATUS;
/** المستندات الصادرة (لها قيد ورقم في السلسلة) */
export const ISSUED: DocStatus[] = ['issued', 'partial', 'paid'];

/** أسباب الإشعار الدائن أو المدين (يُختار منها أو يُكتب سبب آخر) */
export const NOTE_REASONS = [
  'إرجاع سلع أو إلغاء جزء من الخدمة',
  'خصم بعد الإصدار',
  'تعديل السعر أو الكمية',
  'خطأ في الفاتورة الأصلية',
  'إلغاء التوريد',
  'رسوم إضافية بعد الإصدار',
];

export interface LogEntry { action: string; note: string | null; byName: string; at: string }

/** عنوان وطني سعودي */
export interface NationalAddress {
  street: string | null; buildingNo: string | null; additionalNo: string | null; district: string | null; city: string | null; postalCode: string | null; country: string;
}

/** بيانات السداد البنكي المطبوعة في الفاتورة كما كانت لحظة الإصدار */
export interface PaymentBank { bankName: string | null; accountName: string; iban: string | null }

/** بيانات المشتري كما كانت لحظة الإصدار (لا تتغير بتعديل ملف العميل لاحقًا) */
export interface BuyerSnapshot {
  name: string; kind: CustomerKind; vatNumber: string | null; idType: IdType | null; idNumber: string | null; address: NationalAddress | null; phone: string | null; email: string | null;
}

/** سطر في المستند: المبالغ بعد الخصم وقبل الضريبة */
export interface DocLine {
  id: string;
  itemId: string | null;
  description: string;
  unit: string | null;
  qty: number;
  unitPrice: number;
  /** خصم السطر (مبلغ قبل الضريبة) */
  discount: number;
  /** الصافي الخاضع = الكمية × السعر − الخصم */
  net: number;
  category: VatCategory;
  rate: number;
  /** سبب الإعفاء أو الصفر أو خارج النطاق */
  reasonCode: string | null;
  reasonText: string | null;
  vat: number;
  total: number;
  revenueAccountId: string;
  /** السطر المقابل في الفاتورة الأصلية (للإشعار الدائن) */
  refLineId: string | null;
}

/**
 * شروط الدفع: cash نقدًا عند الإصدار (يستحق يوم الإصدار)، net آجل بعدد أيام من تاريخ الإصدار،
 * installments أقساط متساوية كل عدد من الأشهر يبدأ أولها بعد عدد الأيام.
 */
export const PAYMENT_TERMS = { cash: 'نقدًا عند الإصدار', net: 'آجل بعدد أيام', installments: 'على أقساط' } as const;
export type PaymentTerm = keyof typeof PAYMENT_TERMS;

/** قسط في الفاتورة: يُحسب عند الإصدار من شروط الدفع، والمحصّل يُوزع على الأقساط بالأقدم */
export interface Installment { no: number; dueDate: string; amount: number }

/** تذكير العملاء بالبريد قبل الاستحقاق وبعده */
export interface ReminderSettings { enabled: boolean; beforeDays: number; afterDays: number[] }
export const DEFAULT_REMINDERS: ReminderSettings = { enabled: false, beforeDays: 3, afterDays: [1, 7, 30] };

/** متابعة التحصيل مع العميل */
export const FOLLOWUP_KINDS = {
  call: 'اتصال', visit: 'زيارة', email: 'بريد إلكتروني', whatsapp: 'واتساب', promise: 'وعد بالسداد', note: 'ملاحظة', reminder: 'تذكير آلي',
} as const;
export type FollowupKind = keyof typeof FOLLOWUP_KINDS;

export const QUOTE_STATUS = {
  draft: 'مسودة', sent: 'مرسل للعميل', accepted: 'مقبول', rejected: 'مرفوض', expired: 'منتهي الصلاحية', converted: 'حُوّل لفاتورة', cancelled: 'ملغي',
} as const;
export type QuoteStatus = keyof typeof QUOTE_STATUS;

export const WRITEOFF_STATUS = { pending: 'بانتظار الاعتماد', approved: 'معتمد', rejected: 'مرفوض' } as const;
export type WriteoffStatus = keyof typeof WRITEOFF_STATUS;

/** ملخص الضريبة لكل فئة ونسبة */
export interface VatBreakdown { category: VatCategory; rate: number; reasonCode: string | null; reasonText: string | null; taxable: number; vat: number }

// ---------------- الجداول ----------------

/** إعدادات الفوترة لكل جمعية (صف واحد) */
@Entity('bl_settings')
export class BlSettings {
  @PrimaryColumn({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ type: 'varchar', length: 16, default: 'off' })
  mode!: BillingMode;

  /** اسم البائع كما في السجل الضريبي */
  @Column({ name: 'seller_name', type: 'varchar', length: 250, nullable: true })
  sellerName!: string | null;

  @Column({ name: 'seller_name_en', type: 'varchar', length: 250, nullable: true })
  sellerNameEn!: string | null;

  /** الرقم الضريبي (15 رقمًا يبدأ وينتهي بـ 3) */
  @Column({ name: 'vat_number', type: 'varchar', length: 15, nullable: true })
  vatNumber!: string | null;

  @Column({ name: 'id_type', type: 'varchar', length: 4, nullable: true })
  idType!: IdType | null;

  @Column({ name: 'id_number', type: 'varchar', length: 40, nullable: true })
  idNumber!: string | null;

  @Column({ type: 'jsonb', nullable: true })
  address!: NationalAddress | null;

  /** نسبة الضريبة الأساسية */
  @Column({ name: 'vat_rate', type: 'numeric', precision: 5, scale: 2, transformer: num, default: 15 })
  vatRate!: number;

  /**
   * تاريخ نفاذ التسجيل في ضريبة القيمة المضافة كما في شهادة التسجيل. قبله تصدر الشركة المسجلة فواتير عادية بلا ضريبة
   * (لا تُحصّل ضريبة قبل نفاذ التسجيل)، ومنه تصدر فواتير ضريبية. فارغ: التسجيل نافذ دائمًا.
   */
  @Column({ name: 'vat_effective_from', type: 'date', nullable: true })
  vatEffectiveFrom!: string | null;

  /** الحساب البنكي الذي تظهر بياناته (البنك واسم الحساب والآيبان) في الفاتورة للسداد. من الحسابات البنكية في النظام المالي */
  @Column({ name: 'payment_cash_account_id', type: 'uuid', nullable: true })
  paymentCashAccountId!: string | null;

  @Column({ name: 'receivables_account_id', type: 'uuid', nullable: true })
  receivablesAccountId!: string | null;

  @Column({ name: 'vat_output_account_id', type: 'uuid', nullable: true })
  vatOutputAccountId!: string | null;

  @Column({ name: 'revenue_account_id', type: 'uuid', nullable: true })
  revenueAccountId!: string | null;

  /** تصنيف العملاء في النظام المالي (لإنشاء الشريك المقابل للعميل) */
  @Column({ name: 'customer_category_id', type: 'uuid', nullable: true })
  customerCategoryId!: string | null;

  /** مركز التكلفة الافتراضي لإيرادات المبيعات (اختياري) */
  @Column({ name: 'analytic_id', type: 'uuid', nullable: true })
  analyticId!: string | null;

  @Column({ name: 'payment_days', type: 'int', default: 30 })
  paymentDays!: number;

  /** حساب مصروف الديون المعدومة (لقيد إعدام الدين) */
  @Column({ name: 'bad_debt_account_id', type: 'uuid', nullable: true })
  badDebtAccountId!: string | null;

  /** شرط الدفع الافتراضي للعملاء الجدد والفواتير */
  @Column({ name: 'payment_term', type: 'varchar', length: 14, default: 'net' })
  paymentTerm!: PaymentTerm;

  @Column({ type: 'jsonb', default: () => `'${JSON.stringify(DEFAULT_REMINDERS)}'` })
  reminders!: ReminderSettings;

  /** فصل المُعدّ عن المُصدِر: قرار من نظام الرقابة الداخلية لكل جمعية، ومفعّل افتراضيًا */
  @Column({ name: 'separate_issuer', type: 'boolean', default: true })
  separateIssuer!: boolean;

  /** شروط وملاحظات تطبع أسفل الفاتورة */
  @Column({ type: 'varchar', length: 2000, nullable: true })
  terms!: string | null;

  @Column({ type: 'jsonb', default: () => `'[]'` })
  log!: LogEntry[];

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

/** العملاء (المشترون) */
@Entity('bl_customers')
@Index('UQ_bl_customers_no', ['organizationId', 'customerNo'], { unique: true })
export class BlCustomer {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Index('IDX_bl_customers_org')
  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ name: 'customer_no', type: 'int' })
  customerNo!: number;

  @Column({ type: 'varchar', length: 12, default: 'individual' })
  kind!: CustomerKind;

  @Column({ length: 250 })
  name!: string;

  @Column({ name: 'name_en', type: 'varchar', length: 250, nullable: true })
  nameEn!: string | null;

  @Column({ name: 'vat_number', type: 'varchar', length: 15, nullable: true })
  vatNumber!: string | null;

  @Column({ name: 'id_type', type: 'varchar', length: 4, nullable: true })
  idType!: IdType | null;

  @Column({ name: 'id_number', type: 'varchar', length: 40, nullable: true })
  idNumber!: string | null;

  @Column({ type: 'jsonb', nullable: true })
  address!: NationalAddress | null;

  @Column({ type: 'varchar', length: 20, nullable: true })
  phone!: string | null;

  @Column({ type: 'varchar', length: 200, nullable: true })
  email!: string | null;

  /** الشريك المقابل في النظام المالي (حساب الذمم) */
  @Column({ name: 'partner_id', type: 'uuid', nullable: true })
  partnerId!: string | null;

  /** شروط الدفع الخاصة بالعميل (فارغة = إعدادات الجمعية) */
  @Column({ name: 'payment_term', type: 'varchar', length: 14, nullable: true })
  paymentTerm!: PaymentTerm | null;

  @Column({ name: 'payment_days', type: 'int', nullable: true })
  paymentDays!: number | null;

  /** حد الائتمان: لا تصدر له فاتورة آجلة تتجاوز رصيده المستحق معها هذا الحد (فارغ = بلا حد) */
  @Column({ name: 'credit_limit', type: 'numeric', precision: 16, scale: 2, transformer: num, nullable: true })
  creditLimit!: number | null;

  /** موظف المبيعات المسؤول عن العميل (مستخدم في الجمعية) */
  @Column({ name: 'salesperson_id', type: 'uuid', nullable: true })
  salespersonId!: string | null;

  @Column({ name: 'is_active', default: true })
  isActive!: boolean;

  @Column({ type: 'varchar', length: 1000, nullable: true })
  notes!: string | null;

  @Column({ type: 'jsonb', default: () => `'[]'` })
  log!: LogEntry[];

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

/** الأصناف والخدمات التي تبيعها الشركة */
@Entity('bl_items')
@Index('UQ_bl_items_code', ['organizationId', 'code'], { unique: true })
export class BlItem {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Index('IDX_bl_items_org')
  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ length: 30 })
  code!: string;

  @Column({ length: 250 })
  name!: string;

  @Column({ name: 'name_en', type: 'varchar', length: 250, nullable: true })
  nameEn!: string | null;

  @Column({ type: 'varchar', length: 10, default: 'service' })
  kind!: ItemKind;

  @Column({ type: 'varchar', length: 40, nullable: true })
  unit!: string | null;

  /** سعر الوحدة قبل الضريبة */
  @Column(money('price'))
  price!: number;

  @Column({ name: 'vat_category', type: 'varchar', length: 1, default: 'S' })
  vatCategory!: VatCategory;

  @Column({ name: 'reason_code', type: 'varchar', length: 20, nullable: true })
  reasonCode!: string | null;

  @Column({ name: 'revenue_account_id', type: 'uuid', nullable: true })
  revenueAccountId!: string | null;

  @Column({ name: 'is_active', default: true })
  isActive!: boolean;

  /** سجل التعديلات بالقيم قبل وبعد (السعر والفئة الضريبية والحساب تؤثر على الضريبة والقيود) */
  @Column({ type: 'jsonb', default: () => `'[]'` })
  log!: LogEntry[];

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

/** الفواتير والإشعارات الدائنة والمدينة (رقم واحد مسلسل لكل مستندات الشركة) */
@Entity('bl_documents')
@Index('UQ_bl_documents_no', ['organizationId', 'docNo'], { unique: true })
@Index('IDX_bl_documents_customer', ['organizationId', 'customerId', 'status'])
@Index('IDX_bl_documents_ref', ['organizationId', 'refId'])
@Index('UQ_bl_documents_icv', ['organizationId', 'icv'], { unique: true, where: 'icv IS NOT NULL' })
@Index('UQ_bl_documents_uuid', ['uuid'], { unique: true, where: 'uuid IS NOT NULL' })
@Index('IDX_bl_documents_zatca_queue', ['organizationId', 'zatcaNextAt'], { where: "zatca_status = 'pending'" })
export class BlDocument {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  /** رقم المستند المسلسل (يُحجز عند الإنشاء ولا يُعاد استخدامه) */
  @Column({ name: 'doc_no', type: 'int' })
  docNo!: number;

  @Column({ type: 'varchar', length: 12, default: 'invoice' })
  kind!: DocKind;

  @Column({ name: 'doc_type', type: 'varchar', length: 12 })
  docType!: DocType;

  /** المعرّف الفريد للمستند (UUID) يُسند عند الإصدار */
  @Column({ type: 'uuid', nullable: true })
  uuid!: string | null;

  /** عداد المستندات الصادرة (لا ينقطع ولا يُعاد ضبطه) */
  @Column({ type: 'int', nullable: true })
  icv!: number | null;

  @Column({ name: 'customer_id', type: 'uuid', nullable: true })
  customerId!: string | null;

  /** بيانات المشتري لحظة الإصدار (أو المسودة) */
  @Column({ type: 'jsonb', nullable: true })
  buyer!: BuyerSnapshot | null;

  /** الفاتورة الأصلية (للإشعار الدائن أو المدين) */
  @Column({ name: 'ref_id', type: 'uuid', nullable: true })
  refId!: string | null;

  /** سبب الإشعار */
  @Column({ type: 'varchar', length: 500, nullable: true })
  reason!: string | null;

  @Column({ name: 'issue_date', type: 'date' })
  issueDate!: string;

  /** تاريخ التوريد (إن اختلف عن تاريخ الإصدار) */
  @Column({ name: 'supply_date', type: 'date', nullable: true })
  supplyDate!: string | null;

  @Column({ name: 'due_date', type: 'date', nullable: true })
  dueDate!: string | null;

  @Column({ type: 'jsonb', default: () => `'[]'` })
  lines!: DocLine[];

  @Column({ type: 'jsonb', default: () => `'[]'` })
  breakdown!: VatBreakdown[];

  @Column({ name: 'payment_term', type: 'varchar', length: 14, default: 'net' })
  paymentTerm!: PaymentTerm;

  /** أيام السداد للآجل، أو أيام القسط الأول للأقساط */
  @Column({ name: 'payment_days', type: 'int', default: 30 })
  paymentDays!: number;

  @Column({ name: 'installment_count', type: 'int', default: 1 })
  installmentCount!: number;

  /** الأشهر بين قسط وآخر */
  @Column({ name: 'installment_months', type: 'int', default: 1 })
  installmentMonths!: number;

  /** جدول الأقساط (يُثبت عند الإصدار من تاريخه) */
  @Column({ type: 'jsonb', default: () => `'[]'` })
  installments!: Installment[];

  /** موظف المبيعات (للمستهدفات وتقارير المبيعات) */
  @Column({ name: 'salesperson_id', type: 'uuid', nullable: true })
  salespersonId!: string | null;

  @Column({ name: 'salesperson_name', type: 'varchar', length: 200, nullable: true })
  salespersonName!: string | null;

  /** عرض السعر الذي حُوّل لهذه الفاتورة */
  @Column({ name: 'quotation_id', type: 'uuid', nullable: true })
  quotationId!: string | null;

  /** مجموع الكمية × السعر قبل الخصم */
  @Column(money('gross'))
  gross!: number;

  @Column(money('discount'))
  discount!: number;

  /** الصافي قبل الضريبة */
  @Column(money('taxable'))
  taxable!: number;

  @Column(money('vat'))
  vat!: number;

  @Column(money('total'))
  total!: number;

  @Column({ type: 'varchar', length: 10, default: 'draft' })
  status!: DocStatus;

  /** مركز التكلفة لإيرادات المستند (اختياري) */
  @Column({ name: 'analytic_id', type: 'uuid', nullable: true })
  analyticId!: string | null;

  /** نص رمز QR (TLV بترميز Base64) */
  @Column({ type: 'text', nullable: true })
  qr!: string | null;

  /** وضع الشركة وقت الإصدار */
  @Column({ name: 'issued_mode', type: 'varchar', length: 16, nullable: true })
  issuedMode!: BillingMode | null;

  /** بيانات البائع لحظة الإصدار */
  @Column({ type: 'jsonb', nullable: true })
  seller!: { name: string; nameEn: string | null; vatNumber: string | null; idType: IdType | null; idNumber: string | null; address: NationalAddress | null; bank?: PaymentBank | null } | null;

  @Column({ name: 'entry_id', type: 'uuid', nullable: true })
  entryId!: string | null;

  /** المحصّل بسندات القبض المعتمدة */
  @Column(money('paid_amount'))
  paidAmount!: number;

  /** مجموع الإشعارات الدائنة الصادرة على الفاتورة */
  @Column(money('credited_amount'))
  creditedAmount!: number;

  /** مجموع الإشعارات المدينة الصادرة على الفاتورة */
  @Column(money('debited_amount'))
  debitedAmount!: number;

  /** المعدوم من الدين بقيد معتمد */
  @Column(money('written_off_amount'))
  writtenOffAmount!: number;

  /** آخر تذكير آلي أُرسل للعميل عن هذه الفاتورة (يمنع التكرار) */
  @Column({ name: 'reminders_sent', type: 'jsonb', default: () => `'[]'` })
  remindersSent!: string[];

  @Column({ type: 'varchar', length: 2000, nullable: true })
  notes!: string | null;

  @Column({ name: 'return_reason', type: 'varchar', length: 1000, nullable: true })
  returnReason!: string | null;

  @Column({ name: 'created_by_id', type: 'uuid', nullable: true })
  createdById!: string | null;

  @Column({ name: 'created_by_name', type: 'varchar', length: 200 })
  createdByName!: string;

  /** كل من عدّل المستند أو أرسله (لا يصدره أحد منهم: فصل المهام) */
  @Column({ name: 'editor_ids', type: 'jsonb', default: () => `'[]'` })
  editorIds!: string[];

  @Column({ name: 'issued_by_id', type: 'uuid', nullable: true })
  issuedById!: string | null;

  @Column({ name: 'issued_by_name', type: 'varchar', length: 200, nullable: true })
  issuedByName!: string | null;

  /** بصمة المستند (SHA-256) في ملف الفاتورة الإلكترونية الموقّع (المرحلة الثانية) */
  @Column({ name: 'invoice_hash', type: 'varchar', length: 100, nullable: true })
  invoiceHash!: string | null;

  /** بصمة المستند السابق في سلسلة الشركة (PIH) */
  @Column({ type: 'varchar', length: 100, nullable: true })
  pih!: string | null;

  /** ملف الفاتورة الإلكترونية الموقّع (UBL 2.1). لا يُعدّل بعد الإصدار */
  @Column({ type: 'text', nullable: true })
  xml!: string | null;

  /** بيئة الشهادة التي وُقّع بها المستند (المطورين أو المحاكاة أو الإنتاج) */
  @Column({ name: 'signed_env', type: 'varchar', length: 12, nullable: true })
  signedEnv!: ZatcaEnv | null;

  /** حالة الإرسال للمنصة: انظر ZATCA_SEND_STATUS */
  @Column({ name: 'zatca_status', type: 'varchar', length: 16, nullable: true })
  zatcaStatus!: ZatcaSendStatus | null;

  /** آخر رد من المنصة (الحالة والتحذيرات والأخطاء) */
  @Column({ name: 'zatca_response', type: 'jsonb', nullable: true })
  zatcaResponse!: ZatcaResponse | null;

  /** النسخة المختومة من المنصة بعد التخليص (الفاتورة الضريبية): هي النسخة النظامية التي تُسلّم للعميل */
  @Column({ name: 'cleared_xml', type: 'text', nullable: true })
  clearedXml!: string | null;

  @Column({ name: 'zatca_attempts', type: 'int', default: 0 })
  zatcaAttempts!: number;

  /** موعد المحاولة التالية لإرسال المستند المعلق */
  @Column({ name: 'zatca_next_at', type: 'timestamptz', nullable: true })
  zatcaNextAt!: Date | null;

  @Column({ name: 'zatca_sent_at', type: 'timestamptz', nullable: true })
  zatcaSentAt!: Date | null;

  /** وقت الإصدار الفعلي (يظهر في رمز QR) */
  @Column({ name: 'issued_at', type: 'timestamptz', nullable: true })
  issuedAt!: Date | null;

  @Column({ type: 'jsonb', default: () => `'[]'` })
  log!: LogEntry[];

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

/**
 * حالة إرسال المستند للمنصة:
 * not_sent موقّع قبل تفعيل الإرسال، clearing فاتورة ضريبية موقّعة محجوزة للتخليص (لم تصدر بعد)، pending في طابور الإرسال، cleared خُلّص (الضريبية)، reported أُبلغ عنه (المبسطة)،
 * rejected رفضته المنصة (يُصحح بإشعار دائن ومستند جديد)، skipped موقّع بشهادة بيئة تجريبية فلا يُرسل.
 */
export const ZATCA_SEND_STATUS = {
  not_sent: 'لم يُرسل', clearing: 'جارٍ التخليص', pending: 'بانتظار الإرسال', cleared: 'مُخلّصة من المنصة', reported: 'مُبلّغ عنها', rejected: 'رفضتها المنصة', skipped: 'تجريبية (لا تُرسل)',
} as const;
export type ZatcaSendStatus = keyof typeof ZATCA_SEND_STATUS;
export interface ZatcaResponse { httpStatus: number; status: string | null; warnings: string[]; errors: string[]; at: string }

export const ZATCA_ENVS = { sandbox: 'بيئة المطورين (للتجربة الفنية)', simulation: 'بيئة المحاكاة (لتجربة الشركة قبل الإنتاج)', production: 'بيئة الإنتاج (الفواتير النظامية)' } as const;
export type ZatcaEnv = keyof typeof ZATCA_ENVS;
/**
 * مراحل الربط: none لم يبدأ ← compliance صدرت شهادة الامتثال ← checked نجحت فحوص الامتثال ← production صدرت شهادة الإنتاج.
 */
export const ZATCA_STAGES = { none: 'لم يبدأ الربط', compliance: 'صدرت شهادة الامتثال', checked: 'نجحت فحوص الامتثال', production: 'مربوطة: صدرت شهادة الإنتاج' } as const;
export type ZatcaStage = keyof typeof ZATCA_STAGES;
export interface ZatcaCheck { label: string; kind: DocKind; docType: DocType; status: string; ok: boolean; messages: string[] }

/** ربط الشركة بمنصة «فاتورة» (صف واحد لكل جمعية). الأسرار تُحفظ مشفرة ولا تُعاد في أي استجابة */
@Entity('bl_zatca')
export class BlZatca {
  @PrimaryColumn({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ type: 'varchar', length: 12, default: 'simulation' })
  env!: ZatcaEnv;

  @Column({ type: 'varchar', length: 12, default: 'none' })
  stage!: ZatcaStage;

  /** الرقم التسلسلي لوحدة الإصدار (1-اسم الحل|2-الإصدار|3-معرّف فريد) */
  @Column({ name: 'egs_serial', type: 'varchar', length: 120, nullable: true })
  egsSerial!: string | null;

  @Column({ name: 'common_name', type: 'varchar', length: 120, nullable: true })
  commonName!: string | null;

  /** المفتاح الخاص (مشفر) */
  @Column({ name: 'private_key_enc', type: 'text', nullable: true })
  privateKeyEnc!: string | null;

  @Column({ type: 'text', nullable: true })
  csr!: string | null;

  @Column({ name: 'compliance_cert', type: 'text', nullable: true })
  complianceCert!: string | null;

  @Column({ name: 'compliance_secret_enc', type: 'text', nullable: true })
  complianceSecretEnc!: string | null;

  @Column({ name: 'compliance_request_id', type: 'varchar', length: 60, nullable: true })
  complianceRequestId!: string | null;

  @Column({ name: 'production_cert', type: 'text', nullable: true })
  productionCert!: string | null;

  @Column({ name: 'production_secret_enc', type: 'text', nullable: true })
  productionSecretEnc!: string | null;

  @Column({ name: 'cert_expires_at', type: 'timestamptz', nullable: true })
  certExpiresAt!: Date | null;

  /** نتائج فحوص الامتثال الأخيرة */
  @Column({ type: 'jsonb', default: () => `'[]'` })
  checks!: ZatcaCheck[];

  /** بصمة آخر مستند موقّع في سلسلة الشركة (PIH للمستند التالي) */
  @Column({ name: 'last_hash', type: 'varchar', length: 100, nullable: true })
  lastHash!: string | null;

  @Column({ name: 'last_error', type: 'varchar', length: 2000, nullable: true })
  lastError!: string | null;

  @Column({ type: 'jsonb', default: () => `'[]'` })
  log!: LogEntry[];

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

/** متابعات التحصيل: اتصال أو زيارة أو وعد بالسداد أو تذكير آلي، على العميل أو فاتورة منه */
@Entity('bl_followups')
@Index('IDX_bl_followups_customer', ['organizationId', 'customerId', 'createdAt'])
@Index('IDX_bl_followups_next', ['organizationId', 'nextDate'])
export class BlFollowup {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ name: 'customer_id', type: 'uuid' })
  customerId!: string;

  @Column({ name: 'document_id', type: 'uuid', nullable: true })
  documentId!: string | null;

  @Column({ type: 'varchar', length: 12 })
  kind!: FollowupKind;

  @Column({ type: 'varchar', length: 1000 })
  note!: string;

  /** وعد السداد: التاريخ والمبلغ */
  @Column({ name: 'promise_date', type: 'date', nullable: true })
  promiseDate!: string | null;

  @Column({ name: 'promise_amount', type: 'numeric', precision: 16, scale: 2, transformer: num, nullable: true })
  promiseAmount!: number | null;

  /** موعد المتابعة التالية */
  @Column({ name: 'next_date', type: 'date', nullable: true })
  nextDate!: string | null;

  /** أُغلقت المتابعة (تمت أو لم تعد لازمة) */
  @Column({ name: 'done', default: false })
  done!: boolean;

  @Column({ name: 'created_by_id', type: 'uuid', nullable: true })
  createdById!: string | null;

  @Column({ name: 'created_by_name', type: 'varchar', length: 200 })
  createdByName!: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}

/** طلبات إعدام الديون: يطلبها موظف ويعتمدها آخر، فيُنشأ قيدها (مصروف الديون المعدومة مقابل الذمم) */
@Entity('bl_writeoffs')
@Index('IDX_bl_writeoffs_doc', ['organizationId', 'documentId'])
export class BlWriteoff {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ name: 'document_id', type: 'uuid' })
  documentId!: string;

  @Column({ type: 'numeric', precision: 16, scale: 2, transformer: num })
  amount!: number;

  @Column({ type: 'varchar', length: 1000 })
  reason!: string;

  @Column({ type: 'varchar', length: 10, default: 'pending' })
  status!: WriteoffStatus;

  @Column({ name: 'requested_by_id', type: 'uuid' })
  requestedById!: string;

  @Column({ name: 'requested_by_name', type: 'varchar', length: 200 })
  requestedByName!: string;

  @Column({ name: 'decided_by_id', type: 'uuid', nullable: true })
  decidedById!: string | null;

  @Column({ name: 'decided_by_name', type: 'varchar', length: 200, nullable: true })
  decidedByName!: string | null;

  @Column({ name: 'decision_note', type: 'varchar', length: 1000, nullable: true })
  decisionNote!: string | null;

  @Column({ name: 'decided_at', type: 'timestamptz', nullable: true })
  decidedAt!: Date | null;

  @Column({ name: 'entry_id', type: 'uuid', nullable: true })
  entryId!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}

/** عروض الأسعار: تُعدّ وترسل للعميل، وعند قبولها تتحول لمسودة فاتورة بضغطة */
@Entity('bl_quotations')
@Index('UQ_bl_quotations_no', ['organizationId', 'quoteNo'], { unique: true })
@Index('IDX_bl_quotations_customer', ['organizationId', 'customerId'])
export class BlQuotation {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ name: 'quote_no', type: 'int' })
  quoteNo!: number;

  @Column({ name: 'customer_id', type: 'uuid', nullable: true })
  customerId!: string | null;

  /** اسم العميل المحتمل إن لم يكن مسجلًا */
  @Column({ name: 'buyer_name', type: 'varchar', length: 250, nullable: true })
  buyerName!: string | null;

  @Column({ name: 'quote_date', type: 'date' })
  quoteDate!: string;

  @Column({ name: 'valid_until', type: 'date' })
  validUntil!: string;

  @Column({ name: 'doc_type', type: 'varchar', length: 12 })
  docType!: DocType;

  @Column({ type: 'jsonb', default: () => `'[]'` })
  lines!: DocLine[];

  @Column({ type: 'jsonb', default: () => `'[]'` })
  breakdown!: VatBreakdown[];

  @Column(money('gross'))
  gross!: number;

  @Column(money('discount'))
  discount!: number;

  @Column(money('taxable'))
  taxable!: number;

  @Column(money('vat'))
  vat!: number;

  @Column(money('total'))
  total!: number;

  @Column({ name: 'payment_term', type: 'varchar', length: 14, default: 'net' })
  paymentTerm!: PaymentTerm;

  @Column({ name: 'payment_days', type: 'int', default: 30 })
  paymentDays!: number;

  @Column({ name: 'installment_count', type: 'int', default: 1 })
  installmentCount!: number;

  @Column({ name: 'installment_months', type: 'int', default: 1 })
  installmentMonths!: number;

  @Column({ name: 'salesperson_id', type: 'uuid', nullable: true })
  salespersonId!: string | null;

  @Column({ name: 'salesperson_name', type: 'varchar', length: 200, nullable: true })
  salespersonName!: string | null;

  @Column({ type: 'varchar', length: 10, default: 'draft' })
  status!: QuoteStatus;

  @Column({ name: 'invoice_id', type: 'uuid', nullable: true })
  invoiceId!: string | null;

  @Column({ type: 'varchar', length: 2000, nullable: true })
  notes!: string | null;

  @Column({ type: 'jsonb', default: () => `'[]'` })
  log!: LogEntry[];

  @Column({ name: 'created_by_id', type: 'uuid', nullable: true })
  createdById!: string | null;

  @Column({ name: 'created_by_name', type: 'varchar', length: 200 })
  createdByName!: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

/** مستهدفات المبيعات والتحصيل الشهرية لكل موظف (user_id) أو للجمعية كلها (user_id فارغ) */
@Entity('bl_targets')
@Index('UQ_bl_targets', ['organizationId', 'year', 'month', 'userKey'], { unique: true })
export class BlTarget {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ type: 'int' })
  year!: number;

  @Column({ type: 'int' })
  month!: number;

  @Column({ name: 'user_id', type: 'uuid', nullable: true })
  userId!: string | null;

  /** مفتاح الفهرس الفريد (معرّف الموظف أو «org» للجمعية كلها) لأن القيم الفارغة لا تتكرر في الفهرس */
  @Column({ name: 'user_key', type: 'varchar', length: 40 })
  userKey!: string;

  @Column(money('sales_target'))
  salesTarget!: number;

  @Column(money('collection_target'))
  collectionTarget!: number;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

export const BILLING_ENTITIES = [BlSettings, BlCustomer, BlItem, BlDocument, BlZatca, BlFollowup, BlWriteoff, BlQuotation, BlTarget];
