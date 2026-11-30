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
 * استيراد الموظفين من Excel: النموذج المرسل للموظفين (سطر أقسام ثم عناوين ثم إرشادات)، فحص بلا حفظ،
 * حفظ كله أو لا شيء، تخطي المسجل برقم هويته، ربط حساب الدخول بالبريد، والمتعاون بلا أجر متطوعًا.
 */
jest.setTimeout(60000);
const DB = process.env.TEST_DATABASE_URL ?? 'postgres://erp:erp@localhost:5432/charity_erp_test';

const HEAD = [
  'الاسم الكامل (رباعي) *', 'نوع الهوية *', 'رقم الهوية أو الإقامة *', 'تاريخ انتهاء الهوية أو الإقامة', 'الجنسية *', 'الجنس *', 'تاريخ الميلاد', 'رقم الجوال *',
  'البريد الإلكتروني *', 'تاريخ انتهاء الجواز', 'رقم الآيبان', 'رقم المشترك في التأمينات', 'تاريخ أول تسجيل في التأمينات', 'الوظيفة *', 'الإدارة', 'نوع العلاقة *',
  'تاريخ المباشرة *', 'نوع العقد *', 'تاريخ بداية العقد *', 'تاريخ نهاية العقد', 'تاريخ نهاية فترة التجربة', 'حالة التوثيق في قوى *', 'الراتب الأساسي (ريال) *',
  'بدل السكن (ريال)', 'بدل النقل (ريال)', 'معفى من البصمة', 'ملاحظات', 'حالة الصف',
];
type Cell = string | number | Date | null;
/** ملف بصيغة النموذج الذي أُرسل للموظفين: الصف الأول أقسام، والثاني عناوين، والثالث إرشادات */
async function sheet(rows: Cell[][]) {
  const wb = new ExcelJS.Workbook();
  wb.addWorksheet('التعليمات').addRow(['تعليمات']);
  const ws = wb.addWorksheet('بيانات الموظفين');
  ws.addRow(['القسم الأول: يعبئه الموظف']);
  ws.addRow(HEAD);
  ws.addRow(['كما في الهوية', 'اختر من القائمة']);
  rows.forEach((r) => ws.addRow(r));
  // صف فارغ فيه معادلة فقط (مثل عمود الإدارة وحالة الصف في النموذج) لا يُعد موظفًا
  ws.getCell(rows.length + 4, 15).value = { formula: 'IFERROR(1/0,"")', result: '' };
  return Buffer.from(await wb.xlsx.writeBuffer());
}
const d = (s: string) => new Date(`${s}T00:00:00Z`);
const row = (name: string, idType: string, id: string, nationality: string, email: string, job: string, kind: string, basic: number, extra: Partial<Record<number, Cell>> = {}) => {
  const r: Cell[] = [name, idType, id, d('2030-01-01'), nationality, 'ذكر', d('1985-06-28'), '0551234567', email, d('2032-01-01'), 'SA03 8000 0000 6080 1016 7519', null, null,
    job, null, kind, d('2026-11-30'), 'محدد المدة', d('2026-11-30'), d('2027-11-30'), d('2026-12-31'), 'غير موثق', basic, 0, 0, 'نعم', null, 'مكتمل'];
  Object.entries(extra).forEach(([i, v]) => { r[Number(i)] = v ?? null; });
  return r;
};

