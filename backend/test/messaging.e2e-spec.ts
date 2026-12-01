import { Test } from '@nestjs/testing';
import { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/main';
import { MessagingService } from '../src/core/messaging/messaging.service';
import { smsSegments, testSent, toIntlPhone } from '../src/core/messaging/messaging-providers';
import { sealSecret, unsealSecret } from '../src/core/messaging/messaging-vault';

/** الرسائل النصية والواتساب لكل جمعية: الإعدادات المشفرة، والصلاحيات، والعزل، والطابور، والإشعارات */
const DB = process.env.TEST_DATABASE_URL ?? 'postgres://erp:erp@localhost:5432/charity_erp_test';

describe('Org messaging (SMS / WhatsApp)', () => {
  let app: NestExpressApplication;
  let http: ReturnType<typeof request>;
  let messaging: MessagingService;
  let db: DataSource;
  let admin: string;
  let otherAdmin: string;
  let clerk: string;
  let orgA: string;
  let orgB: string;
  const as = (t: string) => ({ Authorization: `Bearer ${t}` });
  const login = async (login: string, password: string, organization?: string) =>
    (await http.post('/api/auth/login').send({ login, password, organization }).expect(200)).body.accessToken as string;

  const SMS_KEY = 'tq-secret-key-123456789';
  const WA_TOKEN = 'EAAG-whatsapp-system-user-token-0001';
  const base = {
    smsEnabled: true, smsProvider: 'taqnyat', smsSender: 'Sanabel', smsSecret: SMS_KEY,
    waEnabled: false, dailyLimit: 3, events: { beneficiaryRequest: { channel: 'sms' } },
  };

  beforeAll(async () => {
    Object.assign(process.env, {
      DATABASE_URL: DB, JWT_SECRET: 'test-secret', PLATFORM_ADMIN_EMAIL: 'platform@test.org', PLATFORM_ADMIN_PASSWORD: 'Platform123',
    });
    const reset = new DataSource({ type: 'postgres', url: DB });
    await reset.initialize();
    await reset.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await reset.destroy();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = configureApp(moduleRef.createNestApplication<NestExpressApplication>());
    await app.init();
    http = request(app.getHttpServer());
    messaging = app.get(MessagingService);
    db = app.get(DataSource);
    const platform = await login('admin', 'Platform123');
    const ids: string[] = [];
    for (const [slug, email] of [['a', 'a@msg.org'], ['b', 'b@msg.org']]) {
      const o = await http.post('/api/platform/organizations').set(as(platform)).send({
        name: `جمعية ${slug}`, slug: `msg-${slug}`, adminFullName: 'مدير', adminEmail: email, adminPassword: 'Admin12345',
      }).expect(201);
      ids.push(o.body.id);
    }
    [orgA, orgB] = ids;
    admin = await login('a@msg.org', 'Admin12345', 'msg-a');
    otherAdmin = await login('b@msg.org', 'Admin12345', 'msg-b');
    const role = await http.post('/api/roles').set(as(admin)).send({ name: 'مرسل', permissions: ['core.messaging.send'] }).expect(201);
    await http.post('/api/users').set(as(admin)).send({ fullName: 'موظف التواصل', email: 'clerk@msg.org', password: 'Clerk12345', roleIds: [role.body.id] }).expect(201);
    clerk = await login('clerk@msg.org', 'Clerk12345', 'msg-a');
  });

  afterAll(async () => {
    await db.destroy();
    await app.close();
  });

  it('normalizes phones, counts SMS parts, and seals secrets per organization', () => {
    expect(toIntlPhone('٠٥٥١٢٣٤٥٦٧')).toBe('966551234567');
    expect(toIntlPhone('+966 55 123 4567')).toBe('966551234567');
    expect(toIntlPhone('+201001234567')).toBe('201001234567');
    expect(toIntlPhone('0500000000')).toBeNull();
    expect(toIntlPhone('12345')).toBeNull();
    expect(smsSegments('a'.repeat(160))).toBe(1);
    expect(smsSegments('a'.repeat(161))).toBe(2);
    expect(smsSegments('ب'.repeat(70))).toBe(1);
    expect(smsSegments('ب'.repeat(71))).toBe(2);
    const s = sealSecret('top-secret', 'org-1');
    expect(s).not.toContain('top-secret');
    expect(unsealSecret(s, 'org-1')).toBe('top-secret');
    expect(() => unsealSecret(s, 'org-2')).toThrow();
  });

  it('starts switched off; only the settings manager can read or change it', async () => {
    const v = await http.get('/api/messaging/settings').set(as(admin)).expect(200);
    expect(v.body).toMatchObject({ smsEnabled: false, waEnabled: false, smsReady: false, hasSmsSecret: false, dailyLimit: 200 });
    expect(v.body.events.beneficiaryRequest.channel).toBe('off');
    await http.get('/api/messaging/settings').set(as(clerk)).expect(403);
    await http.put('/api/messaging/settings').set(as(clerk)).send(base).expect(403);
    await http.post('/api/messaging/test').set(as(clerk)).send({ channel: 'sms', to: '0551234567' }).expect(403);
    await http.get('/api/messaging/messages').set(as(clerk)).expect(403);
  });

  it('validates the settings and never returns the secret', async () => {
    await http.put('/api/messaging/settings').set(as(admin)).send({ ...base, smsSecret: undefined }).expect(400);
    await http.put('/api/messaging/settings').set(as(admin)).send({ ...base, smsProvider: 'other' }).expect(400);
    await http.put('/api/messaging/settings').set(as(admin)).send({ ...base, smsProvider: 'msegat' }).expect(400); // اسم المستخدم مطلوب
    await http.put('/api/messaging/settings').set(as(admin)).send({ ...base, events: { beneficiaryRequest: { channel: 'whatsapp' } } }).expect(400);
    await http.put('/api/messaging/settings').set(as(admin)).send({ ...base, organizationId: orgB }).expect(400);
    const ok = await http.put('/api/messaging/settings').set(as(admin)).send(base).expect(200);
    expect(ok.body).toMatchObject({ smsEnabled: true, smsReady: true, hasSmsSecret: true, smsSecretHint: '6789' });
    expect(JSON.stringify(ok.body)).not.toContain(SMS_KEY);
    const [row] = await db.query('SELECT sms_secret FROM org_messaging_settings WHERE organization_id = $1', [orgA]);
    expect(row.sms_secret).not.toContain(SMS_KEY);
    // الحفظ بلا مفتاح جديد يبقي المحفوظ
    const again = await http.put('/api/messaging/settings').set(as(admin)).send({ ...base, smsSecret: undefined }).expect(200);
    expect(again.body.hasSmsSecret).toBe(true);
    // جمعية أخرى لا ترى شيئًا من إعدادات الأولى
    const other = await http.get('/api/messaging/settings').set(as(otherAdmin)).expect(200);
    expect(other.body).toMatchObject({ smsEnabled: false, hasSmsSecret: false, smsSender: null });
  });

  it('sends a test SMS immediately and logs it', async () => {
    testSent.length = 0;
    const r = await http.post('/api/messaging/test').set(as(admin)).send({ channel: 'sms', to: '0551234567' }).expect(201);
    expect(r.body).toMatchObject({ ok: true, status: 'sent' });
    expect(testSent).toEqual([expect.objectContaining({ channel: 'sms', to: '966551234567', provider: 'taqnyat' })]);
    await http.post('/api/messaging/test').set(as(admin)).send({ channel: 'whatsapp', to: '0551234567' }).expect(400);
    await http.post('/api/messaging/test').set(as(admin)).send({ channel: 'sms', to: '123' }).expect(400);
  });

  it('lets staff with the send permission queue manual messages, scoped to their organization', async () => {
    const st = await http.get('/api/messaging/status').set(as(clerk)).expect(200);
    expect(st.body).toEqual({ sms: true, whatsapp: false });
    const sent = await http.post('/api/messaging/send').set(as(clerk))
      .send({ channel: 'sms', to: '0559876543', toName: 'داعم', body: 'شكرًا لدعمكم المستمر' }).expect(201);
    expect(sent.body).toMatchObject({ status: 'queued', to: '966559876543', segments: 1, createdByName: 'موظف التواصل', kind: 'manual' });
    await http.post('/api/messaging/send').set(as(clerk)).send({ channel: 'whatsapp', to: '0559876543', body: 'مرحبا' }).expect(400);
    await http.post('/api/messaging/send').set(as(otherAdmin)).send({ channel: 'sms', to: '0559876543', body: 'مرحبا' }).expect(400); // جمعية ب غير مضبوطة
    expect(await messaging.processQueue()).toBe(1);
    const log = await http.get('/api/messaging/messages').set(as(admin)).expect(200);
    expect(log.body.items.map((m: { kind: string; status: string }) => `${m.kind}:${m.status}`)).toEqual(['manual:sent', 'test:sent']);
    const filtered = await http.get('/api/messaging/messages?q=0559876543').set(as(admin)).expect(200);
    expect(filtered.body.total).toBe(1);
    const otherLog = await http.get('/api/messaging/messages').set(as(otherAdmin)).expect(200);
    expect(otherLog.body.total).toBe(0); // رُفضت محاولة جمعية ب قبل الطابور
  });

  it('respects the daily limit and keeps the rest queued', async () => {
    for (const n of ['0551111111', '0552222222']) {
      await messaging.queue({ organizationId: orgA, channel: 'sms', to: n, body: 'تذكير', kind: 'manual' });
    }
    expect(await messaging.processQueue()).toBe(1); // الحد 3 وأُرسلت رسالتان قبلها
    const [q] = await db.query(`SELECT status, last_error FROM message_outbox WHERE organization_id = $1 AND status = 'queued'`, [orgA]);
    expect(q.last_error).toContain('الحد اليومي');
  });

  it('notifies through the channel the organization chose, and skips when off', async () => {
    await db.query(`DELETE FROM message_outbox WHERE organization_id = $1`, [orgA]);
    const m = await messaging.notify(orgA, 'beneficiaryRequest', { to: '0553334444', toName: 'فاطمة', text: 'تم اعتماد طلبك رقم 5', params: ['فاطمة', '5', 'تم اعتماد طلبك'], dedupeKey: 'breq:x:approved' });
    expect(m).toMatchObject({ channel: 'sms', status: 'queued', kind: 'beneficiaryRequest' });
    expect(await messaging.notify(orgA, 'beneficiaryRequest', { to: '0553334444', text: 'مكرر', params: [], dedupeKey: 'breq:x:approved' })).toBeNull();
    expect(await messaging.notify(orgB, 'beneficiaryRequest', { to: '0553334444', text: 'x', params: [] })).toBeNull();

    // واتساب بقالب معتمد
    await http.put('/api/messaging/settings').set(as(admin)).send({
      ...base, dailyLimit: 100, waEnabled: true, waPhoneNumberId: '123456789012345', waToken: WA_TOKEN,
      waGeneralTemplate: { name: 'general_notice', language: 'ar' },
      events: { beneficiaryRequest: { channel: 'whatsapp', template: { name: 'request_status', language: 'ar' } } },
    }).expect(200);
    testSent.length = 0;
    await messaging.notify(orgA, 'beneficiaryRequest', { to: '0553334444', text: 'نص', params: ['فاطمة', '6', 'أُعيد طلبك\nلاستكمال البيانات'] });
    const manual = await http.post('/api/messaging/send').set(as(clerk)).send({ channel: 'whatsapp', to: '0553334444', body: 'موعد الاستلام غدًا' }).expect(201);
    expect(manual.body.template).toEqual({ name: 'general_notice', language: 'ar' });
    await messaging.processQueue();
    const wa = testSent.filter((t) => t.channel === 'whatsapp');
    expect(wa.map((t) => t.template)).toEqual(expect.arrayContaining([
      { name: 'request_status', language: 'ar', params: ['فاطمة', '6', 'أُعيد طلبك\nلاستكمال البيانات'] },
      { name: 'general_notice', language: 'ar', params: ['موعد الاستلام غدًا'] },
    ]));
    const v = await http.get('/api/messaging/settings').set(as(admin)).expect(200);
    expect(JSON.stringify(v.body)).not.toContain(WA_TOKEN);
    expect(v.body.waTokenHint).toBe('0001');
  });

  it('drops the saved key when the provider changes, keeps a change history without secrets, and limits SMS to Saudi numbers', async () => {
    const sw = await http.put('/api/messaging/settings').set(as(admin)).send({ ...base, dailyLimit: 100, smsProvider: 'unifonic', smsSecret: undefined, events: {} }).expect(400);
    expect(sw.body.message).toContain('غير مكتملة');
    const v = await http.get('/api/messaging/settings').set(as(admin)).expect(200);
    expect(v.body.history.length).toBeGreaterThan(0);
    expect(v.body.history[0]).toMatchObject({ by: 'مدير' });
    expect(JSON.stringify(v.body.history)).not.toContain(SMS_KEY);
    expect(JSON.stringify(v.body.history)).not.toContain(WA_TOKEN);
    await http.post('/api/messaging/send').set(as(clerk)).send({ channel: 'sms', to: '+201001234567', body: 'مرحبا' }).expect(400);
  });

  it('hides personal notice texts from the log', async () => {
    const m = await messaging.notify(orgA, 'beneficiaryRequest', { to: '0554445555', text: 'نعتذر، لم يُقبل طلبك', params: ['x', '1', 'y'], sensitive: true });
    const log = await http.get('/api/messaging/messages').set(as(admin)).expect(200);
    const row = log.body.items.find((i: { id: string }) => i.id === m!.id);
    expect(row.body).toBeNull();
    await messaging.processQueue();
    const [db1] = await db.query('SELECT body, template, status FROM message_outbox WHERE id = $1', [m!.id]);
    expect(db1).toMatchObject({ body: null, template: null, status: 'sent' });
  });

  it('marks configuration errors as failed without retrying', async () => {
    await http.put('/api/messaging/settings').set(as(admin)).send({ ...base, dailyLimit: 100, smsSecret: 'fail-auth', events: {} }).expect(200);
    const m = await messaging.queue({ organizationId: orgA, channel: 'sms', to: '0557778888', body: 'x', kind: 'manual' });
    await messaging.processQueue();
    const [row] = await db.query('SELECT status, attempts, last_error FROM message_outbox WHERE id = $1', [m!.id]);
    expect(row).toMatchObject({ status: 'failed', attempts: 1, last_error: 'رفض المزود مفتاح الحساب' });
  });
});
