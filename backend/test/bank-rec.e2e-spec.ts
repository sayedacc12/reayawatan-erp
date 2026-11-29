import { Test } from '@nestjs/testing';
import { NestExpressApplication } from '@nestjs/platform-express';
import ExcelJS from 'exceljs';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/main';

/**
 * التسويات البنكية: أول تسوية بأرصدة وبنود افتتاحية، المطابقة الآلية بالمرجع وبالتاريخ القريب، الربط بإتمام الصرف،
 * الفرق صفر شرط للرفع، الاعتماد (والسماح أو المنع لمن أعدّ التسوية)، القفل، ترحيل البنود المعلقة بلا قيود،
 * استيراد الكشف من Excel، تغيّر الدفاتر بعد الاعتماد، إعادة الفتح بعكس التسلسل، منع إغلاق الشهر، الصلاحيات وعزل الجمعيات.
 */
jest.setTimeout(120_000);
const DB = process.env.TEST_DATABASE_URL ?? 'postgres://erp:erp@localhost:5432/charity_erp_test';

describe('Bank reconciliation', () => {
  let app: NestExpressApplication;
  let http: ReturnType<typeof request>;
  let db: DataSource;
  let admin: string;
  let approver: string;
  let viewer: string;
  let other: string;
  let uploadDir: string;
  const as = (t: string) => ({ Authorization: `Bearer ${t}` });
  const login = async (login: string, password: string, organization?: string) =>
    (await http.post('/api/auth/login').send({ login, password, organization }).expect(200)).body.accessToken as string;
  const A = '/api/accounting';
  const R = `${A}/bank-recs`;
  const ids: Record<string, string> = {};
  const pdf = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF');
  const entryCount = async () => Number((await db.query('SELECT COUNT(*)::int AS n FROM acc_entries'))[0].n);
  const journal = (date: string, amount: number, against: string, description: string) => http.post(`${A}/entries`).set(as(admin)).send({
    voucherType: 'journal', documentDate: date, description, post: true,
    lines: amount > 0
      ? [{ accountId: ids.bankGl, debit: amount, credit: 0 }, { accountId: against, debit: 0, credit: amount }]
      : [{ accountId: against, debit: -amount, credit: 0 }, { accountId: ids.bankGl, debit: 0, credit: -amount }],
  }).expect(201);

  beforeAll(async () => {
    uploadDir = mkdtempSync(join(tmpdir(), 'sanabel-uploads-'));
    Object.assign(process.env, {
      DATABASE_URL: DB, JWT_SECRET: 'test-secret', UPLOAD_DIR: uploadDir,
      PLATFORM_ADMIN_EMAIL: 'platform@test.org', PLATFORM_ADMIN_PASSWORD: 'Platform123',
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
    for (const [slug, email] of [['albir', 'albir@test.org'], ['other', 'other@test.org']]) {
      await http.post('/api/platform/organizations').set(as(platform)).send({
        name: `جمعية ${slug}`, slug, adminFullName: 'مدير النظام', adminEmail: email, adminPassword: 'Admin12345',
      }).expect(201);
    }
    admin = await login('albir@test.org', 'Admin12345', 'albir');
    other = await login('other@test.org', 'Admin12345', 'other');
    const role = await http.post('/api/roles').set(as(admin)).send({ name: 'معتمد التسويات', permissions: ['accounting.dashboard.read', 'accounting.bankrec.approve'] }).expect(201);
    await http.post('/api/users').set(as(admin)).send({ fullName: 'المعتمد', email: 'approver@test.org', password: 'Check12345', roleIds: [role.body.id] }).expect(201);
    approver = await login('approver@test.org', 'Check12345', 'albir');
    const vrole = await http.post('/api/roles').set(as(admin)).send({ name: 'مطلع', permissions: ['accounting.dashboard.read'] }).expect(201);
    await http.post('/api/users').set(as(admin)).send({ fullName: 'مطلع', email: 'viewer@test.org', password: 'Check12345', roleIds: [vrole.body.id] }).expect(201);
    viewer = await login('viewer@test.org', 'Check12345', 'albir');

    await http.post(`${A}/chart/install`).set(as(admin)).expect(201);
    const accounts = (await http.get(`${A}/accounts`).set(as(admin)).expect(200)).body.accounts as { id: string; code: string; kind: string; nature: string }[];
    ids.bankGl = accounts.find((a) => a.code === '1110100201')!.id;
    ids.revenue = accounts.find((a) => a.kind === 'sub' && a.nature === 'revenue')!.id;
    ids.liability = accounts.find((a) => a.kind === 'sub' && a.nature === 'liabilities')!.id;
    const y = await http.post(`${A}/setup`).set(as(admin)).send({ fiscalYear: null, isFirstYear: true, firstYearStart: '2026-01-01', firstYearEnd: '2026-12-31' }).expect(201);
    ids.year = y.body.years[0].id;
    ids.bank = (await http.post(`${A}/cash-accounts`).set(as(admin)).send({
      kind: 'bank', name: 'الراجحي الجاري', bankName: 'مصرف الراجحي', accountNumber: '123456', glAccountId: ids.bankGl,
    }).expect(201)).body.id;
    // فبراير: إيداع 1000 ظهر في البنك، وشيك 100 لم يُصرف حتى نهاية الشهر
    await journal('2026-02-10', 1000, ids.revenue, 'تبرع فبراير');
    await journal('2026-02-25', -100, ids.liability, 'شيك 555 لمؤسسة النور');
  });

  afterAll(async () => {
    await db.destroy();
    await app.close();
    rmSync(uploadDir, { recursive: true, force: true });
  });

  it('guards permissions and organizations', async () => {
    await http.get(R).set(as(viewer)).expect(403);
    await http.post(R).set(as(approver)).send({ cashAccountId: ids.bank, month: '2026-03', statementOpening: 1000 }).expect(403);
    await http.post(R).set(as(other)).send({ cashAccountId: ids.bank, month: '2026-03', statementOpening: 1000 }).expect(404);
    await http.post(R).set(as(admin)).send({ cashAccountId: ids.bank, month: '2099-01', statementOpening: 1000 }).expect(400);
    await http.post(R).set(as(admin)).send({ cashAccountId: ids.bank }).expect(400);
  });

  it('starts the first reconciliation with opening items and matches by reference', async () => {
    const before = await entryCount();
    // مارس: سند قبض بحوالة، وسند صرف بانتظار إتمام الصرف (لا قيد له بعد)
    const receipt = (await http.post(`${A}/vouchers/receipt`).set(as(admin)).send({
      voucherDate: '2026-03-03', partyName: 'محمد العتيبي', amount: 500, purpose: 'تبرع', method: 'transfer', methodRef: 'TRX-9', cashAccountId: ids.bank, counterAccountId: ids.revenue,
    }).expect(201)).body;
    await http.post(`${A}/voucher/${receipt.id}/submit`).set(as(admin)).expect(201);
    const pay = (await http.post(`${A}/vouchers/payment`).set(as(admin)).send({
      voucherDate: '2026-03-19', partyName: 'مؤسسة الأمل', amount: 300, purpose: 'سلال', method: 'transfer', methodRef: 'TR-300', cashAccountId: ids.bank, counterAccountId: ids.liability,
    }).expect(201)).body;
    const waiting = (await http.post(`${A}/voucher/${pay.id}/submit`).set(as(admin)).expect(201)).body;
    expect(waiting.status).toBe('completing');
    ids.pay = pay.id;

    const rec = (await http.post(R).set(as(admin)).send({ cashAccountId: ids.bank, month: '2026-03', statementOpening: 1000 }).expect(201)).body;
    ids.march = rec.id;
    expect(rec).toMatchObject({ month: '2026-03', seq: 1, isFirst: true, status: 'draft' });
    expect(rec.totals.bookOpening).toBe(900);
    expect(rec.totals.book).toBe(1400);
    await http.post(R).set(as(admin)).send({ cashAccountId: ids.bank }).expect(409);
    await http.get(`${R}/${rec.id}`).set(as(other)).expect(404);
    await http.get(`${R}/${rec.id}`).set(as(viewer)).expect(403);

    // البند الافتتاحي: الشيك 555 في الدفاتر وليس في البنك
    await http.post(`${R}/${rec.id}/lines`).set(as(admin)).send({ origin: 'opening', side: 'book', lineDate: '2026-02-25', description: 'شيك مؤسسة النور', reference: '555', amount: -100 }).expect(400);
    await http.post(`${R}/${rec.id}/lines`).set(as(admin)).send({ origin: 'opening', side: 'book', lineDate: '2026-02-25', description: 'شيك مؤسسة النور', reference: '555', amount: -100, category: 'outstanding_cheque' }).expect(201);
    await http.post(`${R}/${rec.id}/lines`).set(as(admin)).send({ origin: 'statement', lineDate: '2026-04-02', description: 'خارج الشهر', amount: 5 }).expect(400);
    for (const l of [
      { lineDate: '2026-03-04', description: 'حوالة واردة TRX-9', reference: 'TRX-9', amount: 500 },
      { lineDate: '2026-03-06', description: 'صرف شيك', reference: '000555', amount: -100 },
      { lineDate: '2026-03-20', description: 'تحويل صادر', reference: 'TR-300', amount: -300 },
      { lineDate: '2026-03-31', description: 'رسوم خدمات', amount: -23 },
    ]) await http.post(`${R}/${rec.id}/lines`).set(as(admin)).send({ origin: 'statement', ...l }).expect(201);
    await http.patch(`${R}/${rec.id}`).set(as(admin)).send({ statementClosing: 1077 }).expect(200);
    const matched = (await http.post(`${R}/${rec.id}/auto-match`).set(as(admin)).expect(201)).body;
    expect(matched.totals.counts.groups).toBe(2);
    expect(matched.totals.difference).toBe(0);
    expect(matched.totals.statementGap).toBe(0);
    // الخصم 300 يطابق سند صرف ينتظر الإتمام، والرسوم غير مصنفة: لا رفع للاعتماد
    const transfer = matched.lines.find((l: { reference: string }) => l.reference === 'TR-300');
    expect(transfer.suggestion).toMatchObject({ voucherId: pay.id });
    expect(matched.flags.map((f: { code: string }) => f.code)).toEqual(expect.arrayContaining(['completion', 'unclassified']));
    expect(matched.can.submit).toBe(false);
    await http.post(`${R}/${rec.id}/submit`).set(as(admin)).expect(409);
    // لا قيود من التسوية
    expect(await entryCount()).toBe(before + 1);
  });

  it('matches the payment once its completion posts it, then needs zero difference to submit', async () => {
    await http.post(`${A}/voucher/${ids.pay}/complete`).set(as(admin)).field('note', 'إشعار البنك').attach('file', pdf, 'bank.pdf').expect(201);
    const r1 = (await http.post(`${R}/${ids.march}/refresh`).set(as(admin)).expect(201)).body;
    expect(r1.totals.book).toBe(1100);
    expect(r1.lines.find((l: { reference: string; side: string }) => l.reference === 'TR-300' && l.side === 'book').matchGroup).toBeTruthy();
    const fee = r1.lines.find((l: { amount: number }) => l.amount === -23);
    await http.patch(`${R}/${ids.march}/lines/${fee.id}`).set(as(admin)).send({ category: 'outstanding_cheque' }).expect(400);
    await http.patch(`${R}/${ids.march}/lines/${fee.id}`).set(as(admin)).send({ category: 'bank_charge' }).expect(200);
    // فك مطابقة وإعادتها يدويًا، ومجموعان غير متساويين يُرفضان
    const g = r1.lines.find((l: { reference: string }) => l.reference === 'TRX-9').matchGroup;
    await http.post(`${R}/${ids.march}/unmatch`).set(as(admin)).send({ group: g }).expect(201);
    const after = (await http.get(`${R}/${ids.march}`).set(as(admin)).expect(200)).body;
    const pair = after.lines.filter((l: { amount: number }) => l.amount === 500).map((l: { id: string }) => l.id);
    await http.post(`${R}/${ids.march}/match`).set(as(admin)).send({ lineIds: [pair[0], fee.id] }).expect(400);
    await http.post(`${R}/${ids.march}/match`).set(as(admin)).send({ lineIds: pair }).expect(201);
    // الملف الأصلي للكشف
    await http.post(`${R}/${ids.march}/files`).set(as(admin)).attach('file', Buffer.from('x'), 'a.exe').expect(400);
    const withFile = (await http.post(`${R}/${ids.march}/files`).set(as(admin)).attach('file', pdf, 'كشف مارس.pdf').expect(201)).body;
    expect(withFile.files).toHaveLength(1);
    await http.get(`${R}/${ids.march}/files/${withFile.files[0].id}`).set(as(other)).expect(404);
    const sent = (await http.post(`${R}/${ids.march}/submit`).set(as(admin)).expect(201)).body;
    expect(sent).toMatchObject({ status: 'pending' });
    expect(sent.totals.difference).toBe(0);
    await http.post(`${R}/${ids.march}/lines`).set(as(admin)).send({ origin: 'statement', lineDate: '2026-03-10', description: 'حركة', amount: 1 }).expect(409);
  });

  it('approves (self-approval follows the setting) and locks the reconciliation', async () => {
    await http.put(`${R}/settings`).set(as(admin)).send({ allowSelfApproval: false }).expect(200);
    await http.post(`${R}/${ids.march}/approve`).set(as(admin)).send({}).expect(403);
    await http.post(`${R}/${ids.march}/return`).set(as(approver)).send({}).expect(400);
    const ok = (await http.post(`${R}/${ids.march}/approve`).set(as(approver)).send({}).expect(201)).body;
    expect(ok).toMatchObject({ status: 'approved', approvedByName: 'المعتمد' });
    await http.put(`${R}/settings`).set(as(admin)).send({ allowSelfApproval: true }).expect(200);
    await http.post(`${R}/${ids.march}/refresh`).set(as(admin)).expect(409);
    await http.patch(`${R}/${ids.march}`).set(as(admin)).send({ statementClosing: 1 }).expect(409);
  });

  it('carries open items to the next month as items only and imports the statement from Excel', async () => {
    const before = await entryCount();
    const apr = (await http.post(R).set(as(admin)).send({ cashAccountId: ids.bank }).expect(201)).body;
    ids.april = apr.id;
    expect(apr).toMatchObject({ month: '2026-04', seq: 2, isFirst: false });
    expect(apr.totals.statementOpening).toBe(1077);
    const carried = apr.lines.filter((l: { origin: string }) => l.origin === 'carried');
    expect(carried).toHaveLength(1);
    expect(carried[0]).toMatchObject({ amount: -23, category: 'bank_charge', originMonth: '2026-03', side: 'bank' });
    expect(await entryCount()).toBe(before);
    // تسجيل الرسوم بسند عادي من النظام المالي، ثم تتطابق مع البند المرحّل بالتاريخ القريب
    const fee = (await http.post(`${A}/vouchers/payment`).set(as(admin)).send({
      voucherDate: '2026-04-02', partyName: 'مصرف الراجحي', amount: 23, purpose: 'رسوم بنكية مارس', method: 'transfer', cashAccountId: ids.bank, counterAccountId: ids.liability, noCompletionDoc: true,
    }).expect(201)).body;
    await http.post(`${A}/voucher/${fee.id}/submit`).set(as(admin)).expect(201);
    // كشف أبريل من Excel: إيداع 200
    ids.apr200 = (await journal('2026-04-15', 200, ids.revenue, 'تبرع أبريل')).body.id;
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('كشف البنك');
    ws.addRow(['التاريخ', 'الوصف', 'المرجع', 'سحب (مدين)', 'إيداع (دائن)']);
    ws.addRow(['2026-04-16', 'إيداع تبرع', '', '', 200]);
    const bad = new ExcelJS.Workbook();
    bad.addWorksheet('كشف البنك').addRows([['التاريخ', 'الوصف', 'المرجع', 'سحب (مدين)', 'إيداع (دائن)'], ['2026-05-01', 'خارج الشهر', '', 5, '']]);
    const rejected = (await http.post(`${R}/${apr.id}/import`).set(as(admin)).attach('file', Buffer.from(await bad.xlsx.writeBuffer()), 'bad.xlsx').expect(201)).body;
    expect(rejected).toMatchObject({ status: 'rejected', imported: 0 });
    const imported = (await http.post(`${R}/${apr.id}/import`).set(as(admin)).attach('file', Buffer.from(await wb.xlsx.writeBuffer()), 'april.xlsx').expect(201)).body;
    expect(imported).toMatchObject({ status: 'complete', imported: 1 });
    await http.patch(`${R}/${apr.id}`).set(as(admin)).send({ statementClosing: 1277 }).expect(200);
    const r = (await http.post(`${R}/${apr.id}/refresh`).set(as(admin)).expect(201)).body;
    expect(r.totals.difference).toBe(0);
    expect(r.lines.every((l: { matchGroup: string | null }) => l.matchGroup)).toBe(true);
    expect(r.can.submit).toBe(true);
  });

  it('flags book changes after approval and carries them into the next reconciliation', async () => {
    await journal('2026-03-28', 50, ids.revenue, 'قيد بتاريخ مارس بعد الاعتماد');
    const march = (await http.get(`${R}/${ids.march}`).set(as(admin)).expect(200)).body;
    expect(march.flags.map((f: { code: string }) => f.code)).toContain('changed_after_approval');
    const ov = (await http.get(R).set(as(approver)).expect(200)).body;
    expect(ov.banks[0]).toMatchObject({ changedAfterApproval: true, dueMonth: '2026-04' });
    const apr = (await http.post(`${R}/${ids.april}/refresh`).set(as(admin)).expect(201)).body;
    const late = apr.lines.find((l: { amount: number; side: string }) => l.amount === 50 && l.side === 'book');
    expect(late).toMatchObject({ origin: 'ledger', lineDate: '2026-03-28', category: 'deposit_transit', matchGroup: null });
    expect(apr.totals.difference).toBe(0);
    // فك ترحيل قيد سبق إدراجه ومطابقته: يظهر بند «تغيير على قيد» بالسالب، ولا يُعدَّل أي قيد
    await http.post(`${A}/entries/${ids.apr200}/unpost`).set(as(admin)).expect(201);
    const after = (await http.post(`${R}/${ids.april}/refresh`).set(as(admin)).expect(201)).body;
    const rev = after.lines.find((l: { origin: string }) => l.origin === 'reversal');
    expect(rev).toMatchObject({ amount: -200, side: 'book', matchGroup: null });
    expect(after.flags.map((f: { code: string }) => f.code)).toContain('book_change');
    await http.post(`${A}/entries/${ids.apr200}/post`).set(as(admin)).expect(201);
    const back = (await http.post(`${R}/${ids.april}/refresh`).set(as(admin)).expect(201)).body;
    expect(back.lines.some((l: { origin: string }) => l.origin === 'reversal')).toBe(false);
  });

  it('reopens only the latest approved reconciliation, and can block month closing', async () => {
    await http.post(`${R}/${ids.march}/reopen`).set(as(approver)).send({ reason: 'تصحيح' }).expect(409);
    await http.delete(`${R}/${ids.april}`).set(as(approver)).expect(403);
    await http.delete(`${R}/${ids.april}`).set(as(admin)).expect(200);
    await http.post(`${R}/${ids.march}/reopen`).set(as(approver)).send({}).expect(400);
    const re = (await http.post(`${R}/${ids.march}/reopen`).set(as(approver)).send({ reason: 'إضافة ملاحظة' }).expect(201)).body;
    expect(re.status).toBe('returned');
    await http.delete(`${R}/${ids.march}`).set(as(admin)).expect(409);
    await http.put(`${R}/settings`).set(as(admin)).send({ monthClose: 'block' }).expect(200);
    const res = (await http.post(`${A}/periods/close`).set(as(admin)).send({ fiscalYearId: ids.year, months: ['2026-01', '2026-02', '2026-03'] }).expect(201)).body;
    expect(res.done).toEqual(['2026-01', '2026-02']);
    expect(res.failed[0].reason).toContain('التسوية البنكية');
    const periods = (await http.get(`${A}/periods/${ids.year}`).set(as(admin)).expect(200)).body;
    expect(periods.months.find((m: { month: string }) => m.month === '2026-03').unreconciledBanks).toEqual(['الراجحي الجاري']);
  });

  it('prints the reconciliation statement through the reports framework', async () => {
    const out = (await http.get(`/api/reports/run/accounting.bank-rec`).query({ recId: ids.march }).set(as(admin)).expect(200)).body;
    expect(out.rows.length).toBeGreaterThan(3);
    const items = (await http.get(`/api/reports/run/accounting.bank-rec-items`).set(as(admin)).expect(200)).body;
    expect(Array.isArray(items.rows)).toBe(true);
  });
});
