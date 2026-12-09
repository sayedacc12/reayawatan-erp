import { Test } from '@nestjs/testing';
import { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/main';
import { currentStep, totpAt } from '../src/core/auth/totp';

/**
 * إلزام التحقق بخطوتين من مدير الجمعية: الافتراضي غير إلزامي، ومن يُلزَم يُطلب منه التفعيل قبل أي عمل،
 * ومدير النظام وحده يلزم الجميع، ولا يمس الإلزام جمعية أخرى ولا حسابات المنصة.
 */
const DB = process.env.TEST_DATABASE_URL ?? 'postgres://erp:erp@localhost:5432/charity_erp_test';

describe('Two-step verification policy (organization manager)', () => {
  let app: NestExpressApplication;
  let http: ReturnType<typeof request>;
  let db: DataSource;
  let platform: string;
  let admin: string;
  let adminId: string;
  let otherAdmin: string;
  let clerkId: string;
  let plainId: string;
  const as = (t: string) => ({ Authorization: `Bearer ${t}` });
  const login = async (l: string, password: string, organization?: string) =>
    (await http.post('/api/auth/login').send({ login: l, password, organization }).expect(200)).body.accessToken as string;
  /** يفعّل التحقق بتطبيق الرموز لحساب مسجل */
  const enableApp = async (tok: string, password: string) => {
    const s = await http.post('/api/auth/two-factor/setup').set(as(tok)).send({ method: 'totp', password }).expect(200);
    await http.post('/api/auth/two-factor/enable').set(as(tok)).send({ code: totpAt(s.body.secret, currentStep()), emailCode: await mailCode() }).expect(200);
    return s.body.secret as string;
  };

  /** آخر رمز تفعيل أُرسل بالبريد (صندوق الصادر لا يُرسل أثناء الاختبار) */
  const mailCode = async () => {
    const [m] = await db.query(`SELECT text FROM mail_outbox WHERE kind = 'two_factor_code' ORDER BY created_at DESC LIMIT 1`);
    return /رمز التفعيل: (\d{6})/.exec(m?.text ?? '')?.[1] ?? 'missing';
  };

  beforeAll(async () => {
    Object.assign(process.env, {
      DATABASE_URL: DB, JWT_SECRET: 'test-secret', PLATFORM_ADMIN_EMAIL: 'platform@test.org', PLATFORM_ADMIN_PASSWORD: 'Platform123',
      MAIL_TRANSPORT: 'test', MAIL_FROM: 'noreply@sanabel.test',
    });
    const reset = new DataSource({ type: 'postgres', url: DB });
    await reset.initialize();
    await reset.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await reset.destroy();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = configureApp(moduleRef.createNestApplication<NestExpressApplication>());
    await app.init();
    // كل طلب من عنوان مختلف حتى لا يوقف حد المحاولات لكل عنوان تسلسل الاختبار
    const raw = request(app.getHttpServer());
    let n = 0;
    const via = (m: 'get' | 'post' | 'put' | 'delete') => (url: string) => { n++; return raw[m](url).set('X-Forwarded-For', `10.88.${Math.floor(n / 250)}.${(n % 250) + 1}`); };
    http = { get: via('get'), post: via('post'), put: via('put'), delete: via('delete') } as unknown as ReturnType<typeof request>;
    db = app.get(DataSource);
    platform = await login('admin', 'Platform123');
    await http.post('/api/platform/organizations').set(as(platform)).send({
      name: 'جمعية الخير', slug: 'alkhair', adminFullName: 'مدير', adminEmail: 'alkhair@test.org', adminPassword: 'Admin12345',
    }).expect(201);
    await http.post('/api/platform/organizations').set(as(platform)).send({
      name: 'جمعية البر', slug: 'albir', adminFullName: 'مدير البر', adminEmail: 'albir@test.org', adminPassword: 'Admin12345',
    }).expect(201);
    admin = await login('alkhair@test.org', 'Admin12345', 'alkhair');
    adminId = (await http.get('/api/auth/me').set(as(admin)).expect(200)).body.user.id;
    otherAdmin = await login('albir@test.org', 'Admin12345', 'albir');
    clerkId = (await http.post('/api/users').set(as(admin)).send({ fullName: 'سارة', email: 'clerk@test.org', password: 'Clerk12345', roleIds: [] }).expect(201)).body.id;
    plainId = (await http.post('/api/users').set(as(admin)).send({ fullName: 'خالد', email: 'plain@test.org', password: 'Plain12345', roleIds: [] }).expect(201)).body.id;
  });

  afterAll(async () => {
    for (const k of ['MAIL_TRANSPORT', 'MAIL_FROM']) delete process.env[k];
    await app.close();
  });

  it('nobody is required by default and the migration adds empty tables only', async () => {
    const [{ a }] = await db.query(`SELECT count(*)::int AS a FROM org_two_factor_policy`);
    const [{ b }] = await db.query(`SELECT count(*)::int AS b FROM user_two_factor_required`);
    expect([a, b]).toEqual([0, 0]);
    const p = await http.get('/api/users/two-factor-policy').set(as(admin)).expect(200);
    expect(p.body).toMatchObject({ requireAll: false, requiredUserIds: [] });
    const clerk = await login('clerk@test.org', 'Clerk12345', 'alkhair');
    const me = await http.get('/api/auth/me').set(as(clerk)).expect(200);
    expect(me.body.user.mustSetupTwoFactor).toBe(false);
    await http.get('/api/tasks').set(as(clerk)).expect(200);
  });

  it('only user managers change the policy, only a superadmin requires everyone, and other organizations get 404', async () => {
    const clerk = await login('clerk@test.org', 'Clerk12345', 'alkhair');
    await http.get('/api/users/two-factor-policy').set(as(clerk)).expect(403);
    await http.put('/api/users/two-factor-policy').set(as(clerk)).send({ requireAll: true }).expect(403);
    await http.put(`/api/users/${plainId}/two-factor/required`).set(as(clerk)).send({ required: true }).expect(403);
    await http.put(`/api/users/${clerkId}/two-factor/required`).set(as(otherAdmin)).send({ required: true }).expect(404);
    await http.put('/api/users/two-factor-policy').set(as(admin)).send({ requireAll: 'yes' }).expect(400);
  });

  it('a required user signs in with the password, must set it up before any work, then works normally', async () => {
    await http.put(`/api/users/${clerkId}/two-factor/required`).set(as(admin)).send({ required: true }).expect(200);
    const list = await http.get('/api/users').set(as(admin)).expect(200);
    expect(list.body.find((u: { id: string }) => u.id === clerkId)).toMatchObject({ twoFactorRequired: true, twoFactor: null });
    expect(list.body.find((u: { id: string }) => u.id === plainId).twoFactorRequired).toBe(false);

    const clerk = await login('clerk@test.org', 'Clerk12345', 'alkhair');
    expect((await http.get('/api/auth/me').set(as(clerk)).expect(200)).body.user.mustSetupTwoFactor).toBe(true);
    await http.get('/api/tasks').set(as(clerk)).expect(403);
    await http.get('/api/auth/two-factor').set(as(clerk)).expect(200);
    // غير المُلزَم لا يتأثر
    const plain = await login('plain@test.org', 'Plain12345', 'alkhair');
    await http.get('/api/tasks').set(as(plain)).expect(200);

    const secret = await enableApp(clerk, 'Clerk12345');
    expect((await http.get('/api/auth/me').set(as(clerk)).expect(200)).body.user.mustSetupTwoFactor).toBe(false);
    await http.get('/api/tasks').set(as(clerk)).expect(200);
    const st = await http.get('/api/auth/two-factor').set(as(clerk)).expect(200);
    expect(st.body).toMatchObject({ enabled: true, required: true });

    // تغيير الجوال: الإلغاء مسموح لكنه يعيده فورًا إلى التفعيل الإلزامي
    await db.query(`UPDATE user_two_factor SET last_totp_step = NULL`);
    await http.post('/api/auth/two-factor/disable').set(as(clerk)).send({ password: 'Clerk12345', code: totpAt(secret, currentStep()) }).expect(200);
    await http.get('/api/tasks').set(as(clerk)).expect(403);

    // فقد جواله: إعادة الضبط من المدير تُبقي الإلزام
    await enableApp(clerk, 'Clerk12345');
    await http.post(`/api/users/${clerkId}/two-factor/reset`).set(as(admin)).expect(200);
    await http.get('/api/tasks').set(as(clerk)).expect(403);

    await http.put(`/api/users/${clerkId}/two-factor/required`).set(as(admin)).send({ required: false }).expect(200);
    await http.get('/api/tasks').set(as(clerk)).expect(200);
    const events = (await http.get(`/api/users/${clerkId}/two-factor`).set(as(admin)).expect(200)).body.events.map((e: { action: string }) => e.action);
    expect(events).toEqual(expect.arrayContaining(['two_factor_required', 'two_factor_not_required']));
  });

  it('requiring everyone includes the manager, does not touch another organization or the platform, and can be undone', async () => {
    await http.put('/api/users/two-factor-policy').set(as(admin)).send({ requireAll: true }).expect(200);
    // المدير نفسه يُطلب منه التفعيل
    await http.get('/api/tasks').set(as(admin)).expect(403);
    const plain = await login('plain@test.org', 'Plain12345', 'alkhair');
    await http.get('/api/tasks').set(as(plain)).expect(403);
    // جمعية أخرى والمنصة لا تتأثر
    await http.get('/api/tasks').set(as(otherAdmin)).expect(200);
    await http.get('/api/platform/organizations').set(as(platform)).expect(200);

    await enableApp(admin, 'Admin12345');
    await http.get('/api/tasks').set(as(admin)).expect(200);
    const p = await http.put('/api/users/two-factor-policy').set(as(admin)).send({ requireAll: false }).expect(200);
    expect(p.body).toMatchObject({ requireAll: false, updatedByName: 'مدير' });
    await http.get('/api/tasks').set(as(plain)).expect(200);
    void adminId;
  });

  it('a manager who is not the superadmin cannot require everyone, touch a superadmin, free himself, or undo the superadmin\'s choice; every change is logged once', async () => {
    const role = (await http.post('/api/roles').set(as(admin)).send({ name: 'مدير المستخدمين', permissions: ['core.users.manage'] }).expect(201)).body.id;
    const mgrId = (await http.post('/api/users').set(as(admin)).send({ fullName: 'مدير فرعي', email: 'mgr@test.org', password: 'Mgr123456x', roleIds: [role] }).expect(201)).body.id;
    const mgr = await login('mgr@test.org', 'Mgr123456x', 'alkhair');
    await http.get('/api/users/two-factor-policy').set(as(mgr)).expect(200);
    await http.put('/api/users/two-factor-policy').set(as(mgr)).send({ requireAll: true }).expect(403);
    await http.put(`/api/users/${adminId}/two-factor/required`).set(as(mgr)).send({ required: true }).expect(403);

    // إلزام مدير النظام لا يلغيه إلا مدير النظام، وإلزام المدير الفرعي يلغيه هو
    await http.put(`/api/users/${plainId}/two-factor/required`).set(as(admin)).send({ required: true }).expect(200);
    await http.put(`/api/users/${plainId}/two-factor/required`).set(as(mgr)).send({ required: false }).expect(403);
    await http.put(`/api/users/${clerkId}/two-factor/required`).set(as(mgr)).send({ required: true }).expect(200);
    const count = async (user: string, action: string) =>
      (await db.query(`SELECT count(*)::int AS n FROM user_auth_events WHERE user_id = $1 AND action = $2`, [user, action]))[0].n as number;
    const before = await count(clerkId, 'two_factor_not_required');
    await http.put(`/api/users/${clerkId}/two-factor/required`).set(as(mgr)).send({ required: false }).expect(200);
    await http.put(`/api/users/${clerkId}/two-factor/required`).set(as(mgr)).send({ required: false }).expect(200);
    expect(await count(clerkId, 'two_factor_not_required')).toBe(before + 1);

    // لا يلغي إلزام نفسه
    await enableApp(mgr, 'Mgr123456x');
    await http.put(`/api/users/${mgrId}/two-factor/required`).set(as(mgr)).send({ required: true }).expect(200);
    await http.put(`/api/users/${mgrId}/two-factor/required`).set(as(mgr)).send({ required: false }).expect(403);

    // تغيير «إلزام الكل» يُسجَّل بالقيمة قبل وبعد، والحفظ بلا تغيير لا يُسجَّل
    const policyBefore = await count(adminId, 'two_factor_policy_changed');
    await http.put('/api/users/two-factor-policy').set(as(admin)).send({ requireAll: true }).expect(200);
    await http.put('/api/users/two-factor-policy').set(as(admin)).send({ requireAll: true }).expect(200);
    await http.put('/api/users/two-factor-policy').set(as(admin)).send({ requireAll: false }).expect(200);
    expect(await count(adminId, 'two_factor_policy_changed')).toBe(policyBefore + 2);
    const [last] = await db.query(`SELECT detail, ip FROM user_auth_events WHERE user_id = $1 AND action = 'two_factor_policy_changed' ORDER BY created_at DESC LIMIT 1`, [adminId]);
    expect(last.detail).toBe('إلزام كل المستخدمين: نعم ← لا');
    expect(last.ip).toBeTruthy();
  });

  it('a required user with a temporary password changes it first, then sets up two-step verification', async () => {
    // plain ما زال مُلزَمًا من مدير النظام ولم يفعّل
    const temp = (await http.post(`/api/users/${plainId}/temp-password`).set(as(admin)).expect(201)).body.password as string;
    const t = await login('plain@test.org', temp, 'alkhair');
    const me = (await http.get('/api/auth/me').set(as(t)).expect(200)).body.user;
    expect(me).toMatchObject({ mustChangePassword: true, mustSetupTwoFactor: true });
    await http.post('/api/auth/two-factor/setup').set(as(t)).send({ method: 'totp', password: temp }).expect(403);
    await http.post('/api/auth/change-password').set(as(t)).send({ currentPassword: temp, newPassword: 'Secure789x' }).expect(204);
    const t2 = await login('plain@test.org', 'Secure789x', 'alkhair');
    await http.get('/api/tasks').set(as(t2)).expect(403);
    await enableApp(t2, 'Secure789x');
    await http.get('/api/tasks').set(as(t2)).expect(200);
  });

  it('activation needs the code sent to the account email: refused when email is not configured, resend waits a minute', async () => {
    const role = (await http.post('/api/roles').set(as(admin)).send({ name: 'موظف بريد', permissions: [] }).expect(201)).body.id;
    await http.post('/api/users').set(as(admin)).send({ fullName: 'منى', email: 'mona@test.org', password: 'Mona123456', roleIds: [role] }).expect(201);
    const t = await login('mona@test.org', 'Mona123456', 'alkhair');
    delete process.env.MAIL_TRANSPORT;
    try {
      await http.post('/api/auth/two-factor/setup').set(as(t)).send({ method: 'totp', password: 'Mona123456' }).expect(400);
    } finally {
      process.env.MAIL_TRANSPORT = 'test';
    }
    const [{ n }] = await db.query(`SELECT count(*)::int AS n FROM user_two_factor u JOIN users x ON x.id = u.user_id WHERE x.email = 'mona@test.org'`);
    expect(n).toBe(0);

    const s = await http.post('/api/auth/two-factor/setup').set(as(t)).send({ method: 'totp', password: 'Mona123456' }).expect(200);
    expect(s.body.emailHint).toBeTruthy();
    const [m] = await db.query(`SELECT to_email AS "to", sensitive FROM mail_outbox WHERE kind = 'two_factor_code' ORDER BY created_at DESC LIMIT 1`);
    expect(m).toMatchObject({ to: 'mona@test.org', sensitive: true });
    await http.post('/api/auth/two-factor/setup/email-resend').set(as(t)).expect(400);
    await db.query(`UPDATE user_two_factor SET email_sent_at = now() - interval '2 minutes' FROM users x WHERE x.id = user_two_factor.user_id AND x.email = 'mona@test.org'`);
    const first = await mailCode();
    await http.post('/api/auth/two-factor/setup/email-resend').set(as(t)).expect(200);
    const second = await mailCode();
    // الرمز القديم لم يعد صالحًا
    if (first !== second) {
      await http.post('/api/auth/two-factor/enable').set(as(t)).send({ code: totpAt(s.body.secret, currentStep()), emailCode: first }).expect(401);
    }
    await db.query(`UPDATE user_two_factor SET last_totp_step = NULL`);
    await http.post('/api/auth/two-factor/enable').set(as(t)).send({ code: totpAt(s.body.secret, currentStep()), emailCode: second }).expect(200);
  });

  it('restarting activation does not reset the attempt lock, and a lock voids the email code', async () => {
    await http.post('/api/users').set(as(admin)).send({ fullName: 'هند', email: 'hind@test.org', password: 'Hind123456', roleIds: [] }).expect(201);
    const t = await login('hind@test.org', 'Hind123456', 'alkhair');
    const s1 = await http.post('/api/auth/two-factor/setup').set(as(t)).send({ method: 'totp', password: 'Hind123456' }).expect(200);
    const sent = async () => (await db.query(`SELECT count(*)::int AS n FROM mail_outbox WHERE kind = 'two_factor_code' AND to_email = 'hind@test.org'`))[0].n as number;
    for (let i = 0; i < 4; i++) {
      await http.post('/api/auth/two-factor/enable').set(as(t)).send({ code: totpAt(s1.body.secret, currentStep()), emailCode: '000000' }).expect(401);
    }
    // إعادة البدء خلال الدقيقة: لا رسالة جديدة، والمحاولات محفوظة
    const s2 = await http.post('/api/auth/two-factor/setup').set(as(t)).send({ method: 'totp', password: 'Hind123456' }).expect(200);
    expect(await sent()).toBe(1);
    await http.post('/api/auth/two-factor/enable').set(as(t)).send({ code: totpAt(s2.body.secret, currentStep()), emailCode: '111111' }).expect(401);
    await http.post('/api/auth/two-factor/setup').set(as(t)).send({ method: 'totp', password: 'Hind123456' }).expect(403);
    const [row] = await db.query(`SELECT email_code_hash, locked_until FROM user_two_factor u JOIN users x ON x.id = u.user_id WHERE x.email = 'hind@test.org'`);
    expect(row.email_code_hash).toBeNull();
    expect(row.locked_until).toBeTruthy();
  });
});
