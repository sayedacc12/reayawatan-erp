import { Test } from '@nestjs/testing';
import { NestExpressApplication } from '@nestjs/platform-express';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/main';
import { PeopleService } from '../src/modules/hr/people.service';
import { RecruitmentService } from '../src/modules/hr/recruitment.service';
import { RecruitmentScreen1798510000000 } from '../src/migrations/1798510000000-RecruitmentScreen';

/**
 * التوظيف والمقابلات الشخصية (QP-HR-01): إعلان الوظيفة في صفحة التوظيف بالموقع، التقديم بالسيرة الذاتية، إضافة مرشح
 * من داخل النظام، لجنة من شخصين على الأقل، نموذج التقييم بالمعايير وإقرار عدم التعارض، توصية اللجنة والتحقق قبل التعيين،
 * اعتماد التعيين، ثم إنشاء ملف المتعاون من المرشح المعتمد مع اشتراط المقابلة للتعيين. وصلاحيات 403 وعزل 404.
 */
const DB = process.env.TEST_DATABASE_URL ?? 'postgres://erp:erp@localhost:5432/charity_erp_test';
const day = (n: number) => new Date(Date.now() + 3 * 3600000 + n * 86400000).toISOString().slice(0, 10);
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const ALL5 = (codes: string[], v = 5) => Object.fromEntries(codes.map((c) => [c, v]));

