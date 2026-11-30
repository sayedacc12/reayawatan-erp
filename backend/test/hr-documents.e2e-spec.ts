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
 * أرشيف مستندات الموظف وصورته: الأنواع المرنة (إضافة وإيقاف ومنع حذف نوع له مستندات)، الرفع بتاريخ انتهاء
 * إلزامي لما له انتهاء، الاستبدال للنوع الواحد والتعدد للشهادات، الحذف بسبب مع بقاء السجل، تنزيل الملف،
 * تحديث انتهاء الهوية في ملف الموظف، تنبيهات الانتهاء في اللوحة والجرس، وصلاحيات الصورة وعزل الجمعيات.
 */
const DB = process.env.TEST_DATABASE_URL ?? 'postgres://erp:erp@localhost:5432/charity_erp_test';
const H = '/api/hr';
const day = (n: number) => new Date(Date.now() + 3 * 3600000 + n * 86400000).toISOString().slice(0, 10);
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF');
// أصغر PNG صالح (بكسل واحد)
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

interface Type { sync?: string | null; code: string; name: string; hasExpiry: boolean; alertDays: number; required: boolean; multiple: boolean; isActive: boolean; documents: number }
interface Doc { id: string; title: string | null; expiry: string; status: string; removeReason: string | null }
interface Archive { types: (Type & { missing: boolean; documents: Doc[] })[]; history: Doc[] }

