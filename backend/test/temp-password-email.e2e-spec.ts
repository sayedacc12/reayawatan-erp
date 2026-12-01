import { Test } from '@nestjs/testing';
import { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { MailService } from '../src/core/mail/mail.service';
import { configureApp } from '../src/main';

/** إرسال كلمة المرور المؤقتة إلى بريد صاحب الحساب: موظفو الجمعية وفريق المنصة */
const DB = process.env.TEST_DATABASE_URL ?? 'postgres://erp:erp@localhost:5432/charity_erp_test';

describe('Temporary password by email', () => {
  let app: NestExpressApplication;
  let http: ReturnType<typeof request>;
  let mail: MailService;
  let platform: string;
  let admin: string;
  let otherAdmin: string;
  const as = (t: string) => ({ Authorization: `Bearer ${t}` });
  const login = async (l: string, password: string, organization?: string) =>
    (await http.post('/api/auth/login').send({ login: l, password, organization }).expect(200)).body.accessToken as string;

  beforeAll(async () => {
    Object.assign(process.env, {
      DATABASE_URL: DB, JWT_SECRET: 'test-secret', PLATFORM_ADMIN_EMAIL: 'platform@test.org', PLATFORM_ADMIN_PASSWORD: 'Platform123',
      PUBLIC_URL: 'https://sanabel.test', MAIL_TRANSPORT: 'test', MAIL_FROM: 'noreply@sanabel.test',
    });
    const reset = new DataSource({ type: 'postgres', url: DB });
    await reset.initialize();
    await reset.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await reset.destroy();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = configureApp(moduleRef.createNestApplication<NestExpressApplication>());
    await app.init();
    http = request(app.getHttpServer());
    mail = app.get(MailService);
    platform = await login('admin', 'Platform123');
    for (const [name, slug, email] of [['جمعية الخير', 'alkhair', 'alkhair@test.org'], ['جمعية البر', 'albir', 'albir@test.org']]) {
      await http.post('/api/platform/organizations').set(as(platform)).send({
        name, slug, adminFullName: 'مدير', adminEmail: email, adminPassword: 'Admin12345',
      }).expect(201);
    }
    admin = await login('alkhair@test.org', 'Admin12345', 'alkhair');
    otherAdmin = await login('albir@test.org', 'Admin12345', 'albir');
  });

  afterAll(async () => {
    for (const k of ['MAIL_TRANSPORT', 'PUBLIC_URL', 'MAIL_FROM']) delete process.env[k];
    await app.get(DataSource).destroy();
    await app.close();
  });

  it('creates an org user with a temporary password sent to their email', async () => {
    const res = await http.post('/api/users').set(as(admin)).send({ fullName: 'سارة الموظفة', email: 'Sara@Test.org', sendTempPassword: true, roleIds: [] }).expect(201);
    expect(res.body.temp.password).toMatch(/^Tmp-/);
    expect(res.body.temp.emailedTo).toBe('sara@test.org');
    await mail.processQueue();
    const [m] = mail.sentTo('sara@test.org');
    expect(m.subject).toContain('جمعية الخير');
    expect(m.text).toContain(res.body.temp.password);
    expect(m.html).toContain('https://sanabel.test/o/alkhair');
    const t = await login('sara@test.org', res.body.temp.password, 'alkhair');
    expect((await http.get('/api/auth/me').set(as(t))).body.user.mustChangePassword).toBe(true);
    // الرسالة حساسة: لا يبقى نصها في السجل بعد الإرسال
    const [row] = await app.get(DataSource).query(`SELECT html, text, sensitive FROM mail_outbox WHERE to_email = 'sara@test.org'`);
    expect(row).toMatchObject({ sensitive: true });
  });

  it('keeps the old way: a typed password without email, and rejects a missing password', async () => {
    await http.post('/api/users').set(as(admin)).send({ fullName: 'بلا كلمة', email: 'none@test.org', roleIds: [] }).expect(400);
    await http.post('/api/users').set(as(admin)).send({ fullName: 'موقوف', email: 'off@test.org', sendTempPassword: true, isActive: false, roleIds: [] }).expect(400);
    const r = await http.post('/api/users').set(as(admin)).send({ fullName: 'خالد', email: 'khaled@test.org', password: 'Khaled2026', roleIds: [] }).expect(201);
    expect(r.body.temp).toBeUndefined();
    await mail.processQueue();
    expect(mail.sentTo('khaled@test.org')).toHaveLength(0);
    await login('khaled@test.org', 'Khaled2026', 'alkhair');
  });

  it('issues a temporary password with or without email', async () => {
    const [{ id }] = await app.get(DataSource).query(`SELECT id FROM users WHERE email = 'khaled@test.org'`);
    const quiet = await http.post(`/api/users/${id}/temp-password`).set(as(admin)).expect(201);
    expect(quiet.body.emailedTo).toBeNull();
    const sent = await http.post(`/api/users/${id}/temp-password`).set(as(admin)).send({ sendEmail: true }).expect(201);
    expect(sent.body.emailedTo).toBe('khaled@test.org');
    await mail.processQueue();
    const msgs = mail.sentTo('khaled@test.org');
    expect(msgs).toHaveLength(1);
    expect(msgs[0].text).toContain(sent.body.password);
    expect(msgs[0].text).not.toContain(quiet.body.password);
  });

  it('refuses users without permission (403) and other organizations (404)', async () => {
    const [{ id }] = await app.get(DataSource).query(`SELECT id FROM users WHERE email = 'khaled@test.org'`);
    await http.post(`/api/users/${id}/temp-password`).set(as(otherAdmin)).send({ sendEmail: true }).expect(404);
    const sent = await http.post(`/api/users/${id}/temp-password`).set(as(admin)).expect(201);
    const t = await login('khaled@test.org', sent.body.password, 'alkhair');
    await http.post('/api/auth/change-password').set(as(t)).send({ currentPassword: sent.body.password, newPassword: 'Secure2027x' }).expect(204);
    const [{ id: saraId }] = await app.get(DataSource).query(`SELECT id FROM users WHERE email = 'sara@test.org'`);
    await http.post(`/api/users/${saraId}/temp-password`).set(as(t)).send({ sendEmail: true }).expect(403);
  });

  it('emails an already shown temporary password from the dialog, only if it is the current one', async () => {
    const [{ id }] = await app.get(DataSource).query(`SELECT id FROM users WHERE email = 'sara@test.org'`);
    const issued = await http.post(`/api/users/${id}/temp-password`).set(as(admin)).expect(201);
    expect(issued.body.emailedTo).toBeNull();
    // نص آخر غير الكلمة الحالية مرفوض، فلا يُستعمل المسار لإرسال رسائل حرة
    await http.post(`/api/users/${id}/temp-password/email`).set(as(admin)).send({ password: 'Anything123' }).expect(400);
    await http.post(`/api/users/${id}/temp-password/email`).set(as(otherAdmin)).send({ password: issued.body.password }).expect(404);
    const r = await http.post(`/api/users/${id}/temp-password/email`).set(as(admin)).send({ password: issued.body.password }).expect(201);
    expect(r.body.emailedTo).toBe('sara@test.org');
    await mail.processQueue();
    expect(mail.sentTo('sara@test.org').some((m) => m.text.includes(issued.body.password))).toBe(true);
    // بعد أن يغيّرها صاحبها لا تُرسل
    const t = await login('sara@test.org', issued.body.password, 'alkhair');
    await http.post('/api/auth/change-password').set(as(t)).send({ currentPassword: issued.body.password, newPassword: 'Secure2027x' }).expect(204);
    await http.post(`/api/users/${id}/temp-password/email`).set(as(admin)).send({ password: 'Secure2027x' }).expect(400);
  });

  it('platform: adds a support member and resets their password by email', async () => {
    const r = await http.post('/api/support-desk/team').set(as(platform)).send({ fullName: 'نورة الدعم', email: 'noura@sanabel.test', role: 'support_agent', sendTempPassword: true }).expect(201);
    expect(r.body.temp.emailedTo).toBe('noura@sanabel.test');
    await mail.processQueue();
    const [m] = mail.sentTo('noura@sanabel.test');
    expect(m.text).toContain(r.body.temp.password);
    expect(m.html).toContain('https://sanabel.test/login');
    await login('noura@sanabel.test', r.body.temp.password);

    const again = await http.post(`/api/support-desk/team/${r.body.id}/temp-password`).set(as(platform)).send({ sendEmail: true }).expect(201);
    expect(again.body.emailedTo).toBe('noura@sanabel.test');
    const resend = await http.post(`/api/support-desk/team/${r.body.id}/temp-password/email`).set(as(platform)).send({ password: again.body.password }).expect(201);
    expect(resend.body.emailedTo).toBe('noura@sanabel.test');
    await http.post(`/api/support-desk/team/${r.body.id}/temp-password/email`).set(as(admin)).send({ password: again.body.password }).expect(403);
    // مالك المنصة لا يُعاد تعيينه من هنا، ولا يصل موظف الجمعية لهذه الشاشة
    const [{ id: ownerId }] = await app.get(DataSource).query(`SELECT id FROM users WHERE is_platform_admin AND platform_role IS NULL LIMIT 1`);
    await http.post(`/api/support-desk/team/${ownerId}/temp-password`).set(as(platform)).expect(403);
    await http.post(`/api/support-desk/team/${r.body.id}/temp-password`).set(as(admin)).expect(403);
  });

  it('platform: issues a forgot-password request with email', async () => {
    await http.post('/api/auth/forgot').send({ login: 'albir@test.org', organization: 'albir' }).expect(200);
    const list = await http.get('/api/platform/password-resets').set(as(platform)).expect(200);
    expect(list.body.pending[0].email).toBe('albir@test.org');
    const issued = await http.post(`/api/platform/password-resets/${list.body.pending[0].id}/issue`).set(as(platform)).send({ sendEmail: true }).expect(201);
    expect(issued.body.emailedTo).toBe('albir@test.org');
    const resend = await http.post(`/api/platform/password-resets/${list.body.pending[0].id}/email`).set(as(platform)).send({ password: issued.body.password }).expect(201);
    expect(resend.body.emailedTo).toBe('albir@test.org');
    await http.post(`/api/platform/password-resets/${list.body.pending[0].id}/email`).set(as(admin)).send({ password: issued.body.password }).expect(403);
    await mail.processQueue();
    expect(mail.sentTo('albir@test.org').some((x) => x.text.includes(issued.body.password))).toBe(true);
  });

  it('reports nothing sent when the accounts mail type is switched off', async () => {
    await http.put('/api/platform/mail/settings').set(as(platform)).send({ events: { accounts: false } }).expect(200);
    const [{ id }] = await app.get(DataSource).query(`SELECT id FROM users WHERE email = 'sara@test.org'`);
    const r = await http.post(`/api/users/${id}/temp-password`).set(as(admin)).send({ sendEmail: true }).expect(201);
    expect(r.body.emailedTo).toBeNull();
    await http.put('/api/platform/mail/settings').set(as(platform)).send({ events: { accounts: true } }).expect(200);
  });
});
