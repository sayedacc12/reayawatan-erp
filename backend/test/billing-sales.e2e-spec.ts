import { Test } from '@nestjs/testing';
import { NestExpressApplication } from '@nestjs/platform-express';
import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/main';
import { CollectionsService } from '../src/modules/billing/collections.service';

const DB = process.env.TEST_DATABASE_URL ?? 'postgres://erp:erp@localhost:5432/charity_erp_test';
const today = new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10);
const plusDays = (n: number) => new Date(Date.parse(`${today}T00:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);

jest.setTimeout(120_000);

const ADDRESS = { street: 'طريق الملك فهد', buildingNo: '1234', additionalNo: '5678', district: 'العليا', city: 'الرياض', postalCode: '12211', country: 'SA' };

/** دورة المبيعات: شروط الدفع والأقساط وحد الائتمان، وأعمار الديون والمتابعات والتحصيل المجمع والتذكير، وإعدام الديون، وعروض الأسعار، والمستهدفات */
describe('Billing sales cycle: terms, collections, write-offs, quotations and targets', () => {
  let app: NestExpressApplication;
  let http: ReturnType<typeof request>;
  let db: DataSource;
  const tok: Record<string, string> = {};
  const ids: Record<string, string> = {};
  const acc: Record<string, string> = {};
  let settings: Record<string, unknown> = {};
  const as = (t: string) => ({ Authorization: `Bearer ${t}` });
  const login = async (login: string, password: string, organization?: string) =>
    (await http.post('/api/auth/login').send({ login, password, organization }).expect(200)).body.accessToken as string;
  const B = '/api/billing';
  const A = '/api/accounting';
  /** إنشاء فاتورة وإرسالها للإصدار ثم إصدارها من موظف آخر */
  const issueInvoice = async (body: Record<string, unknown>, expectIssue = 200) => {
    const d = (await http.post(`${B}/documents`).set(as(tok.clerk)).send({ kind: 'invoice', ...body }).expect(200)).body;
    await http.post(`${B}/documents/${d.id}/submit`).set(as(tok.clerk)).expect(200);
    return (await http.post(`${B}/documents/${d.id}/issue`).set(as(tok.issuer)).send({}).expect(expectIssue)).body;
  };

  beforeAll(async () => {
    Object.assign(process.env, {
      DATABASE_URL: DB, JWT_SECRET: 'test-secret', UPLOAD_DIR: mkdtempSync(join(tmpdir(), 'rw-uploads-')), PLATFORM_ADMIN_EMAIL: 'platform@test.org', PLATFORM_ADMIN_PASSWORD: 'Platform123',
      MAIL_TRANSPORT: 'test',
    });
    const reset = new DataSource({ type: 'postgres', url: DB });
    await reset.initialize();
    await reset.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await reset.destroy();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = configureApp(moduleRef.createNestApplication<NestExpressApplication>());
    await app.init();
    http = request(app.getHttpServer());
    db = app.get(DataSource);
    const platform = await login('admin', 'Platform123');
    await http.post('/api/platform/organizations').set(as(platform)).send({
      name: 'شركة التحصيل', slug: 'collect', adminFullName: 'مدير النظام', adminEmail: 'admin@collect.org', adminPassword: 'Admin12345',
    }).expect(201);
    tok.admin = await login('admin@collect.org', 'Admin12345', 'collect');
    await http.post('/api/platform/organizations').set(as(platform)).send({
      name: 'شركة أخرى', slug: 'other2', adminFullName: 'مدير آخر', adminEmail: 'admin@other2.org', adminPassword: 'Admin12345',
    }).expect(201);
    tok.other = await login('admin@other2.org', 'Admin12345', 'other2');

    const Y = Number(today.slice(0, 4));
    await http.post(`${A}/chart/install`).set(as(tok.admin)).expect(201);
    const chart = (await http.get(`${A}/accounts`).set(as(tok.admin)).expect(200)).body.accounts as { id: string; code: string; name: string; kind: string; nature: string }[];
    const find = (nature: string, has: string) => chart.find((a) => a.kind === 'sub' && a.nature === nature && a.name.includes(has))!.id;
    acc.ar = find('assets', 'مدينون تجاريون');
    acc.vat = find('liabilities', 'مخرجات');
    acc.revenue = chart.find((a) => a.kind === 'sub' && a.nature === 'revenue')!.id;
    acc.expense = chart.find((a) => a.kind === 'sub' && a.nature === 'expenses')!.id;
    acc.bankGl = chart.find((a) => a.code === '1110100201')!.id;
    await http.post(`${A}/setup`).set(as(tok.admin)).send({
      fiscalYear: Y, startDate: `${Y}-01-01`, endDate: `${Y}-12-31`, isFirstYear: true, firstYearStart: `${Y}-01-01`, firstYearEnd: `${Y}-12-31`,
    }).expect(201);
    ids.bank = (await http.post(`${A}/cash-accounts`).set(as(tok.admin)).send({ kind: 'bank', name: 'الراجحي', bankName: 'مصرف الراجحي', accountNumber: '608010167519', glAccountId: acc.bankGl }).expect(201)).body.id;
    const cats = (await http.get(`${A}/categories`).set(as(tok.admin)).expect(200)).body as { id: string; behavior: string }[];
    ids.customerCat = cats.find((c) => c.behavior === 'customer')!.id;

    const role = async (name: string, permissions: string[]) => (await http.post('/api/roles').set(as(tok.admin)).send({ name, permissions }).expect(201)).body.id;
    const user = async (key: string, fullName: string, roleId: string) => {
      const u = await http.post('/api/users').set(as(tok.admin)).send({ fullName, email: `${key}@collect.org`, password: 'Staff12345', roleIds: [roleId] }).expect(201);
      ids[`user_${key}`] = u.body.id;
      tok[key] = await login(`${key}@collect.org`, 'Staff12345', 'collect');
    };
    await user('clerk', 'موظف المبيعات', await role('فوترة', ['billing.dashboard.read', 'billing.invoices.manage', 'billing.customers.manage', 'billing.items.manage', 'billing.collections.manage', 'billing.writeoff.manage']));
    await user('issuer', 'مدير المبيعات', await role('إصدار', ['billing.dashboard.read', 'billing.invoices.issue', 'billing.reports.read', 'billing.writeoff.manage', 'billing.targets.manage']));
    await user('cashier', 'أمين الصندوق', await role('قبض', ['accounting.dashboard.read', 'accounting.receipts.manage', 'accounting.vouchers.approve']));
    await user('outsider', 'موظف آخر', await role('بلا فوترة', ['accounting.dashboard.read']));

    settings = {
      mode: 'registered', sellerName: 'شركة التحصيل', vatNumber: '310123456700003', idType: 'CRN', idNumber: '1010123456', address: ADDRESS, vatRate: 15, vatEffectiveFrom: `${Y}-01-01`,
      receivablesAccountId: acc.ar, vatOutputAccountId: acc.vat, revenueAccountId: acc.revenue, customerCategoryId: ids.customerCat, paymentDays: 30,
      paymentTerm: 'net', badDebtAccountId: acc.expense, reminders: { enabled: true, beforeDays: 3, afterDays: [1, 7, 30] },
    };
    await http.put(`${B}/settings`).set(as(tok.admin)).send({ ...settings, badDebtAccountId: acc.revenue }).expect(400);
    const needs = (await http.put(`${B}/settings`).set(as(tok.admin)).send(settings).expect(400)).body;
    expect(needs.message).toContain('مركز تكلفة');
    const analytic = (await http.get(`${A}/analytic`).set(as(tok.admin)).expect(200)).body.accounts as { id: string; kind: string }[];
    settings.analyticId = analytic.find((a) => a.kind === 'sub')!.id;
    const s = (await http.put(`${B}/settings`).set(as(tok.admin)).send(settings).expect(200)).body.settings;
    expect(s).toMatchObject({ paymentTerm: 'net', badDebtAccountId: acc.expense, reminders: { enabled: true, beforeDays: 3 } });

    const customer = async (body: Record<string, unknown>) => (await http.post(`${B}/customers`).set(as(tok.clerk)).send({ kind: 'business', address: ADDRESS, ...body }).expect(200)).body.id as string;
    ids.nokhba = await customer({ name: 'شركة النخبة', vatNumber: '300075588700003', email: 'ap@nokhba.sa', salespersonId: ids.user_clerk });
    ids.limited = await customer({ name: 'مؤسسة محدودة', vatNumber: '300075588700013', creditLimit: 1000 });
    ids.soon = await customer({ name: 'مؤسسة قريبة الاستحقاق', vatNumber: '300075588700023', email: 'pay@soon.sa', paymentTerm: 'net', paymentDays: 3 });
    ids.item = (await http.post(`${B}/items`).set(as(tok.clerk)).send({ name: 'دورة تدريبية', kind: 'service', price: 1000, vatCategory: 'S' }).expect(200)).body.id;
  });

  afterAll(async () => {
    await app?.close();
  });

  it('builds the installment schedule at issue and follows the customer terms and salesperson', async () => {
    await http.post(`${B}/documents`).set(as(tok.clerk)).send({ kind: 'invoice', customerId: ids.nokhba, paymentTerm: 'installments', installmentCount: 1, lines: [{ itemId: ids.item, qty: 1, unitPrice: 1000 }] }).expect(400);
    await http.post(`${B}/documents`).set(as(tok.clerk)).send({ kind: 'invoice', customerId: ids.nokhba, salespersonId: ids.user_outsider.replace(/.$/, '0'), lines: [{ itemId: ids.item, qty: 1, unitPrice: 1000 }] }).expect(400);
    const d = await issueInvoice({ customerId: ids.nokhba, paymentTerm: 'installments', paymentDays: 30, installmentCount: 3, installmentMonths: 1, lines: [{ itemId: ids.item, qty: 1, unitPrice: 1000 }] });
    expect(d).toMatchObject({ status: 'issued', total: 1150, paymentTerm: 'installments', salespersonName: 'موظف المبيعات' });
    expect(d.installments.map((x: { amount: number }) => x.amount)).toEqual([383.33, 383.33, 383.34]);
    expect(d.installments[0].dueDate).toBe(plusDays(30));
    expect(d.dueDate).toBe(d.installments[2].dueDate);
    ids.inst = d.id;
    const view = (await http.get(`${B}/documents/${d.id}`).set(as(tok.clerk)).expect(200)).body;
    expect(view.schedule).toHaveLength(3);
    expect(view.schedule[0]).toMatchObject({ no: 1, open: 383.33, daysOverdue: 0 });

    const net = await issueInvoice({ customerId: ids.nokhba, lines: [{ itemId: ids.item, qty: 1, unitPrice: 200 }] });
    expect(net).toMatchObject({ paymentTerm: 'net', total: 230, dueDate: plusDays(30) });
    expect(net.installments).toHaveLength(1);
    ids.net = net.id;
  });

  it('blocks a credit invoice above the customer credit limit, but not a cash one', async () => {
    const over = (await http.post(`${B}/documents`).set(as(tok.clerk)).send({ kind: 'invoice', customerId: ids.limited, lines: [{ itemId: ids.item, qty: 1, unitPrice: 1000 }] }).expect(200)).body;
    await http.post(`${B}/documents/${over.id}/submit`).set(as(tok.clerk)).expect(200);
    const res = await http.post(`${B}/documents/${over.id}/issue`).set(as(tok.issuer)).send({}).expect(400);
    expect(res.body.message).toContain('حد ائتمان العميل');
    await http.post(`${B}/documents/${over.id}/cancel`).set(as(tok.clerk)).send({ reason: 'تجاوز الحد' }).expect(200);
    const cash = await issueInvoice({ customerId: ids.limited, paymentTerm: 'cash', lines: [{ itemId: ids.item, qty: 1, unitPrice: 1000 }] });
    expect(cash).toMatchObject({ status: 'issued', paymentTerm: 'cash', dueDate: today });
  });

  it('ages receivables by installment and forecasts upcoming collections', async () => {
    const now = (await http.get(`${B}/collections/aging`).set(as(tok.issuer)).expect(200)).body;
    const row = now.customers.find((c: { customerId: string }) => c.customerId === ids.nokhba);
    expect(row).toMatchObject({ total: 1380, overdue: 0, code: expect.stringMatching(/^CUS-/) });
    // نقدي اليوم غير محصّل: يدخل فئة «لم يستحق» حتى يمضي يوم
    expect(now.forecast.find((f: { days: number }) => f.days === 30).amount).toBeGreaterThanOrEqual(613.33);

    const later = (await http.get(`${B}/collections/aging`).query({ asOf: plusDays(45) }).set(as(tok.issuer)).expect(200)).body;
    const r = later.customers.find((c: { customerId: string }) => c.customerId === ids.nokhba);
    // القسط الأول (383.33) والفاتورة الآجلة (230) متأخرة 15 يومًا، والقسطان الباقيان لم يستحقا
    expect(r.buckets).toMatchObject({ current: 766.67, d30: 613.33, d60: 0 });
    expect(r).toMatchObject({ overdue: 613.33, maxDays: 15 });
    const bySp = (await http.get(`${B}/collections/aging`).query({ salesperson: ids.user_issuer }).set(as(tok.issuer)).expect(200)).body;
    expect(bySp.customers.some((c: { customerId: string }) => c.customerId === ids.nokhba)).toBe(false);

    const late = (await http.get('/api/reports/run/billing.aging').set(as(tok.issuer)).expect(200)).body;
    expect(late.rows.length).toBeGreaterThan(0);
    await http.get('/api/reports/run/billing.forecast').query({ from: today, to: plusDays(90) }).set(as(tok.issuer)).expect(200);
    await http.get('/api/reports/run/billing.late-payers').set(as(tok.issuer)).expect(200);
  });

  it('records follow-ups and payment promises and lists the due ones in the agenda', async () => {
    await http.post(`${B}/collections/followups`).set(as(tok.issuer)).send({ customerId: ids.nokhba, kind: 'call', note: 'اتصال' }).expect(403);
    await http.post(`${B}/collections/followups`).set(as(tok.clerk)).send({ customerId: ids.nokhba, kind: 'promise', note: 'وعد بلا مبلغ', promiseDate: plusDays(5) }).expect(400);
    await http.post(`${B}/collections/followups`).set(as(tok.clerk)).send({ customerId: ids.nokhba, kind: 'call', note: 'موعد قديم', nextDate: plusDays(-1) }).expect(400);
    await http.post(`${B}/collections/followups`).set(as(tok.clerk)).send({ customerId: ids.nokhba, documentId: ids.inst.replace(/.$/, '0'), kind: 'call', note: 'فاتورة خطأ' }).expect(400);
    await http.post(`${B}/collections/followups`).set(as(tok.clerk)).send({ customerId: ids.nokhba, kind: 'call', note: 'اتصلنا بالمحاسب', nextDate: today }).expect(200);
    const c = (await http.post(`${B}/collections/followups`).set(as(tok.clerk)).send({
      customerId: ids.nokhba, documentId: ids.net, kind: 'promise', note: 'وعد بالسداد', promiseDate: plusDays(5), promiseAmount: 230,
    }).expect(200)).body;
    // المتابعة الجديدة تُغلق الموعد السابق، ويبقى الوعد مفتوحًا
    expect(c.followups).toHaveLength(2);
    expect(c.followups.find((f: { kind: string }) => f.kind === 'call').done).toBe(true);
    const promise = c.followups.find((f: { kind: string }) => f.kind === 'promise');
    expect(promise).toMatchObject({ done: false, promiseBroken: false });
    expect(c).toMatchObject({ total: 1380, can: { followup: true, receipt: false, writeoff: true } });

    await http.post(`${B}/collections/followups`).set(as(tok.clerk)).send({ customerId: ids.nokhba, kind: 'visit', note: 'زيارة اليوم', nextDate: today }).expect(200);
    const agenda = (await http.get(`${B}/collections/agenda`).set(as(tok.clerk)).expect(200)).body;
    expect(agenda.map((x: { note: string }) => x.note)).toEqual(['زيارة اليوم']);
    const aging = (await http.get(`${B}/collections/aging`).set(as(tok.clerk)).expect(200)).body;
    expect(aging.customers.find((x: { customerId: string }) => x.customerId === ids.nokhba)).toMatchObject({ promiseAmount: 230, promiseDate: plusDays(5), nextDate: today });
    const closed = (await http.post(`${B}/collections/followups/${promise.id}/close`).set(as(tok.clerk)).expect(200)).body;
    expect(closed.followups.find((f: { id: string }) => f.id === promise.id).done).toBe(true);
  });

  it('splits one customer payment across invoices, oldest due first, in one transaction', async () => {
    const body = { customerId: ids.nokhba, date: today, method: 'transfer', cashAccountId: ids.bank };
    await http.post(`${B}/collections/receipts`).set(as(tok.clerk)).send({ ...body, amount: 100 }).expect(403);
    await http.post(`${B}/collections/receipts`).set(as(tok.cashier)).send({ ...body, amount: 5000 }).expect(400);
    await http.post(`${B}/collections/receipts`).set(as(tok.cashier)).send({ ...body, amount: 100, allocations: [{ documentId: ids.net, amount: 50 }] }).expect(400);
    await http.post(`${B}/collections/receipts`).set(as(tok.cashier)).send({ ...body, date: plusDays(1), amount: 100 }).expect(400);
    // لا يُنشأ أي سند إن رُفض التوزيع
    expect(Number((await db.query(`SELECT COUNT(*) AS n FROM acc_vouchers WHERE source_type = 'billing'`))[0].n)).toBe(0);

    const r = (await http.post(`${B}/collections/receipts`).set(as(tok.cashier)).send({ ...body, amount: 500 }).expect(200)).body;
    // القسط الأول والفاتورة الآجلة يستحقان في اليوم نفسه، فيُوزع على الأقدم إصدارًا أولًا
    expect(r.receipts.map((x: { amount: number }) => x.amount)).toEqual([500]);
    expect(r.collection.pendingReceipts).toBe(500);
    const r2 = (await http.post(`${B}/collections/receipts`).set(as(tok.cashier)).send({ ...body, amount: 700, allocations: [{ documentId: ids.inst, amount: 600 }, { documentId: ids.net, amount: 100 }] }).expect(200)).body;
    expect(r2.receipts).toHaveLength(2);
    expect(r2.collection.pendingReceipts).toBe(1200);
    // المتبقي بعد السندات قيد الاعتماد: 1380 − 1200 = 180
    await http.post(`${B}/collections/receipts`).set(as(tok.cashier)).send({ ...body, amount: 181 }).expect(400);

    const vouchers: { id: string }[] = await db.query(`SELECT id FROM acc_vouchers WHERE source_type = 'billing' ORDER BY serial`);
    for (const v of vouchers) await http.post(`${A}/voucher/${v.id}/submit`).set(as(tok.cashier)).expect(201);
    const inst = (await http.get(`${B}/documents/${ids.inst}`).set(as(tok.clerk)).expect(200)).body;
    expect(inst).toMatchObject({ status: 'partial', paidAmount: 1100, outstanding: 50 });
    expect(inst.schedule.map((x: { open: number }) => x.open)).toEqual([0, 0, 50]);
    const net = (await http.get(`${B}/documents/${ids.net}`).set(as(tok.clerk)).expect(200)).body;
    expect(net).toMatchObject({ status: 'partial', paidAmount: 100, outstanding: 130 });
  });

  it('emails reminders manually and before the due date, once per installment and stage', async () => {
    await http.post(`${B}/documents/${ids.net}/remind`).set(as(tok.issuer)).expect(403);
    const sent = (await http.post(`${B}/documents/${ids.net}/remind`).set(as(tok.clerk)).expect(200)).body;
    expect(sent).toEqual({ sent: true, to: 'ap@nokhba.sa' });
    await http.post(`${B}/documents/${ids.net}/remind`).set(as(tok.clerk)).expect(409);
    const limited = (await db.query(`SELECT id FROM bl_documents WHERE customer_id = $1 AND status = 'issued'`, [ids.limited]))[0].id;
    await http.post(`${B}/documents/${limited}/remind`).set(as(tok.clerk)).expect(400);

    const soon = await issueInvoice({ customerId: ids.soon, lines: [{ itemId: ids.item, qty: 1, unitPrice: 100 }] });
    expect(soon.dueDate).toBe(plusDays(3));
    const collections = app.get(CollectionsService);
    expect(await collections.remindAll()).toBe(1);
    expect(await collections.remindAll()).toBe(0);
    const mails = await db.query(`SELECT to_email AS "to", status, subject FROM mail_outbox WHERE kind = 'billing-reminder' ORDER BY created_at`);
    expect(mails.map((m: { to: string }) => m.to)).toEqual(['ap@nokhba.sa', 'pay@soon.sa']);
    expect(mails[1].subject).toContain('موعد سداد');
    const c = (await http.get(`${B}/collections/customers/${ids.soon}`).set(as(tok.clerk)).expect(200)).body;
    expect(c.followups[0]).toMatchObject({ kind: 'reminder', done: true });
  });

  it('writes off a bad debt only after another employee approves, with a billing entry', async () => {
    await http.post(`${B}/documents/${ids.inst}/writeoff`).set(as(tok.cashier)).send({ amount: 50, reason: 'تعثر العميل وإفلاسه' }).expect(403);
    await http.post(`${B}/documents/${ids.inst}/writeoff`).set(as(tok.clerk)).send({ amount: 60, reason: 'تعثر العميل وإفلاسه' }).expect(400);
    const list = (await http.post(`${B}/documents/${ids.inst}/writeoff`).set(as(tok.clerk)).send({ amount: 50, reason: 'تعثر العميل وإفلاسه' }).expect(200)).body;
    const w = list[0];
    expect(w).toMatchObject({ status: 'pending', amount: 50, canDecide: false });
    // الطلب المعلق يحجز مبلغه
    await http.post(`${B}/documents/${ids.inst}/writeoff`).set(as(tok.clerk)).send({ amount: 1, reason: 'طلب ثان على المبلغ نفسه' }).expect(400);
    // ولا يُحصّل عليه سند قبض بعد الطلب، حتى لا يتعطل اعتماد السند بعد الإعدام
    await http.post(`${B}/documents/${ids.inst}/collect`).set(as(tok.cashier)).send({ date: today, method: 'transfer', cashAccountId: ids.bank, amount: 1 }).expect(400);
    await http.post(`${B}/writeoffs/${w.id}/decide`).set(as(tok.clerk)).send({ approve: true }).expect(403);
    const decided = (await http.post(`${B}/writeoffs/${w.id}/decide`).set(as(tok.issuer)).send({ approve: true, note: 'موافق' }).expect(200)).body;
    expect(decided[0]).toMatchObject({ status: 'approved', decidedByName: 'مدير المبيعات' });
    await http.post(`${B}/writeoffs/${w.id}/decide`).set(as(tok.issuer)).send({ approve: true }).expect(409);

    const lines: { account_id: string; debit: string; credit: string }[] = await db.query('SELECT account_id, debit, credit FROM acc_entry_lines WHERE entry_id = $1', [decided[0].entryId]);
    const net = (a: string) => lines.filter((l) => l.account_id === a).reduce((t, l) => t + Number(l.debit) - Number(l.credit), 0);
    expect(net(acc.expense)).toBe(50);
    expect(net(acc.ar)).toBe(-50);
    const [e] = await db.query('SELECT source, status FROM acc_entries WHERE id = $1', [decided[0].entryId]);
    expect(e).toEqual({ source: 'billing', status: 'posted' });
    const d = (await http.get(`${B}/documents/${ids.inst}`).set(as(tok.clerk)).expect(200)).body;
    expect(d).toMatchObject({ status: 'paid', writtenOffAmount: 50, outstanding: 0 });
    const rec = (await http.get(`${B}/reconciliation`).set(as(tok.issuer)).expect(200)).body;
    expect(rec.accounts.find((x: { kind: string }) => x.kind === 'receivables').diff).toBe(0);
    const st = (await http.get(`${B}/customers/${ids.nokhba}/statement`).set(as(tok.clerk)).expect(200)).body;
    expect(st.lines.at(-1)).toMatchObject({ kind: 'writeoff', credit: 50 });
    expect(st.closing).toBe(130);
    await http.get('/api/reports/run/billing.writeoffs').set(as(tok.issuer)).expect(200);
  });

  it('turns an accepted quotation into a draft invoice once', async () => {
    await http.post(`${B}/quotations`).set(as(tok.issuer)).send({ customerId: ids.nokhba, lines: [{ itemId: ids.item, qty: 1, unitPrice: 500 }] }).expect(403);
    await http.post(`${B}/quotations`).set(as(tok.clerk)).send({ customerId: ids.nokhba, validUntil: plusDays(-1), lines: [{ itemId: ids.item, qty: 1, unitPrice: 500 }] }).expect(400);
    const q = (await http.post(`${B}/quotations`).set(as(tok.clerk)).send({
      customerId: ids.nokhba, paymentTerm: 'installments', installmentCount: 2, lines: [{ itemId: ids.item, qty: 2, unitPrice: 500 }],
    }).expect(200)).body;
    expect(q).toMatchObject({ code: 'QT-00001', status: 'draft', total: 1150, validUntil: plusDays(15) });
    await http.post(`${B}/quotations/${q.id}/convert`).set(as(tok.clerk)).expect(409);
    await http.post(`${B}/quotations/${q.id}/status`).set(as(tok.clerk)).send({ status: 'accepted' }).expect(409);
    await http.post(`${B}/quotations/${q.id}/status`).set(as(tok.clerk)).send({ status: 'sent' }).expect(200);
    await http.put(`${B}/quotations/${q.id}`).set(as(tok.clerk)).send({ customerId: ids.nokhba, lines: [{ itemId: ids.item, qty: 1, unitPrice: 1 }] }).expect(409);
    await http.post(`${B}/quotations/${q.id}/status`).set(as(tok.clerk)).send({ status: 'accepted' }).expect(200);
    const c = (await http.post(`${B}/quotations/${q.id}/convert`).set(as(tok.clerk)).expect(200)).body;
    expect(c.quotation).toMatchObject({ status: 'converted', invoice: { id: c.invoiceId, status: 'draft' } });
    const inv = (await http.get(`${B}/documents/${c.invoiceId}`).set(as(tok.clerk)).expect(200)).body;
    expect(inv).toMatchObject({ kind: 'invoice', status: 'draft', total: 1150, paymentTerm: 'installments', installmentCount: 2, quotationId: q.id });
    await http.post(`${B}/quotations/${q.id}/convert`).set(as(tok.clerk)).expect(409);
    const list = (await http.get(`${B}/quotations`).set(as(tok.issuer)).expect(200)).body;
    expect(list).toHaveLength(1);
    await http.get('/api/reports/run/billing.quotations').set(as(tok.issuer)).expect(200);
  });

  it('sets monthly targets per salesperson and compares them with actual sales and collections', async () => {
    const Y = Number(today.slice(0, 4));
    const M = Number(today.slice(5, 7));
    await http.put(`${B}/targets`).set(as(tok.clerk)).send({ year: Y, rows: [] }).expect(403);
    await http.put(`${B}/targets`).set(as(tok.issuer)).send({ year: Y, rows: [{ userId: ids.user_clerk, month: M, sales: 1, collection: 1 }, { userId: ids.user_clerk, month: M, sales: 2, collection: 2 }] }).expect(400);
    const t = (await http.put(`${B}/targets`).set(as(tok.issuer)).send({
      year: Y, rows: [{ userId: ids.user_clerk, month: M, sales: 2000, collection: 1000 }, { userId: ids.user_issuer, month: M, sales: 500, collection: 0 }],
    }).expect(200)).body;
    const clerk = t.people.find((p: { userId: string }) => p.userId === ids.user_clerk);
    // مبيعات موظف المبيعات قبل الضريبة: عميله (1000 + 200)، وفواتير أعدّها لعملاء بلا موظف (1000 + 100)
    expect(clerk.actualSales[M - 1]).toBe(2300);
    expect(clerk.actualCollection[M - 1]).toBe(1200);
    expect(clerk.toDate).toMatchObject({ salesTarget: 2000, sales: 2300, salesPct: 115, collectionTarget: 1000, collectionPct: 120 });
    expect(t.org.sales[M - 1]).toBe(2500);
    expect(t.budget).toBeNull();
    expect(t.can.budget).toBe(true);
    expect((await http.get(`${B}/targets`).set(as(tok.clerk)).expect(200)).body.can).toEqual({ edit: false, budget: false });
    expect(t.can.edit).toBe(true);
    const log = (await http.get(`${B}/lookups`).set(as(tok.admin)).expect(200)).body.settings.log;
    expect(log.at(-1).action).toContain('مستهدفات');
    await http.get(`${B}/targets`).set(as(tok.outsider)).expect(403);
    await http.get('/api/reports/run/billing.targets').query({ year: Y }).set(as(tok.issuer)).expect(200);
    await http.get('/api/reports/run/billing.by-salesperson').query({ from: `${Y}-01-01`, to: today }).set(as(tok.issuer)).expect(200);
  });

  it('denies the new endpoints without permission and hides them from other organizations', async () => {
    await http.get(`${B}/collections/aging`).set(as(tok.outsider)).expect(403);
    await http.get(`${B}/collections/agenda`).set(as(tok.outsider)).expect(403);
    await http.get(`${B}/collections/customers/${ids.nokhba}`).set(as(tok.outsider)).expect(403);
    await http.get(`${B}/quotations`).set(as(tok.outsider)).expect(403);
    await http.get(`${B}/writeoffs`).set(as(tok.outsider)).expect(403);

    await http.get(`${B}/collections/customers/${ids.nokhba}`).set(as(tok.other)).expect(404);
    await http.post(`${B}/collections/followups`).set(as(tok.other)).send({ customerId: ids.nokhba, kind: 'call', note: 'اختراق' }).expect(404);
    await http.post(`${B}/collections/receipts`).set(as(tok.other)).send({ customerId: ids.nokhba, date: today, method: 'transfer', cashAccountId: ids.bank, amount: 1 }).expect(404);
    await http.post(`${B}/documents/${ids.net}/remind`).set(as(tok.other)).expect(404);
    await http.post(`${B}/documents/${ids.net}/writeoff`).set(as(tok.other)).send({ amount: 1, reason: 'اختراق شركة' }).expect(404);
    const w = (await http.get(`${B}/writeoffs`).set(as(tok.issuer)).expect(200)).body[0];
    await http.post(`${B}/writeoffs/${w.id}/decide`).set(as(tok.other)).send({ approve: false }).expect(404);
    const q = (await http.get(`${B}/quotations`).set(as(tok.issuer)).expect(200)).body[0];
    await http.get(`${B}/quotations/${q.id}`).set(as(tok.other)).expect(404);
    await http.post(`${B}/quotations/${q.id}/convert`).set(as(tok.other)).expect(404);
    const aging = (await http.get(`${B}/collections/aging`).set(as(tok.other)).expect(200)).body;
    expect(aging.customers).toHaveLength(0);
    expect((await http.get(`${B}/writeoffs`).set(as(tok.other)).expect(200)).body).toHaveLength(0);
    expect((await http.get(`${B}/targets`).set(as(tok.other)).expect(200)).body.people).toHaveLength(0);
  });
});
