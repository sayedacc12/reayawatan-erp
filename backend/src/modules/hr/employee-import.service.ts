import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import { createHash } from 'crypto';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import ExcelJS from 'exceljs';
import { DataSource, In } from 'typeorm';
import { OrgUser } from '../../core/auth/decorators';
import { cellText, findSheet, isYes, loadXlsx, parseDate, readSheet, SheetCol } from '../../core/files/xlsx-sheets';
import { LookupsService } from '../../core/lookups/lookups.service';
import { ContractType, EmploymentKind, HrEmployee, HrJob, HrUnit, PayBasis, QiwaStatus } from './entities/hr.entity';
import { EmployeeDto } from './hr.dto';
import { HrCore } from './hr-core.service';
import { PeopleService } from './people.service';

const SHEET = 'بيانات الموظفين';
const MAX_ROWS = 300;
/** سطر العناوين: النموذج فيه سطر للأقسام فوقه، وسطر إرشادات تحته */
const HEADER_ROW = 2;

const GENDER: Record<string, 'male' | 'female'> = { 'ذكر': 'male', 'أنثى': 'female', 'انثى': 'female' };
const ID_TYPES = ['هوية وطنية', 'إقامة'];
const KIND: Record<string, EmploymentKind> = { 'موظف على الرواتب': 'staff', 'متعاون بعقد تعاون': 'contractor' };
const CONTRACT: Record<string, ContractType> = { 'محدد المدة': 'fixed', 'غير محدد المدة': 'indefinite', 'دوام جزئي': 'part_time', 'مؤقت / موسمي': 'temporary' };
const QIWA: Record<string, QiwaStatus> = { 'موثق': 'documented', 'موثّق': 'documented', 'قيد التوثيق': 'pending', 'غير موثق': 'not_documented', 'غير موثّق': 'not_documented' };
const BASIS: Record<string, PayBasis> = { 'مبلغ شهري': 'monthly', 'باليوم': 'daily', 'بالساعة': 'hourly', 'بالمهمة': 'task', 'متطوع بلا أجر': 'volunteer' };

