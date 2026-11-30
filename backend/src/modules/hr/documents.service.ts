import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { DataSource, In } from 'typeorm';
import { OrgUser } from '../../core/auth/decorators';
import { FileStore } from '../../core/files/file-store.service';
import { DocumentType, HrEmployee, HrEmployeeDocument, HrSettings } from './entities/hr.entity';
import { DocumentTypeDto, EmployeeDocumentDto } from './hr.dto';
import { HrCore, today } from './hr-core.service';
import { addDays } from './hr-policy';
import { HR_PERMISSIONS as P } from './hr.manifest';
import { RequestsService } from './requests.service';

/** أنواع المستندات الجاهزة لكل جمعية، وتعدّلها وتضيف غيرها من الإعدادات */
export const DEFAULT_DOCUMENT_TYPES: DocumentType[] = [
  { code: 'national_id', name: 'صورة الهوية أو الإقامة', hasExpiry: true, alertDays: 60, required: true, multiple: false, isActive: true, sync: 'id' },
  { code: 'signed_contract', name: 'عقد العمل الموقع من الطرفين', hasExpiry: false, alertDays: 0, required: true, multiple: false, isActive: true, sync: null },
  { code: 'certificates', name: 'الشهادات والمؤهلات', hasExpiry: false, alertDays: 0, required: false, multiple: true, isActive: true, sync: null },
  { code: 'cv', name: 'السيرة الذاتية', hasExpiry: false, alertDays: 0, required: false, multiple: false, isActive: true, sync: null },
  { code: 'passport', name: 'صورة جواز السفر', hasExpiry: true, alertDays: 90, required: false, multiple: false, isActive: true, sync: 'passport' },
];

export const PHOTO_MAX_BYTES = 2 * 1024 * 1024;
const PHOTO_MIMES = ['image/png', 'image/jpeg', 'image/webp'];
const MAX_DOCS_PER_EMPLOYEE = 200;
/** الصورة الشخصية تُحفظ صفًا في الأرشيف بهذا الرمز (ليس نوع مستند)، فيبقى سجل من رفعها ومن غيّرها أو حذفها */
const PHOTO_TYPE = 'photo';

type Status = 'valid' | 'expiring' | 'expired' | 'none';

/**
 * أرشيف الموظف وصورته الشخصية. المستندات لا يطلع عليها ولا يرفعها إلا من يدير الموظفين، والصورة تظهر
 * لشؤون الموظفين وللموظف نفسه ولمديريه في خط الإشراف. التنبيه قبل انتهاء المستند في لوحة الموارد البشرية والجرس.
 */
@Injectable()
export class DocumentsService {
  constructor(
    private readonly db: DataSource,
    private readonly core: HrCore,
    private readonly files: FileStore,
    private readonly requests: RequestsService,
  ) {}

  // ---------------- أنواع المستندات ----------------

  async types(org: string): Promise<DocumentType[]> {
    const s = await this.core.settings(org);
    return s.documentTypes ?? DEFAULT_DOCUMENT_TYPES;
  }

  async getTypes(actor: OrgUser) {
    const types = await this.types(actor.organizationId);
    const rows: { code: string; n: number }[] = await this.db.query(
      `SELECT type_code AS code, COUNT(*)::int AS n FROM hr_employee_documents WHERE organization_id = $1 AND status <> 'deleted' GROUP BY type_code`, [actor.organizationId],
    );
    const used = new Map(rows.map((r) => [r.code, r.n]));
    return types.map((t) => ({ ...t, documents: used.get(t.code) ?? 0 }));
  }