describe('HR employee import from Excel', () => {
  let app: NestExpressApplication;
  let http: ReturnType<typeof request>;
  let uploadDir: string;
  const tk: Record<string, string> = {};
  const as = (t: string) => ({ Authorization: `Bearer ${t}` });
  const login = async (login: string, password: string, organization?: string) =>
    (await http.post('/api/auth/login').send({ login, password, organization }).expect(200)).body.accessToken as string;
  const H = '/api/hr';
  const send = (buf: Buffer, mode: string, token = tk.admin) =>
    http.post(`${H}/employees/import`).set(as(token)).field('mode', mode).attach('file', buf, 'employees.xlsx');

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
    const platform = await login('admin', 'Platform123');
    for (const [name, slug] of [['جمعية البر', 'albir'], ['جمعية أخرى', 'other']]) {
      await http.post('/api/platform/organizations').set(as(platform)).send({
        name, slug, adminFullName: 'مدير النظام', adminEmail: `admin@${slug}.org`, adminPassword: 'Admin12345',
      }).expect(201);
    }
    tk.admin = await login('admin@albir.org', 'Admin12345', 'albir');
    tk.other = await login('admin@other.org', 'Admin12345', 'other');
    const role = (await http.post('/api/roles').set(as(tk.admin)).send({ name: 'فريق شؤون الموظفين', permissions: ['hr.dashboard.read', 'hr.employees.manage'] }).expect(201)).body.id;
    await http.post('/api/users').set(as(tk.admin)).send({ fullName: 'موظف شؤون', email: 'clerk@albir.org', password: 'Pass12345', roleIds: [role] }).expect(201);
    tk.clerk = await login('clerk@albir.org', 'Pass12345', 'albir');
    // حساب دخول موجود بالبريد نفسه يُربط بالموظف عند الاستيراد
    await http.post('/api/users').set(as(tk.admin)).send({ fullName: 'ماجد', email: 'majed@albir.org', password: 'Pass12345', roleIds: [] }).expect(201);

    const unit = (await http.post(`${H}/units`).set(as(tk.admin)).send({ name: 'الإدارة التنفيذية', level: 0 }).expect(201)).body.id;
    for (const title of ['المدير التنفيذي', 'مسؤول البرامج والأنشطة']) {
      await http.post(`${H}/jobs`).set(as(tk.admin)).send({ title, unitId: unit, headcount: 1, purpose: 'عمل', responsibilities: ['مهمة'], experienceYears: 0, competencies: [], kpis: [] }).expect(201);
    }
  });

  afterAll(async () => {
    await app.get(DataSource).destroy();
    await app.close();
    rmSync(uploadDir, { recursive: true, force: true });
  });

  const good = () => [
    row('صالح محمد العنزي', 'هوية وطنية', '1012345678', 'سعودي', 'admin@albir.org', 'المدير التنفيذي', 'متعاون بعقد تعاون', 0),
    row('ماجد أحمد القادري', 'إقامة', '2123456789', 'يمني', 'Majed@albir.org', 'مسؤول البرامج والأنشطة', 'متعاون بعقد تعاون', 0),
    row('سارة علي الحربي', 'هوية وطنية', '1098765432', 'سعودي', 'sara@albir.org', 'مسؤول البرامج والأنشطة', 'موظف على الرواتب', 6000, { 8: 'admin@other.org', 17: 'غير محدد المدة', 19: null, 23: 1500, 25: 'لا' }),
  ];

  it('only users who manage employees and see salaries can import', async () => {
    await http.get(`${H}/employees/import/template`).set(as(tk.clerk)).expect(403);
    await send(await sheet(good()), 'check', tk.clerk).expect(403);
  });

  it('downloads a template with the organization jobs', async () => {
    const res = await http.get(`${H}/employees/import/template`).set(as(tk.admin)).buffer(true)
      .parse((r, cb) => { const chunks: Buffer[] = []; r.on('data', (c: Buffer) => chunks.push(c)); r.on('end', () => cb(null, Buffer.concat(chunks))); }).expect(200);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(res.body as ArrayBuffer);
    const ws = wb.getWorksheet('بيانات الموظفين')!;
    expect(ws.getCell(2, 1).value).toBe('الاسم الكامل (رباعي) *');
    const lists = wb.getWorksheet('القوائم')!;
    const jobs = lists.getColumn(4).values.slice(2);
    expect(jobs).toEqual(expect.arrayContaining(['المدير التنفيذي', 'مسؤول البرامج والأنشطة']));
    // النموذج المنزَّل نفسه يُقرأ بعد تعبئته
    ws.getRow(4).values = ['هند سعد القحطاني', 'هوية وطنية', '1055555555', '', 'سعودي', 'أنثى', '', '0559999999', 'hind@albir.org', '', '', '', '',
      'المدير التنفيذي', '', 'متعاون بعقد تعاون', 'بالمهمة', 2500, '2026-11-30', 'محدد المدة', '2026-11-30', '2027-11-30', '', 'موثق', '', '', '', 'نعم'];
    const r = (await send(Buffer.from(await wb.xlsx.writeBuffer()), 'check').expect(201)).body;
    expect(r.errors).toEqual([]);
    expect(r.employees).toEqual([expect.objectContaining({ fullName: 'هند سعد القحطاني', kind: 'متعاون', status: 'new' })]);
  });

  it('reports every wrong row and saves nothing', async () => {
    const rows = [
      ...good(),
      row('اشرف', 'إقامة', '2311111111', 'سوداني', 'ashraf@albir.org', 'مسؤول البرامج والأنشطة', 'متعاون بعقد تعاون', 0),
      row('خالد سعيد الشهري', 'هوية وطنية', '2222222222', 'سعودي', 'khaled@albir.org', 'وظيفة غير موجودة', 'متعاون بعقد تعاون', 0),
    ];
    const r = (await send(await sheet(rows), 'apply').expect(201)).body;
    expect(r.ok).toBe(false);
    expect(r.errors).toHaveLength(2);
    expect(r.errors[0]).toMatchObject({ row: 7, label: 'اشرف' });
    expect(r.errors[0].messages.join(' ')).toContain('الاسم الكامل');
    expect(r.errors[1].messages.join(' ')).toContain('رقم الهوية الوطنية يبدأ بـ 1');
    expect(r.errors[1].messages.join(' ')).toContain('الوظيفة «وظيفة غير موجودة» غير موجودة');
    expect((await http.get(`${H}/employees`).set(as(tk.admin)).expect(200)).body).toHaveLength(0);
  });

  it('checks without saving, then saves all employees and links their login by email', async () => {
    const buf = await sheet(good());
    const check = (await send(buf, 'check').expect(201)).body;
    expect(check).toMatchObject({ mode: 'check', ok: true, errors: [] });
    expect(check.employees.map((e: { status: string }) => e.status)).toEqual(['new', 'new', 'new']);
    expect(check.employees[1]).toMatchObject({ fullName: 'ماجد أحمد القادري', kind: 'متعاون (متطوع بلا أجر)', linkedUser: { fullName: 'ماجد', email: 'majed@albir.org' } });
    // المتعاون بلا أجر مكتوب يُنبَّه عليه حتى لا يكون الأجر منسيًا
    expect(check.warnings.filter((w: { messages: string[] }) => w.messages.join(' ').includes('متطوعًا بلا أجر'))).toHaveLength(2);
    // حساب مدير النظام لا يُربط بالبريد الذي يكتبه الموظف، ولا حساب جمعية أخرى
    expect(check.employees[0].linkedUser).toBeNull();
    expect(check.employees[2].linkedUser).toBeNull();
    expect((await http.get(`${H}/employees`).set(as(tk.admin)).expect(200)).body).toHaveLength(0);

    const done = (await send(buf, 'apply').expect(201)).body;
    expect(done.ok).toBe(true);
    const list = (await http.get(`${H}/employees`).set(as(tk.admin)).expect(200)).body as { id: string; fullName: string; employeeNo: number }[];
    expect(list.map((e) => e.fullName).sort()).toEqual(['سارة علي الحربي', 'صالح محمد العنزي', 'ماجد أحمد القادري'].sort());
    const majed = (await http.get(`${H}/employees/${list.find((e) => e.fullName === 'ماجد أحمد القادري')!.id}`).set(as(tk.admin)).expect(200)).body;
    expect(majed).toMatchObject({ employmentKind: 'contractor', payBasis: 'volunteer', payRate: null, isSaudi: false, nationality: 'يمني', email: 'majed@albir.org', iban: 'SA0380000000608010167519', attendanceExempt: true });
    expect(majed.userId).toBeTruthy();
    // سجل الاستيراد: من استورد، والملف، ومن أُضيف، وما رُبط
    const db = app.get(DataSource);
    const [log] = await db.query(`SELECT * FROM hr_employee_imports`);
    expect(log).toMatchObject({ created_by_name: 'مدير النظام', file_name: 'employees.xlsx' });
    expect(log.file_sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(log.employee_ids).toHaveLength(3);
    expect(log.links).toEqual([{ employeeId: majed.id, userId: majed.userId }]);
    const sara = (await http.get(`${H}/employees/${list.find((e) => e.fullName === 'سارة علي الحربي')!.id}`).set(as(tk.admin)).expect(200)).body;
    expect(sara).toMatchObject({ employmentKind: 'staff', basicSalary: 6000, contractType: 'indefinite', attendanceExempt: false });
    expect(sara.allowances).toEqual([expect.objectContaining({ code: 'housing', amount: 1500 })]);

    // إعادة رفع الملف لا تكرر أحدًا
    const again = (await send(buf, 'apply').expect(201)).body;
    expect(again.ok).toBe(true);
    expect(again.employees.every((e: { status: string }) => e.status === 'exists')).toBe(true);
    // لم يُضف أحد، فلا سجل استيراد جديد
    expect(await db.query(`SELECT id FROM hr_employee_imports`)).toHaveLength(1);
    expect((await http.get(`${H}/employees`).set(as(tk.admin)).expect(200)).body).toHaveLength(3);
  });

  it('another organization does not see the imported employees nor use this organization jobs', async () => {
    expect((await http.get(`${H}/employees`).set(as(tk.other)).expect(200)).body).toHaveLength(0);
    const r = (await send(await sheet(good()), 'check', tk.other).expect(201)).body;
    expect(r.ok).toBe(false);
    expect(r.errors[0].messages.join(' ')).toContain('غير موجودة في الهيكل');
  });

  it('rejects files that are not the template', async () => {
    await http.post(`${H}/employees/import`).set(as(tk.admin)).field('mode', 'check').attach('file', Buffer.from('a,b'), 'x.csv').expect(400);
    const wb = new ExcelJS.Workbook();
    wb.addWorksheet('أخرى').addRow(['x']);
    await send(Buffer.from(await wb.xlsx.writeBuffer()), 'check').expect(400);
    await send(await sheet(good()), 'delete').expect(400);
  });
});
