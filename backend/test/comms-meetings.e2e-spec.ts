import { Test } from '@nestjs/testing';
import { NestExpressApplication } from '@nestjs/platform-express';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/main';
import { MeetingsNotifier } from '../src/modules/meetings/meetings.notify';

/**
 * الاتصالات الإدارية والمهام والاجتماعات: سرية المعاملات (لا يراها حتى مدير النظام إن لم يكن طرفًا)، المتابع يطلع ولا يتدخل،
 * الإحالة والإعادة والإنجاز، القرارات وتسجيل الاطلاع، المهام بمسؤول واحد ومساندين للمتابعة، وجرس المهام.
 * والاجتماع من الخطة إلى المحضر: الحضور والنصاب، التوصيات، التوقيع بكلمة المرور وبالرابط والرمز، الامتناع، الاعتماد التلقائي وتحويل التوصيات لمهام، والتحقق العام.
 */
const DB = process.env.TEST_DATABASE_URL ?? 'postgres://erp:erp@localhost:5432/charity_erp_test';
const inDays = (d: number) => new Date(Date.now() + d * 86400000).toISOString().slice(0, 10);

jest.setTimeout(60_000);

describe('Comms, tasks and meetings', () => {
  let app: NestExpressApplication;
  let http: ReturnType<typeof request>;
  let uploadDir: string;
  const tok: Record<string, string> = {};
  const uid: Record<string, string> = {};
  const as = (t: string) => ({ Authorization: `Bearer ${t}` });
  const login = async (login: string, password: string, organization?: string) =>
    (await http.post('/api/auth/login').send({ login, password, organization }).expect(200)).body.accessToken as string;
  const C = '/api/comms';
  const M = '/api/meetings';

  beforeAll(async () => {
    uploadDir = mkdtempSync(join(tmpdir(), 'sanabel-uploads-'));
    Object.assign(process.env, {
      DATABASE_URL: DB, JWT_SECRET: 'test-secret', UPLOAD_DIR: uploadDir,
      PLATFORM_ADMIN_EMAIL: 'platform@test.org', PLATFORM_ADMIN_PASSWORD: 'Platform123',
      MAIL_TRANSPORT: 'test', PUBLIC_URL: 'https://sanabel.test',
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
    await http.post('/api/platform/organizations').set(as(platform)).send({
      name: 'جمعية البر', slug: 'albir', adminFullName: 'مدير النظام', adminEmail: 'albir@test.org', adminPassword: 'Admin12345',
    }).expect(201);
    tok.admin = await login('albir@test.org', 'Admin12345', 'albir');
    const role = await http.post('/api/roles').set(as(tok.admin)).send({
      name: 'موظف', permissions: ['comms.dashboard.read', 'comms.transactions.create', 'meetings.dashboard.read', 'meetings.board.read'],
    }).expect(201);
    for (const [k, name] of [['clerk', 'سارة الكاتبة'], ['manager', 'خالد المدير'], ['outsider', 'فهد الآخر'], ['follower', 'نورة المتابعة']] as const) {
      uid[k] = (await http.post('/api/users').set(as(tok.admin)).send({ fullName: name, email: `${k}@test.org`, password: `${k}-Pass123`, roleIds: [role.body.id] }).expect(201)).body.id;
      tok[k] = await login(`${k}@test.org`, `${k}-Pass123`, 'albir');
    }
  });

  afterAll(async () => {
    await app.get(DataSource).destroy();
    await app.close();
    rmSync(uploadDir, { recursive: true, force: true });
    for (const k of ['MAIL_TRANSPORT', 'PUBLIC_URL']) delete process.env[k];
  });

  const txn = (over: Record<string, unknown> = {}) => ({
    docType: 'transaction', kind: 'admin', subject: 'طلب اعتماد خطة التدريب', body: 'نأمل اعتماد خطة التدريب المرفقة', confidentiality: 'normal', priority: 'normal',
    toUserId: uid.manager, purpose: 'approve', dueDate: inDays(5), ...over,
  });

  it('confidential transaction: only parties and named followers see it, not even the system admin', async () => {
    const t = (await http.post(`${C}/transactions`).set(as(tok.clerk)).send(txn({ confidentiality: 'confidential', followerUserIds: [uid.follower] })).expect(201)).body;
    expect(t.refNo).toMatch(/^TR-\d{4}-0001$/);
    await http.get(`${C}/transactions/${t.id}`).set(as(tok.manager)).expect(200);
    const seen = await http.get(`${C}/transactions/${t.id}`).set(as(tok.follower)).expect(200);
    expect(seen.body.can.act).toBe(false);
    await http.get(`${C}/transactions/${t.id}`).set(as(tok.outsider)).expect(403);
    await http.get(`${C}/transactions/${t.id}`).set(as(tok.admin)).expect(403);
    const reg = await http.get(`${C}/transactions?box=registry`).set(as(tok.admin)).expect(200);
    expect(reg.body.items.some((x: { id: string }) => x.id === t.id)).toBe(false);
    // المتابع لا يتدخل
    await http.post(`${C}/transactions/${t.id}/note`).set(as(tok.follower)).send({ note: 'رأيي كذا' }).expect(403);
    await http.post(`${C}/transactions/${t.id}/refer`).set(as(tok.follower)).send({ toUserId: uid.outsider, purpose: 'info' }).expect(403);
    // عالية السرية بلا متابعين
    await http.post(`${C}/transactions`).set(as(tok.clerk)).send(txn({ confidentiality: 'top_secret', followerUserIds: [uid.follower] })).expect(400);
  });

  it('transaction moves: refer, note, return to the referrer, then done', async () => {
    const t = (await http.post(`${C}/transactions`).set(as(tok.clerk)).send(txn()).expect(201)).body;
    const inbox = await http.get(`${C}/transactions?box=inbox`).set(as(tok.manager)).expect(200);
    expect(inbox.body.items.some((x: { id: string }) => x.id === t.id)).toBe(true);
    await http.post(`${C}/transactions/${t.id}/note`).set(as(tok.clerk)).send({ note: 'إضافة' }).expect(403);
    await http.post(`${C}/transactions/${t.id}/refer`).set(as(tok.manager)).send({ toUserId: uid.outsider, purpose: 'opinion', note: 'رأيك' }).expect(201);
    await http.post(`${C}/transactions/${t.id}/note`).set(as(tok.outsider)).send({ note: 'لا مانع' }).expect(201);
    await http.post(`${C}/transactions/${t.id}/return`).set(as(tok.outsider)).send({ note: 'أعيدها بالموافقة' }).expect(201);
    const back = await http.get(`${C}/transactions/${t.id}`).set(as(tok.manager)).expect(200);
    expect(back.body.holderUserId).toBe(uid.manager);
    // المالية بسند تحتاج صلاحية؛ والإدارية تُنجز بإفادة
    await http.post(`${C}/transactions/${t.id}/close`).set(as(tok.manager)).send({ closeKind: 'voucher' }).expect(400);
    await http.post(`${C}/transactions/${t.id}/close`).set(as(tok.manager)).send({ closeKind: 'done' }).expect(400);
    await http.post(`${C}/transactions/${t.id}/close`).set(as(tok.manager)).send({ closeKind: 'done', note: 'اعتُمدت الخطة' }).expect(201);
    const done = await http.get(`${C}/transactions/${t.id}`).set(as(tok.clerk)).expect(200);
    expect(done.body.status).toBe('closed');
    expect(done.body.movements.map((m: { kind: string }) => m.kind)).toEqual(['create', 'refer', 'refer', 'note', 'return', 'done']);
    // المحال إليه سابقًا يبقى طرفًا ويرى المعاملة
    await http.get(`${C}/transactions/${t.id}`).set(as(tok.outsider)).expect(200);
  });

  it('financial transaction closes by voucher only with the permission', async () => {
    const t = (await http.post(`${C}/transactions`).set(as(tok.clerk)).send(txn({ kind: 'financial', financialType: 'payment', amount: 1500, partyName: 'مؤسسة التدريب' })).expect(201)).body;
    await http.post(`${C}/transactions/${t.id}/close`).set(as(tok.manager)).send({ closeKind: 'voucher', cashAccountId: t.id, counterAccountId: t.id }).expect(403);
    await http.post(`${C}/transactions/${t.id}/close`).set(as(tok.manager)).send({ closeKind: 'archive', note: 'أُلغي التدريب' }).expect(201);
    expect((await http.get(`${C}/transactions/${t.id}`).set(as(tok.clerk)).expect(200)).body.status).toBe('archived');
  });

  it('decisions are issued to named recipients, and reading is recorded', async () => {
    await http.post(`${C}/transactions`).set(as(tok.clerk)).send({ ...txn(), docType: 'decision', recipientUserIds: [uid.manager] }).expect(403);
    const d = (await http.post(`${C}/transactions`).set(as(tok.admin)).send({
      docType: 'decision', kind: 'admin', subject: 'قرار تكليف', body: 'يُكلف خالد بإدارة المشروع', confidentiality: 'confidential', priority: 'normal', recipientUserIds: [uid.manager],
    }).expect(201)).body;
    await http.get(`${C}/transactions/${d.id}`).set(as(tok.outsider)).expect(403);
    await http.post(`${C}/transactions/${d.id}/ack`).set(as(tok.manager)).expect(201);
    const r = await http.get(`${C}/transactions/${d.id}`).set(as(tok.admin)).expect(200);
    expect(r.body.status).toBe('issued');
    expect(r.body.recipients[0].readAt).toBeTruthy();
  });

  it('tasks: one owner, supporters only follow, and the bell shows them', async () => {
    await http.post(`${C}/tasks`).set(as(tok.clerk)).send({ title: 'إعداد التقرير', ownerUserId: uid.manager, priority: 'normal', dueDate: inDays(3) }).expect(403);
    const t = (await http.post(`${C}/tasks`).set(as(tok.admin)).send({
      title: 'إعداد التقرير الربعي', ownerUserId: uid.manager, supporterUserIds: [uid.follower], priority: 'urgent', dueDate: inDays(1),
    }).expect(201)).body;
    const bell = await http.get('/api/tasks').set(as(tok.manager)).expect(200);
    expect(JSON.stringify(bell.body)).toContain(`/comms/tasks/${t.id}`);
    await http.post(`${C}/tasks/${t.id}/update`).set(as(tok.follower)).send({ action: 'complete', text: 'تم' }).expect(403);
    await http.post(`${C}/tasks/${t.id}/update`).set(as(tok.follower)).send({ action: 'note', text: 'أرفقت الأرقام' }).expect(201);
    await http.get(`${C}/tasks/${t.id}`).set(as(tok.outsider)).expect(403);
    await http.post(`${C}/tasks/${t.id}/update`).set(as(tok.manager)).send({ action: 'progress', progress: 60 }).expect(201);
    const done = await http.post(`${C}/tasks/${t.id}/update`).set(as(tok.manager)).send({ action: 'complete', text: 'سُلّم التقرير' }).expect(201);
    expect(done.body).toMatchObject({ status: 'done', progress: 100 });
    const sup = await http.get(`${C}/tasks?scope=supporting&status=done`).set(as(tok.follower)).expect(200);
    expect(sup.body.items.map((x: { id: string }) => x.id)).toContain(t.id);
  });

  it('meeting from plan to adopted minutes, with password and code signatures and tasks from recommendations', async () => {
    const body = (await http.post(`${M}/bodies`).set(as(tok.admin)).send({
      kind: 'board', code: 'BRD', name: 'مجلس الإدارة', quorumPercent: 60, isConfidential: false, isActive: true,
      members: [
        { type: 'user', userId: uid.manager, role: 'chair', voting: true },
        { type: 'user', userId: uid.clerk, role: 'secretary', voting: true },
        { type: 'external', name: 'د. سالم الخارجي', role: 'member', mobile: '0500000000', voting: true },
      ],
    }).expect(201)).body;
    const m0 = (await http.post(M).set(as(tok.admin)).send({
      bodyId: body.id, title: 'الاجتماع الأول', meetingType: 'ordinary', mode: 'in_person', location: 'مقر الشركة', meetingDate: inDays(2), startTime: '10:00', endTime: '12:00',
      agenda: ['اعتماد الميزانية', 'خطة التدريب'],
    }).expect(201)).body;
    const id = m0.id;
    // من يملك صلاحية اطلاع مجلس الإدارة يرى اجتماعاته غير السرية دون أن يديرها
    const peek = await http.get(`${M}/m/${id}`).set(as(tok.outsider)).expect(200);
    expect(peek.body.can.manage).toBe(false);
    await http.post(`${M}/m/${id}/submit`).set(as(tok.outsider)).expect(403);
    await http.post(`${M}/m/${id}/submit`).set(as(tok.admin)).expect(201);
    let m = (await http.get(`${M}/m/${id}`).set(as(tok.manager)).expect(200)).body;
    expect(m.status).toBe('scheduled');
    expect(m.attendees).toHaveLength(3);
    await http.post(`${M}/m/${id}/rsvp`).set(as(tok.manager)).send({ rsvp: 'accepted' }).expect(201);
    await http.post(`${M}/m/${id}/start`).set(as(tok.admin)).expect(201);
    await http.post(`${M}/m/${id}/check-in`).set(as(tok.manager)).expect(201);
    const ext = m.attendees.find((a: { type: string }) => a.type === 'external');
    const clerkAtt = m.attendees.find((a: { userId: string }) => a.userId === uid.clerk);
    await http.put(`${M}/m/${id}/attendance`).set(as(tok.admin)).send({ rows: [{ id: ext.id, attendance: 'present' }, { id: clerkAtt.id, attendance: 'present' }] }).expect(200);
    // لا يصدر المحضر قبل إنهاء الاجتماع وتحديد حالة البنود
    await http.post(`${M}/m/${id}/minutes/issue`).set(as(tok.admin)).expect(409);
    m = (await http.get(`${M}/m/${id}`).set(as(tok.admin)).expect(200)).body;
    const [i1, i2] = m.agenda;
    await http.put(`${M}/m/${id}/items/${i1.id}/discussion`).set(as(tok.admin)).send({ discussion: 'استعرض المجلس الميزانية', status: 'discussed' }).expect(200);
    await http.post(`${M}/m/${id}/items/${i1.id}/recommendations`).set(as(tok.admin)).send({
      kind: 'decision', text: 'اعتماد الميزانية وتكليف الكاتبة بتعميمها', ownerUserId: uid.clerk, supporterUserIds: [uid.follower], dueDate: inDays(14), votesFor: 3, votesAgainst: 0, votesAbstain: 0,
    }).expect(201);
    await http.post(`${M}/m/${id}/end`).set(as(tok.admin)).expect(201);
    await http.post(`${M}/m/${id}/minutes/issue`).set(as(tok.admin)).expect(400);
    await http.put(`${M}/m/${id}/items/${i2.id}/discussion`).set(as(tok.admin)).send({ discussion: null, status: 'deferred' }).expect(200);
    await http.post(`${M}/m/${id}/minutes/issue`).set(as(tok.admin)).expect(201);
    m = (await http.get(`${M}/m/${id}`).set(as(tok.manager)).expect(200)).body;
    expect(m.status).toBe('signing');
    expect(m.quorum).toMatchObject({ voting: 3, present: 3 });
    expect(m.minutes.hash).toMatch(/^[a-f0-9]{64}$/);
    expect(m.can.sign).toBe(true);

    // كلمة مرور خاطئة تُرفض، والامتناع يحتاج سببًا
    await http.post(`${M}/m/${id}/minutes/sign`).set(as(tok.manager)).send({ decision: 'sign', password: 'wrong' }).expect(403);
    await http.post(`${M}/m/${id}/minutes/sign`).set(as(tok.manager)).send({ decision: 'sign', password: 'manager-Pass123' }).expect(201);
    await http.post(`${M}/m/${id}/minutes/sign`).set(as(tok.clerk)).send({ decision: 'abstain', password: 'clerk-Pass123' }).expect(400);
    await http.post(`${M}/m/${id}/minutes/sign`).set(as(tok.clerk)).send({ decision: 'abstain', password: 'clerk-Pass123', reason: 'لم أطلع على الأرقام النهائية' }).expect(201);

    // الحاضر من خارج النظام: رابط شخصي ورمز من 6 أرقام
    const link = (await http.post(`${M}/m/${id}/minutes/sign-link/${ext.id}`).set(as(tok.admin)).expect(201)).body;
    expect(link.code).toMatch(/^\d{6}$/);
    const token = link.url.split('/minutes/sign/')[1];
    const view = await http.get(`/api/public/minutes/sign/${token}`).expect(200);
    expect(view.body.minutes.items[0].recommendations[0].text).toContain('اعتماد الميزانية');
    const wrong = link.code === '000000' ? '111111' : '000000';
    await http.post(`/api/public/minutes/sign/${token}`).send({ decision: 'sign', code: wrong }).expect(403);
    await http.post(`/api/public/minutes/sign/${token}`).send({ decision: 'sign', code: link.code }).expect(201);
    await http.post(`/api/public/minutes/sign/${token}`).send({ decision: 'sign', code: link.code }).expect((r) => expect(r.status).toBeGreaterThanOrEqual(400));

    // اكتملت التوقيعات: اعتُمد المحضر وتحولت التوصية لمهمة للمسؤول مع المساند
    m = (await http.get(`${M}/m/${id}`).set(as(tok.admin)).expect(200)).body;
    expect(m.status).toBe('adopted');
    expect(m.minutes.adoptionMethod).toBe('electronic');
    const rec = m.agenda[0].recommendations[0];
    expect(rec.taskId).toBeTruthy();
    const task = (await http.get(`${C}/tasks/${rec.taskId}`).set(as(tok.clerk)).expect(200)).body;
    expect(task).toMatchObject({ sourceType: 'meeting', ownerUserId: uid.clerk, myRole: 'owner' });
    expect(task.supporters.map((s: { userId: string }) => s.userId)).toEqual([uid.follower]);
    const dec = await http.get(`${M}/decisions`).set(as(tok.manager)).expect(200);
    expect(dec.body[0]).toMatchObject({ taskId: rec.taskId, kind: 'decision' });

    // التحقق العام: كل التوقيعات مطابقة لبصمة المحضر
    const v = await http.get(`/api/public/minutes/verify/${m.minutes.verifyCode}`).expect(200);
    expect(v.body.status).toBe('adopted');
    expect(v.body.signatures).toHaveLength(3);
    expect(v.body.signatures.every((s: { matches: boolean }) => s.matches)).toBe(true);
    await http.get('/api/public/minutes/verify/NOPE0000').expect(404);
  });
  it('meeting notifications: invitation, reschedule, reminders, sign link and code, follow-up of previous recommendations', async () => {
    const db = app.get(DataSource);
    const notifier = app.get(MeetingsNotifier);
    const outbox = async (id: string) => db.query(
      `SELECT to_email AS "to", kind, text FROM mail_outbox WHERE organization_id IS NOT NULL AND text LIKE '%' || $1 || '%' ORDER BY created_at`, [id],
    ) as Promise<{ to: string; kind: string; text: string | null }[]>;
    const kinds = async (refNo: string) => (await outbox(refNo)).map((r) => `${r.kind}:${r.to}`);
    const body = (await http.post(`${M}/bodies`).set(as(tok.admin)).send({
      kind: 'committee', code: 'FIN', name: 'اللجنة المالية', quorumPercent: 50, isConfidential: false, isActive: true,
      members: [
        { type: 'user', userId: uid.manager, role: 'chair', voting: true },
        { type: 'external', name: 'أ. ريم الخارجية', role: 'member', email: 'reem@outside.test', voting: true },
        { type: 'external', name: 'أ. بدر بلا بريد', role: 'member', mobile: '0551112222', voting: true },
      ],
    }).expect(201)).body;
    const plan = { bodyId: body.id, title: 'اجتماع اللجنة المالية الأول', meetingType: 'ordinary', mode: 'in_person', location: 'قاعة المالية', meetingDate: inDays(1), startTime: '10:00', endTime: '11:00', agenda: ['متابعة الميزانية'] };
    let m = (await http.post(M).set(as(tok.admin)).send(plan).expect(201)).body;
    const id = m.id;
    // المسودة لا تُرسل شيئًا، والاعتماد يرسل الدعوة بالبريد لكل من له بريد (الموظف من حسابه، والخارجي من بياناته)
    expect(await kinds(m.refNo)).toEqual([]);
    m = (await http.post(`${M}/m/${id}/submit`).set(as(tok.admin)).expect(201)).body;
    expect(m.status).toBe('scheduled');
    expect(m.history.map((h: { action: string }) => h.action)).toContain('notify-invite');
    expect(await kinds(m.refNo)).toEqual(expect.arrayContaining(['meeting-meetingInvite:manager@test.org', 'meeting-meetingInvite:reem@outside.test']));
    const invite = (await outbox(m.refNo)).find((r) => r.to === 'reem@outside.test')!;
    expect(invite.text).toContain('calendar.google.com');
    expect(invite.text).toContain('متابعة الميزانية');

    // تغيير الموعد يرسل إشعارًا بالموعد الجديد، والتذكير لا يتكرر مع دعوة حديثة
    m = (await http.put(`${M}/m/${id}`).set(as(tok.admin)).send({ ...plan, startTime: '12:00', endTime: '13:00' }).expect(200)).body;
    expect((await outbox(m.refNo)).filter((r) => r.kind === 'meeting-meetingInvite')).toHaveLength(4);
    expect(await notifier.remind(inDays(0), 10)).toBe(0);
    // دعوة قديمة: يُذكَّر مرة واحدة فقط لكل موعد، ولا تذكير ليلًا
    await db.query(`UPDATE mtg_meetings SET history = (SELECT jsonb_agg(CASE WHEN e->>'action' LIKE 'notify-%' THEN jsonb_set(e, '{at}', to_jsonb((now() - interval '2 days')::text)) ELSE e END) FROM jsonb_array_elements(history) e), meeting_date = $2 WHERE id = $1`, [id, inDays(1)]);
    await db.query(`UPDATE mtg_meetings SET history = (SELECT jsonb_agg(e) FROM jsonb_array_elements(history) e WHERE e->>'action' <> 'notify-remind') WHERE id = $1`, [id]);
    expect(await notifier.remind(inDays(0), 23)).toBe(0);
    expect(await notifier.remind(inDays(0), 10)).toBe(1);
    expect(await notifier.remind(inDays(0), 10)).toBe(0);
    expect((await outbox(m.refNo)).filter((r) => r.kind === 'meeting-meetingReminder').map((r) => r.to).sort()).toEqual(['manager@test.org', 'reem@outside.test']);

    // الانعقاد ثم إصدار المحضر: طلب التوقيع للموظف، ورابط ورمز في رسالتين للخارجي صاحب البريد، ومن لا وسيلة له يبقى للرابط اليدوي
    await http.post(`${M}/m/${id}/start`).set(as(tok.admin)).expect(201);
    m = (await http.get(`${M}/m/${id}`).set(as(tok.admin)).expect(200)).body;
    await http.put(`${M}/m/${id}/attendance`).set(as(tok.admin)).send({ rows: m.attendees.map((a: { id: string }) => ({ id: a.id, attendance: 'present' })) }).expect(200);
    const it0 = m.agenda[0];
    await http.put(`${M}/m/${id}/items/${it0.id}/discussion`).set(as(tok.admin)).send({ discussion: 'ناقشت اللجنة الميزانية', status: 'discussed' }).expect(200);
    await http.post(`${M}/m/${id}/items/${it0.id}/recommendations`).set(as(tok.admin)).send({ kind: 'recommendation', text: 'إعداد تقرير الانحرافات الشهري', ownerUserId: uid.manager, dueDate: inDays(10) }).expect(201);
    await http.post(`${M}/m/${id}/end`).set(as(tok.admin)).expect(201);
    const [{ t0 }] = await db.query('SELECT clock_timestamp() AS t0');
    m = (await http.post(`${M}/m/${id}/minutes/issue`).set(as(tok.admin)).expect(201)).body;
    expect(m.history.map((h: { action: string }) => h.action)).toContain('notify-sign');
    const reem = m.attendees.find((a: { name: string }) => a.name === 'أ. ريم الخارجية');
    const badr = m.attendees.find((a: { name: string }) => a.name === 'أ. بدر بلا بريد');
    expect(reem.hasSignLink).toBe(true);
    expect(badr.hasSignLink).toBe(false);
    const mails = await db.query(`SELECT to_email AS "to", kind, text FROM mail_outbox WHERE kind IN ('meeting-sign-link', 'meeting-sign-code', 'meeting-minutesSign') AND created_at >= $1 ORDER BY created_at`, [t0]);
    expect(mails.map((r: { kind: string; to: string }) => `${r.kind}:${r.to}`)).toEqual(['meeting-minutesSign:manager@test.org', 'meeting-sign-link:reem@outside.test', 'meeting-sign-code:reem@outside.test']);
    const linkMail = mails.find((r: { kind: string }) => r.kind === 'meeting-sign-link');
    const codeMail = mails.find((r: { kind: string }) => r.kind === 'meeting-sign-code');
    expect(linkMail.text).not.toMatch(/رمز التحقق لتوقيع محضر .* هو/);
    const token = /\/minutes\/sign\/([A-Za-z0-9_-]+)/.exec(linkMail.text)![1];
    const code = /هو: (\d{6})/.exec(codeMail.text)![1];
    await http.post(`/api/public/minutes/sign/${token}`).send({ decision: 'sign', code }).expect(201);

    // التذكير قبل انتهاء مهلة التوقيع لمن لم يوقع (مرة واحدة)
    await db.query(`UPDATE mtg_meetings SET sign_deadline = $2 WHERE id = $1`, [id, inDays(1)]);
    expect(await notifier.remind(inDays(0), 10)).toBe(1);
    expect(await notifier.remind(inDays(0), 10)).toBe(0);
    expect((await outbox(m.refNo)).filter((r) => r.kind === 'meeting-meetingReminder')).toHaveLength(3);

    // يكتمل التوقيع (الموظف بكلمة المرور، ومن لا بريد له برابط يدوي) فتصبح التوصية مهمة
    await http.post(`${M}/m/${id}/minutes/sign`).set(as(tok.manager)).send({ decision: 'sign', password: 'manager-Pass123' }).expect(201);
    const manual = (await http.post(`${M}/m/${id}/minutes/sign-link/${badr.id}`).set(as(tok.admin)).expect(201)).body;
    await http.post(`/api/public/minutes/sign/${manual.url.split('/minutes/sign/')[1]}`).send({ decision: 'sign', code: manual.code }).expect(201);
    m = (await http.get(`${M}/m/${id}`).set(as(tok.admin)).expect(200)).body;
    expect(m.status).toBe('adopted');
    const taskId = m.agenda[0].recommendations[0].taskId;

    // الاجتماع التالي للجهة نفسها يعرض التوصية المفتوحة في المتابعة، ويثبتها في المحضر عند إصداره
    const next = (await http.post(M).set(as(tok.admin)).send({ ...plan, title: 'اجتماع اللجنة المالية الثاني', meetingDate: inDays(3) }).expect(201)).body;
    expect(next.followUp).toHaveLength(1);
    expect(next.followUp[0]).toMatchObject({ taskId, text: 'إعداد تقرير الانحرافات الشهري', status: 'open', overdue: false });
    // التوصية نفسها في سجل القرارات
    const other = (await http.get(`${M}/decisions`).set(as(tok.admin)).expect(200)).body;
    expect(other.some((d: { taskId: string }) => d.taskId === taskId)).toBe(true);
    await http.post(`${M}/m/${next.id}/submit`).set(as(tok.admin)).expect(201);
    await http.post(`${M}/m/${next.id}/start`).set(as(tok.admin)).expect(201);
    const n2 = (await http.get(`${M}/m/${next.id}`).set(as(tok.admin)).expect(200)).body;
    await http.put(`${M}/m/${next.id}/attendance`).set(as(tok.admin)).send({ rows: n2.attendees.map((a: { id: string }) => ({ id: a.id, attendance: 'present' })) }).expect(200);
    await http.put(`${M}/m/${next.id}/items/${n2.agenda[0].id}/discussion`).set(as(tok.admin)).send({ discussion: 'تابعت اللجنة التقرير', status: 'discussed' }).expect(200);
    await http.post(`${M}/m/${next.id}/end`).set(as(tok.admin)).expect(201);
    await http.post(`${M}/m/${next.id}/minutes/issue`).set(as(tok.admin)).expect(201);
    const printed = (await http.get(`${M}/m/${next.id}/minutes/print`).set(as(tok.admin)).expect(200)).body;
    expect(printed.minutes.followUp).toEqual([expect.objectContaining({ text: 'إعداد تقرير الانحرافات الشهري', status: 'لم يبدأ', refNo: m.refNo })]);

    // إيقاف الإشعارات من الإعدادات: لا دعوات، والإلغاء لا يُرسل لمن لم تصله دعوة
    const st = (await http.get(`${M}/settings`).set(as(tok.admin)).expect(200)).body;
    expect(st).toMatchObject({ notifyEnabled: true, remindDays: 1, signRemind: true });
    await http.put(`${M}/settings`).set(as(tok.outsider)).send({ ...st, notifyEnabled: false }).expect(403);
    await http.put(`${M}/settings`).set(as(tok.admin)).send({ ...st, notifyEnabled: false }).expect(200);
    const quiet = (await http.post(M).set(as(tok.admin)).send({ ...plan, title: 'اجتماع بلا إشعارات', meetingDate: inDays(5) }).expect(201)).body;
    const q2 = (await http.post(`${M}/m/${quiet.id}/submit`).set(as(tok.admin)).expect(201)).body;
    expect(q2.history.map((h: { action: string }) => h.action)).not.toContain('notify-invite');
    await http.put(`${M}/settings`).set(as(tok.admin)).send({ ...st, notifyEnabled: true }).expect(200);
    await http.post(`${M}/m/${quiet.id}/cancel`).set(as(tok.admin)).send({ note: 'تأجيل' }).expect(201);
    expect(await kinds(quiet.refNo)).toEqual([]);
  });
  it('invitee page: personal link with agenda and shared files, RSVP, view log; confidential meetings need a code', async () => {
    const db = app.get(DataSource);
    const I = '/api/public/meetings/invite';
    const pdf = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF');
    const linkOf = async (refNo: string, to: string) => {
      const rows: { text: string }[] = await db.query(`SELECT text FROM mail_outbox WHERE to_email = $2 AND text LIKE '%' || $1 || '%' ORDER BY created_at DESC LIMIT 1`, [refNo, to]);
      return /\/meetings\/invite\/([A-Za-z0-9_-]+)/.exec(rows[0]?.text ?? '')?.[1];
    };
    const body = (await http.post(`${M}/bodies`).set(as(tok.admin)).send({
      kind: 'committee', code: 'CMT-INV', name: 'لجنة الاستثمار', quorumPercent: 50, isConfidential: false, isActive: true,
      members: [
        { type: 'user', userId: uid.manager, role: 'chair', voting: true },
        { type: 'external', name: 'أ. هند الخارجية', role: 'member', email: 'hind@outside.test', voting: true },
        { type: 'external', name: 'أ. سالم بلا وسيلة', role: 'member', voting: true },
      ],
    }).expect(201)).body;
    const plan = { bodyId: body.id, title: 'مراجعة المحفظة', meetingType: 'ordinary', mode: 'hybrid', location: 'قاعة الاجتماعات', onlineLink: 'https://meet.example.org/abc', meetingDate: inDays(3), startTime: '10:00', agenda: ['أداء المحفظة', 'خطة الربع القادم'] };
    let m = (await http.post(M).set(as(tok.admin)).send(plan).expect(201)).body;
    const id = m.id;
    // ملفان: واحد يظهر للمدعوين وآخر داخلي. الإظهار لأمين السر وحده
    await http.post(`${M}/m/${id}/attachments`).set(as(tok.admin)).attach('file', pdf, 'تقرير المحفظة.pdf').expect(201);
    m = (await http.post(`${M}/m/${id}/attachments`).set(as(tok.admin)).attach('file', pdf, 'مذكرة داخلية.pdf').expect(201)).body;
    const [shared, internal] = m.attachments;
    await http.put(`${M}/m/${id}/attachments/${shared.id}/share`).set(as(tok.outsider)).send({ shared: true }).expect(403);
    m = (await http.put(`${M}/m/${id}/attachments/${shared.id}/share`).set(as(tok.admin)).send({ shared: true }).expect(200)).body;
    expect(m.attachments.find((a: { id: string }) => a.id === shared.id).shared).toBe(true);
    // لا رابط قبل اعتماد الخطة
    const salem = m.attendees.find((a: { name: string }) => a.name === 'أ. سالم بلا وسيلة');
    await http.post(`${M}/m/${id}/attendees/${salem.id}/invite-link`).set(as(tok.admin)).expect(409);

    m = (await http.post(`${M}/m/${id}/submit`).set(as(tok.admin)).expect(201)).body;
    expect(m.status).toBe('scheduled');
    const token = (await linkOf(m.refNo, 'hind@outside.test'))!;
    expect(token).toBeTruthy();
    // الموظف صاحب الحساب يفتح الاجتماع من حسابه، فلا يصله رابط يتجاوز الدخول ولا يصدر له يدويًا
    expect(await linkOf(m.refNo, 'manager@test.org')).toBeUndefined();
    const mgr = m.attendees.find((a: { userId: string }) => a.userId === uid.manager);
    await http.post(`${M}/m/${id}/attendees/${mgr.id}/invite-link`).set(as(tok.admin)).expect(400);
    const page = (await http.get(`${I}/${token}`).expect(200)).body;
    expect(page).toMatchObject({ needCode: false, title: 'مراجعة المحفظة', name: 'أ. هند الخارجية', location: 'قاعة الاجتماعات', onlineLink: 'https://meet.example.org/abc', canRsvp: true, rsvp: 'pending' });
    expect(page.agenda.map((i: { title: string }) => i.title)).toEqual(['أداء المحفظة', 'خطة الربع القادم']);
    expect(page.files).toEqual([expect.objectContaining({ id: shared.id, name: 'تقرير المحفظة.pdf' })]);
    const dl = await http.get(`${I}/${token}/files/${shared.id}`).expect(200);
    expect(dl.headers['content-disposition']).toMatch(/^attachment;/);
    await http.get(`${I}/${token}/files/${internal.id}`).expect(404);
    await http.get(`${I}/${'A'.repeat(43)}`).expect(404);
    // الرد من الصفحة: الاعتذار يحتاج سببًا
    await http.post(`${I}/${token}/rsvp`).send({ rsvp: 'declined' }).expect(400);
    await http.post(`${I}/${token}/rsvp`).send({ rsvp: 'accepted', note: 'سأحضر عن بعد' }).expect(201);
    m = (await http.get(`${M}/m/${id}`).set(as(tok.admin)).expect(200)).body;
    expect(m.attendees.find((a: { name: string }) => a.name === 'أ. هند الخارجية')).toMatchObject({ rsvp: 'accepted', rsvpNote: 'سأحضر عن بعد', hasInviteLink: true });
    // سجل الاطلاع لأمين السر فقط، ولا تراه جمعية أخرى
    const views = (await http.get(`${M}/m/${id}/invite-views`).set(as(tok.admin)).expect(200)).body;
    expect(views.map((v: { action: string }) => v.action).sort()).toEqual(['file', 'open', 'rsvp']);
    expect(views.find((v: { action: string }) => v.action === 'file')).toMatchObject({ name: 'أ. هند الخارجية', fileName: 'تقرير المحفظة.pdf' });
    await http.get(`${M}/m/${id}/invite-views`).set(as(tok.outsider)).expect(403);
    const platform = await login('admin', 'Platform123');
    await http.post('/api/platform/organizations').set(as(platform)).send({
      name: 'جمعية ثالثة', slug: 'third-mtg', adminFullName: 'مدير ثالثة', adminEmail: 'third-mtg@test.org', adminPassword: 'Admin12345',
    }).expect(201);
    const third = await login('third-mtg@test.org', 'Admin12345', 'third-mtg');
    await http.get(`${M}/m/${id}/invite-views`).set(as(third)).expect(404);
    await http.post(`${M}/m/${id}/attendees/${salem.id}/invite-link`).set(as(third)).expect(404);
    await http.put(`${M}/m/${id}/attachments/${shared.id}/share`).set(as(third)).send({ shared: false }).expect(404);

    // من لا بريد له: يصدر له أمين السر رابطًا ينسخه، والرابط الجديد يلغي السابق
    const l1 = (await http.post(`${M}/m/${id}/attendees/${salem.id}/invite-link`).set(as(tok.admin)).expect(201)).body;
    const l2 = (await http.post(`${M}/m/${id}/attendees/${salem.id}/invite-link`).set(as(tok.admin)).expect(201)).body;
    await http.get(`${I}/${l1.url.split('/').pop()}`).expect(404);
    expect((await http.get(`${I}/${l2.url.split('/').pop()}`).expect(200)).body.name).toBe('أ. سالم بلا وسيلة');
    await http.post(`${M}/m/${id}/attendees/${salem.id}/invite-link`).set(as(tok.outsider)).expect(403);

    // تغيير الموعد يصدر رابطًا جديدًا ويُبطل القديم
    await http.put(`${M}/m/${id}`).set(as(tok.admin)).send({ ...plan, startTime: '12:00' }).expect(200);
    await http.get(`${I}/${token}`).expect(404);
    const token2 = (await linkOf(m.refNo, 'hind@outside.test'))!;
    expect(token2).not.toBe(token);
    expect((await http.get(`${I}/${token2}`).expect(200)).body.startTime).toBe('12:00');
    // الإلغاء: تبقى الصفحة تخبر بالإلغاء بلا ملفات
    await http.post(`${M}/m/${id}/cancel`).set(as(tok.admin)).send({ note: 'تأجيل' }).expect(201);
    const cancelled = (await http.get(`${I}/${token2}`).expect(200)).body;
    expect(cancelled).toMatchObject({ cancelled: true });
    expect(cancelled.files).toBeUndefined();
    await http.get(`${I}/${token2}/files/${shared.id}`).expect(404);

    // الاجتماع السري: لا تفاصيل ولا ملفات قبل رمز التحقق، والرمز لمرة واحدة
    const secret = (await http.post(M).set(as(tok.admin)).send({ ...plan, title: 'صفقة سرية', isConfidential: true }).expect(201)).body;
    const sm = (await http.post(`${M}/m/${secret.id}/attachments`).set(as(tok.admin)).attach('file', pdf, 'عرض سري.pdf').expect(201)).body;
    await http.put(`${M}/m/${secret.id}/attachments/${sm.attachments[0].id}/share`).set(as(tok.admin)).send({ shared: true }).expect(200);
    const s2 = (await http.post(`${M}/m/${secret.id}/submit`).set(as(tok.admin)).expect(201)).body;
    const st = (await linkOf(s2.refNo, 'hind@outside.test'))!;
    const locked = (await http.get(`${I}/${st}`).expect(200)).body;
    expect(locked).toMatchObject({ needCode: true, confidential: true, channels: { email: 'h•••@outside.test' } });
    expect(locked.title).toBeUndefined();
    await http.get(`${I}/${st}/files/${sm.attachments[0].id}`).expect(403);
    await http.post(`${I}/${st}/rsvp`).send({ rsvp: 'accepted' }).expect(403);
    // المحاولات المتزامنة لا تتجاوز حد الخمس محاولات
    await Promise.all(Array.from({ length: 4 }, () => http.post(`${I}/${st}/verify`).send({ code: '000000' }).expect(403)));
    const [{ invite_failures: fails }] = await db.query(`SELECT invite_failures FROM mtg_attendees WHERE name = 'أ. هند الخارجية' AND meeting_id = $1`, [secret.id]);
    expect(fails).toBe(4);
    await db.query(`UPDATE mtg_attendees SET invite_failures = 0 WHERE meeting_id = $1`, [secret.id]);
    await http.post(`${I}/${st}/code`).expect(201);
    await http.post(`${I}/${st}/code`).expect(400);
    const [codeMail] = await db.query(`SELECT text FROM mail_outbox WHERE kind = 'meeting-invite-code' AND to_email = 'hind@outside.test' ORDER BY created_at DESC LIMIT 1`);
    const code = /هو: (\d{6})/.exec(codeMail.text)![1];
    const { session } = (await http.post(`${I}/${st}/verify`).send({ code }).expect(201)).body;
    await http.post(`${I}/${st}/verify`).send({ code }).expect(403);
    const open = (await http.get(`${I}/${st}`).set('x-invite-session', session).expect(200)).body;
    expect(open).toMatchObject({ needCode: false, title: 'صفقة سرية' });
    await http.get(`${I}/${st}/files/${sm.attachments[0].id}`).set('x-invite-session', session).expect(200);
    await http.get(`${I}/${st}/files/${sm.attachments[0].id}`).set('x-invite-session', 'x'.repeat(32)).expect(403);
  });

  it('dissolving a body: deleted if it never met, ended (kept with its archive) if it has meetings', async () => {
    const make = async (code: string) => (await http.post(`${M}/bodies`).set(as(tok.admin)).send({
      kind: 'committee', code, name: `لجنة ${code}`, quorumPercent: 50, isConfidential: false, isActive: true,
      members: [{ type: 'user', userId: uid.manager, role: 'chair', voting: true }],
    }).expect(201)).body;
    // لجنة شُكلت بالخطأ ولم تجتمع: تُحذف، ولا يحذفها من لا يملك الصلاحية
    const empty = await make('CMT-X');
    await http.delete(`${M}/bodies/${empty.id}`).set(as(tok.outsider)).expect(403);
    await http.delete(`${M}/bodies/${empty.id}`).set(as(tok.admin)).expect(200);
    const after = (await http.get(`${M}/bodies`).set(as(tok.admin)).expect(200)).body;
    expect(after.map((b: { id: string }) => b.id)).not.toContain(empty.id);
    // الحذف ناعم: يبقى السجل بمن حذف ولقطة الأعضاء، ويتحرر الرمز لجهة جديدة
    const raw = new DataSource({ type: 'postgres', url: DB });
    await raw.initialize();
    const [gone] = await raw.query('SELECT code, deleted_at, history FROM mtg_bodies WHERE id = $1', [empty.id]);
    expect(gone.deleted_at).toBeTruthy();
    expect(gone.history.map((h: { action: string }) => h.action)).toEqual(['create', 'delete']);
    expect(JSON.parse(gone.history[1].note).before).toMatchObject({ code: 'CMT-X', members: [expect.objectContaining({ userId: uid.manager })] });
    await http.delete(`${M}/bodies/${empty.id}`).set(as(tok.admin)).expect(404);
    await make('CMT-X');

    // لجنة لها اجتماع: لا تُحذف، ولا يُنهى تشكيلها واجتماعها لم يُعقد، ثم يُنهى بعد إلغائه ويبقى الاجتماع
    const used = await make('CMT-Y');
    const mt = (await http.post(M).set(as(tok.admin)).send({
      bodyId: used.id, title: 'اجتماع اللجنة', meetingType: 'ordinary', mode: 'in_person', location: 'المقر', meetingDate: inDays(3), startTime: '10:00',
    }).expect(201)).body;
    // جمعية أخرى لا ترى الجهة ولا تلغيها
    const platform = await login('admin', 'Platform123');
    await http.post('/api/platform/organizations').set(as(platform)).send({
      name: 'جمعية أخرى', slug: 'other-mtg', adminFullName: 'مدير أخرى', adminEmail: 'other-mtg@test.org', adminPassword: 'Admin12345',
    }).expect(201);
    const other = await login('other-mtg@test.org', 'Admin12345', 'other-mtg');
    await http.delete(`${M}/bodies/${used.id}`).set(as(other)).expect(404);
    await http.post(`${M}/bodies/${used.id}/end`).set(as(other)).expect(404);
    const del = await http.delete(`${M}/bodies/${used.id}`).set(as(tok.admin)).expect(409);
    expect(del.body.message).toContain('أنهِ تشكيلها');
    await http.post(`${M}/bodies/${used.id}/end`).set(as(tok.admin)).expect(400);
    await http.post(`${M}/m/${mt.id}/cancel`).set(as(tok.admin)).send({ note: 'حُلّت اللجنة' }).expect(201);
    await http.post(`${M}/bodies/${used.id}/end`).set(as(tok.outsider)).expect(403);
    const ended = (await http.post(`${M}/bodies/${used.id}/end`).set(as(tok.admin)).expect(201)).body;
    expect(ended.isActive).toBe(false);
    expect(ended.termEnd).toBeTruthy();
    await http.post(`${M}/bodies/${used.id}/end`).set(as(tok.admin)).expect(400);
    const [endRow] = await raw.query('SELECT history FROM mtg_bodies WHERE id = $1', [used.id]);
    expect(endRow.history.at(-1)).toMatchObject({ action: 'end', by: expect.any(String) });
    await raw.destroy();
    await http.get(`${M}/m/${mt.id}`).set(as(tok.admin)).expect(200);
    // الجهة الموقوفة لا يُخطط لها اجتماع جديد
    await http.post(M).set(as(tok.admin)).send({
      bodyId: used.id, title: 'اجتماع بعد الحل', meetingType: 'ordinary', mode: 'in_person', location: 'المقر', meetingDate: inDays(4), startTime: '10:00',
    }).expect(400);
  });
});