  async saveTypes(actor: OrgUser, input: DocumentTypeDto[]) {
    const org = actor.organizationId;
    const old = await this.types(org);
    const seen = new Set<string>();
    const names = new Set<string>();
    const types: DocumentType[] = input.map((t) => {
      const code = t.code && old.some((o) => o.code === t.code) ? t.code : `t_${Math.random().toString(36).slice(2, 10)}`;
      if (seen.has(code)) throw new BadRequestException('نوع مكرر');
      seen.add(code);
      const name = t.name.trim();
      if (names.has(name)) throw new BadRequestException(`اسم النوع «${name}» مكرر`);
      names.add(name);
      const prev = old.find((o) => o.code === code);
      return {
        code, name, hasExpiry: t.hasExpiry, alertDays: t.hasExpiry ? t.alertDays ?? 30 : 0, required: t.required ?? false,
        multiple: t.multiple ?? false, isActive: t.isActive ?? true, sync: prev?.sync ?? null,
      };
    });
    // النوع الذي له مستندات لا يُحذف، بل يُوقف
    const removed = old.filter((o) => !seen.has(o.code));
    if (removed.length) {
      const [{ n }] = await this.db.query(
        `SELECT COUNT(*)::int AS n FROM hr_employee_documents WHERE organization_id = $1 AND status <> 'deleted' AND type_code = ANY($2)`, [org, removed.map((r) => r.code)],
      );
      if (n > 0) throw new BadRequestException(`لا يمكن حذف نوع له مستندات محفوظة (${removed.map((r) => r.name).join('، ')}). أوقفه بدلًا من حذفه.`);
    }
    await this.core.settings(org);
    await this.db.transaction(async (em) => {
      // قفل صف الإعدادات: رفع مستند متزامن ينتظر، فلا يُحذف نوع بعد فحصه ثم يُرفع عليه مستند
      const [row] = await em.query('SELECT document_types, document_types_log FROM hr_settings WHERE organization_id = $1 FOR UPDATE', [org]);
      const removedNow = old.filter((o) => !seen.has(o.code)).map((o) => o.code);
      if (removedNow.length) {
        const [{ n }] = await em.query(
          `SELECT COUNT(*)::int AS n FROM hr_employee_documents WHERE organization_id = $1 AND status <> 'deleted' AND type_code = ANY($2)`, [org, removedNow],
        );
        if (n > 0) throw new BadRequestException('رُفع مستند على نوع محذوف أثناء الحفظ. أعد المحاولة.');
      }
      const log = [...(row?.document_types_log ?? []), { at: new Date().toISOString(), by: actor.id, byName: actor.fullName, before: row?.document_types ?? DEFAULT_DOCUMENT_TYPES, after: types }].slice(-30);
      await em.getRepository(HrSettings).update({ organizationId: org }, { documentTypes: types, documentTypesLog: log });
    });
    return this.getTypes(actor);
  }

  // ---------------- الأرشيف ----------------

  private async employee(org: string, id: string) {
    const e = await this.db.getRepository(HrEmployee).findOne({ where: { id, organizationId: org } });
    if (!e) throw new NotFoundException('الموظف غير موجود');
    return e;
  }

  private status(t: DocumentType | undefined, d: Pick<HrEmployeeDocument, 'expiryDate'>, now = today()): Status {
    if (!t?.hasExpiry || !d.expiryDate) return 'none';
    if (d.expiryDate < now) return 'expired';
    return d.expiryDate <= addDays(now, t.alertDays) ? 'expiring' : 'valid';
  }

  private docView(d: HrEmployeeDocument, t: DocumentType | undefined) {
    return {
      id: d.id, typeCode: d.typeCode, typeName: d.typeCode === PHOTO_TYPE ? 'الصورة الشخصية' : t?.name ?? d.typeCode, title: d.title, fileName: d.fileName, mime: d.mime, size: d.size,
      issueDate: d.issueDate, expiryDate: d.expiryDate, status: d.status, expiry: this.status(t, d), uploadedByName: d.uploadedByName, createdAt: d.createdAt,
      removedByName: d.removedByName, removedAt: d.removedAt, removeReason: d.removeReason,
    };
  }

  async archive(actor: OrgUser, employeeId: string) {
    const org = actor.organizationId;
    await this.employee(org, employeeId);
    const [types, docs] = await Promise.all([
      this.types(org),
      this.db.getRepository(HrEmployeeDocument).find({ where: { organizationId: org, employeeId }, order: { createdAt: 'DESC' } }),
    ]);
    const typeOf = (c: string) => types.find((t) => t.code === c);
    const active = docs.filter((d) => d.status === 'active');
    return {
      types: types.filter((t) => t.isActive || active.some((d) => d.typeCode === t.code)).map((t) => {
        const mine = active.filter((d) => d.typeCode === t.code);
        return { ...t, missing: t.isActive && t.required && !mine.length, documents: mine.map((d) => this.docView(d, t)) };
      }),
      history: docs.filter((d) => d.status !== 'active').map((d) => this.docView(d, typeOf(d.typeCode))),
    };
  }

