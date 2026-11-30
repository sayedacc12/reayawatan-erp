import { Injectable } from '@nestjs/common';
import ExcelJS from 'exceljs';
import { DataSource } from 'typeorm';
import { addMonths, today } from '../accounting/acc-core.service';
import { BankRecService } from '../accounting/bank-rec.service';
import { AccountsService } from '../accounting/accounts.service';
import { Account, AnalyticAccount } from '../accounting/entities/accounting.entity';
import { EntriesService } from '../accounting/entries.service';
import { MastersService } from '../accounting/masters.service';
import { SetupService } from '../accounting/setup.service';
import { StatementsService } from '../accounting/statements/statements.service';
import { VouchersService } from '../accounting/vouchers.service';
import { DemoTeam } from './demo-context';

/**
 * النظام المالي في الشركة التجريبية (مستقل حاليًا عن باقي الأنظمة): تنصيب الدليل الموحد، الافتتاحيات،
 * البنوك والشركاء، مراحل الاعتماد، سندات قبض وصرف بحالات مختلفة، قيود يدوية، وإغلاق الشهور السابقة.
 */
@Injectable()
export class AccountingSeed {
  private yearId = '';

  constructor(
    private readonly db: DataSource,
    private readonly accounts: AccountsService,
    private readonly setup: SetupService,
    private readonly masters: MastersService,
    private readonly vouchers: VouchersService,
    private readonly entries: EntriesService,
    private readonly statements: StatementsService,
    private readonly bankRecs: BankRecService,
  ) {}