/** أعمدة النموذج: القسم الأول يعبئه الموظف، والثاني إدارة الجمعية */
const COLS: (SheetCol & { owner: 'e' | 'a'; hint: string; listKey?: string; fmt?: 'date' | 'text' | 'money' })[] = [
  { key: 'fullName', label: 'الاسم الكامل (رباعي)', required: true, width: 30, owner: 'e', hint: 'كما في الهوية', fmt: 'text' },
  { key: 'idType', label: 'نوع الهوية', required: true, width: 14, owner: 'e', hint: 'اختر من القائمة', listKey: 'idType' },
  { key: 'nationalId', label: 'رقم الهوية أو الإقامة', required: true, width: 18, owner: 'e', hint: '10 أرقام: الهوية تبدأ بـ1 والإقامة بـ2', fmt: 'text' },
  { key: 'idExpiry', label: 'تاريخ انتهاء الهوية أو الإقامة', width: 18, owner: 'e', hint: 'ميلادي: 2028-05-30', fmt: 'date' },
  { key: 'nationality', label: 'الجنسية', required: true, width: 16, owner: 'e', hint: 'اختر من القائمة', listKey: 'nationality' },
  { key: 'gender', label: 'الجنس', required: true, width: 10, owner: 'e', hint: 'اختر من القائمة', listKey: 'gender' },
  { key: 'birthDate', label: 'تاريخ الميلاد', width: 16, owner: 'e', hint: 'ميلادي: 1990-01-15', fmt: 'date' },
  { key: 'phone', label: 'رقم الجوال', required: true, width: 15, owner: 'e', hint: '10 أرقام يبدأ بـ05', fmt: 'text' },
  { key: 'email', label: 'البريد الإلكتروني', required: true, width: 28, owner: 'e', hint: 'للدخول إلى النظام', fmt: 'text' },
  { key: 'passportExpiry', label: 'تاريخ انتهاء الجواز', width: 16, owner: 'e', hint: 'ميلادي، لغير السعودي', fmt: 'date' },
  { key: 'iban', label: 'رقم الآيبان', width: 30, owner: 'e', hint: 'SA ثم 22 رقمًا (24 خانة)', fmt: 'text' },
  { key: 'gosiNumber', label: 'رقم المشترك في التأمينات', width: 18, owner: 'e', hint: 'أرقام فقط، إن وجد', fmt: 'text' },
  { key: 'gosiFirst', label: 'تاريخ أول تسجيل في التأمينات', width: 18, owner: 'e', hint: 'ميلادي، إن وجد', fmt: 'date' },
  { key: 'job', label: 'الوظيفة', required: true, width: 30, owner: 'a', hint: 'اختر من القائمة', listKey: 'job' },
  { key: 'unit', label: 'الإدارة', width: 30, owner: 'a', hint: 'تؤخذ من الوظيفة، ويمكن اختيار غيرها', listKey: 'unit' },
  { key: 'kind', label: 'نوع العلاقة', required: true, width: 20, owner: 'a', hint: 'اختر من القائمة', listKey: 'kind' },
  { key: 'payBasis', label: 'أساس أجر المتعاون', width: 18, owner: 'a', hint: 'للمتعاون فقط', listKey: 'payBasis' },
  { key: 'payRate', label: 'أجر المتعاون (ريال)', width: 15, owner: 'a', hint: 'للمتعاون فقط', fmt: 'money' },
  { key: 'hireDate', label: 'تاريخ المباشرة', required: true, width: 15, owner: 'a', hint: 'ميلادي', fmt: 'date' },
  { key: 'contractType', label: 'نوع العقد', required: true, width: 16, owner: 'a', hint: 'اختر من القائمة', listKey: 'contract' },
  { key: 'contractStart', label: 'تاريخ بداية العقد', required: true, width: 15, owner: 'a', hint: 'ميلادي', fmt: 'date' },
  { key: 'contractEnd', label: 'تاريخ نهاية العقد', width: 15, owner: 'a', hint: 'للعقد محدد المدة', fmt: 'date' },
  { key: 'probationEnd', label: 'تاريخ نهاية فترة التجربة', width: 16, owner: 'a', hint: 'ميلادي، إن وجد', fmt: 'date' },
  { key: 'qiwa', label: 'حالة التوثيق في قوى', required: true, width: 16, owner: 'a', hint: 'اختر من القائمة', listKey: 'qiwa' },
  { key: 'basic', label: 'الراتب الأساسي (ريال)', width: 15, owner: 'a', hint: 'للموظف على الرواتب', fmt: 'money' },
  { key: 'housing', label: 'بدل السكن (ريال)', width: 14, owner: 'a', hint: 'رقم، إن وجد', fmt: 'money' },
  { key: 'transport', label: 'بدل النقل (ريال)', width: 14, owner: 'a', hint: 'رقم، إن وجد', fmt: 'money' },
  { key: 'exempt', label: 'معفى من البصمة', width: 12, owner: 'a', hint: 'نعم أو لا', listKey: 'yesNo' },
  { key: 'notes', label: 'ملاحظات', width: 30, owner: 'a', hint: '' },
];

export interface EmpImportIssue { row: number | null; label: string | null; messages: string[] }
export interface EmpImportResult {
  mode: 'check' | 'apply'; ok: boolean;
  employees: { row: number; fullName: string; jobTitle: string; kind: string; status: 'new' | 'exists'; linkedUser: { fullName: string; email: string } | null }[];
  errors: EmpImportIssue[]; warnings: EmpImportIssue[];
}

