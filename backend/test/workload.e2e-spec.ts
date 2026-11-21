import { Test } from '@nestjs/testing';
import { NestExpressApplication } from '@nestjs/platform-express';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/main';

/**
 * ملف عمل المستخدم: المؤشرات التي يملكها، والمهام التي تنتظره، وطلباته المفتوحة في كل الأنظمة.
 * يراه صاحبه في لوحته، ويراه في شاشة المستخدمين من يملك عرض المستخدمين، مع إخفاء تفاصيل الأنظمة
 * التي لا يملك فيها صلاحية، وإخفاء عناوين المهام السرية، وعزل كامل بين الجمعيات.
 */
const DB = process.env.TEST_DATABASE_URL ?? 'postgres://erp:erp@localhost:5432/charity_erp_test';
const day = (n: number) => new Date(Date.now() + 3 * 3600000 + n * 86400000).toISOString().slice(0, 10);

describe('User workload (KPIs, tasks, open requests)', () => {
  let app: NestExpressApplication;
  let http: ReturnType<typeof request>;
  let uploadDir: string;
  const tk: Record<string, string> = {};
  const ids: Record<string, string> = {};
  const as = (t: string) => ({ Authorization: `Bearer ${t}` });
  const login = async (login: string, password: string, organization?: string) =>
    (await http.post('/api/auth/login').send({ login, password, organization }).expect(200)).body.accessToken as string;
  const H = '/api/hr';
  type Group = { module: string; count: number; hidden?: boolean; items: { title: string; status?: string; link: string; confidential?: boolean }[] };
  const grp = (gs: Group[], m: string) => gs.find((g) => g.module === m);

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
    for (const [name, slug, email] of [['جمعية النور', 'nour', 'ceo@nour.org'], ['جمعية الفجر', 'fajr', 'ceo@fajr.org']]) {
      await http.post('/api/platform/organizations').set(as(platform)).send({ name, slug, adminFullName: 'المدير التنفيذي', adminEmail: email, adminPassword: 'Admin12345' }).expect(201);
    }
    tk.admin = await login('ceo@nour.org', 'Admin12345', 'nour');
    tk.other = await login('ceo@fajr.org', 'Admin12345', 'fajr');
    const viewerRole = (await http.post('/api/roles').set(as(tk.admin)).send({ name: 'عرض المستخدمين', permissions: ['core.users.read'] }).expect(201)).body.id;
    const user = async (key: string, fullName: string, roleIds: string[] = []) => {
      ids[`${key}User`] = (await http.post('/api/users').set(as(tk.admin)).send({ fullName, email: `${key}@nour.org`, password: 'Pass12345', roleIds }).expect(201)).body.id;
      tk[key] = await login(`${key}@nour.org`, 'Pass12345', 'nour');
    };
    await user('mgr', 'مديرة البرامج');
    await user('emp', 'سعد العتيبي');
    await user('viewer', 'منسق الموارد', [viewerRole]);
    await user('plain', 'موظف بلا صلاحيات');
    // يعرض المستخدمين ويملك صلاحية بسيطة في الموارد البشرية، لكنه لا يعرض طلبات الموظفين
    const hrBasic = (await http.post('/api/roles').set(as(tk.admin)).send({ name: 'لوحة الموارد', permissions: ['core.users.read', 'hr.dashboard.read'] }).expect(201)).body.id;
    await user('hrbasic', 'مطّلع على لوحة الموارد', [hrBasic]);
    ids.adminUser = (await http.get('/api/auth/me').set(as(tk.admin)).expect(200)).body.user.id;

    ids.top = (await http.post(`${H}/units`).set(as(tk.admin)).send({ name: 'الإدارة التنفيذية', level: 0 }).expect(201)).body.id;
    ids.dept = (await http.post(`${H}/units`).set(as(tk.admin)).send({ name: 'إدارة البرامج', level: 1, parentId: ids.top }).expect(201)).body.id;
    ids.job = (await http.post(`${H}/jobs`).set(as(tk.admin)).send({
      title: 'أخصائي برامج', unitId: ids.dept, headcount: 5, purpose: 'تنفيذ البرامج', responsibilities: ['التنفيذ'], qualifications: 'بكالوريوس', experienceYears: 1,
      competencies: [], kpis: [{ title: 'نسبة إنجاز البرامج', weight: 100, target: '95', unit: '%' }],
    }).expect(201)).body.id;
    let n = 0;
    const emp = async (fullName: string, userId: string, over: Record<string, unknown> = {}) => {
      n++;
      return (await http.post(`${H}/employees`).set(as(tk.admin)).send({
        fullName, nationalId: `10000000${String(n).padStart(2, '0')}`, nationality: 'سعودي', isSaudi: true, gender: 'male', jobId: ids.job,
        hireDate: day(-500), contractType: 'indefinite', contractStart: day(-500), qiwaStatus: 'documented', basicSalary: 8000, allowances: [], userId, ...over,
      }).expect(201)).body.id as string;
    };
    const ceo = await emp('المدير التنفيذي', ids.adminUser, { unitId: ids.top });
    const mgr = await emp('مديرة البرامج', ids.mgrUser, { gender: 'female' });
    await emp('سعد العتيبي', ids.empUser);
    await http.patch(`${H}/units/${ids.top}`).set(as(tk.admin)).send({ name: 'الإدارة التنفيذية', level: 0, managerEmployeeId: ceo }).expect(200);
    await http.patch(`${H}/units/${ids.dept}`).set(as(tk.admin)).send({ name: 'إدارة البرامج', level: 1, parentId: ids.top, managerEmployeeId: mgr }).expect(200);

    // طلب إجازة من الموظف ينتظر مديرته، وهدف جودة مسؤوله الموظف
    const types = (await http.get(`${H}/me`).set(as(tk.emp)).expect(200)).body.types as { id: string; code: string }[];
    await http.post(`${H}/me/requests`).set(as(tk.emp))
      .field('payload', JSON.stringify({ typeId: types.find((t) => t.code === 'leave')!.id, data: { leaveType: 'annual', startDate: day(10), endDate: day(12) } })).expect(201);
    await http.post('/api/quality/objectives').set(as(tk.admin)).send({
      year: Number(day(0).slice(0, 4)), title: 'رفع رضا المستفيدين', kpi: 'مؤشر الرضا', unit: '%', target: 80, direction: 'increase', frequency: 'quarterly', department: 'QMS', ownerName: 'سعد العتيبي',
    }).expect(201);
  }, 60_000);

  afterAll(async () => {
    await app.get(DataSource).destroy();
    await app.close();
    rmSync(uploadDir, { recursive: true, force: true });
  });

  it('each user sees their own KPIs, open requests and tasks on their dashboard', async () => {
    const w = (await http.get('/api/tasks/workload').set(as(tk.emp)).expect(200)).body;
    const hrReq = grp(w.requests.groups, 'hr')!;
    expect(hrReq.count).toBe(1);
    expect(hrReq.items[0]).toMatchObject({ status: 'قيد الاعتماد' });
    expect(grp(w.kpis.groups, 'hr')!.items[0].title).toBe('نسبة إنجاز البرامج');
    expect(grp(w.kpis.groups, 'quality')!.items[0].title).toContain('رفع رضا المستفيدين');
    const m = (await http.get('/api/tasks/workload').set(as(tk.mgr)).expect(200)).body;
    expect(m.tasks.total).toBe(1);
    expect(m.requests.total).toBe(0);
  });

  it('the users screen shows another user\'s workload, hiding systems the viewer has no permission in', async () => {
    const full = (await http.get(`/api/users/${ids.empUser}/workload`).set(as(tk.admin)).expect(200)).body;
    expect(grp(full.requests.groups, 'hr')!.items).toHaveLength(1);
    const limited = (await http.get(`/api/users/${ids.empUser}/workload`).set(as(tk.viewer)).expect(200)).body;
    const g = grp(limited.requests.groups, 'hr')!;
    expect(g).toMatchObject({ count: 1, hidden: true, items: [] });
    expect(grp(limited.kpis.groups, 'quality')).toMatchObject({ count: 1, hidden: true, items: [] });
    // صلاحية بسيطة في النظام لا تكفي لرؤية تفاصيل الطلبات: تلزم صلاحية عرض طلبات الموظفين
    const basic = (await http.get(`/api/users/${ids.empUser}/workload`).set(as(tk.hrbasic)).expect(200)).body;
    expect(grp(basic.requests.groups, 'hr')).toMatchObject({ count: 1, hidden: true, hiddenCount: 1, items: [] });
    expect(grp(basic.kpis.groups, 'hr')!.items).toHaveLength(1);
    expect(JSON.stringify(full)).not.toContain('viewAny');
    const counts = (await http.get('/api/users/workload-counts').set(as(tk.viewer)).expect(200)).body;
    expect(counts[ids.empUser]).toMatchObject({ requests: 1, kpis: 2 });
    expect(counts[ids.mgrUser]).toMatchObject({ tasks: 1 });
  });

  it('without the users permission it is forbidden, and another organization gets 404', async () => {
    await http.get(`/api/users/${ids.empUser}/workload`).set(as(tk.plain)).expect(403);
    await http.get('/api/users/workload-counts').set(as(tk.plain)).expect(403);
    await http.get(`/api/users/${ids.empUser}/workload`).set(as(tk.other)).expect(404);
    const otherCounts = (await http.get('/api/users/workload-counts').set(as(tk.other)).expect(200)).body;
    expect(otherCounts[ids.empUser]).toBeUndefined();
  });

  it('confidential tasks show no title to anyone but their owner', async () => {
    // مهمة سرية مسندة للموظف (كما تنشأ من توصية اجتماع سري)
    const db = app.get(DataSource);
    const org = (await db.query(`SELECT organization_id FROM users WHERE id = $1`, [ids.empUser]))[0].organization_id;
    await db.query(
      `INSERT INTO comms_tasks (organization_id, ref_no, title, owner_user_id, owner_name, assigned_by_id, assigned_by_name, start_date, due_date, original_due_date, status, is_confidential)
       VALUES ($1, 'TSK-SECRET', 'مراجعة ملف الدمج السري', $2, 'سعد العتيبي', $3, 'المدير التنفيذي', $4, $5, $5, 'open', true)`, [org, ids.empUser, ids.adminUser, day(0), day(5)]);
    const own = (await http.get('/api/tasks/workload').set(as(tk.emp)).expect(200)).body;
    expect(JSON.stringify(own.tasks)).toContain('مراجعة ملف الدمج السري');
    const seen = (await http.get(`/api/users/${ids.empUser}/workload`).set(as(tk.admin)).expect(200)).body;
    expect(JSON.stringify(seen)).not.toContain('مراجعة ملف الدمج السري');
    expect(grp(seen.tasks.groups, 'comms')!.items[0]).toMatchObject({ title: 'مهمة سرية', link: '', confidential: true });
  });
});
