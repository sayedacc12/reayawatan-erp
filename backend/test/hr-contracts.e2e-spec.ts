import { Test } from '@nestjs/testing';
import { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/main';
import { durationText, OFFICIAL_TEMPLATES } from '../src/modules/hr/contract-templates';

/**
 * نماذج العقود في الموارد البشرية: النموذجان الجاهزان يُضافان مرة واحدة، والتعديل والإضافة والنسخ والإيقاف والاسترجاع
 * بسجل، والمتغير غير المعروف يُرفض، والعقد المعبأ من ملف الموظف يحتاج صلاحيتي الموظفين والرواتب، والجمعيات معزولة.
 */
const DB = process.env.TEST_DATABASE_URL ?? 'postgres://erp:erp@localhost:5432/charity_erp_test';
const H = '/api/hr';

describe('HR contract templates', () => {
  let app: NestExpressApplication;
  let http: ReturnType<typeof request>;
  const tk: Record<string, string> = {};
  const ids: Record<string, string> = {};
  const as = (t: string) => ({ Authorization: `Bearer ${t}` });
  const login = async (login: string, password: string, organization?: string) =>
    (await http.post('/api/auth/login').send({ login, password, organization }).expect(200)).body.accessToken as string;
  type Tpl = { id: string; name: string; kind: string; isDefault: boolean; isActive: boolean; officialKey: string | null; version: number; clauses: { id: string; title: string; body: string }[]; history: { action: string }[] };
  const list = async (t = tk.admin) => (await http.get(`${H}/contract-templates`).set(as(t)).expect(200)).body as { templates: Tpl[]; variables: { names: string[] }[] };

  beforeAll(async () => {
    Object.assign(process.env, { DATABASE_URL: DB, JWT_SECRET: 'test-secret', PLATFORM_ADMIN_EMAIL: 'platform@test.org', PLATFORM_ADMIN_PASSWORD: 'Platform123' });
    const reset = new DataSource({ type: 'postgres', url: DB });
    await reset.initialize();
    await reset.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await reset.destroy();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = configureApp(moduleRef.createNestApplication<NestExpressApplication>());
    await app.init();
    http = request(app.getHttpServer());
    const platform = await login('admin', 'Platform123');
    for (const slug of ['nour', 'amal']) {
      await http.post('/api/platform/organizations').set(as(platform)).send({ name: `جمعية ${slug}`, slug, adminFullName: 'المدير', adminEmail: `ceo@${slug}.org`, adminPassword: 'Admin12345' }).expect(201);
    }
    tk.admin = await login('ceo@nour.org', 'Admin12345', 'nour');
    tk.other = await login('ceo@amal.org', 'Admin12345', 'amal');
    const role = async (name: string, permissions: string[]) => (await http.post('/api/roles').set(as(tk.admin)).send({ name, permissions }).expect(201)).body.id;
    const user = async (key: string, roleIds: string[]) => {
      await http.post('/api/users').set(as(tk.admin)).send({ fullName: key, email: `${key}@nour.org`, password: 'Pass12345', roleIds }).expect(201);
      tk[key] = await login(`${key}@nour.org`, 'Pass12345', 'nour');
    };
    await user('hr', [await role('فريق العقود التجريبي', ['hr.dashboard.read', 'hr.employees.manage'])]);
    await user('viewer', [await role('مطلع على الرواتب فقط', ['hr.dashboard.read', 'hr.salaries.read'])]);

    ids.unit = (await http.post(`${H}/units`).set(as(tk.admin)).send({ name: 'الإدارة العامة', level: 0 }).expect(201)).body.id;
    const job = { title: 'أخصائي اجتماعي', unitId: ids.unit, headcount: 3, purpose: 'عمل', responsibilities: ['مهمة'], experienceYears: 0, competencies: [], kpis: [] };
    ids.job = (await http.post(`${H}/jobs`).set(as(tk.admin)).send(job).expect(201)).body.id;
    const base = { nationality: 'سعودي', isSaudi: true, gender: 'male', jobId: ids.job, hireDate: '2026-01-01', contractStart: '2026-01-01', qiwaStatus: 'pending', gosiFirstRegistration: '2020-01-01' };
    ids.staff = (await http.post(`${H}/employees`).set(as(tk.admin)).send({
      ...base, fullName: 'سعد محمد العتيبي', nationalId: '1000000011', contractType: 'fixed', contractEnd: '2026-12-31', probationEnd: '2026-03-31',
      basicSalary: 8000, allowances: [{ code: 'housing', name: 'بدل السكن', amount: 2000 }, { code: 'transport', name: 'بدل النقل', amount: 800 }], iban: 'SA0380000000608010167519',
    }).expect(201)).body.id;
    ids.contractor = (await http.post(`${H}/employees`).set(as(tk.admin)).send({
      ...base, fullName: 'فهد عبدالله القحطاني', nationalId: '1000000012', contractType: 'temporary', contractEnd: '2026-06-30', basicSalary: 0, allowances: [],
      employmentKind: 'contractor', payBasis: 'daily', payRate: 450,
    }).expect(201)).body.id;
  }, 60_000);

  afterAll(async () => {
    await app.get(DataSource).destroy();
    await app.close();
  });

  it('adds the two ready templates once, with the variables list', async () => {
    const [a, b] = await Promise.all([list(), list()]);
    expect(a.templates).toHaveLength(2);
    expect(b.templates).toHaveLength(2);
    const r = await list();
    expect(r.templates.map((t) => t.officialKey).sort()).toEqual(['contractor', 'qiwa-staff']);
    expect(r.templates.every((t) => t.isDefault && t.isActive && t.version === 1)).toBe(true);
    expect(r.variables.flatMap((g) => g.names)).toContain('اسم الموظف');
    // كل متغير في النصوص الجاهزة معروف
    const known = new Set(r.variables.flatMap((g) => g.names));
    for (const o of OFFICIAL_TEMPLATES) for (const c of o.clauses) for (const m of c.body.matchAll(/\{\{([^{}]+)\}\}/g)) expect(known.has(m[1])).toBe(true);
    ids.qiwa = r.templates.find((t) => t.officialKey === 'qiwa-staff')!.id;
    ids.coop = r.templates.find((t) => t.officialKey === 'contractor')!.id;
  });

  it('only settings managers change templates; other organizations get 404', async () => {
    await http.get(`${H}/contract-templates`).set(as(tk.viewer)).expect(403);
    const body = { name: 'عقد تدريب', kind: 'staff', clauses: [{ title: 'البند الأول', body: 'يتدرب {{اسم الموظف}}' }] };
    await http.post(`${H}/contract-templates`).set(as(tk.hr)).send(body).expect(403);
    await http.put(`${H}/contract-templates/${ids.qiwa}`).set(as(tk.other)).send(body).expect(404);
    await http.post(`${H}/contract-templates/${ids.qiwa}/status`).set(as(tk.other)).send({ isActive: false }).expect(404);
    await http.post(`${H}/contract-templates/${ids.qiwa}/duplicate`).set(as(tk.other)).expect(404);
    await http.post(`${H}/contract-templates/${ids.qiwa}/restore`).set(as(tk.other)).expect(404);
    // الجمعية الأخرى لها نماذجها الخاصة
    expect((await list(tk.other)).templates.some((t) => t.id === ids.qiwa)).toBe(false);
  });

  it('edits clauses with history, rejects unknown variables, and keeps one default per kind', async () => {
    const t = (await list()).templates.find((x) => x.id === ids.qiwa)!;
    const clauses = [...t.clauses, { title: 'البند الثاني عشر: التأمين الطبي', body: 'يحصل {{اسم الموظف}} على تأمين طبي من الفئة (أ).' }];
    const dto = { name: t.name, kind: t.kind, clauses, signatoryName: 'خالد السبيعي', signatoryTitle: 'المدير التنفيذي', city: 'الرياض', isDefault: true };
    const bad = await http.put(`${H}/contract-templates/${ids.qiwa}`).set(as(tk.admin)).send({ ...dto, clauses: [...clauses, { title: 'خطأ', body: 'الراتب {{الراتب الاساسى}}' }] }).expect(400);
    expect(bad.body.message).toContain('{{الراتب الاساسى}}');
    await http.put(`${H}/contract-templates/${ids.qiwa}`).set(as(tk.admin)).send({ ...dto, clauses: [] }).expect(400);
    const saved = (await http.put(`${H}/contract-templates/${ids.qiwa}`).set(as(tk.admin)).send(dto).expect(200)).body as Tpl;
    expect(saved).toMatchObject({ version: 2, signatoryName: 'خالد السبيعي', city: 'الرياض' });
    expect(saved.clauses).toHaveLength(t.clauses.length + 1);
    expect(saved.history.map((h) => h.action)).toEqual(['update', 'create']);

    const created = (await http.post(`${H}/contract-templates`).set(as(tk.admin)).send({ name: 'عقد عمل عن بعد', kind: 'staff', isDefault: true, clauses: [{ title: 'العمل عن بعد', body: 'يعمل {{اسم الموظف}} عن بعد بوظيفة {{المسمى الوظيفي}}.' }] }).expect(201)).body as Tpl;
    await http.post(`${H}/contract-templates`).set(as(tk.admin)).send({ name: 'عقد عمل عن بعد', kind: 'staff', clauses: [{ title: 'بند', body: 'نص' }] }).expect(409);
    let r = await list();
    expect(r.templates.filter((x) => x.kind === 'staff' && x.isDefault).map((x) => x.id)).toEqual([created.id]);
    ids.remote = created.id;

    const copy = (await http.post(`${H}/contract-templates/${ids.coop}/duplicate`).set(as(tk.admin)).expect(201)).body as Tpl;
    expect(copy).toMatchObject({ name: 'عقد تعاون (متعاون) (نسخة)', kind: 'contractor', isDefault: false, officialKey: null });

    // الإيقاف يلغي الافتراضية، ولا يُطبع منه عقد
    const off = (await http.post(`${H}/contract-templates/${ids.remote}/status`).set(as(tk.admin)).send({ isActive: false }).expect(200)).body as Tpl;
    expect(off).toMatchObject({ isActive: false, isDefault: false });
    await http.get(`${H}/employees/${ids.staff}/contract?templateId=${ids.remote}`).set(as(tk.admin)).expect(400);
    r = await list();
    expect(r.templates.find((x) => x.id === ids.remote)!.history[0].action).toBe('archive');

    // استرجاع النص الجاهز يعيد البنود ويحفظ ما قبلها في السجل
    const restored = (await http.post(`${H}/contract-templates/${ids.qiwa}/restore`).set(as(tk.admin)).expect(200)).body as Tpl;
    expect(restored.clauses).toHaveLength(OFFICIAL_TEMPLATES[0].clauses.length);
    expect(restored).toMatchObject({ version: 3, signatoryName: 'خالد السبيعي' });
    await http.post(`${H}/contract-templates/${copy.id}/restore`).set(as(tk.admin)).expect(400);
    // لا يُسترجع نص عقد الموظف على نموذج متعاون
    await http.post(`${H}/contract-templates/${ids.coop}/restore?key=qiwa-staff`).set(as(tk.admin)).expect(400);
  });

  it('fills the employee contract from the profile, policy and organization', async () => {
    await http.get(`${H}/employees/${ids.staff}/contract`).set(as(tk.hr)).expect(403);
    await http.get(`${H}/employees/${ids.staff}/contract`).set(as(tk.viewer)).expect(403);
    await http.get(`${H}/employees/${ids.staff}/contract`).set(as(tk.other)).expect(404);
    await http.get(`${H}/employees/${ids.staff}/contract?templateId=${ids.qiwa}`).set(as(tk.other)).expect(404);

    const c = (await http.get(`${H}/employees/${ids.staff}/contract`).set(as(tk.admin)).expect(200)).body;
    expect(c.template).toMatchObject({ id: ids.qiwa, kind: 'staff', mismatch: false });
    const text = c.clauses.flatMap((x: { paragraphs: string[] }) => x.paragraphs).join('\n');
    expect(text).not.toMatch(/\{\{/);
    for (const s of ['سعد محمد العتيبي', '1000000011', 'أخصائي اجتماعي', 'الإدارة العامة', 'الرياض', 'خالد السبيعي', 'سنة واحدة', '90 يومًا',
      '8,000.00 ريال', 'بدل السكن 2,000.00 ريال', '10,800.00 ريال', 'SA0380000000608010167519', 'جمعية nour', '30 يومًا', '60 يومًا', '180 يومًا', 'منصة قوى']) {
      expect(text).toContain(s);
    }
    expect(c.missing).toEqual(expect.arrayContaining(['رقم ترخيص الجمعية', 'تاريخ الميلاد']));

    // المتعاون يأخذ نموذج المتعاون الافتراضي بأجره اليومي
    const k = (await http.get(`${H}/employees/${ids.contractor}/contract`).set(as(tk.admin)).expect(200)).body;
    expect(k.template).toMatchObject({ id: ids.coop, kind: 'contractor' });
    const kt = k.clauses.flatMap((x: { paragraphs: string[] }) => x.paragraphs).join('\n');
    expect(kt).toContain('عن كل يوم عمل قدره 450.00 ريال');
    // اختيار نموذج من نوع آخر مسموح مع تنبيه
    const mixed = (await http.get(`${H}/employees/${ids.contractor}/contract?templateId=${ids.qiwa}`).set(as(tk.admin)).expect(200)).body;
    expect(mixed.template.mismatch).toBe(true);
  });

  it('describes contract durations in Arabic', () => {
    expect(durationText('2026-01-01', '2026-12-31')).toBe('سنة واحدة');
    expect(durationText('2026-01-01', '2028-06-30')).toBe('سنتان و6 أشهر');
    expect(durationText('2026-01-01', null)).toBe('غير محددة المدة');
  });
});