describe('HR employee archive and photo', () => {
  let app: NestExpressApplication;
  let http: ReturnType<typeof request>;
  let uploadDir: string;
  const tk: Record<string, string> = {};
  const ids: Record<string, string> = {};
  const as = (t: string) => ({ Authorization: `Bearer ${t}` });
  const login = async (login: string, password: string, organization?: string) =>
    (await http.post('/api/auth/login').send({ login, password, organization }).expect(200)).body.accessToken as string;
  const types = async () => (await http.get(`${H}/document-types`).set(as(tk.admin)).expect(200)).body as Type[];
  const saveTypes = (list: Partial<Type>[]) => http.put(`${H}/document-types`).set(as(tk.admin)).send({ types: list.map(({ documents: _d, sync: _s, ...t }) => t) });
  const upload = (emp: string, fields: Record<string, string>, file = PDF, name = 'doc.pdf', who = tk.admin) => {
    const r = http.post(`${H}/employees/${emp}/documents`).set(as(who));
    for (const [k, v] of Object.entries(fields)) r.field(k, v);
    return r.attach('file', file, name);
  };
  const archive = async (emp = ids.emp) => (await http.get(`${H}/employees/${emp}/documents`).set(as(tk.admin)).expect(200)).body as Archive;
  const typeIn = (a: Archive, code: string) => a.types.find((t) => t.code === code)!;

  beforeAll(async () => {
    uploadDir = mkdtempSync(join(tmpdir(), 'sanabel-uploads-'));
    Object.assign(process.env, { DATABASE_URL: DB, JWT_SECRET: 'test-secret', UPLOAD_DIR: uploadDir, PLATFORM_ADMIN_EMAIL: 'platform@test.org', PLATFORM_ADMIN_PASSWORD: 'Platform123' });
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
    const user = async (key: string, roleIds: string[] = []) => {
      ids[`${key}User`] = (await http.post('/api/users').set(as(tk.admin)).send({ fullName: key, email: `${key}@nour.org`, password: 'Pass12345', roleIds }).expect(201)).body.id;
      tk[key] = await login(`${key}@nour.org`, 'Pass12345', 'nour');
    };
    await user('viewer', [await role('مطلع على لوحة الموارد البشرية', ['hr.dashboard.read'])]);
    await user('mgr');
    await user('emp');
    await user('peer');

    ids.top = (await http.post(`${H}/units`).set(as(tk.admin)).send({ name: 'الإدارة التنفيذية', level: 0 }).expect(201)).body.id;
    ids.dept = (await http.post(`${H}/units`).set(as(tk.admin)).send({ name: 'إدارة البرامج', level: 1, parentId: ids.top }).expect(201)).body.id;
    ids.side = (await http.post(`${H}/units`).set(as(tk.admin)).send({ name: 'إدارة المالية', level: 1, parentId: ids.top }).expect(201)).body.id;
    const job = { title: 'أخصائي برامج', unitId: ids.dept, headcount: 5, purpose: 'عمل', responsibilities: ['مهمة'], experienceYears: 0, competencies: [], kpis: [] };
    ids.job = (await http.post(`${H}/jobs`).set(as(tk.admin)).send(job).expect(201)).body.id;
    let n = 0;
    const emp = async (fullName: string, userId: string | null, over: Record<string, unknown> = {}) => (await http.post(`${H}/employees`).set(as(tk.admin)).send({
      fullName, nationalId: `10000000${String(++n).padStart(2, '0')}`, nationality: 'سعودي', isSaudi: true, gender: 'male', jobId: ids.job,
      hireDate: day(-400), contractType: 'indefinite', contractStart: day(-400), qiwaStatus: 'documented', basicSalary: 8000, allowances: [], userId, ...over,
    }).expect(201)).body.id as string;
    ids.mgrE = await emp('مدير البرامج', ids.mgrUser);
    ids.emp = await emp('سعد محمد العتيبي', ids.empUser, { idExpiry: day(900) });
    ids.peerE = await emp('زميل من المالية', ids.peerUser, { unitId: ids.side });
    await http.patch(`${H}/units/${ids.dept}`).set(as(tk.admin)).send({ name: 'إدارة البرامج', level: 1, parentId: ids.top, managerEmployeeId: ids.mgrE }).expect(200);
  }, 60_000);

  afterAll(async () => {
    await app.get(DataSource).destroy();
    await app.close();
    rmSync(uploadDir, { recursive: true, force: true });
  });

  it('starts with the ready types and lets HR add a type with its own expiry alert', async () => {
    const t = await types();
    expect(t.map((x) => x.code)).toEqual(['national_id', 'signed_contract', 'certificates', 'cv', 'passport']);
    await saveTypes([...t, { name: 'شهادة الصحة', hasExpiry: true, alertDays: 30, required: false, multiple: false, isActive: true }]).expect(200);
    await saveTypes([...t, { name: 'السيرة الذاتية', hasExpiry: false, alertDays: 0 }]).expect(400);
    const after = await types();
    ids.health = after.find((x) => x.name === 'شهادة الصحة')!.code;
    expect(ids.health).toMatch(/^t_/);
    // نوع غير مفعّل لا يقبل رفعًا
    await saveTypes(after.map((x) => (x.code === 'passport' ? { ...x, isActive: false } : x))).expect(200);
    await upload(ids.emp, { typeCode: 'passport', expiryDate: day(300) }, PNG, 'p.png').expect(400);
  });

  it('requires an expiry date where the type has one, and syncs the ID expiry into the employee file', async () => {
    await upload(ids.emp, { typeCode: 'national_id' }, PNG, 'id.png').expect(400);
    await upload(ids.emp, { typeCode: 'national_id', issueDate: day(10), expiryDate: day(5) }, PNG, 'id.png').expect(400);
    const a = (await upload(ids.emp, { typeCode: 'national_id', expiryDate: day(40) }, PNG, 'id.png').expect(201)).body as Archive;
    expect(typeIn(a, 'national_id').documents[0].expiry).toBe('expiring');
    expect(typeIn(a, 'national_id').missing).toBe(false);
    expect(typeIn(a, 'signed_contract').missing).toBe(true);
    const e = (await http.get(`${H}/employees/${ids.emp}`).set(as(tk.admin)).expect(200)).body;
    expect((e.employee ?? e).idExpiry).toBe(day(40));
    // ملف غير مسموح (نص) يُرفض
    await upload(ids.emp, { typeCode: 'cv' }, Buffer.from('hello'), 'cv.txt').expect(400);
  });

  it('replaces a single-file type and keeps the old one in history, while certificates accept many', async () => {
    await upload(ids.emp, { typeCode: 'signed_contract' }).expect(201);
    const a = (await upload(ids.emp, { typeCode: 'signed_contract', title: 'العقد بعد التجديد' }).expect(201)).body as Archive;
    expect(typeIn(a, 'signed_contract').documents.map((d) => d.title)).toEqual(['العقد بعد التجديد']);
    expect(a.history.filter((d) => d.status === 'replaced')).toHaveLength(1);
    await upload(ids.emp, { typeCode: 'certificates', title: 'بكالوريوس' }).expect(201);
    const b = (await upload(ids.emp, { typeCode: 'certificates', title: 'ماجستير' }).expect(201)).body as Archive;
    expect(typeIn(b, 'certificates').documents).toHaveLength(2);
  });

  it('downloads as an attachment and deletes with a reason that stays in history', async () => {
    const doc = typeIn(await archive(), 'certificates').documents[0];
    const f = await http.get(`${H}/employees/${ids.emp}/documents/${doc.id}/file`).set(as(tk.admin)).expect(200);
    expect(f.headers['content-disposition']).toMatch(/^attachment/);
    expect(f.headers['x-content-type-options']).toBe('nosniff');
    // معرّف مستند لموظف آخر لا يُفتح عبر ملف موظف مختلف
    await http.get(`${H}/employees/${ids.mgrE}/documents/${doc.id}/file`).set(as(tk.admin)).expect(404);
    const a = (await http.post(`${H}/employees/${ids.emp}/documents/${doc.id}/remove`).set(as(tk.admin)).send({ reason: 'رُفع بالخطأ' }).expect(200)).body as Archive;
    expect(typeIn(a, 'certificates').documents).toHaveLength(1);
    expect(a.history.find((d) => d.id === doc.id)?.removeReason).toBe('رُفع بالخطأ');
    await http.post(`${H}/employees/${ids.emp}/documents/${doc.id}/remove`).set(as(tk.admin)).send({ reason: 'مرة ثانية' }).expect(404);
  });

  it('refuses to delete a type that has documents', async () => {
    const t = await types();
    expect(t.find((x) => x.code === 'certificates')!.documents).toBe(1);
    await saveTypes(t.filter((x) => x.code !== 'certificates')).expect(400);
    await saveTypes(t.filter((x) => x.code !== 'cv')).expect(200);
  });

  it('alerts about expiring custom documents on the HR dashboard and in the task bell', async () => {
    await upload(ids.emp, { typeCode: ids.health, expiryDate: day(10) }, PNG, 'h.png').expect(201);
    await upload(ids.mgrE, { typeCode: ids.health, expiryDate: day(-3) }, PNG, 'h.png').expect(201);
    await upload(ids.peerE, { typeCode: ids.health, expiryDate: day(200) }, PNG, 'h.png').expect(201);
    const d = (await http.get(`${H}/dashboard`).set(as(tk.admin)).expect(200)).body;
    const docs = d.alerts.filter((x: { kind: string }) => x.kind === 'document');
    expect(docs).toHaveLength(2);
    expect(docs.find((x: { employeeId: string }) => x.employeeId === ids.mgrE).level).toBe('danger');
    expect(docs.find((x: { employeeId: string }) => x.employeeId === ids.emp).level).toBe('warning');
    const bell = (await http.get('/api/tasks').set(as(tk.admin)).expect(200)).body as { groups: { title?: string; label?: string; items: { link: string }[] }[] };
    const links = bell.groups.flatMap((g) => g.items.map((i) => i.link));
    expect(links).toContain(`/hr/employees/${ids.emp}?tab=archive`);
    expect(links).not.toContain(`/hr/employees/${ids.peerE}?tab=archive`);
    // من لا يدير الموظفين لا يصله تنبيه المستندات
    const vb = (await http.get('/api/tasks').set(as(tk.viewer)).expect(200)).body as { groups: { items: { link: string }[] }[] };
    expect(vb.groups.flatMap((g) => g.items.map((i) => i.link)).some((l) => l.includes('tab=archive'))).toBe(false);
    const vd = (await http.get(`${H}/dashboard`).set(as(tk.viewer)).expect(200)).body;
    expect(vd.alerts.some((x: { kind: string }) => x.kind === 'document')).toBe(false);
  });

  it('shows the photo to HR, the employee and their manager only', async () => {
    await http.get(`${H}/employees/${ids.emp}/photo`).set(as(tk.admin)).expect(404);
    await http.post(`${H}/employees/${ids.emp}/photo`).set(as(tk.admin)).attach('file', PDF, 'x.pdf').expect(400);
    const r = (await http.post(`${H}/employees/${ids.emp}/photo`).set(as(tk.admin)).attach('file', PNG, 'me.png').expect(200)).body;
    expect(r.photoAt).toBeTruthy();
    const list = (await http.get(`${H}/employees`).set(as(tk.admin)).expect(200)).body as { id: string; photoAt: string | null }[];
    expect(list.find((x) => x.id === ids.emp)?.photoAt).toBeTruthy();
    const img = await http.get(`${H}/employees/${ids.emp}/photo`).set(as(tk.admin)).expect(200);
    expect(img.headers['content-type']).toBe('image/png');
    expect(img.headers['content-disposition']).toMatch(/^attachment/);
    expect(img.headers['cache-control']).toContain('no-store');
    // تغيير الصورة يُبقي السابقة في سجل الأرشيف
    await http.post(`${H}/employees/${ids.emp}/photo`).set(as(tk.admin)).attach('file', PNG, 'new.png').expect(200);
    const replaced = (await archive()).history.filter((d) => d.status === 'replaced' && (d as Doc & { typeName: string }).typeName === 'الصورة الشخصية');
    expect(replaced).toHaveLength(1);
    await http.get(`${H}/employees/${ids.emp}/documents/${replaced[0].id}/file`).set(as(tk.admin)).expect(200);
    await http.get(`${H}/employees/${ids.emp}/photo`).set(as(tk.emp)).expect(200);
    await http.get(`${H}/employees/${ids.emp}/photo`).set(as(tk.mgr)).expect(200);
    await http.get(`${H}/employees/${ids.emp}/photo`).set(as(tk.peer)).expect(404);
    await http.get(`${H}/employees/${ids.emp}/photo`).set(as(tk.other)).expect(404);
    expect((await http.get(`${H}/me/summary`).set(as(tk.emp)).expect(200)).body.employee.photoAt).toBeTruthy();
    await http.delete(`${H}/employees/${ids.emp}/photo`).set(as(tk.admin)).expect(200);
    await http.get(`${H}/employees/${ids.emp}/photo`).set(as(tk.emp)).expect(404);
    expect((await archive()).history.filter((d) => d.status === 'deleted' && d.removeReason === 'حُذفت الصورة الشخصية')).toHaveLength(1);
  });

  it('answers 404 when a stored file is missing from disk, and the server keeps running', async () => {
    const a = (await upload(ids.peerE, { typeCode: 'signed_contract' }).expect(201)).body as Archive;
    const doc = typeIn(a, 'signed_contract').documents[0];
    const [{ file_key }] = await app.get(DataSource).query('SELECT file_key FROM hr_employee_documents WHERE id = $1', [doc.id]);
    rmSync(join(uploadDir, file_key));
    await http.get(`${H}/employees/${ids.peerE}/documents/${doc.id}/file`).set(as(tk.admin)).expect(404);
    await http.get(`${H}/employees/${ids.peerE}/documents`).set(as(tk.admin)).expect(200);
  });

  it('needs the employees permission (403), and another organization sees nothing (404)', async () => {
    const doc = typeIn(await archive(), 'national_id').documents[0];
    await http.get(`${H}/employees/${ids.emp}/documents`).set(as(tk.viewer)).expect(403);
    await upload(ids.emp, { typeCode: 'cv' }, PDF, 'cv.pdf', tk.viewer).expect(403);
    await http.get(`${H}/employees/${ids.emp}/documents/${doc.id}/file`).set(as(tk.viewer)).expect(403);
    await http.post(`${H}/employees/${ids.emp}/documents/${doc.id}/remove`).set(as(tk.viewer)).send({ reason: 'سبب الحذف' }).expect(403);
    await http.post(`${H}/employees/${ids.emp}/photo`).set(as(tk.viewer)).attach('file', PNG, 'me.png').expect(403);
    await http.put(`${H}/document-types`).set(as(tk.viewer)).send({ types: [] }).expect(403);
    await http.get(`${H}/document-types`).set(as(tk.emp)).expect(403);

    await http.get(`${H}/employees/${ids.emp}/documents`).set(as(tk.other)).expect(404);
    await upload(ids.emp, { typeCode: 'national_id', expiryDate: day(300) }, PNG, 'id.png', tk.other).expect(404);
    await http.get(`${H}/employees/${ids.emp}/documents/${doc.id}/file`).set(as(tk.other)).expect(404);
    await http.post(`${H}/employees/${ids.emp}/documents/${doc.id}/remove`).set(as(tk.other)).send({ reason: 'سبب الحذف' }).expect(404);
    await http.post(`${H}/employees/${ids.emp}/photo`).set(as(tk.other)).attach('file', PNG, 'me.png').expect(404);
    await http.delete(`${H}/employees/${ids.emp}/photo`).set(as(tk.other)).expect(404);
    // أنواع الجمعية الأخرى مستقلة
    expect((await http.get(`${H}/document-types`).set(as(tk.other)).expect(200)).body.some((t: Type) => t.name === 'شهادة الصحة')).toBe(false);
    expect(typeIn(await archive(), 'national_id').documents).toHaveLength(1);
  });
});