  async run(team: DemoTeam) {
    const { admin, finance } = team;
    const org = admin.organizationId;
    await this.accounts.installChart(admin);
    const now = today();
    const year = Number(now.slice(0, 4));
    const month = Number(now.slice(5, 7));
    const overview = await this.setup.setup(admin, {
      isFirstYear: true,
      firstYearStart: `${year}-01-01`, firstYearEnd: `${year}-12-31`, taxNumber: '310123456700003',
    });
    const yearId = overview.years[0].id;
    // مرحلة إتمام الصرف تُوقف أثناء بناء بيانات الأنظمة (لتكتمل سنداتها المعتمدة)، ثم تُفعَّل بأمثلتها في completionExamples
    await this.masters.saveSettings(admin, { paymentCompletion: false });

    const chart = await this.db.getRepository(Account).find({ where: { organizationId: org }, order: { code: 'ASC' } });
    const acc = new Map(chart.map((a) => [a.code, a.id]));
    const id = (code: string) => acc.get(code)!;
    /** أول حساب ترحيل تحت رمز في الدليل الموحد (مع استثناء فرع إن لزم) */
    const leaf = (prefix: string, except?: string) => chart.find((a) => a.kind === 'sub' && a.code.startsWith(prefix) && (!except || !a.code.startsWith(except)))!.id;
    const cc = new Map((await this.db.getRepository(AnalyticAccount).find({ where: { organizationId: org } })).map((a) => [a.code, a.id]));
    const share = (code: string) => [{ analyticId: cc.get(code)!, percent: 100 }];

    // البنوك والصناديق
    const rajhi = await this.masters.createCash(admin, {
      kind: 'bank', name: 'مصرف الراجحي - الحساب الجاري', bankName: 'مصرف الراجحي', accountNumber: '608010167519',
      iban: 'SA0380000000608010167519', glAccountId: id('1110100201'),
    });
    const riyad = await this.masters.createCash(admin, {
      kind: 'bank', name: 'بنك الرياض - حساب التبرعات', bankName: 'بنك الرياض', accountNumber: '2110045570940', iban: 'SA4420000002110045570940', glAccountId: id('1110100101'),
    });
    const box = await this.masters.createCash(admin, { kind: 'cash', name: 'الصندوق العام', glAccountId: id('1110300101') });

    // العملاء والموردون
    const cats = await this.masters.listCategories(admin);
    const customers = cats.find((c) => c.behavior === 'customer')!.id;
    const suppliers = cats.find((c) => c.behavior === 'supplier')!.id;
    const grocer = await this.masters.createPartner(admin, {
      name: 'مؤسسة البركة للمواد الغذائية', categoryId: suppliers, accountId: id('2130200101'), phones: ['0112345678'], emails: ['sales@albaraka.example'],
      taxNumber: '300987654300003', crNumber: '1010456789', addresses: [{ label: 'المقر الرئيسي', address: 'حي السلي، شارع الخرج', city: 'الرياض' }],
    });
    await this.masters.createPartner(admin, {
      name: 'شركة الإعمار للخدمات', categoryId: suppliers, accountId: id('2130200201'), phones: ['0118765432'], taxNumber: '300112233400003',
    });
    const store = await this.masters.createPartner(admin, {
      name: 'متجر الخير الإلكتروني', categoryId: customers, accountId: id('1140200101'), creditLimit: 50000, phones: ['0551234567'], description: 'منفذ بيع منتجات الأسر المنتجة',
    });

    // مراحل الاعتماد: القبض بمرحلتين، والصرف بمرحلة يقررها المدير المالي
    await this.vouchers.saveStages(admin, 'receipt', { stages: [
      { name: 'مراجعة المحاسب', roleId: team.roles.finance, instructions: 'طابق المبلغ مع كشف البنك أو الإيصال' },
      { name: 'اعتماد المدير التنفيذي', roleId: null, instructions: null },
    ] });
    await this.vouchers.saveStages(admin, 'payment', { stages: [
      { name: 'اعتماد المدير المالي', roleId: team.roles.finance, instructions: 'تأكد من وجود الفاتورة وأمر الصرف' },
    ] });

    // تاريخ في الشهر m، ولا يتجاوز اليوم في الشهر الحالي
    const dayOf = (m: number, d: number) => `${year}-${String(m).padStart(2, '0')}-${String(m === month ? Math.min(d, Number(now.slice(8, 10))) : d).padStart(2, '0')}`;
    const approveAll = async (vid: string, stages: number) => {
      await this.vouchers.submit(admin, vid);
      for (let i = 0; i < stages; i++) await this.vouchers.decide(admin, vid, { decision: 'approve' });
    };
    const donors = ['عبدالرحمن السبيعي', 'نورة القحطاني', 'شركة الرواد القابضة', 'فهد الدوسري', 'مؤسسة العطاء الخيرية', 'سارة الشمري', 'محمد العنزي', 'هيفاء الزهراني'];
    const revenue = ['3110200101', '3110100101', '3110200401', '3110200301', '3110200501'];
    const purposes = ['تبرع لكفالة الأيتام', 'زكاة مال', 'تبرع للسلة الغذائية', 'تبرع لبرنامج إفطار صائم', 'دعم أسرة محتاجة'];

    for (let m = 1; m <= month; m++) {
      const last = m === month;
      // سندات قبض الشهر
      for (let k = 0; k < 2; k++) {
        const n = (m * 2 + k) % donors.length;
        const v = await this.vouchers.create(admin, 'receipt', {
          voucherDate: dayOf(m, k ? 18 : 5), partyName: donors[n], amount: 2500 + ((m * 7 + k * 13) % 9) * 1250, purpose: purposes[n % purposes.length],
          method: k ? 'transfer' : 'cash', methodRef: k ? `TRX-${m}${k}0${n}` : null,
          cashAccountId: k ? riyad.id : box.id, counterAccountId: id(revenue[n % revenue.length]),
        });
        if (!last || k === 0) await approveAll(v.id, 2);
        else await this.vouchers.submit(admin, v.id);
      }
      // سندات صرف الشهر
      const p1 = await this.vouchers.create(admin, 'payment', {
        voucherDate: dayOf(m, 10), partyName: 'مؤسسة البركة للمواد الغذائية', partnerId: grocer.id, amount: 3200 + (m % 4) * 600,
        purpose: 'توريد سلال غذائية للأسر المستفيدة', method: 'transfer', methodRef: `INV-${year}-${m}1`, cashAccountId: rajhi.id,
        counterAccountId: id('4210200401'), analytic: share('CC02'),
      });
      const p2 = await this.vouchers.create(admin, 'payment', {
        voucherDate: dayOf(m, 12), partyName: 'شركة الكهرباء السعودية', amount: 850 + (m % 3) * 120, purpose: `فاتورة كهرباء المقر لشهر ${m}`,
        method: 'transfer', cashAccountId: rajhi.id, counterAccountId: id('4120300101'), analytic: share('CC01'),
      });
      if (!last) {
        await approveAll(p1.id, 1);
        await approveAll(p2.id, 1);
      } else {
        await approveAll(p1.id, 1);
        await this.vouchers.submit(admin, p2.id);
      }
    }

    // أرصدة ما قبل النظام (القيد الافتتاحي اليدوي للسنة الأولى فقط)
    await this.entries.create(admin, {
      voucherType: 'opening', documentDate: `${year}-01-01`, description: 'الأرصدة الافتتاحية عند بدء استخدام النظام', post: true,
      lines: [
        { accountId: id('1110100201'), debit: 150000, credit: 0 }, { accountId: id('1110300101'), debit: 8000, credit: 0 },
        { accountId: id('2310100101'), debit: 0, credit: 158000 },
        // أصول الاستدامة وصافي الأصول المقيدة (تُستخدم في مؤشرات السلامة المالية في نظام الحوكمة)
        { accountId: id('1110100101'), debit: 95000, credit: 0 }, { accountId: leaf('23102'), debit: 0, credit: 95000 },
        { accountId: leaf('113'), debit: 180000, credit: 0 }, { accountId: id('2310100101'), debit: 0, credit: 180000 },
        { accountId: leaf('134'), debit: 1250000, credit: 0 }, { accountId: leaf('23103002'), debit: 0, credit: 1250000 },
      ],
    });
    // تحويل من بنك الرياض للراجحي (قيد يومية مرحّل) وإيجار المستودع (قيد غير مرحّل للشهر الحالي)
    await this.entries.create(admin, {
      voucherType: 'journal', documentDate: dayOf(1, 20), description: 'تحويل رصيد من حساب التبرعات إلى الحساب الجاري', post: true,
      lines: [{ accountId: id('1110100201'), debit: 5000, credit: 0 }, { accountId: id('1110100101'), debit: 0, credit: 5000 }],
    });
    // رواتب الشهور الماضية موزعة على مراكز التكلفة
    for (let m = 1; m < month; m++) {
      await this.entries.create(admin, {
        voucherType: 'journal', documentDate: dayOf(m, 27), description: `رواتب الموظفين لشهر ${m}`, post: true,
        lines: [
          { accountId: id('4110100101'), debit: 4000, credit: 0, analytic: [{ analyticId: cc.get('CC01')!, percent: 60 }, { analyticId: cc.get('CC02')!, percent: 40 }] },
          { accountId: id('1110100201'), debit: 0, credit: 4000 },
        ],
      });
    }
    await this.entries.create(admin, {
      voucherType: 'journal', documentDate: dayOf(month, 3), description: 'استحقاق إيجار مستودع التبرعات العينية',
      lines: [{ accountId: id('4120300903'), debit: 1500, credit: 0, analytic: share('CC02') }, { accountId: id('2130200201'), debit: 0, credit: 1500 }],
    });

    // سند قبض ملغي بعد اعتماده (اعتماد ثنائي) بقيد عكسي، ويبقى قيده الأصلي مرحّلًا: طلب المدير المالي واعتمده مدير النظام
    const wrong = await this.vouchers.create(admin, 'receipt', {
      voucherDate: dayOf(month, 2), partyName: 'متبرع (سند مكرر)', amount: 1000, purpose: 'تبرع عام', method: 'cash', cashAccountId: box.id, counterAccountId: id('3110200201'),
    });
    await approveAll(wrong.id, 2);
    await this.vouchers.request(finance, wrong.id, { kind: 'cancel', reason: 'السند مكرر لنفس الإيصال' });
    await this.vouchers.decideRequest(admin, wrong.id, { decision: 'approve' });

    // تعديل سند قبض معتمد بقيد عكسي (اعتماد ثنائي): طلب المدير المالي واعتمده مدير النظام، فسُجل قيد عكسي
    // وأُلغي السند الأول وبقي ظاهرًا، ثم عُدّلت النسخة الجديدة (اسم المتبرع والمبلغ) واعتُمدت برقم جديد
    const typo = await this.vouchers.create(admin, 'receipt', {
      voucherDate: dayOf(month, 3), partyName: 'خالد المطيري', amount: 2500, purpose: 'تبرع لبرنامج إفطار صائم', method: 'transfer', methodRef: `TRX-${year}-AM1`,
      cashAccountId: rajhi.id, counterAccountId: id('3110200401'),
    });
    await approveAll(typo.id, 2);
    await this.vouchers.request(finance, typo.id, { kind: 'amend', reason: 'اسم المتبرع الصحيح خالد بن سعد المطيري، والمبلغ 2,750 ريالًا حسب كشف البنك' });
    const amended = await this.vouchers.decideRequest(admin, typo.id, { decision: 'approve' });
    if (amended.amendedTo) {
      await this.vouchers.update(admin, amended.amendedTo.id, {
        voucherDate: dayOf(month, 3), partyName: 'خالد بن سعد المطيري', amount: 2750, purpose: 'تبرع لبرنامج إفطار صائم', method: 'transfer', methodRef: `TRX-${year}-AM1`,
        cashAccountId: rajhi.id, counterAccountId: id('3110200401'),
      });
      await approveAll(amended.amendedTo.id, 2);
    }

    // سند قبض من عميل مسجل: الحساب المقابل يُؤخذ تلقائيًا من ملف العميل
    const fromStore = await this.vouchers.create(admin, 'receipt', {
      voucherDate: dayOf(month, 4), partyName: 'متجر الخير الإلكتروني', partnerId: store.id, amount: 3750, purpose: 'تحصيل مبيعات منتجات الأسر المنتجة',
      method: 'transfer', methodRef: `STR-${year}-${month}`, cashAccountId: riyad.id,
    } as never);
    await approveAll(fromStore.id, 2);

    // قيد تسوية مرحّل في الشهر الماضي (يظهر في شاشة قيود التسوية ضمن العمليات)
    if (month > 1) {
      await this.entries.create(admin, {
        voucherType: 'adjustment', documentDate: dayOf(month - 1, 28), description: 'تسوية فرق عمولات بنكية مع كشف بنك الرياض', post: true,
        lines: [{ accountId: id('4120300101'), debit: 35, credit: 0, analytic: share('CC01') }, { accountId: id('1110100101'), debit: 0, credit: 35 }],
      });
    }

    // نوع سند خاص بالشركة (يظهر تحت العمليات): سند العهدة النثرية بتسلسل مستقل
    const types = await this.masters.createDocumentType(admin, { name: 'سند عهدة نثرية', description: 'صرف وتسوية العهد النقدية للموظفين' });
    const custody = types.find((t) => t.name === 'سند عهدة نثرية')!.code;
    for (const [m, amount, text, post] of [[Math.max(1, month - 1), 600, 'تسوية عهدة مشتريات مكتبية', true], [month, 420, 'عهدة ضيافة لقاء المتطوعين', false]] as const) {
      await this.entries.create(admin, {
        voucherType: custody, documentDate: dayOf(m, 8), description: text, post,
        lines: [{ accountId: id('4120300101'), debit: amount, credit: 0, analytic: share('CC01') }, { accountId: id('1110300101'), debit: 0, credit: amount }],
      });
    }

    // قيود شهرية بالتصنيف الوظيفي للمصروفات وعوائد الاستدامة (مصدر مؤشرات الأداء المالي في نظام الحوكمة):
    // تبرعات غير مقيدة، ريع أوقاف وإيرادات غير مقيدة، ومصروفات البرامج والإدارية المحملة والأوقاف والاستثمار وجمع الأموال والحوكمة.
    // مصاريف جمع الأموال ترتفع في الأشهر الأخيرة لتظهر إشارة الإنذار المبكر في نسبة جمع الأموال.
    for (let m = 1; m <= Math.max(1, month - 1); m++) {
      const fr = m >= month - 3 ? 7400 : 3100;
      await this.entries.create(admin, {
        voucherType: 'journal', documentDate: dayOf(m, 25), description: `إيرادات الشهر ${m}: التبرعات العامة وريع الأوقاف والإيرادات غير المقيدة`, post: true,
        lines: [
          { accountId: id('1110100101'), debit: 84500, credit: 0 },
          { accountId: leaf('31201'), debit: 0, credit: 72000 }, { accountId: leaf('31303'), debit: 0, credit: 8500 }, { accountId: leaf('31205'), debit: 0, credit: 4000 },
        ],
      });
      await this.entries.create(admin, {
        voucherType: 'journal', documentDate: dayOf(m, 26), description: `مصروفات الشهر ${m} حسب التصنيف الوظيفي`, post: true,
        lines: [
          { accountId: leaf('42', '423'), debit: 58000, credit: 0, analytic: share('CC02') },
          { accountId: leaf('423'), debit: 7600, credit: 0, analytic: share('CC02') },
          { accountId: leaf('41'), debit: 6200, credit: 0, analytic: share('CC01') },
          { accountId: leaf('46'), debit: 1400, credit: 0, analytic: share('CC01') },
          { accountId: leaf('43'), debit: 1900, credit: 0, analytic: share('CC01') },
          { accountId: leaf('45'), debit: 450, credit: 0, analytic: share('CC01') },
          { accountId: leaf('44'), debit: fr, credit: 0, analytic: share('CC01') },
          { accountId: id('1110100101'), debit: 0, credit: 75550 + fr },
        ],
      });
    }

    this.yearId = yearId;
  }

