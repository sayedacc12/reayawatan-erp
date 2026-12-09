import { Test } from '@nestjs/testing';
import { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/main';
import { currentStep, totpAt } from '../src/core/auth/totp';
import { testSent } from '../src/core/messaging/messaging-providers';
import { MessagingService } from '../src/core/messaging/messaging.service';
import { deviceLabel } from '../src/core/auth/two-factor.service';

/**
 * التحقق بخطوتين الاختياري: لا يتغير دخول من لم يفعّله، وتطبيق الرموز والرسائل النصية، ورموز الاستعادة،
 * والأجهزة الموثوقة، والقفل المؤقت، وإلغاؤه من مدير الجمعية ومن إدارة المنصة، والعزل بين الجمعيات.
 */
const DB = process.env.TEST_DATABASE_URL ?? 'postgres://erp:erp@localhost:5432/charity_erp_test';

describe('Two-step verification (optional)', () => {
  let app: NestExpressApplication;
  let http: ReturnType<typeof request>;
  let db: DataSource;
  let messaging: MessagingService;
  let platform: string;
  let admin: string;
  let otherAdmin: string;
  let clerkId: string;
  let plainId: string;
  const as = (t: string) => ({ Authorization: `Bearer ${t}` });
  const loginRaw = (l: string, password: string, organization?: string, deviceTokens?: string[]) =>
    http.post('/api/auth/login').send({ login: l, password, organization, ...(deviceTokens ? { deviceTokens } : {}) });
  const login = async (l: string, password: string, organization?: string) =>
    (await loginRaw(l, password, organization).expect(200)).body.accessToken as string;

  /**
   * رمز التطبيق الحالي. الخطوة الزمنية الواحدة (30 ثانية) لا تُقبل مرتين، فيُصفَّر آخر استعمال قبل كل رمز جديد
   * حتى تتوالى الاختبارات دون انتظار. اختبار «الرمز نفسه مرتين» يعيد الرمز دون استدعاء هذه الدالة.
   */
  let secret = '';
  const freshCode = async () => {
    await db.query(`UPDATE user_two_factor SET last_totp_step = NULL`);
    return totpAt(secret, currentStep());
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
    // كل طلب من عنوان مختلف حتى لا يوقف حد المحاولات لكل عنوان تسلسل الاختبار (القفل لكل حساب يُختبر وحده)
    const raw = request(app.getHttpServer());
    let n = 0;
    const via = (m: 'get' | 'post' | 'put' | 'delete') => (url: string) => { n++; return raw[m](url).set('X-Forwarded-For', `10.77.${Math.floor(n / 250)}.${(n % 250) + 1}`); };
    http = { get: via('get'), post: via('post'), put: via('put'), delete: via('delete') } as unknown as ReturnType<typeof request>;
    db = app.get(DataSource);
    messaging = app.get(MessagingService);
    platform = await login('admin', 'Platform123');
    await http.post('/api/platform/organizations').set(as(platform)).send({
      name: 'جمعية الخير', slug: 'alkhair', adminFullName: 'مدير', adminEmail: 'alkhair@test.org', adminPassword: 'Admin12345',
    }).expect(201);
    await http.post('/api/platform/organizations').set(as(platform)).send({
      name: 'جمعية البر', slug: 'albir', adminFullName: 'مدير البر', adminEmail: 'albir@test.org', adminPassword: 'Admin12345',
    }).expect(201);
    admin = await login('alkhair@test.org', 'Admin12345', 'alkhair');
    otherAdmin = await login('albir@test.org', 'Admin12345', 'albir');
    clerkId = (await http.post('/api/users').set(as(admin)).send({ fullName: 'سارة', email: 'clerk@test.org', password: 'Clerk12345', roleIds: [] }).expect(201)).body.id;
    plainId = (await http.post('/api/users').set(as(admin)).send({ fullName: 'خالد', email: 'plain@test.org', password: 'Plain12345', roleIds: [] }).expect(201)).body.id;
  });

  afterAll(async () => {
    for (const k of ['MAIL_TRANSPORT', 'MAIL_FROM']) delete process.env[k];
    await app.close();
  });

  it('the migration adds only new tables and nobody has two-step verification', async () => {
    const [{ n }] = await db.query(`SELECT count(*)::int AS n FROM user_two_factor`);
    expect(n).toBe(0);
    const tables = await db.query(`SELECT table_name FROM information_schema.columns WHERE column_name = 'organization_id' AND table_name IN ('user_two_factor', 'user_trusted_devices', 'user_auth_events')`);
    expect(tables).toEqual([]);
  });

  it('login is unchanged for users who did not turn it on', async () => {
    const r = await loginRaw('plain@test.org', 'Plain12345', 'alkhair').expect(200);
    expect(r.body.accessToken).toBeTruthy();
    expect(r.body.twoFactor).toBeUndefined();
    const st = await http.get('/api/auth/two-factor').set(as(r.body.accessToken)).expect(200);
    expect(st.body).toMatchObject({ enabled: false, method: null, smsAvailable: false });
    expect(st.body.events.map((e: { action: string }) => e.action)).toContain('login');
  });

  it('turns on the authenticator app with password and a first code, and returns 10 recovery codes once', async () => {
    const clerk = await login('clerk@test.org', 'Clerk12345', 'alkhair');
    await http.post('/api/auth/two-factor/setup').set(as(clerk)).send({ method: 'totp', password: 'wrong' }).expect(400);
    const s = await http.post('/api/auth/two-factor/setup').set(as(clerk)).send({ method: 'totp', password: 'Clerk12345' }).expect(200);
    expect(s.body.otpauthUrl).toMatch(/^otpauth:\/\/totp\//);
    expect(s.body.qr).toMatch(/^data:image\/png;base64,/);
    secret = s.body.secret;
    // السر محفوظ مشفرًا وليس نصًا
    const [row] = await db.query(`SELECT totp_secret, enabled_at FROM user_two_factor WHERE user_id = $1`, [clerkId]);
    expect(row.totp_secret).not.toContain(secret);
    expect(row.enabled_at).toBeNull();
    // قبل التأكيد لا يتغير الدخول
    expect((await loginRaw('clerk@test.org', 'Clerk12345', 'alkhair').expect(200)).body.accessToken).toBeTruthy();

    // رمز التطبيق صحيح لكن رمز البريد خاطئ أو مفقود: لا يكتمل التفعيل
    await http.post('/api/auth/two-factor/enable').set(as(clerk)).send({ code: await freshCode(), emailCode: '000000' }).expect(401);
    await http.post('/api/auth/two-factor/enable').set(as(clerk)).send({ code: await freshCode() }).expect(400);
    // رمز البريد يُستعمل مرة واحدة: بعد محاولة برمز تطبيق خاطئ يلزم رمز بريد جديد
    const firstMail = await mailCode();
    await http.post('/api/auth/two-factor/enable').set(as(clerk)).send({ code: '000000', emailCode: firstMail }).expect(401);
    await http.post('/api/auth/two-factor/enable').set(as(clerk)).send({ code: await freshCode(), emailCode: firstMail }).expect(401);
    expect((await db.query(`SELECT enabled_at FROM user_two_factor WHERE user_id = $1`, [clerkId]))[0].enabled_at).toBeNull();
    await db.query(`UPDATE user_two_factor SET email_sent_at = now() - interval '2 minutes' WHERE user_id = $1`, [clerkId]);
    await http.post('/api/auth/two-factor/setup/email-resend').set(as(clerk)).expect(200);
    const notices = async () => (await db.query(`SELECT count(*)::int AS n FROM mail_outbox WHERE kind = 'two_factor_notice'`))[0].n as number;
    const before = await notices();
    const en = await http.post('/api/auth/two-factor/enable').set(as(clerk)).send({ code: (await freshCode()), emailCode: await mailCode() }).expect(200);
    expect(en.body.recoveryCodes).toHaveLength(10);
    // تنبيه بالبريد بعد التفعيل، ورمز البريد لا يُستعمل مرة ثانية
    expect(await notices()).toBe(before + 1);
    expect((await db.query(`SELECT email_code_hash FROM user_two_factor WHERE user_id = $1`, [clerkId]))[0].email_code_hash).toBeNull();
    expect(en.body.recoveryCodes[0]).toMatch(/^[A-Z0-9]{5}-[A-Z0-9]{5}$/);
    (global as Record<string, unknown>).recovery = en.body.recoveryCodes;
    const st = await http.get('/api/auth/two-factor').set(as(clerk)).expect(200);
    expect(st.body).toMatchObject({ enabled: true, method: 'totp', recoveryLeft: 10 });
    // تفعيل مرة ثانية مرفوض
    await http.post('/api/auth/two-factor/setup').set(as(clerk)).send({ method: 'totp', password: 'Clerk12345' }).expect(400);
  });

  it('asks for the code after a correct password, rejects a reused code, and remembers a trusted device', async () => {
    const wrongPwd = await loginRaw('clerk@test.org', 'nope', 'alkhair').expect(401);
    expect(wrongPwd.body.twoFactor).toBeUndefined();
    const first = await loginRaw('clerk@test.org', 'Clerk12345', 'alkhair').expect(200);
    expect(first.body.accessToken).toBeUndefined();
    expect(first.body.user).toBeUndefined();
    expect(first.body.twoFactor).toMatchObject({ method: 'totp' });
    const token = first.body.twoFactor.token as string;
    // رمز التحدي لا يصلح جلسة
    await http.get('/api/auth/me').set(as(token)).expect(401);

    await http.post('/api/auth/login/two-factor').send({ token, code: '123456' }).expect(401);
    const code = (await freshCode());
    const ok = await http.post('/api/auth/login/two-factor').send({ token, code, remember: true }).expect(200);
    expect(ok.body.accessToken).toBeTruthy();
    expect(ok.body.user.email).toBe('clerk@test.org');
    expect(ok.body.deviceToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    // الرمز نفسه لا يُقبل مرتين
    const again = await loginRaw('clerk@test.org', 'Clerk12345', 'alkhair').expect(200);
    await http.post('/api/auth/login/two-factor').send({ token: again.body.twoFactor.token, code }).expect(401);

    // الجهاز الموثوق يدخل بكلمة المرور وحدها، ورمز جهاز آخر لا يفيد
    const trusted = await loginRaw('clerk@test.org', 'Clerk12345', 'alkhair', [ok.body.deviceToken], ).set('User-Agent', 'Mozilla/5.0 (Windows NT 10.0) Chrome/120').expect(200);
    expect(trusted.body.accessToken).toBeTruthy();
    const fake = await loginRaw('clerk@test.org', 'Clerk12345', 'alkhair', ['x'.repeat(43)]).expect(200);
    expect(fake.body.twoFactor).toBeTruthy();
    // رمز الجهاز لا يتجاوز كلمة المرور
    await loginRaw('clerk@test.org', 'wrong', 'alkhair', [ok.body.deviceToken]).expect(401);
    // ولا يصلح لحساب آخر فعّل التحقق
    const st = await http.get('/api/auth/two-factor').set(as(trusted.body.accessToken)).expect(200);
    expect(st.body.devices).toHaveLength(1);
    (global as Record<string, unknown>).device = { token: ok.body.deviceToken, id: st.body.devices[0].id };
  });

  it('recovery codes work once each, and Arabic digits and spaces are accepted', async () => {
    const codes = (global as Record<string, unknown>).recovery as string[];
    const ch = (await loginRaw('clerk@test.org', 'Clerk12345', 'alkhair').expect(200)).body.twoFactor.token;
    const r = await http.post('/api/auth/login/two-factor').send({ token: ch, code: codes[0].toLowerCase().replace('-', ' ') }).expect(200);
    expect(r.body.usedRecovery).toBe(true);
    const ch2 = (await loginRaw('clerk@test.org', 'Clerk12345', 'alkhair').expect(200)).body.twoFactor.token;
    await http.post('/api/auth/login/two-factor').send({ token: ch2, code: codes[0] }).expect(401);
    const arabic = (await freshCode()).replace(/\d/g, (d) => '٠١٢٣٤٥٦٧٨٩'[Number(d)]);
    await http.post('/api/auth/login/two-factor').send({ token: ch2, code: arabic }).expect(200);
    const st = await http.get('/api/auth/two-factor').set(as(r.body.accessToken)).expect(200);
    expect(st.body.recoveryLeft).toBe(9);
    expect(st.body.events.map((e: { action: string }) => e.action)).toEqual(expect.arrayContaining(['recovery_used', 'two_factor_failed', 'device_trusted']));
  });

  it('locks code entry for 15 minutes after 5 wrong codes', async () => {
    const ch = (await loginRaw('clerk@test.org', 'Clerk12345', 'alkhair').expect(200)).body.twoFactor.token;
    // محاولة خاطئة سابقة مسجلة في الاختبار السابق ثم نجحت فصُفّر العداد
    for (let i = 0; i < 5; i++) await http.post('/api/auth/login/two-factor').send({ token: ch, code: '000001' }).expect(401);
    await http.post('/api/auth/login/two-factor').send({ token: ch, code: (await freshCode()) }).expect(403);
    await db.query(`UPDATE user_two_factor SET locked_until = NULL WHERE user_id = $1`, [clerkId]);
  });

  it('the organization manager sees the status and devices, resets a lost phone, and other orgs or roles cannot', async () => {
    const plain = await login('plain@test.org', 'Plain12345', 'alkhair');
    await http.get(`/api/users/${clerkId}/two-factor`).set(as(plain)).expect(403);
    await http.post(`/api/users/${clerkId}/two-factor/reset`).set(as(plain)).expect(403);
    await http.get(`/api/users/${clerkId}/two-factor`).set(as(otherAdmin)).expect(404);
    await http.post(`/api/users/${clerkId}/two-factor/reset`).set(as(otherAdmin)).expect(404);
    const { id: deviceId } = (global as Record<string, unknown>).device as { id: string };
    await http.post(`/api/users/${clerkId}/devices/${deviceId}/revoke`).set(as(otherAdmin)).expect(404);

    const list = await http.get('/api/users').set(as(admin)).expect(200);
    expect(list.body.find((u: { id: string }) => u.id === clerkId).twoFactor).toBe('totp');
    expect(list.body.find((u: { id: string }) => u.id === plainId).twoFactor).toBeNull();
    const view = await http.get(`/api/users/${clerkId}/two-factor`).set(as(admin)).expect(200);
    expect(view.body).toMatchObject({ enabled: true, method: 'totp' });
    expect(view.body.devices).toHaveLength(1);

    await http.post(`/api/users/${clerkId}/two-factor/reset`).set(as(admin)).expect(200);
    const r = await loginRaw('clerk@test.org', 'Clerk12345', 'alkhair').expect(200);
    expect(r.body.accessToken).toBeTruthy();
    const after = await http.get(`/api/users/${clerkId}/two-factor`).set(as(admin)).expect(200);
    expect(after.body).toMatchObject({ enabled: false, devices: [] });
    expect(after.body.events.find((e: { action: string }) => e.action === 'two_factor_reset')).toMatchObject({ byName: 'مدير' });
    // لا يدير المدير التحقق لحسابه من هنا
    const me = (await http.get('/api/auth/me').set(as(admin)).expect(200)).body.user.id;
    await http.post(`/api/users/${me}/two-factor/reset`).set(as(admin)).expect(400);
  });

  it('the user can revoke a trusted device and turn it off with password and code', async () => {
    let tok = await login('plain@test.org', 'Plain12345', 'alkhair');
    const s = await http.post('/api/auth/two-factor/setup').set(as(tok)).send({ method: 'totp', password: 'Plain12345' }).expect(200);
    secret = s.body.secret;
    await http.post('/api/auth/two-factor/enable').set(as(tok)).send({ code: (await freshCode()), emailCode: await mailCode() }).expect(200);
    const ch = (await loginRaw('plain@test.org', 'Plain12345', 'alkhair').expect(200)).body.twoFactor.token;
    const done = await http.post('/api/auth/login/two-factor').send({ token: ch, code: (await freshCode()), remember: true }).expect(200);
    tok = done.body.accessToken;
    const st = await http.get('/api/auth/two-factor').set(as(tok)).expect(200);
    // جهاز مستخدم آخر لا يُلغى من حسابي
    const { id: clerkDevice } = (global as Record<string, unknown>).device as { id: string };
    await http.delete(`/api/auth/devices/${clerkDevice}`).set(as(tok)).expect(404);
    await http.delete(`/api/auth/devices/${st.body.devices[0].id}`).set(as(tok)).expect(200);
    expect((await loginRaw('plain@test.org', 'Plain12345', 'alkhair', [done.body.deviceToken]).expect(200)).body.twoFactor).toBeTruthy();

    await http.post('/api/auth/two-factor/disable').set(as(tok)).send({ password: 'Plain12345', code: '000000' }).expect(401);
    await http.post('/api/auth/two-factor/disable').set(as(tok)).send({ password: 'bad', code: (await freshCode()) }).expect(400);
    await http.post('/api/auth/two-factor/disable').set(as(tok)).send({ password: 'Plain12345', code: (await freshCode()) }).expect(200);
    expect((await loginRaw('plain@test.org', 'Plain12345', 'alkhair').expect(200)).body.accessToken).toBeTruthy();
  });

  it('text message codes use the organization SMS account, and the platform resets an organization manager', async () => {
    let tok = await login('clerk@test.org', 'Clerk12345', 'alkhair');
    // قبل ضبط الرسائل في الجمعية: غير متاحة
    await http.post('/api/auth/two-factor/setup').set(as(tok)).send({ method: 'sms', password: 'Clerk12345', phone: '0551234567' }).expect(400);
    await http.put('/api/messaging/settings').set(as(admin)).send({
      smsEnabled: true, smsProvider: 'taqnyat', smsSender: 'Sanabel', smsSecret: 'tq-secret-key-123456789', waEnabled: false, dailyLimit: 100, events: {},
    }).expect(200);
    await http.post('/api/auth/two-factor/setup').set(as(tok)).send({ method: 'sms', password: 'Clerk12345', phone: '12345' }).expect(400);
    const lastCode = async () => {
      await messaging.processQueue();
      const m = [...testSent].reverse().find((x) => x.to === '966551234567');
      return /(\d{6})/.exec(m?.body ?? '')?.[1] ?? '';
    };
    await http.post('/api/auth/two-factor/setup').set(as(tok)).send({ method: 'sms', password: 'Clerk12345', phone: '0551234567' }).expect(200);
    const setupCode = await lastCode();
    expect(setupCode).toMatch(/^\d{6}$/);
    await http.post('/api/auth/two-factor/enable').set(as(tok)).send({ code: setupCode, emailCode: await mailCode() }).expect(200);
    // النص لا يبقى في سجل الرسائل
    const [saved] = await db.query(`SELECT body FROM message_outbox WHERE kind = 'two_factor' ORDER BY created_at DESC LIMIT 1`);
    expect(saved.body).toBeNull();

    await db.query(`UPDATE user_two_factor SET sms_sent_at = NULL WHERE user_id = $1`, [clerkId]);
    const ch = await loginRaw('clerk@test.org', 'Clerk12345', 'alkhair').expect(200);
    expect(ch.body.twoFactor).toMatchObject({ method: 'sms', phoneHint: '567', smsProblem: null });
    // إعادة الإرسال قبل دقيقة مرفوضة
    await http.post('/api/auth/login/two-factor/resend').send({ token: ch.body.twoFactor.token }).expect(400);
    const loginCode = await lastCode();
    expect(loginCode).not.toBe(setupCode);
    const done = await http.post('/api/auth/login/two-factor').send({ token: ch.body.twoFactor.token, code: loginCode }).expect(200);
    tok = done.body.accessToken;
    // الرمز لا يصلح مرتين
    const ch2 = await loginRaw('clerk@test.org', 'Clerk12345', 'alkhair').expect(200);
    await http.post('/api/auth/login/two-factor').send({ token: ch2.body.twoFactor.token, code: loginCode }).expect(401);

    // إدارة المنصة: مدير جمعية فقد جواله
    const adminTok = admin;
    const s = await http.post('/api/auth/two-factor/setup').set(as(adminTok)).send({ method: 'totp', password: 'Admin12345' }).expect(200);
    secret = s.body.secret;
    await http.post('/api/auth/two-factor/enable').set(as(adminTok)).send({ code: (await freshCode()), emailCode: await mailCode() }).expect(200);
    expect((await loginRaw('alkhair@test.org', 'Admin12345', 'alkhair').expect(200)).body.twoFactor).toBeTruthy();
    const orgs = await http.get('/api/platform/organizations').set(as(platform)).expect(200);
    const orgId = orgs.body.find((o: { slug: string }) => o.slug === 'alkhair').id;
    const otherOrgId = orgs.body.find((o: { slug: string }) => o.slug === 'albir').id;
    const admins = await http.get(`/api/platform/organizations/${orgId}/admins`).set(as(platform)).expect(200);
    expect(admins.body[0].twoFactor).toBe('totp');
    await http.post(`/api/platform/organizations/${otherOrgId}/admins/${admins.body[0].id}/two-factor/reset`).set(as(platform)).expect(404);
    await http.post(`/api/platform/organizations/${orgId}/admins/${admins.body[0].id}/two-factor/reset`).set(as(admin)).expect(403);
    await http.post(`/api/platform/organizations/${orgId}/admins/${admins.body[0].id}/two-factor/reset`).set(as(platform)).expect(200);
    expect((await loginRaw('alkhair@test.org', 'Admin12345', 'alkhair').expect(200)).body.accessToken).toBeTruthy();
  });

  it('the platform owner can turn it on with the app (SMS is for organization staff only)', async () => {
    await http.post('/api/auth/two-factor/setup').set(as(platform)).send({ method: 'sms', password: 'Platform123', phone: '0551234567' }).expect(400);
    const s = await http.post('/api/auth/two-factor/setup').set(as(platform)).send({ method: 'totp', password: 'Platform123' }).expect(200);
    secret = s.body.secret;
    await http.post('/api/auth/two-factor/enable').set(as(platform)).send({ code: (await freshCode()), emailCode: await mailCode() }).expect(200);
    const ch = await loginRaw('admin', 'Platform123').expect(200);
    expect(ch.body.twoFactor.method).toBe('totp');
    await http.post('/api/auth/login/two-factor').send({ token: ch.body.twoFactor.token, code: (await freshCode()) }).expect(200);
  });

  it('parallel wrong codes cannot get past the 5-attempt limit, and a password change ends trusted devices', async () => {
    await db.query(`UPDATE user_two_factor SET locked_until = NULL, failed_attempts = 0`);
    const ch = (await loginRaw('admin', 'Platform123').expect(200)).body.twoFactor.token;
    const results = await Promise.all(Array.from({ length: 20 }, (_, i) =>
      http.post('/api/auth/login/two-factor').send({ token: ch, code: String(100000 + i) })));
    const tried = results.filter((r) => r.status === 401).length;
    expect(tried).toBeLessThanOrEqual(5);
    expect(results.every((r) => r.status === 401 || r.status === 403)).toBe(true);
    await http.post('/api/auth/login/two-factor').send({ token: ch, code: await freshCode() }).expect(403);
    await db.query(`UPDATE user_two_factor SET locked_until = NULL, failed_attempts = 0`);

    const ch2 = (await loginRaw('admin', 'Platform123').expect(200)).body.twoFactor.token;
    const done = await http.post('/api/auth/login/two-factor').send({ token: ch2, code: await freshCode(), remember: true }).expect(200);
    expect((await loginRaw('admin', 'Platform123', undefined, [done.body.deviceToken]).expect(200)).body.accessToken).toBeTruthy();
    await http.post('/api/auth/change-password').set(as(done.body.accessToken)).send({ currentPassword: 'Platform123', newPassword: 'Secure789x' }).expect(204);
    expect((await loginRaw('admin', 'Secure789x', undefined, [done.body.deviceToken]).expect(200)).body.twoFactor).toBeTruthy();
  });

  it('labels devices in plain words', () => {
    expect(deviceLabel('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit Safari/604.1')).toBe('Safari على iPhone');
    expect(deviceLabel('Mozilla/5.0 (Windows NT 10.0; Win64) Chrome/120.0 Safari/537.36 Edg/120.0')).toBe('Edge على Windows');
    expect(deviceLabel(null)).toBe('متصفح على جهاز غير معروف');
  });
});