const digits = (s: string) => s.replace(/[٠-٩]/g, (c) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(c))).replace(/[\s‎‏-]/g, '');
const norm = (s: string) => s.trim().replace(/\s+/g, ' ');
/** مبلغ بخانتين عشريتين، أو null إن كان فارغًا، أو NaN إن كان غير صحيح */
function money(s: string): number | null {
  const t = s.replace(/[,\s]/g, '').replace(/[٠-٩]/g, (c) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(c)));
  if (!t) return null;
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return NaN;
  return Number(t);
}

async function dtoErrors(plain: object): Promise<string[]> {
  const errs = await validate(plainToInstance(EmployeeDto, plain), { whitelist: true, forbidNonWhitelisted: true });
  const out: string[] = [];
  const walk = (es: typeof errs) => es.forEach((e) => { out.push(...Object.values(e.constraints ?? {})); if (e.children?.length) walk(e.children); });
  walk(errs);
  return [...new Set(out)];
}

/**
 * استيراد الموظفين من Excel: نموذج يُنزَّل من النظام بقوائم الوظائف والجنسيات، يعبئه الموظف بياناته
 * والإدارة العقد والراتب، ثم يُفحص ويُحفظ كله أو لا شيء. صاحب رقم الهوية المسجل مسبقًا يُتخطى ولا يتغير.
 * ويُربط الموظف بحساب دخوله إن وُجد في الجمعية حساب نشط بالبريد نفسه غير مربوط بموظف آخر وليس مدير نظام الجمعية،
 * ويظهر الحساب المطابق في تقرير الفحص قبل الحفظ، ويُسجل كل استيراد (من ومتى والملف ومن أُضيف وما رُبط).
 */
@Injectable()
export class EmployeeImportService {
  constructor(
    private readonly db: DataSource,
    private readonly core: HrCore,
    private readonly people: PeopleService,
    private readonly lookups: LookupsService,
  ) {}

  private async context(org: string) {
    const [jobs, units, nationalities] = await Promise.all([
      this.db.getRepository(HrJob).find({ where: { organizationId: org }, order: { title: 'ASC' } }),
      this.db.getRepository(HrUnit).find({ where: { organizationId: org }, order: { name: 'ASC' } }),
      this.lookups.nationalities(org),
    ]);
    return { jobs, units, nationalities };
  }