  /** إغلاق الشهور السابقة بالتسلسل (حتى الشهر قبل الماضي). يُستدعى بعد الأنظمة التي ترحّل قيودًا في الشهور السابقة (الأصول الثابتة) */
  /**
   * مرحلة «إتمام الصرف» بعد اكتمال بيانات كل الأنظمة: تُفعَّل، ثم ثلاثة سندات صرف في الشهر الحالي:
   * سند ينتظر إرفاق مستند البنك (يظهر مهمة في جرس المهام) ومعه مرفق اختياري، وسند أُتم صرفه بإشعار حوالة فرُحّل قيده،
   * وسند نقدي حدد له المحاسب «لا يوجد مستند إتمام صرف» فرُحّل مباشرة بعد الاعتماد.
   */
  async completionExamples(team: DemoTeam) {
    const { admin } = team;
    const org = admin.organizationId;
    await this.masters.saveSettings(admin, { paymentCompletion: true });
    const code = async (c: string) => (await this.db.getRepository(Account).findOneOrFail({ where: { organizationId: org, code: c } })).id;
    const cash: { id: string; kind: string; name: string }[] = await this.db.query(
      'SELECT id, kind, name FROM acc_cash_accounts WHERE organization_id = $1 AND is_active ORDER BY created_at', [org]);
    const bank = cash.find((c) => c.kind === 'bank')!;
    const box = cash.find((c) => c.kind === 'cash') ?? bank;
    const cc = (await this.db.getRepository(AnalyticAccount).findOneOrFail({ where: { organizationId: org, code: 'CC02' } })).id;
    const date = today();
    const base = { voucherDate: date, sourceType: 'manual' as const, analytic: [{ analyticId: cc, percent: 100 }] };
    const pdf = (name: string, line: string) => demoPdf(name, line);
    const approve = async (vid: string) => {
      await this.vouchers.submit(admin, vid);
      const v = await this.vouchers.get(admin, vid);
      if (v.status === 'pending') await this.vouchers.decide(admin, vid, { decision: 'approve' });
    };

    const waiting = await this.vouchers.create(admin, 'payment', {
      ...base, partyName: 'مؤسسة البركة للمواد الغذائية', amount: 4850, purpose: 'توريد سلال رمضانية للأسر المستفيدة', method: 'transfer',
      methodRef: 'TRF-DEMO-2201', cashAccountId: bank.id, counterAccountId: await code('4210200401'),
    });
    await this.vouchers.attach(admin, waiting.id, pdf('عرض سعر السلال الرمضانية.pdf', 'Quotation - Ramadan food baskets (demo)'));
    await approve(waiting.id);

    const done = await this.vouchers.create(admin, 'payment', {
      ...base, partyName: 'شركة الإعمار للخدمات', amount: 2300, purpose: 'صيانة مكيفات مقر الجمعية', method: 'transfer',
      methodRef: 'TRF-DEMO-2202', cashAccountId: bank.id, counterAccountId: await code('4120300101'),
    });
    await approve(done.id);
    await this.vouchers.complete(admin, done.id, pdf('إشعار حوالة بنكية.pdf', 'Bank transfer advice TRF-DEMO-2202 (demo)'), 'إشعار الحوالة من البنك برقم العملية TRF-DEMO-2202');

    const noDoc = await this.vouchers.create(admin, 'payment', {
      ...base, partyName: 'مكتبة الرواد', amount: 180, purpose: 'أدوات مكتبية نثرية', method: 'cash',
      cashAccountId: box.id, counterAccountId: await code('4120300101'), noCompletionDoc: true,
    });
    await approve(noDoc.id);
  }