  async upload(actor: OrgUser, employeeId: string, dto: EmployeeDocumentDto, file: Express.Multer.File | undefined) {
    const org = actor.organizationId;
    const e = await this.employee(org, employeeId);
    const t = (await this.types(org)).find((x) => x.code === dto.typeCode && x.isActive);
    if (!t) throw new BadRequestException('اختر نوع المستند');
    if (t.hasExpiry && !dto.expiryDate) throw new BadRequestException(`حدد تاريخ انتهاء «${t.name}»`);
    if (dto.issueDate && dto.expiryDate && dto.expiryDate < dto.issueDate) throw new BadRequestException('تاريخ الانتهاء قبل تاريخ الإصدار');
    const saved = await this.files.save(`hr-documents/${org}`, file, 'المستند');
    try {
      await this.db.transaction(async (em) => {
        // قفل ملف الموظف يمنع رفعين متزامنين من ترك مستندين ساريين لنوع لا يقبل التعدد
        await em.query('SELECT id FROM hr_employees WHERE id = $1 AND organization_id = $2 FOR UPDATE', [e.id, org]);
        // النوع يُعاد فحصه تحت قفل الإعدادات، فلا يُرفع على نوع حُذف أو أُوقف للتو
        const [st] = await em.query('SELECT document_types FROM hr_settings WHERE organization_id = $1 FOR SHARE', [org]);
        if (!((st?.document_types as DocumentType[] | null) ?? DEFAULT_DOCUMENT_TYPES).some((x) => x.code === t.code && x.isActive)) throw new BadRequestException('اختر نوع المستند');
        const repo = em.getRepository(HrEmployeeDocument);
        if ((await repo.count({ where: { organizationId: org, employeeId: e.id } })) >= MAX_DOCS_PER_EMPLOYEE) {
          throw new BadRequestException(`الحد ${MAX_DOCS_PER_EMPLOYEE} مستند للموظف`);
        }
        if (!t.multiple) {
          await repo.update({ organizationId: org, employeeId: e.id, typeCode: t.code, status: 'active' }, {
            status: 'replaced', removedBy: actor.id, removedByName: actor.fullName, removedAt: new Date(), removeReason: 'استُبدل بمستند أحدث',
          });
        }
        await repo.insert({
          organizationId: org, employeeId: e.id, typeCode: t.code, title: dto.title ?? null, fileKey: saved.key, fileName: saved.name, mime: saved.mime,
          size: file?.size ?? 0, issueDate: dto.issueDate ?? null, expiryDate: t.hasExpiry ? dto.expiryDate ?? null : null, status: 'active', uploadedBy: actor.id, uploadedByName: actor.fullName,
        });
        // صورة الهوية أو الجواز تحدّث تاريخ الانتهاء في ملف الموظف فتعمل تنبيهاته القائمة
        if (t.sync === 'id' && dto.expiryDate) await em.getRepository(HrEmployee).update({ id: e.id, organizationId: org }, { idExpiry: dto.expiryDate });
        if (t.sync === 'passport' && dto.expiryDate) await em.getRepository(HrEmployee).update({ id: e.id, organizationId: org }, { passportExpiry: dto.expiryDate });
      });
    } catch (err) {
      await this.files.remove(saved.key);
      throw err;
    }
    return this.archive(actor, employeeId);
  }

  async remove(actor: OrgUser, employeeId: string, docId: string, reason: string) {
    const org = actor.organizationId;
    const repo = this.db.getRepository(HrEmployeeDocument);
    const d = await repo.findOne({ where: { id: docId, employeeId, organizationId: org } });
    if (!d || d.status !== 'active' || d.typeCode === PHOTO_TYPE) throw new NotFoundException('المستند غير موجود');
    await repo.update({ id: docId, organizationId: org }, { status: 'deleted', removedBy: actor.id, removedByName: actor.fullName, removedAt: new Date(), removeReason: reason });
    return this.archive(actor, employeeId);
  }

  async file(actor: OrgUser, employeeId: string, docId: string) {
    const org = actor.organizationId;
    const d = await this.db.getRepository(HrEmployeeDocument).findOne({
      where: { id: docId, employeeId, organizationId: org }, select: ['id', 'fileKey', 'fileName', 'mime'],
    });
    if (!d) throw new NotFoundException('المستند غير موجود');
    return { mime: d.mime, fileName: d.fileName, stream: this.files.open(d.fileKey) };
  }

  // ---------------- التنبيهات ----------------

  /** المستندات المنتهية أو القريبة من الانتهاء (عدا الهوية والجواز، فلهما تنبيهات ملف الموظف) */
  async expiring(org: string) {
    const types = (await this.types(org)).filter((t) => t.hasExpiry && !t.sync);
    if (!types.length) return [];
    const now = today();
    const maxDays = Math.max(...types.map((t) => t.alertDays));
    const rows: { id: string; employee_id: string; name: string; type_code: string; title: string | null; expiry: string }[] = await this.db.query(
      `SELECT d.id, d.employee_id, e.full_name AS name, d.type_code, d.title, d.expiry_date::text AS expiry
         FROM hr_employee_documents d JOIN hr_employees e ON e.id = d.employee_id AND e.organization_id = d.organization_id
        WHERE d.organization_id = $1 AND d.status = 'active' AND e.status = 'active' AND d.type_code = ANY($2) AND d.expiry_date IS NOT NULL AND d.expiry_date <= $3
        ORDER BY d.expiry_date`,
      [org, types.map((t) => t.code), addDays(now, maxDays)],
    );
    return rows.flatMap((r) => {
      const t = types.find((x) => x.code === r.type_code)!;
      const st = this.status(t, { expiryDate: r.expiry }, now);
      if (st !== 'expired' && st !== 'expiring') return [];
      return [{ id: r.id, employeeId: r.employee_id, employeeName: r.name, typeName: t.name, title: r.title, expiryDate: r.expiry, expired: st === 'expired' }];
    });
  }