  async template(actor: OrgUser) {
    const ctx = await this.context(actor.organizationId);
    const wb = new ExcelJS.Workbook();
    const help = wb.addWorksheet('التعليمات', { views: [{ rightToLeft: true }] });
    help.columns = [{ width: 110 }];
    [
      'نموذج بيانات الموظفين',
      '1. اكتب بيانات كل موظف في صف واحد في ورقة «بيانات الموظفين»، بدءًا من الصف الرابع.',
      '2. القسم الأخضر يعبئه الموظف نفسه، والقسم البني تعبئه إدارة الجمعية. الحقول التي بجانبها * إلزامية.',
      '3. اختر من القوائم المنسدلة، واكتب التواريخ بالميلادي بالشكل 2026-12-31، والأرقام بالأرقام الإنجليزية بلا مسافات.',
      '4. اختر «نوع الهوية» قبل رقمها: الهوية الوطنية تبدأ بـ1، والإقامة تبدأ بـ2.',
      '5. الموظف على الرواتب: اكتب راتبه الأساسي وبدلاته. المتعاون: اختر أساس أجره واكتب قيمته، أو «متطوع بلا أجر».',
      '6. البريد الإلكتروني يربط الموظف بحساب دخوله في النظام إن وُجد حساب بالبريد نفسه.',
      '7. يُفحص الملف أولًا ويظهر تقرير بالأخطاء، ولا يُحفظ شيء حتى توافق. والموظف المسجل برقم هويته لا يتكرر ولا يتغير.',
    ].forEach((t, i) => { const r = help.addRow([t]); r.alignment = { wrapText: true }; if (i === 0) r.font = { bold: true, size: 14 }; });

    const lists = wb.addWorksheet('القوائم', { state: 'hidden' });
    const listData: Record<string, string[]> = {
      idType: ID_TYPES, nationality: ctx.nationalities, gender: Object.keys(GENDER).filter((x) => x !== 'انثى'), job: ctx.jobs.map((j) => j.title),
      unit: ctx.units.map((u) => u.name), kind: Object.keys(KIND), payBasis: Object.keys(BASIS), contract: Object.keys(CONTRACT),
      qiwa: ['موثق', 'قيد التوثيق', 'غير موثق'], yesNo: ['نعم', 'لا'],
    };
    const ranges: Record<string, string> = {};
    Object.entries(listData).forEach(([k, items], i) => {
      const col = i + 1;
      lists.getCell(1, col).value = k;
      items.forEach((v, r) => { lists.getCell(r + 2, col).value = v; });
      const letter = lists.getColumn(col).letter;
      ranges[k] = `'القوائم'!$${letter}$2:$${letter}$${Math.max(2, items.length + 1)}`;
    });

    const ws = wb.addWorksheet(SHEET, { views: [{ rightToLeft: true, state: 'frozen', xSplit: 1, ySplit: 3 }] });
    const emp = COLS.filter((c) => c.owner === 'e').length;
    const fill = (argb: string) => ({ type: 'pattern' as const, pattern: 'solid' as const, fgColor: { argb } });
    ws.mergeCells(1, 1, 1, emp);
    ws.mergeCells(1, emp + 1, 1, COLS.length);
    ws.getCell(1, 1).value = 'القسم الأول: يعبئه الموظف';
    ws.getCell(1, emp + 1).value = 'القسم الثاني: تعبئه إدارة الجمعية';
    for (const c of [ws.getCell(1, 1), ws.getCell(1, emp + 1)]) {
      c.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 12 };
      c.alignment = { horizontal: 'center', vertical: 'middle' };
    }
    ws.getCell(1, 1).fill = fill('FF1F6F4A');
    ws.getCell(1, emp + 1).fill = fill('FF8A5A00');
    COLS.forEach((c, i) => {
      const col = i + 1;
      ws.getColumn(col).width = c.width ?? 16;
      const h = ws.getCell(HEADER_ROW, col);
      h.value = c.required ? `${c.label} *` : c.label;
      h.font = { bold: true, color: { argb: 'FFFFFFFF' } };
      h.fill = fill(c.owner === 'e' ? 'FF1F6F4A' : 'FF8A5A00');
      h.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
      const t = ws.getCell(HEADER_ROW + 1, col);
      t.value = c.hint;
      t.font = { italic: true, size: 9, color: { argb: 'FF555555' } };
      t.fill = fill(c.owner === 'e' ? 'FFE8F4EE' : 'FFFBF1DE');
      t.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
      for (let r = HEADER_ROW + 2; r <= HEADER_ROW + 1 + 60; r++) {
        const cell = ws.getCell(r, col);
        if (c.fmt === 'text') cell.numFmt = '@';
        if (c.fmt === 'date') cell.numFmt = 'yyyy-mm-dd';
        if (c.fmt === 'money') cell.numFmt = '#,##0.00';
        if (c.listKey) cell.dataValidation = { type: 'list', allowBlank: true, formulae: [ranges[c.listKey]], showErrorMessage: true, errorTitle: 'اختيار غير صحيح', error: 'اختر قيمة من القائمة المنسدلة' };
      }
    });
    ws.getRow(HEADER_ROW).height = 40;
    ws.getRow(HEADER_ROW + 1).height = 30;
    return Buffer.from(await wb.xlsx.writeBuffer());
  }

  async import(actor: OrgUser, file: Express.Multer.File | undefined, mode: string): Promise<EmpImportResult> {
    if (mode !== 'check' && mode !== 'apply') throw new BadRequestException('وضع الاستيراد غير صحيح');
    const wb = await loadXlsx(file);
    const ws = findSheet(wb, SHEET);
    if (!ws) throw new BadRequestException(`الملف لا يحتوي ورقة «${SHEET}». نزّل النموذج من النظام`);
    const org = actor.organizationId;
    // النموذج القديم بلا سطر أقسام: العناوين في السطر الأول
    const headerRow = cellText(ws.getCell(1, 1).value).startsWith('الاسم الكامل') ? 1 : HEADER_ROW;
    const ctx = await this.context(org);
    const allowances = new Map((await this.core.allowanceTypes(org)).filter((t) => !t.isSystem).map((t) => [t.code, t]));
    const out: EmpImportResult = { mode: mode as 'check' | 'apply', ok: false, employees: [], errors: [], warnings: [] };
    const parsed: { row: number; dto: EmployeeDto; jobTitle: string }[] = [];
    const ids = new Set<string>();
    const emails = new Set<string>();
    for (const { row, v } of readSheet(ws, COLS, MAX_ROWS, SHEET, headerRow)) {
      // سطر الإرشادات تحت العناوين
      if (v.fullName === 'كما في الهوية') continue;
      const m: string[] = [];
      const fullName = norm(v.fullName);
      const label = fullName || `الصف ${row}`;
      const nationalId = digits(v.nationalId);
      if (!ID_TYPES.includes(v.idType)) m.push('نوع الهوية: هوية وطنية أو إقامة');
      else if (nationalId && nationalId[0] !== (v.idType === 'إقامة' ? '2' : '1')) m.push(v.idType === 'إقامة' ? 'رقم الإقامة يبدأ بـ 2' : 'رقم الهوية الوطنية يبدأ بـ 1');
      if (nationalId && ids.has(nationalId)) m.push('رقم الهوية مكرر في الملف');
      ids.add(nationalId);
      const nationality = norm(v.nationality);
      if (nationality && !ctx.nationalities.includes(nationality)) m.push(`الجنسية «${nationality}» ليست في قائمة الجنسيات بإعدادات الجمعية`);
      const isSaudi = nationality === 'سعودي' || nationality === 'سعودية';
      if (nationality && isSaudi !== (v.idType === 'هوية وطنية')) m.push(isSaudi ? 'السعودي نوع هويته «هوية وطنية»' : 'غير السعودي نوع هويته «إقامة»');
      const gender = GENDER[v.gender];
      if (!gender) m.push('الجنس: ذكر أو أنثى');
      const job = ctx.jobs.find((j) => norm(j.title) === norm(v.job));
      if (!job) m.push(`الوظيفة «${v.job}» غير موجودة في الهيكل. أضفها من «الوظائف» أو اختر من القائمة`);
      let unitId: string | null = job?.unitId ?? null;
      if (v.unit) {
        const unit = ctx.units.find((u) => norm(u.name) === norm(v.unit));
        // عمود الإدارة يُملأ تلقائيًا من الوظيفة في النموذج، فالاسم غير الموجود لا يوقف الصف ويُعتمد قسم الوظيفة
        if (!unit) out.warnings.push({ row, label: fullName || null, messages: [`الإدارة «${v.unit}» غير موجودة في الهيكل، فسيُسجل في إدارة وظيفته`] });
        else unitId = unit.id;
      }
      const kind = KIND[v.kind];
      if (!kind) m.push('نوع العلاقة: موظف على الرواتب أو متعاون بعقد تعاون');
      const contractType = CONTRACT[v.contractType];
      if (!contractType) m.push(`نوع العقد: ${Object.keys(CONTRACT).join(' أو ')}`);
      const qiwaStatus = QIWA[v.qiwa];
      if (!qiwaStatus) m.push('حالة التوثيق في قوى: موثق أو قيد التوثيق أو غير موثق');
      const dates: Record<string, string | null> = {};
      for (const [k, name] of [['idExpiry', 'انتهاء الهوية'], ['birthDate', 'الميلاد'], ['passportExpiry', 'انتهاء الجواز'], ['gosiFirst', 'أول تسجيل في التأمينات'],
        ['hireDate', 'المباشرة'], ['contractStart', 'بداية العقد'], ['contractEnd', 'نهاية العقد'], ['probationEnd', 'نهاية فترة التجربة']] as const) {
        const d = parseDate(v[k]);
        if (d === undefined) m.push(`تاريخ ${name} «${v[k]}» غير صحيح، اكتبه بالشكل 2026-12-31`);
        dates[k] = d ?? null;
      }
      if (!dates.hireDate) m.push('تاريخ المباشرة إلزامي');
      if (!dates.contractStart) m.push('تاريخ بداية العقد إلزامي');
      const basic = money(v.basic);
      const housing = money(v.housing);
      const transport = money(v.transport);
      const rateCell = money(v.payRate);
      for (const [n, x] of [['الراتب الأساسي', basic], ['بدل السكن', housing], ['بدل النقل', transport], ['أجر المتعاون', rateCell]] as const) {
        if (x !== null && Number.isNaN(x)) m.push(`${n} رقم بلا حروف`);
      }
      let payBasis: PayBasis | null = null;
      let payRate: number | null = null;
      const items: { code: string; name: string; amount: number }[] = [];
      if (kind === 'contractor') {
        // النموذج الأول لم يكن فيه عمود لأجر المتعاون، فيؤخذ من الراتب الأساسي، والصفر أو الفراغ = متطوع بلا أجر
        const rate = rateCell ?? basic;
        payBasis = v.payBasis ? BASIS[v.payBasis] ?? null : (rate ? 'monthly' : 'volunteer');
        if (v.payBasis && !payBasis) m.push(`أساس أجر المتعاون: ${Object.keys(BASIS).join(' أو ')}`);
        // بلا أساس أجر ولا قيمة: يُسجل متطوعًا بلا أجر، وينبَّه المستخدم حتى لا يكون الأجر منسيًا
        if (!v.payBasis && payBasis === 'volunteer') out.warnings.push({ row, label, messages: ['متعاون بلا أجر مكتوب، فسيُسجل «متطوعًا بلا أجر» ولن يدخل كشف المتعاونين. إن كان له أجر فاكتبه قبل الحفظ'] });
        if (payBasis && payBasis !== 'volunteer') {
          if (!rate || Number.isNaN(rate)) m.push('اكتب أجر المتعاون، أو اختر «متطوع بلا أجر»');
          else payRate = rate;
        }
        if (housing || transport) out.warnings.push({ row, label, messages: ['المتعاون لا يُصرف له بدلات، فلن تُحفظ البدلات'] });
      } else if (kind === 'staff') {
        if (basic === null) m.push('اكتب الراتب الأساسي للموظف على الرواتب');
        for (const [code, amount] of [['housing', housing], ['transport', transport]] as const) {
          if (!amount || Number.isNaN(amount)) continue;
          const t = allowances.get(code);
          if (!t) m.push(`البدل «${code === 'housing' ? 'بدل السكن' : 'بدل النقل'}» غير معرّف في تبويب البدلات بالإعدادات`);
          else items.push({ code, name: t.name, amount });
        }
      }
      const email = v.email.trim().toLowerCase();
      if (email && emails.has(email)) m.push('البريد الإلكتروني مكرر في الملف');
      emails.add(email);
      const plain = {
        fullName, nationalId, nationality, isSaudi, gender: gender ?? 'male', birthDate: dates.birthDate, phone: digits(v.phone) || null, email: email || null,
        jobId: job?.id ?? '00000000-0000-4000-8000-000000000000', unitId, managerId: null,
        hireDate: dates.hireDate ?? '', contractType: contractType ?? 'fixed', contractStart: dates.contractStart ?? '', contractEnd: dates.contractEnd,
        probationEnd: dates.probationEnd, qiwaStatus: qiwaStatus ?? 'not_documented', basicSalary: kind === 'staff' && basic && !Number.isNaN(basic) ? basic : 0, allowances: items,
        salaryException: null, iban: digits(v.iban).toUpperCase() || null, attendanceExempt: isYes(v.exempt), employmentKind: kind ?? 'staff', payBasis, payRate,
        gosiNumber: digits(v.gosiNumber) || null, gosiFirstRegistration: dates.gosiFirst, idExpiry: dates.idExpiry, passportExpiry: isSaudi ? null : dates.passportExpiry,
      };
      if (!m.length) m.push(...await dtoErrors(plain));
      if (m.length) { out.errors.push({ row, label, messages: m }); continue; }
      parsed.push({ row, dto: plainToInstance(EmployeeDto, plain), jobTitle: job!.title });
    }
    if (!parsed.length && !out.errors.length) throw new BadRequestException(`لا توجد بيانات موظفين في ورقة «${SHEET}»`);
    if (out.errors.length) return out;

    const existing = new Set((await this.db.getRepository(HrEmployee).find({
      where: { organizationId: org, nationalId: In(parsed.map((p) => p.dto.nationalId)) }, select: { nationalId: true },
    })).map((e) => e.nationalId));
    // حساب الدخول بالبريد نفسه في الجمعية: نشط، غير مربوط بموظف، وليس مدير نظام الجمعية
    // (البريد يكتبه الموظف، فلا يُربط به حساب صلاحياته كاملة؛ يُربط هذا من ملف الموظف يدويًا)
    const users: { id: string; email: string; full_name: string }[] = await this.db.query(
      `SELECT u.id, lower(u.email) AS email, u.full_name FROM users u WHERE u.organization_id = $1 AND lower(u.email) = ANY($2::text[])
          AND u.is_active AND NOT u.is_superadmin
          AND NOT EXISTS (SELECT 1 FROM hr_employees e WHERE e.organization_id = $1 AND e.user_id = u.id)`,
      [org, parsed.map((p) => p.dto.email).filter(Boolean)],
    );
    const fresh: EmployeeDto[] = [];
    for (const p of parsed) {
      const kindLabel = p.dto.employmentKind === 'contractor' ? (p.dto.payBasis === 'volunteer' ? 'متعاون (متطوع بلا أجر)' : 'متعاون') : 'موظف على الرواتب';
      if (existing.has(p.dto.nationalId)) {
        out.employees.push({ row: p.row, fullName: p.dto.fullName, jobTitle: p.jobTitle, kind: kindLabel, status: 'exists', linkedUser: null });
        out.warnings.push({ row: p.row, label: p.dto.fullName, messages: ['مسجل مسبقًا برقم هويته، فلن يتكرر ولن تتغير بياناته'] });
        continue;
      }
      const user = users.find((u) => u.email === p.dto.email);
      if (user) p.dto.userId = user.id;
      try {
        await this.people.check(org, p.dto);
      } catch (e) {
        if (e instanceof BadRequestException || e instanceof ConflictException) { out.errors.push({ row: p.row, label: p.dto.fullName, messages: [e.message] }); continue; }
        throw e;
      }
      fresh.push(p.dto);
      out.employees.push({ row: p.row, fullName: p.dto.fullName, jobTitle: p.jobTitle, kind: kindLabel, status: 'new', linkedUser: user ? { fullName: user.full_name, email: user.email } : null });
    }
    if (out.errors.length) return out;
    if (mode === 'apply' && fresh.length) {
      try {
        await this.people.createMany(actor, fresh, {
          fileName: file!.originalname, fileSha256: createHash('sha256').update(file!.buffer).digest('hex'),
          skippedRows: out.employees.filter((e) => e.status === 'exists').map((e) => e.row),
        });
      } catch (e) {
        if (e instanceof BadRequestException || e instanceof ConflictException) { out.errors.push({ row: null, label: null, messages: [e.message] }); return out; }
        throw e;
      }
    }
    out.ok = true;
    return out;
  }
}
