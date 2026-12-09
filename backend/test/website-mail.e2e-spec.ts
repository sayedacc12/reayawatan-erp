import { Test } from '@nestjs/testing';
import { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/main';
import { MailService } from '../src/core/mail/mail.service';
import { WebsiteMailScreen1798520000000 } from '../src/migrations/1798520000000-WebsiteMailScreen';

/**
 * بريد رعاية وطن من داخل الشركة: في وضع الشركة الواحدة لا يوجد مدير منصة،
 * فيدير مدير الشركة حالة البريد والرسالة التجريبية والسجل من /website/mail.
 * - موظف بلا صلاحية: 403. منشأة أخرى: 404. السجل لا يعرض رسائل منشأة أخرى.
 * - الافتراضي المعتمد: الردود وإشعارات الإدارة إلى info@reayawatan.com.
 */
const DB = process.env.TEST_DATABASE_URL ?? 'postgres://erp:erp@localhost:5432/charity_erp_test';

describe('Reaya Watan company mail screen', () => {
  let app: NestExpressApplication;
  let http: ReturnType<typeof request>;
  let director: string;
  let viewer: string;
  let mailer: string;
  let other: string;
  let otherOrgId: string;
  const as = (t: string) => ({ Authorization: `Bearer ${t}` });

  beforeAll(async () => {
    Object.assign(process.env, {
      DATABASE_URL: DB, JWT_SECRET: 'test-secret', COMPANY_SLUG: 'reayawatan', COMPANY_NAME: 'رعاية وطن',
      DIRECTOR_EMAIL: 'director@rw.test', DIRECTOR_USERNAME: 'director', DIRECTOR_PASSWORD: 'RwAdmin2026',
      PLATFORM_ADMIN_EMAIL: 'platform@test.org', PLATFORM_ADMIN_PASSWORD: 'Platform123', UPLOAD_DIR: '/tmp/rw-mail-test-uploads',
      MAIL_TRANSPORT: 'test', MAIL_FROM: 'info@reayawatan.com',
    });
    const reset = new DataSource({ type: 'postgres', url: DB });
    await reset.initialize();
    await reset.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await reset.destroy();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = configureApp(moduleRef.createNestApplication<NestExpressApplication>());
    await app.init();
    http = request(app.getHttpServer());
    director = (await http.post('/api/auth/login').send({ login: 'director', password: 'RwAdmin2026' }).expect(200)).body.accessToken;

    const role = await http.post('/api/roles').set(as(director)).send({ name: 'مطلع', permissions: ['website.dashboard.read'] }).expect(201);
    await http.post('/api/users').set(as(director)).send({ fullName: 'موظف مطلع', email: 'viewer@rw.test', password: 'Viewer1234', roleIds: [role.body.id] }).expect(201);
    viewer = (await http.post('/api/auth/login').send({ login: 'viewer@rw.test', password: 'Viewer1234' }).expect(200)).body.accessToken;

    // موظف يحمل صلاحية شاشة البريد لكنه ليس مدير الشركة: يرى ويرسل تجربة، ولا يغيّر الإعدادات
    const mrole = await http.post('/api/roles').set(as(director)).send({ name: 'مسؤول البريد', permissions: ['website.mail.manage'] }).expect(201);
    await http.post('/api/users').set(as(director)).send({ fullName: 'مسؤول البريد', email: 'mailer@rw.test', password: 'Mailer1234', roleIds: [mrole.body.id] }).expect(201);
    mailer = (await http.post('/api/auth/login').send({ login: 'mailer@rw.test', password: 'Mailer1234' }).expect(200)).body.accessToken;

    const platform = (await http.post('/api/auth/login').send({ login: 'admin', password: 'Platform123' }).expect(200)).body.accessToken;
    const o = await http.post('/api/platform/organizations').set(as(platform))
      .send({ name: 'منشأة أخرى', slug: 'other', adminFullName: 'مدير', adminEmail: 'o@other.org', adminPassword: 'Admin12345' }).expect(201);
    otherOrgId = o.body.id;
    other = (await http.post('/api/auth/login').send({ login: 'o@other.org', password: 'Admin12345', organization: 'other' }).expect(200)).body.accessToken;
  }, 120000);

  afterAll(async () => {
    for (const k of ['MAIL_TRANSPORT', 'MAIL_FROM', 'COMPANY_SLUG']) delete process.env[k];
    await app.get(DataSource).destroy();
    await app.close();
  });

  it('adds the screen to a company whose allowed screens were set before the update', async () => {
    const db = app.get(DataSource);
    await db.query(`UPDATE organizations SET allowed_screens = '["/website", "/website/settings"]'::jsonb WHERE slug = 'reayawatan'`);
    await http.get('/api/website/mail').set(as(director)).expect(403); // مخفية وصلاحيتها مسحوبة قبل الترحيل
    const qr = db.createQueryRunner();
    await new WebsiteMailScreen1798520000000().up(qr);
    await qr.release();
    const [org] = await db.query(`SELECT allowed_screens FROM organizations WHERE slug = 'reayawatan'`);
    expect(org.allowed_screens).toContain('/website/mail');
    await http.get('/api/website/mail').set(as(director)).expect(200);
    await db.query(`UPDATE organizations SET allowed_screens = NULL WHERE slug = 'reayawatan'`);
  });

  it('shows the director the mail status with the approved company defaults', async () => {
    const st = await http.get('/api/website/mail').set(as(director)).expect(200);
    expect(st.body).toMatchObject({ configured: true, from: 'info@reayawatan.com' });
    expect(st.body.settings).toMatchObject({ replyTo: 'info@reayawatan.com', adminEmails: ['info@reayawatan.com'], senderName: 'رعاية وطن' });
  });

  it('sends a test message from the company screen', async () => {
    const r = await http.post('/api/website/mail/test').set(as(director)).send({ to: 'me@rw.test' }).expect(201);
    expect(r.body.ok).toBe(true);
    const sent = app.get(MailService).sentTo('me@rw.test');
    expect(sent).toHaveLength(1);
    expect(sent[0].replyTo).toBe('info@reayawatan.com');
  });

  it('rejects a user without the permission (403)', async () => {
    await http.get('/api/website/mail').set(as(viewer)).expect(403);
    await http.post('/api/website/mail/test').set(as(viewer)).send({ to: 'x@rw.test' }).expect(403);
  });

  it('hides the screen from another organization (404), even for its own director', async () => {
    await http.get('/api/website/mail').set(as(other)).expect(404);
    await http.put('/api/website/mail/settings').set(as(other)).send({ enabled: false }).expect(404);
    await http.get('/api/website/mail/log').set(as(other)).expect(404);
  });

  it('lists only the company and system messages, never another organization\'s', async () => {
    const mail = app.get(MailService);
    await mail.queue({ to: 'secret@other.org', kind: 'other_note', subject: 'رسالة منشأة أخرى', html: '<p>x</p>', text: 'x', organizationId: otherOrgId });
    const log = await http.get('/api/website/mail/log').set(as(director)).expect(200);
    const subjects = log.body.rows.map((r: { subject: string }) => r.subject);
    expect(subjects).not.toContain('رسالة منشأة أخرى');
    expect(log.body.rows.length).toBeGreaterThan(0);
    const [row] = await app.get(DataSource).query(`SELECT id FROM mail_outbox WHERE kind = 'other_note'`);
    await http.get(`/api/website/mail/log/${row.id}`).set(as(director)).expect(404);
    await http.post(`/api/website/mail/log/${row.id}/retry`).set(as(director)).expect(404);
  });

  it('hides security and backup alert bodies from the company log', async () => {
    const mail = app.get(MailService);
    await mail.queue({ to: 'info@reayawatan.com', kind: 'security_alert', subject: 'تنبيه أمني', html: '<p>ip 1.2.3.4</p>', text: 'ip' });
    const [row] = await app.get(DataSource).query(`SELECT id FROM mail_outbox WHERE kind = 'security_alert'`);
    await http.get(`/api/website/mail/log/${row.id}`).set(as(director)).expect(400);
  });

  it('only the director changes settings or retries; others with the permission get 403', async () => {
    await http.get('/api/website/mail').set(as(mailer)).expect(200);
    await http.put('/api/website/mail/settings').set(as(mailer)).send({ adminEmails: ['evil@outside.com'] }).expect(403);
    const [row] = await app.get(DataSource).query(`SELECT id FROM mail_outbox WHERE kind = 'test' LIMIT 1`);
    await http.post(`/api/website/mail/log/${row.id}/retry`).set(as(mailer)).expect(403);
  });

  it('lets the director change the settings, records before/after and alerts the previous recipients', async () => {
    const r = await http.put('/api/website/mail/settings').set(as(director)).send({ adminEmails: ['Majed@Reayawatan.com', 'info@reayawatan.com'] }).expect(200);
    expect(r.body.settings.adminEmails).toEqual(['majed@reayawatan.com', 'info@reayawatan.com']);
    await http.put('/api/website/mail/settings').set(as(director)).send({ adminEmails: ['bad'] }).expect(400);
    const h = await http.get('/api/website/mail/history').set(as(director)).expect(200);
    expect(h.body[0]).toMatchObject({ action: 'settings', byName: expect.any(String), before: { adminEmails: ['info@reayawatan.com'] }, after: { adminEmails: ['majed@reayawatan.com', 'info@reayawatan.com'] } });
    const notice = await app.get(DataSource).query(`SELECT to_email FROM mail_outbox WHERE kind = 'mail_settings_changed'`);
    expect(notice.map((n: { to_email: string }) => n.to_email)).toEqual(['info@reayawatan.com']);
    await http.get('/api/website/mail/history').set(as(other)).expect(404);
  });
});