  // ---------------- الصورة الشخصية ----------------

  async setPhoto(actor: OrgUser, employeeId: string, file: Express.Multer.File | undefined) {
    const org = actor.organizationId;
    await this.employee(org, employeeId);
    if (file && file.size > PHOTO_MAX_BYTES) throw new BadRequestException('حجم الصورة أكبر من 2 ميجابايت');
    const saved = await this.files.save(`hr-photos/${org}`, file, 'الصورة');
    if (!PHOTO_MIMES.includes(saved.mime)) {
      await this.files.remove(saved.key);
      throw new BadRequestException('الصورة يجب أن تكون JPG أو PNG أو WEBP');
    }
    const at = new Date();
    try {
      await this.db.transaction(async (em) => {
        await em.query('SELECT id FROM hr_employees WHERE id = $1 AND organization_id = $2 FOR UPDATE', [employeeId, org]);
        const repo = em.getRepository(HrEmployeeDocument);
        // الصورة السابقة تبقى ملفًا وسجلًا (استُبدلت)، ولا تُحذف من القرص
        await repo.update({ organizationId: org, employeeId, typeCode: PHOTO_TYPE, status: 'active' }, {
          status: 'replaced', removedBy: actor.id, removedByName: actor.fullName, removedAt: at, removeReason: 'استُبدلت بصورة أحدث',
        });
        await repo.insert({
          organizationId: org, employeeId, typeCode: PHOTO_TYPE, title: null, fileKey: saved.key, fileName: saved.name, mime: saved.mime, size: file?.size ?? 0,
          issueDate: null, expiryDate: null, status: 'active', uploadedBy: actor.id, uploadedByName: actor.fullName,
        });
        await em.getRepository(HrEmployee).update({ id: employeeId, organizationId: org }, { photoKey: saved.key, photoMime: saved.mime, photoAt: at });
      });
    } catch (err) {
      await this.files.remove(saved.key);
      throw err;
    }
    return { photoAt: at };
  }

  async removePhoto(actor: OrgUser, employeeId: string) {
    const org = actor.organizationId;
    await this.employee(org, employeeId);
    await this.db.transaction(async (em) => {
      await em.query('SELECT id FROM hr_employees WHERE id = $1 AND organization_id = $2 FOR UPDATE', [employeeId, org]);
      await em.getRepository(HrEmployeeDocument).update({ organizationId: org, employeeId, typeCode: PHOTO_TYPE, status: 'active' }, {
        status: 'deleted', removedBy: actor.id, removedByName: actor.fullName, removedAt: new Date(), removeReason: 'حُذفت الصورة الشخصية',
      });
      await em.getRepository(HrEmployee).update({ id: employeeId, organizationId: org }, { photoKey: null, photoMime: null, photoAt: null });
    });
    return { photoAt: null };
  }

  /** الصورة لشؤون الموظفين وللموظف نفسه ولمديريه في خط الإشراف؛ غيرهم يرى 404 كأنها غير موجودة */
  async photo(actor: OrgUser, employeeId: string) {
    const org = actor.organizationId;
    const e = await this.db.getRepository(HrEmployee).findOne({ where: { id: employeeId, organizationId: org }, select: ['id', 'userId', 'photoKey', 'photoMime'] });
    if (!e?.photoKey) throw new NotFoundException('لا توجد صورة');
    const hr = actor.isSuperadmin || actor.permissions.includes(P.read);
    if (!hr && e.userId !== actor.id) {
      const me = await this.db.getRepository(HrEmployee).findOne({ where: { userId: actor.id, organizationId: org }, select: ['id'] });
      const chain = me ? (await this.requests.line(org)).chain(e.id) : [];
      if (!me || !chain.includes(me.id)) throw new NotFoundException('لا توجد صورة');
    }
    return { mime: e.photoMime ?? 'image/jpeg', stream: this.files.open(e.photoKey) };
  }

  /** صور عدة موظفين دفعة واحدة: وقت التحديث فقط (للعرض في القوائم) */
  async photoVersions(org: string, ids: string[]) {
    if (!ids.length) return new Map<string, string>();
    const rows = await this.db.getRepository(HrEmployee).find({ where: { organizationId: org, id: In(ids) }, select: ['id', 'photoAt'] });
    return new Map(rows.filter((r) => r.photoAt).map((r) => [r.id, r.photoAt!.toISOString()]));
  }
}