describe('Recruitment and personal interviews', () => {
  let app: NestExpressApplication;
  let http: ReturnType<typeof request>;
  let uploadDir: string;
  const tk: Record<string, string> = {};
  const ids: Record<string, string> = {};
  let codes: string[] = [];
  const as = (t: string) => ({ Authorization: `Bearer ${t}` });
  const R = '/api/hr/recruitment';
  const H = '/api/hr';
  const W = '/api/public/web/careers';

  beforeAll(async () => {
    uploadDir = mkdtempSync(join(tmpdir(), 'rw-cv-'));
    Object.assign(process.env, {
      DATABASE_URL: DB, JWT_SECRET: 'test-secret', COMPANY_SLUG: 'rw-test', COMPANY_NAME: 'رعاية وطن', UPLOAD_DIR: uploadDir,
      DIRECTOR_EMAIL: 'director@rw.test', DIRECTOR_USERNAME: 'director', DIRECTOR_PASSWORD: 'RwAdmin2026',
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
    const login = async (login: string, password: string, organization?: string) =>
      (await http.post('/api/auth/login').send({ login, password, organization }).expect(200)).body.accessToken as string;
    tk.director = await login('director', 'RwAdmin2026');

    // مسؤول الموارد البشرية: يدير التوظيف ولا يعتمد التعيين. موظف آخر بلا صلاحية التوظيف.
    const hrRole = await http.post('/api/roles').set(as(tk.director)).send({ name: 'شؤون التوظيف', permissions: ['hr.dashboard.read', 'hr.recruitment.manage', 'hr.employees.manage'] }).expect(201);
    await http.post('/api/users').set(as(tk.director)).send({ fullName: 'مسؤول الموارد البشرية', email: 'hr@rw.test', password: 'HrOfficer2026', roleIds: [hrRole.body.id] }).expect(201);
    tk.hr = await login('hr@rw.test', 'HrOfficer2026');
    const clerkRole = await http.post('/api/roles').set(as(tk.director)).send({ name: 'مطلع', permissions: ['hr.dashboard.read'] }).expect(201);
    await http.post('/api/users').set(as(tk.director)).send({ fullName: 'موظف مطلع', email: 'clerk@rw.test', password: 'Clerk12345', roleIds: [clerkRole.body.id] }).expect(201);
    tk.clerk = await login('clerk@rw.test', 'Clerk12345');

    const platform = await login('admin', 'Platform123');
    await http.post('/api/platform/organizations').set(as(platform))
      .send({ name: 'منشأة أخرى', slug: 'other', adminFullName: 'مدير', adminEmail: 'o@other.org', adminPassword: 'Admin12345' }).expect(201);
    tk.other = await login('o@other.org', 'Admin12345', 'other');

    ids.unit = (await http.post(`${H}/units`).set(as(tk.director)).send({ name: 'الإدارة العامة', level: 0 }).expect(201)).body.id;
    ids.job = (await http.post(`${H}/jobs`).set(as(tk.director)).send({
      title: 'مستشار تخطيط استراتيجي', unitId: ids.unit, headcount: 2, responsibilities: ['إعداد الخطط الاستراتيجية للعملاء'], competencies: [], kpis: [],
      qualifications: 'بكالوريوس إدارة أعمال', experienceYears: 3,
    }).expect(201)).body.id;
    const emp = (fullName: string, nationalId: string) => http.post(`${H}/employees`).set(as(tk.director)).send({
      fullName, nationalId, nationality: 'سعودي', isSaudi: true, gender: 'male', jobId: ids.job, hireDate: day(-100), contractType: 'fixed',
      contractStart: day(-100), contractEnd: day(265), qiwaStatus: 'documented', employmentKind: 'contractor', payBasis: 'volunteer', payRate: null, basicSalary: 0, allowances: [],
    }).expect(201);
    ids.chair = (await emp('سلمان عبدالله المطيري', '1012345671')).body.id;
    ids.member = (await emp('عبدالإله محمد السراء', '1012345672')).body.id;
  }, 120000);

  afterAll(async () => {
    await app.get(DataSource).destroy();
    await app.close();
    rmSync(uploadDir, { recursive: true, force: true });
  });

  it('ships the approved interview criteria without manual entry, and validates weights', async () => {
    const c = await http.get(`${R}/config`).set(as(tk.hr)).expect(200);
    expect(c.body.criteria).toHaveLength(8);
    expect(c.body.criteria.reduce((s: number, x: { weight: number }) => s + x.weight, 0)).toBe(100);
    expect(c.body).toMatchObject({ passScore: 70, minCommittee: 2, requireInterview: false });
    codes = c.body.criteria.map((x: { code: string }) => x.code);
    // الإعدادات لصاحب صلاحية الإعدادات فقط، والأوزان مجموعها 100، واللجنة شخصان على الأقل
    await http.put(`${R}/config`).set(as(tk.hr)).send({ ...c.body }).expect(403);
    const bad = { criteria: c.body.criteria.map((x: object) => ({ ...x, weight: 10 })), passScore: 70, minCommittee: 2, requireInterview: false };
    expect((await http.put(`${R}/config`).set(as(tk.director)).send(bad).expect(400)).body.message).toContain('100');
    await http.put(`${R}/config`).set(as(tk.director)).send({ criteria: c.body.criteria, passScore: 70, minCommittee: 1, requireInterview: false }).expect(400);
    // تفعيل اشتراط المقابلة للتعيين في منشأة الشركة مرة واحدة
    expect(await app.get(RecruitmentService).applyCompanyDefaults()).toBe(true);
    expect(await app.get(RecruitmentService).applyCompanyDefaults()).toBe(false);
    expect((await http.get(`${R}/config`).set(as(tk.hr)).expect(200)).body.requireInterview).toBe(true);
    // المنح الآلي مسجل باسم النظام، ومعه أسماء الأدوار التي أُضيفت لها الصلاحيات
    const [st] = await app.get(DataSource).query(`SELECT applied_by, results FROM organization_starters WHERE module_code = 'hr.recruitment'`);
    expect(st.applied_by).toBe('النظام (قرار المالك)');
    expect(JSON.stringify(st.results)).toContain('أُضيفت «hr.recruitment.manage» إلى');
    // الاستيراد من Excel لا يتجاوز شرط المقابلة
    const me = await http.get('/api/auth/me').set(as(tk.hr)).expect(200);
    await expect(app.get(PeopleService).createMany({ organizationId: me.body.user.organizationId } as never, [])).rejects.toThrow('المقابلة الشخصية');
  });

  it('adds the recruitment screen to a company whose screens are limited, so it shows after the update', async () => {
    const db = app.get(DataSource);
    const me = await http.get('/api/auth/me').set(as(tk.hr)).expect(200);
    const org = me.body.user.organizationId;
    await db.query(`UPDATE organizations SET allowed_screens = '["/hr", "/hr/employees"]'::jsonb WHERE id = $1`, [org]);
    const hidden = await http.get('/api/auth/me').set(as(tk.hr)).expect(200);
    expect(hidden.body.screens.hidden).toContain('/hr/recruitment');
    const qr = db.createQueryRunner();
    await new RecruitmentScreen1798510000000().up(qr);
    await new RecruitmentScreen1798510000000().up(qr);
    await qr.release();
    const [{ s }] = await db.query(`SELECT allowed_screens AS s FROM organizations WHERE id = $1`, [org]);
    expect(s.filter((x: string) => x === '/hr/recruitment')).toHaveLength(1);
    const shown = await http.get('/api/auth/me').set(as(tk.hr)).expect(200);
    expect(shown.body.screens.allowed).toContain('/hr/recruitment');
    expect(shown.body.user.permissions).toContain('hr.recruitment.manage');
    await db.query(`UPDATE organizations SET allowed_screens = NULL WHERE id = $1`, [org]);
  });

  it('shows the recruitment screen in the menu to whoever approves hiring, not only to whoever manages it', async () => {
    const role = await http.post('/api/roles').set(as(tk.director)).send({ name: 'معتمد التعيين', permissions: ['hr.dashboard.read', 'hr.recruitment.approve'] }).expect(201);
    await http.post('/api/users').set(as(tk.director)).send({ fullName: 'معتمد التعيين', email: 'ceo@rw.test', password: 'Approver2026', roleIds: [role.body.id] }).expect(201);
    const ceo = (await http.post('/api/auth/login').send({ login: 'ceo@rw.test', password: 'Approver2026' }).expect(200)).body.accessToken as string;
    const paths = async (t: string) => ((await http.get('/api/auth/me').set(as(t)).expect(200)).body.apps as { menu: { path: string }[] }[])
      .flatMap((a) => a.menu.map((m) => m.path));
    expect(await paths(ceo)).toContain('/hr/recruitment');
    expect(await paths(tk.hr)).toContain('/hr/recruitment');
    expect(await paths(tk.clerk)).not.toContain('/hr/recruitment');
    await http.get(`${R}/candidates`).set(as(ceo)).expect(200);
  });

  it('publishes a job posting on the careers page and accepts applications with a PDF CV', async () => {
    const base = { jobId: ids.job, title: 'مستشار تخطيط استراتيجي', summary: 'نبحث عن مستشار يقود مشاريع التخطيط الاستراتيجي للجمعيات', engagement: 'contractor', isPublished: true };
    await http.post(`${R}/postings`).set(as(tk.clerk)).send(base).expect(403);
    await http.post(`${R}/postings`).set(as(tk.other)).send(base).expect(404);
    ids.posting = (await http.post(`${R}/postings`).set(as(tk.hr)).send(base).expect(201)).body.id;
    ids.draft = (await http.post(`${R}/postings`).set(as(tk.hr)).send({ ...base, title: 'مسودة', isPublished: false }).expect(201)).body.id;
    const pub = await http.get(W).expect(200);
    expect(pub.body.postings.map((p: { id: string }) => p.id)).toEqual([ids.posting]);
    expect(JSON.stringify(pub.body)).not.toContain(ids.job);

    const form = (r: request.Test, f: Record<string, string>) => Object.entries(f).reduce((x, [k, v]) => x.field(k, v), r);
    const applicant = { fullName: 'نورة سعد العتيبي', email: 'Noura@Mail.com', phone: '0551234567', education: 'ماجستير', experienceYears: '6', consent: 'true', postingId: ids.posting };
    // الموافقة على معالجة البيانات إلزامية، والسيرة PDF فقط، وطلب الإعلان غير المنشور يُرفض
    await form(http.post(`${W}/apply`), { ...applicant, consent: 'false' }).attach('cv', PDF, 'cv.pdf').expect(400);
    await form(http.post(`${W}/apply`), applicant).attach('cv', PNG, 'cv.png').expect(400);
    await form(http.post(`${W}/apply`), { ...applicant, postingId: ids.draft }).expect(400);
    await form(http.post(`${W}/apply`), applicant).attach('cv', PDF, 'cv.pdf').expect(201);
    // تكرار الطلب لا ينشئ مرشحًا جديدًا، والحقل المخفي يُهمل بصمت
    await form(http.post(`${W}/apply`), applicant).attach('cv', PDF, 'cv2.pdf').expect(201);
    await form(http.post(`${W}/apply`), { ...applicant, email: 'bot@spam.com', website: 'x' }).expect(201);
    // السيرة الذاتية إلزامية في الخادم كما في النموذج
    await form(http.post(`${W}/apply`), { fullName: 'بلا سيرة ذاتية', email: 'nocv@mail.com', consent: 'true' }).expect(400);
    // طلب توظيف عام بلا إعلان
    await form(http.post(`${W}/apply`), { fullName: 'خالد ناصر الدوسري', email: 'khaled@mail.com', consent: 'true' }).attach('cv', PDF, 'khaled.pdf').expect(201);

    const list = await http.get(`${R}/candidates`).set(as(tk.hr)).expect(200);
    expect(list.body).toHaveLength(2);
    const noura = list.body.find((c: { email: string }) => c.email === 'noura@mail.com');
    expect(noura).toMatchObject({ source: 'website', jobId: ids.job, engagement: 'contractor', hasCv: true, status: 'new' });
    ids.noura = noura.id;
    const cv = await http.get(`${R}/candidates/${ids.noura}/cv`).set(as(tk.hr)).expect(200);
    expect(cv.headers['content-disposition']).toContain('attachment');
    // صلاحيات وعزل
    await http.get(`${R}/candidates`).set(as(tk.clerk)).expect(403);
    await http.get(`${R}/candidates/${ids.noura}`).set(as(tk.other)).expect(404);
    await http.get(`${R}/candidates/${ids.noura}/cv`).set(as(tk.other)).expect(404);
    expect((await http.get(`${R}/candidates`).set(as(tk.other)).expect(200)).body).toEqual([]);
    // لا يُحذف إعلان عليه طلبات
    await http.delete(`${R}/postings/${ids.posting}`).set(as(tk.hr)).expect(400);
  });

  it('lets HR add a candidate who did not apply on the website', async () => {
    const c = await http.post(`${R}/candidates`).set(as(tk.hr)).send({
      fullName: 'فهد علي القحطاني', email: 'fahad@mail.com', jobId: ids.job, engagement: 'contractor', source: 'referral', note: 'ترشيح من عضو المجلس',
    }).expect(201);
    expect(c.body).toMatchObject({ candidateNo: 3, source: 'referral', status: 'new', sourceLabel: 'ترشيح' });
    ids.fahad = c.body.id;
    await http.post(`${R}/candidates`).set(as(tk.hr)).send({ fullName: 'مصدر الموقع', email: 'x@mail.com', engagement: 'staff', source: 'website' }).expect(400);
    await http.post(`${R}/candidates`).set(as(tk.other)).send({ fullName: 'منشأة أخرى', email: 'y@mail.com', jobId: ids.job, engagement: 'staff', source: 'manual' }).expect(404);
    await http.post(`${R}/candidates/${ids.fahad}/cv`).set(as(tk.hr)).attach('cv', PDF, 'fahad.pdf').expect(200);
  });

  it('runs the interview: committee of two, evaluation form, recommendation, approval', async () => {
    const committee = [{ employeeId: ids.chair, role: 'chair' }, { employeeId: ids.member, role: 'member' }];
    const sched = { candidateId: ids.noura, interviewDate: day(2), interviewTime: '10:00', mode: 'in_person', location: 'مقر الشركة' };
    await http.post(`${R}/interviews`).set(as(tk.hr)).send({ ...sched, committee: [committee[0]] }).expect(400);
    await http.post(`${R}/interviews`).set(as(tk.hr)).send({ ...sched, committee: [{ ...committee[0] }, { ...committee[1], role: 'chair' }] }).expect(400);
    await http.post(`${R}/interviews`).set(as(tk.other)).send({ ...sched, committee }).expect(404);
    const i = await http.post(`${R}/interviews`).set(as(tk.hr)).send({ ...sched, committee: [...committee, { name: 'مستشار خارجي', title: 'خبير تخطيط', role: 'member' }] }).expect(201);
    ids.int = i.body.id;
    expect(i.body).toMatchObject({ interviewNo: 1, round: 1, status: 'scheduled', passScore: 70 });
    expect(i.body.criteria).toHaveLength(8);
    expect((await http.get(`${R}/candidates/${ids.noura}`).set(as(tk.hr)).expect(200)).body.status).toBe('interview');
    // لا مقابلة ثانية مفتوحة للمرشح نفسه
    await http.post(`${R}/interviews`).set(as(tk.hr)).send({ ...sched, committee }).expect(400);
    const [chair, member, ext] = i.body.committee as { key: string }[];
    const ev = (key: string, v: number, extra: Record<string, unknown> = {}) =>
      http.post(`${R}/interviews/${ids.int}/evaluations`).set(as(tk.hr)).send({ memberKey: key, scores: ALL5(codes, v), recommendation: 'accept', noConflict: true, ...extra });
    // إقرار عدم التعارض إلزامي، وكل المعايير من 1 إلى 5
    await ev(chair.key, 5, { noConflict: false }).expect(400);
    await ev(chair.key, 6).expect(400);
    await ev(chair.key, 5, { scores: { [codes[0]]: 5 } }).expect(400);
    await ev(chair.key, 3).expect(200);
    await ev(member.key, 3).expect(200);
    await http.post(`${R}/interviews/${ids.int}/evaluations`).set(as(tk.clerk)).send({ memberKey: chair.key, scores: ALL5(codes), recommendation: 'accept', noConflict: true }).expect(403);
    const checks = { qualifications: true, experience: true, noLegalBar: true, noRelative: true };
    // لم يُقيّم كل الأعضاء
    await http.post(`${R}/interviews/${ids.int}/recommend`).set(as(tk.hr)).send({ recommendation: 'accept', note: 'مرشحة مناسبة', checks }).expect(400);
    await ev(ext.key, 3).expect(200);
    // النتيجة 60 أقل من درجة النجاح 70
    const low = await http.post(`${R}/interviews/${ids.int}/recommend`).set(as(tk.hr)).send({ recommendation: 'accept', note: 'مرشحة مناسبة', checks }).expect(400);
    expect(low.body.message).toContain('60');
    // تعديل التقييم قبل التوصية
    await ev(chair.key, 5).expect(200);
    await ev(member.key, 4).expect(200);
    const got = await ev(ext.key, 4, { strengths: 'خبرة في خطط الجمعيات الصحية' }).expect(200);
    expect(got.body.score).toBe(86.67);
    await http.post(`${R}/interviews/${ids.int}/recommend`).set(as(tk.hr)).send({ recommendation: 'accept', note: 'مرشحة مناسبة', checks: { ...checks, noRelative: false } }).expect(400);
    await http.post(`${R}/interviews/${ids.int}/recommend`).set(as(tk.hr)).send({ recommendation: 'accept', note: 'أعلى نتيجة وخبرة مناسبة', checks }).expect(200);
    expect((await http.get(`${R}/candidates/${ids.noura}`).set(as(tk.hr)).expect(200)).body.status).toBe('pending');

    // الاعتماد لصاحب صلاحية اعتماد التعيين فقط
    await http.post(`${R}/interviews/${ids.int}/decision`).set(as(tk.hr)).send({ decision: 'accept' }).expect(403);
    await http.post(`${R}/interviews/${ids.int}/decision`).set(as(tk.other)).send({ decision: 'accept' }).expect(404);
    await http.post(`${R}/interviews/${ids.int}/decision`).set(as(tk.director)).send({ decision: 'reject' }).expect(400);
    // إعادة للجنة ثم توصية جديدة ثم الاعتماد
    await http.post(`${R}/interviews/${ids.int}/decision`).set(as(tk.director)).send({ decision: 'return', note: 'أرفقوا التحقق من الشهادة' }).expect(200);
    await http.post(`${R}/interviews/${ids.int}/recommend`).set(as(tk.hr)).send({ recommendation: 'accept', note: 'تم التحقق من الشهادة', checks }).expect(200);
    const d = await http.post(`${R}/interviews/${ids.int}/decision`).set(as(tk.director)).send({ decision: 'accept', note: 'يعتمد التعيين' }).expect(200);
    expect(d.body).toMatchObject({ status: 'approved', decidedByName: expect.any(String) });
    expect(d.body.history.map((h: { action: string }) => h.action)).toEqual(['schedule', 'evaluate', 'evaluate', 'evaluate', 'evaluate', 'evaluate', 'evaluate', 'recommend', 'return', 'recommend', 'accept']);
  });

  it('rejects a weak candidate on the committee recommendation', async () => {
    const i = await http.post(`${R}/interviews`).set(as(tk.hr)).send({
      candidateId: ids.fahad, interviewDate: day(3), mode: 'remote', committee: [{ employeeId: ids.chair, role: 'chair' }, { employeeId: ids.member, role: 'member' }],
    }).expect(201);
    for (const m of i.body.committee) {
      await http.post(`${R}/interviews/${i.body.id}/evaluations`).set(as(tk.hr)).send({ memberKey: m.key, scores: ALL5(codes, 2), recommendation: 'reject', noConflict: true }).expect(200);
    }
    await http.post(`${R}/interviews/${i.body.id}/recommend`).set(as(tk.hr))
      .send({ recommendation: 'reject', note: 'الخبرة لا تناسب الوظيفة', checks: { qualifications: true, experience: false, noLegalBar: true, noRelative: true } }).expect(200);
    await http.post(`${R}/interviews/${i.body.id}/decision`).set(as(tk.director)).send({ decision: 'accept' }).expect(400);
    await http.post(`${R}/interviews/${i.body.id}/decision`).set(as(tk.director)).send({ decision: 'reject' }).expect(200);
    expect((await http.get(`${R}/candidates/${ids.fahad}`).set(as(tk.hr)).expect(200)).body.status).toBe('rejected');
    await http.get(`${R}/candidates/${ids.fahad}/hire`).set(as(tk.hr)).expect(400);
  });

  it('hires only from an approved candidate when the interview is required', async () => {
    const draft = (await http.get(`${R}/candidates/${ids.noura}/hire`).set(as(tk.hr)).expect(200)).body;
    expect(draft).toMatchObject({ candidateId: ids.noura, jobId: ids.job, employmentKind: 'contractor' });
    const body = {
      fullName: draft.fullName, nationalId: '1012345673', nationality: 'سعودية', isSaudi: true, gender: 'female', jobId: ids.job, hireDate: day(0),
      contractType: 'fixed', contractStart: day(0), contractEnd: day(364), qiwaStatus: 'documented', employmentKind: 'contractor', payBasis: 'task', payRate: 5000, basicSalary: 0, allowances: [],
    };
    // بلا مرشح معتمد يُرفض التعيين لأن الإعدادات تشترط المقابلة
    expect((await http.post(`${H}/employees`).set(as(tk.hr)).send(body).expect(400)).body.message).toContain('المقابلة');
    await http.post(`${H}/employees`).set(as(tk.hr)).send({ ...body, candidateId: ids.fahad }).expect(400);
    const e = await http.post(`${H}/employees`).set(as(tk.hr)).send({ ...body, candidateId: ids.noura }).expect(201);
    const c = await http.get(`${R}/candidates/${ids.noura}`).set(as(tk.hr)).expect(200);
    expect(c.body).toMatchObject({ status: 'hired', employeeId: e.body.id });
    // لا يُعيَّن المرشح مرتين
    await http.post(`${H}/employees`).set(as(tk.hr)).send({ ...body, nationalId: '1012345674', candidateId: ids.noura }).expect(400);
  });

  it('lists the candidates register report', async () => {
    const r = await http.get('/api/reports/run/hr.recruitment').set(as(tk.director)).expect(200);
    const rows = (r.body.rows ?? r.body) as { fullName: string; state: string; score: number | null }[];
    expect(rows.find((x) => x.fullName === 'نورة سعد العتيبي')).toMatchObject({ state: 'تم التعيين', score: 86.67 });
  });
});