  /**
   * التسويات البنكية لحساب الراجحي: تسويتان معتمدتان للشهرين السابقين، وتسوية الشهر الحالي مسودة.
   * كشف البنك يُبنى من حركات الدفاتر نفسها ويُرفع بنموذج Excel عبر خدمة التسويات، مع ترك بنود معلقة واقعية:
   * سند صرف لم يظهر في البنك (يُرحَّل ثم يُطابق في الشهر التالي)، ورسوم بنكية لم تُسجل (تُرحَّل كبند)،
   * وخصم في كشف الشهر الحالي يخص سند صرف بانتظار إتمام الصرف. لا تُنشأ أي قيود.
   */
  async bankRecExamples(team: DemoTeam) {
    const { admin } = team;
    const org = admin.organizationId;
    const [bank] = await this.db.query(`SELECT id, gl_account_id FROM acc_cash_accounts WHERE organization_id = $1 AND kind = 'bank' ORDER BY created_at LIMIT 1`, [org]);
    if (!bank) return;
    const now = today().slice(0, 7);
    const months = [-2, -1, 0].map((k) => addMonths(`${now}-01`, k).slice(0, 7));
    const end = (m: string) => { const d = addMonths(`${m}-01`, 1); return new Date(Date.parse(`${d}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10); };
    const sheet = async (rows: { date: string; description: string; reference: string | null; amount: number }[]) => {
      const wb = new ExcelJS.Workbook();
      const ws = wb.addWorksheet('كشف البنك');
      ws.addRow(['التاريخ', 'الوصف', 'المرجع', 'سحب (مدين)', 'إيداع (دائن)']);
      for (const r of rows) ws.addRow([r.date, r.description, r.reference ?? '', r.amount < 0 ? -r.amount : '', r.amount > 0 ? r.amount : '']);
      const buffer = Buffer.from(await wb.xlsx.writeBuffer());
      return { buffer, size: buffer.length, originalname: 'bank-statement.xlsx', mimetype: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' } as Express.Multer.File;
    };
    let opening: number | null = null;
    let keepOut: string | null = null;
    for (const [i, m] of months.entries()) {
      let rec = await this.bankRecs.create(admin, i === 0
        ? { cashAccountId: bank.id, month: m, statementOpening: 0 }
        : { cashAccountId: bank.id });
      if (i === 0) {
        // الرصيد الافتتاحي للكشف = رصيد الدفاتر قبل البداية (لا بنود افتتاحية)
        rec = await this.bankRecs.updateHeader(admin, rec.id, { statementOpening: rec.totals.bookOpening });
        opening = rec.totals.bookOpening;
      }
      const book = rec.lines.filter((l) => l.side === 'book' && l.origin === 'ledger');
      const carried = rec.lines.filter((l) => l.side === 'book' && l.origin === 'carried');
      // سند صرف واحد من هذا الشهر لا يظهر في البنك (يُرحَّل)، والبنود المرحّلة من الشهر السابق تظهر الآن
      const out = i < 2 ? [...book].reverse().find((l) => l.amount < 0) : undefined;
      keepOut = out?.id ?? null;
      const rows = [...carried, ...book.filter((l) => l.id !== keepOut)].map((l) => ({
        date: l.lineDate < `${m}-01` ? `${m}-02` : l.lineDate, description: l.description.slice(0, 120), reference: l.reference, amount: l.amount,
      }));
      if (i === 0) rows.push({ date: end(m), description: 'رسوم خدمات بنكية شهرية', reference: null, amount: -35 });
      if (i === 2) {
        const [w] = await this.db.query(`SELECT amount, method_ref FROM acc_vouchers WHERE organization_id = $1 AND status = 'completing' AND cash_account_id = $2 LIMIT 1`, [org, bank.id]);
        if (w) rows.push({ date: today(), description: 'تحويل صادر', reference: w.method_ref, amount: -Number(w.amount) });
      }
      if (!rows.length) rows.push({ date: `${m}-01`, description: 'عمولة كشف حساب', reference: null, amount: -5 });
      await this.bankRecs.importStatement(admin, rec.id, await sheet(rows));
      const cents = rows.reduce((s, r) => s + Math.round(r.amount * 100), 0);
      const closing = Math.round((Number(i === 0 ? opening : rec.totals.statementOpening) * 100) + cents) / 100;
      rec = await this.bankRecs.updateHeader(admin, rec.id, { statementClosing: closing });
      rec = await this.bankRecs.refresh(admin, rec.id);
      // ما لم تطابقه الآلية (مبالغ متكررة في نفس الفترة) يُطابق يدويًا بالمبلغ والوصف
      for (const b of rec.lines.filter((x) => x.side === 'bank' && x.origin === 'statement' && !x.matchGroup)) {
        const k = rec.lines.find((x) => x.side === 'book' && !x.matchGroup && x.amount === b.amount && x.description.slice(0, 120) === b.description);
        if (k) rec = await this.bankRecs.match(admin, rec.id, [b.id, k.id]);
      }
      for (const l of rec.lines.filter((x) => !x.matchGroup && !x.category && x.side === 'bank' && !x.suggestion)) {
        rec = await this.bankRecs.updateLine(admin, rec.id, l.id, { category: l.amount < 0 ? 'bank_charge' : 'unrecorded_credit' });
      }
      if (i < 2) {
        await this.bankRecs.submit(admin, rec.id);
        await this.bankRecs.approve(admin, rec.id, 'اعتماد تجريبي');
      }
    }
  }

  async closeMonths(team: DemoTeam) {
    const now = today();
    const year = Number(now.slice(0, 4));
    const month = Number(now.slice(5, 7));
    for (let m = 1; m < month - 1; m++) {
      await this.setup.closeMonth(team.admin, this.yearId, `${year}-${String(m).padStart(2, '0')}`);
    }
    // مشروع توزيع أرباح السنة بالقيم المقترحة في سياسة POL-FIN-03 (تنمية 30%، بلا توزيع، الباقي للمصارف غير الربحية)
    await this.statements.saveAppropriation(team.finance, this.yearId, {
      developmentPct: 30, distributionPct: 0, reserveMonths: 6, unrealized: 0, programs: [],
      boardDecision: null, notes: 'مشروع تجريبي يُرفع لمجلس المديرين مع الميزانية السنوية',
    });
  }
}

/** ملف PDF صغير صالح للعرض (مرفق تجريبي) بصيغة ملف multer كما يصل من المتصفح */
function demoPdf(name: string, line: string): Express.Multer.File {
  const text = line.replace(/[()\\]/g, '');
  const stream = `BT /F1 14 Tf 60 760 Td (${text}) Tj ET`;
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let body = '%PDF-1.4\n';
  const offsets: number[] = [];
  objs.forEach((o, i) => { offsets.push(body.length); body += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = body.length;
  body += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  body += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  const buffer = Buffer.from(body, 'latin1');
  // multer يقرأ اسم الملف latin1، والتخزين يعيده إلى utf8
  return { buffer, size: buffer.length, originalname: Buffer.from(name, 'utf8').toString('latin1'), mimetype: 'application/pdf' } as Express.Multer.File;
}
