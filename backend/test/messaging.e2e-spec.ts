import { Test } from '@nestjs/testing';
import { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/main';
import { MessagingService } from '../src/core/messaging/messaging.service';
import { MessageRulesService, render } from '../src/core/messaging/message-rules.service';
import { smsSegments, testSent, toIntlPhone } from '../src/core/messaging/messaging-providers';
import { sealSecret, unsealSecret } from '../src/core/messaging/messaging-vault';

/** الرسائل النصية والواتساب لكل شركة: الإعدادات المشفرة، والصلاحيات، والعزل، والطابور، والإشعارات */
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
    waEnabled: false, dailyLimit: 3, events: { meetingInvite: { channel: 'sms' } },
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
    // رعاية وطن بلا وحدة طلبات مستفيدين: مصدر أحداث تجريبي بنفس الشكل لاختبار قواعد الإرسال
    app.get(MessageRulesService).registerSource({
      code: 'beneficiaryRequest',
      name: 'طلبات تجريبية',
      events: [
        { code: 'beneficiaryRequest.stageEntered', name: 'وصول الطلب إلى مرحلة', needsStage: true },
        { code: 'beneficiaryRequest.approved', name: 'اعتماد الطلب نهائيًا' },
        { code: 'beneficiaryRequest.rejected', name: 'رفض الطلب' },
      ],
      placeholders: ['اسم المستفيد', 'رقم الطلب', 'الحالة'],
      stages: async () => [],
    });
    const platform = await login('admin', 'Platform123');
    const ids: string[] = [];
    for (const [slug, email] of [['a', 'a@msg.org'], ['b', 'b@msg.org']]) {
      const o = await http.post('/api/platform/organizations').set(as(platform)).send({
        name: `شركة ${slug}`, slug: `msg-${slug}`, adminFullName: 'مدير', adminEmail: email, adminPassword: 'Admin12345',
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
    expect(v.body.events.meetingInvite.channel).toBe('off');
    await http.get('/api/messaging/settings').set(as(clerk)).expect(403);
    await http.put('/api/messaging/settings').set(as(clerk)).send(base).expect(403);
    await http.post('/api/messaging/test').set(as(clerk)).send({ channel: 'sms', to: '0551234567' }).expect(403);
    await http.get('/api/messaging/messages').set(as(clerk)).expect(403);
  });

  it('validates the settings and never returns the secret', async () => {
    await http.put('/api/messaging/settings').set(as(admin)).send({ ...base, smsSecret: undefined }).expect(400);
    await http.put('/api/messaging/settings').set(as(admin)).send({ ...base, smsProvider: 'other' }).expect(400);
    await http.put('/api/messaging/settings').set(as(admin)).send({ ...base, smsProvider: 'msegat' }).expect(400); // اسم المستخدم مطلوب
    await http.put('/api/messaging/settings').set(as(admin)).send({ ...base, events: { meetingInvite: { channel: 'whatsapp' } } }).expect(400);
    await http.put('/api/messaging/settings').set(as(admin)).send({ ...base, organizationId: orgB }).expect(400);
    const ok = await http.put('/api/messaging/settings').set(as(admin)).send(base).expect(200);
    expect(ok.body).toMatchObject({ smsEnabled: true, smsReady: true, hasSmsSecret: true, smsSecretHint: '6789' });
    expect(JSON.stringify(ok.body)).not.toContain(SMS_KEY);
    const [row] = await db.query('SELECT sms_secret FROM org_messaging_settings WHERE organization_id = $1', [orgA]);
    expect(row.sms_secret).not.toContain(SMS_KEY);
    // الحفظ بلا مفتاح جديد يبقي المحفوظ
    const again = await http.put('/api/messaging/settings').set(as(admin)).send({ ...base, smsSecret: undefined }).expect(200);
    expect(again.body.hasSmsSecret).toBe(true);
    // شركة أخرى لا ترى شيئًا من إعدادات الأولى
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
    expect(st.body).toEqual({ sms: true, whatsapp: false, waGeneral: false });
    const sent = await http.post('/api/messaging/send').set(as(clerk))
      .send({ channel: 'sms', to: '0559876543', toName: 'داعم', body: 'شكرًا لدعمكم المستمر' }).expect(201);
    expect(sent.body).toMatchObject({ status: 'queued', to: '966559876543', segments: 1, createdByName: 'موظف التواصل', kind: 'manual' });
    await http.post('/api/messaging/send').set(as(clerk)).send({ channel: 'whatsapp', to: '0559876543', body: 'مرحبا' }).expect(400);
    await http.post('/api/messaging/send').set(as(otherAdmin)).send({ channel: 'sms', to: '0559876543', body: 'مرحبا' }).expect(400); // شركة ب غير مضبوطة
    expect(await messaging.processQueue()).toBe(1);
    const log = await http.get('/api/messaging/messages').set(as(admin)).expect(200);
    expect(log.body.items.map((m: { kind: string; status: string }) => `${m.kind}:${m.status}`)).toEqual(['manual:sent', 'test:sent']);
    const filtered = await http.get('/api/messaging/messages?q=0559876543').set(as(admin)).expect(200);
    expect(filtered.body.total).toBe(1);
    const otherLog = await http.get('/api/messaging/messages').set(as(otherAdmin)).expect(200);
    expect(otherLog.body.total).toBe(0); // رُفضت محاولة شركة ب قبل الطابور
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
    const m = await messaging.notify(orgA, 'meetingInvite', { to: '0553334444', toName: 'فاطمة', text: 'تم اعتماد طلبك رقم 5', params: ['فاطمة', '5', 'تم اعتماد طلبك'], dedupeKey: 'breq:x:approved' });
    expect(m).toMatchObject({ channel: 'sms', status: 'queued', kind: 'meetingInvite' });
    expect(await messaging.notify(orgA, 'meetingInvite', { to: '0553334444', text: 'مكرر', params: [], dedupeKey: 'breq:x:approved' })).toBeNull();
    expect(await messaging.notify(orgB, 'meetingInvite', { to: '0553334444', text: 'x', params: [] })).toBeNull();

    // واتساب بقالب معتمد
    await http.put('/api/messaging/settings').set(as(admin)).send({
      ...base, dailyLimit: 100, waEnabled: true, waPhoneNumberId: '123456789012345', waToken: WA_TOKEN,
      waGeneralTemplate: { name: 'general_notice', language: 'ar' },
      events: { meetingInvite: { channel: 'whatsapp', template: { name: 'request_status', language: 'ar' } } },
    }).expect(200);
    testSent.length = 0;
    await messaging.notify(orgA, 'meetingInvite', { to: '0553334444', text: 'نص', params: ['فاطمة', '6', 'أُعيد طلبك\nلاستكمال البيانات'] });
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
    const m = await messaging.notify(orgA, 'meetingInvite', { to: '0554445555', text: 'نعتذر، لم يُقبل طلبك', params: ['x', '1', 'y'], sensitive: true });
    const log = await http.get('/api/messaging/messages').set(as(admin)).expect(200);
    const row = log.body.items.find((i: { id: string }) => i.id === m!.id);
    expect(row.body).toBeNull();
    await messaging.processQueue();
    const [db1] = await db.query('SELECT body, template, status FROM message_outbox WHERE id = $1', [m!.id]);
    expect(db1).toMatchObject({ body: null, template: null, status: 'sent' });
  });

  describe('templates and sending rules', () => {
    let tpl: string;
    let waTpl: string;

    it('lists the events and placeholders the association can use', async () => {
      await http.get('/api/messaging/catalog').set(as(clerk)).expect(403);
      const c = await http.get('/api/messaging/catalog').set(as(admin)).expect(200);
      const src = c.body.sources.find((x: { code: string }) => x.code === 'beneficiaryRequest');
      expect(src.events.map((e: { code: string }) => e.code)).toEqual(expect.arrayContaining(['beneficiaryRequest.approved', 'beneficiaryRequest.stageEntered']));
      expect(src.placeholders).toContain('رقم الطلب');
      expect(c.body.general).toEqual(['الاسم', 'اسم الشركة']);
    });

    it('adds several templates, refusing unknown placeholders', async () => {
      expect(render('مرحبًا {الاسم}، طلبك {رقم الطلب}', { الاسم: 'سارة', 'رقم الطلب': '7' })).toBe('مرحبًا سارة، طلبك 7');
      await http.post('/api/messaging/templates').set(as(clerk)).send({ name: 'x', body: 'نص' }).expect(403);
      const bad = await http.post('/api/messaging/templates').set(as(admin)).send({ name: 'خطأ', body: 'مرحبا {رقم الهوية}' }).expect(400);
      expect(bad.body.message).toContain('{رقم الهوية}');
      await http.post('/api/messaging/templates').set(as(admin)).send({ name: 'ناقص', body: 'نص', waName: 'only_name' }).expect(400);
      tpl = (await http.post('/api/messaging/templates').set(as(admin))
        .send({ name: 'اعتماد الطلب', body: '{اسم الشركة}: {اسم المستفيد}، تم اعتماد طلبك رقم {رقم الطلب}' }).expect(201)).body.id;
      waTpl = (await http.post('/api/messaging/templates').set(as(admin))
        .send({ name: 'تذكير عام', body: 'السلام عليكم {الاسم}، نذكركم بموعد الاستلام', waName: 'pickup_reminder', waLanguage: 'ar' }).expect(201)).body.id;
      const list = await http.get('/api/messaging/templates').set(as(admin)).expect(200);
      expect(list.body.map((t: { name: string }) => t.name)).toEqual(['اعتماد الطلب', 'تذكير عام']);
      expect((await http.get('/api/messaging/templates').set(as(otherAdmin)).expect(200)).body).toEqual([]);
      await http.put(`/api/messaging/templates/${tpl}`).set(as(otherAdmin)).send({ name: 'تعديل', body: 'نص' }).expect(404);
      await http.delete(`/api/messaging/templates/${tpl}`).set(as(otherAdmin)).expect(404);
    });

    it('links an event to a template and channel, validated per association', async () => {
      await http.post('/api/messaging/rules').set(as(admin)).send({ event: 'nope', templateId: tpl, channel: 'sms' }).expect(400);
      await http.post('/api/messaging/rules').set(as(admin)).send({ event: 'beneficiaryRequest.approved', templateId: tpl, channel: 'whatsapp' }).expect(400); // بلا قالب واتساب
      await http.post('/api/messaging/rules').set(as(admin)).send({ event: 'beneficiaryRequest.stageEntered', templateId: tpl, channel: 'sms' }).expect(400); // المرحلة مطلوبة
      await http.post('/api/messaging/rules').set(as(otherAdmin)).send({ event: 'beneficiaryRequest.approved', templateId: tpl, channel: 'sms' }).expect(400); // نموذج شركة أخرى
      await http.post('/api/messaging/rules').set(as(admin))
        .send({ event: 'beneficiaryRequest.stageEntered', stageId: '00000000-0000-4000-8000-000000000001', templateId: tpl, channel: 'sms' }).expect(400); // مرحلة ليست من مراحل الشركة
      const r = await http.post('/api/messaging/rules').set(as(admin)).send({ event: 'beneficiaryRequest.approved', templateId: tpl, channel: 'sms' }).expect(201);
      expect(r.body).toMatchObject({ eventName: 'اعتماد الطلب نهائيًا', templateName: 'اعتماد الطلب', channel: 'sms' });
      await http.delete(`/api/messaging/templates/${tpl}`).set(as(admin)).expect(400); // مستخدم في قاعدة
      await http.delete(`/api/messaging/rules/${r.body.id}`).set(as(otherAdmin)).expect(404);
      const v = await http.get('/api/messaging/settings').set(as(admin)).expect(200);
      expect(v.body.history[0].note).toContain('أضاف قاعدة');
      expect(v.body.history[0].changes.channel).toEqual({ from: null, to: 'sms' });
      // التعديل يحفظ القيم قبل وبعد
      await http.put(`/api/messaging/templates/${waTpl}`).set(as(admin))
        .send({ name: 'تذكير عام', body: 'السلام عليكم {الاسم}، نذكركم بموعد الاستلام', waName: 'pickup_reminder', waLanguage: 'en' }).expect(200);
      await http.put(`/api/messaging/templates/${waTpl}`).set(as(admin))
        .send({ name: 'تذكير عام', body: 'السلام عليكم {الاسم}، نذكركم بموعد الاستلام', waName: 'pickup_reminder', waLanguage: 'ar' }).expect(200);
      const h = (await http.get('/api/messaging/settings').set(as(admin)).expect(200)).body.history;
      expect(h[0].changes).toEqual({ waLanguage: { from: 'en', to: 'ar' } });
      expect(h[1].changes).toEqual({ waLanguage: { from: 'ar', to: 'en' } });
    });

    it('fires the matching rules with filled placeholders, and returns null when no rule exists', async () => {
      const rules = app.get(MessageRulesService);
      const n = await rules.fire(orgA, 'beneficiaryRequest.approved', { to: '0556667777', toName: 'منى', vars: { 'اسم المستفيد': 'منى', 'رقم الطلب': '12' }, sensitive: true });
      expect(n).toBe(1);
      const [row] = await db.query(`SELECT body, sensitive FROM message_outbox WHERE to_phone = '966556667777'`);
      expect(row).toMatchObject({ body: 'شركة a: منى، تم اعتماد طلبك رقم 12', sensitive: true });
      expect(await rules.fire(orgA, 'beneficiaryRequest.rejected', { to: '0556667777', vars: {} })).toBeNull();
      expect(await rules.fire(orgB, 'beneficiaryRequest.approved', { to: '0556667777', vars: {} })).toBeNull();
      // قاعدة نموذجها موقوف لا تمنع الإشعار الافتراضي
      await db.query('UPDATE message_templates SET is_active = false WHERE id = $1', [tpl]);
      expect(await rules.fire(orgA, 'beneficiaryRequest.approved', { to: '0556667778', vars: {} })).toBeNull();
      await db.query('UPDATE message_templates SET is_active = true WHERE id = $1', [tpl]);
    });

    it('lets staff pick a ready template when sending by hand; WhatsApp uses its approved template', async () => {
      const opts = await http.get('/api/messaging/template-options').set(as(clerk)).expect(200);
      expect(opts.body.items.map((t: { name: string }) => t.name)).toEqual(['تذكير عام']); // نموذج الطلبات للإشعارات فقط
      testSent.length = 0;
      const m = await http.post('/api/messaging/send').set(as(clerk))
        .send({ channel: 'whatsapp', to: '0558889999', toName: 'خالد', body: 'نص مختلف عن القالب', templateId: waTpl }).expect(201);
      expect(m.body.template).toEqual({ name: 'pickup_reminder', language: 'ar' });
      const [logged] = await db.query('SELECT body FROM message_outbox WHERE id = $1', [m.body.id]);
      expect(logged.body).toBe('السلام عليكم خالد، نذكركم بموعد الاستلام'); // السجل يحفظ النص المرسل فعلًا
      // نموذج شركة أخرى مرفوض
      await http.post('/api/messaging/send').set(as(otherAdmin)).send({ channel: 'sms', to: '0558889999', body: 'نص', templateId: waTpl }).expect(400);
      await messaging.processQueue();
      expect(testSent.find((t) => t.to === '966558889999')?.template).toEqual({ name: 'pickup_reminder', language: 'ar', params: ['خالد'] });
      // نموذج فيه خانات طلب لا يصلح للإرسال اليدوي
      await http.post('/api/messaging/send').set(as(clerk)).send({ channel: 'sms', to: '0558889999', body: 'x y', templateId: tpl }).expect(400);
    });
  });

  it('marks configuration errors as failed without retrying', async () => {
    await http.put('/api/messaging/settings').set(as(admin)).send({ ...base, dailyLimit: 100, smsSecret: 'fail-auth', events: {} }).expect(200);
    const m = await messaging.queue({ organizationId: orgA, channel: 'sms', to: '0557778888', body: 'x', kind: 'manual' });
    await messaging.processQueue();
    const [row] = await db.query('SELECT status, attempts, last_error FROM message_outbox WHERE id = $1', [m!.id]);
    expect(row).toMatchObject({ status: 'failed', attempts: 1, last_error: 'رفض المزود مفتاح الحساب' });
  });
});
