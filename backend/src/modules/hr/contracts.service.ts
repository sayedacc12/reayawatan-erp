import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { DataSource, EntityManager, In } from 'typeorm';
import { OrgUser } from '../../core/auth/decorators';
import { OrgIdentity } from '../../core/identity/identity.entity';
import {
  CONTRACT_VARIABLES, dateText, daysText, durationText, OFFICIAL_TEMPLATES, OfficialTemplate, orBlank, renderClauses, sarText, unknownVariables,
} from './contract-templates';
import {
  ContractTemplateChange, ContractTemplateKind, ContractTemplateSnapshot, HrContractTemplate, HrEmployee, HrGrade, HrJob, HrUnit,
} from './entities/hr.entity';
import { ContractTemplateDto } from './hr.dto';
import { HrCore, today } from './hr-core.service';
import { CONTRACT_AR } from './people.service';
import { PAY_BASIS_AR } from './payroll.service';

export const TEMPLATE_KIND_AR: Record<ContractTemplateKind, string> = { staff: 'موظف نظامي', contractor: 'متعاون' };
const PAY_BASIS_PHRASE: Record<string, string> = { monthly: 'شهريًا', daily: 'عن كل يوم عمل', hourly: 'عن كل ساعة عمل', task: 'عن كل مهمة' };

const snapshot = (t: HrContractTemplate): ContractTemplateSnapshot => ({
  name: t.name, kind: t.kind, description: t.description, clauses: t.clauses, signatoryName: t.signatoryName,
  signatoryTitle: t.signatoryTitle, city: t.city, isDefault: t.isDefault, isActive: t.isActive,
});

/**
 * نماذج العقود: إعداد في الموارد البشرية لكل جمعية. تبدأ الجمعية بنموذجين جاهزين (عقد العمل الموحد على هيكل قوى،
 * وعقد المتعاون) فتعدّل بنودهما وتضيف نماذج أخرى. عند الطباعة تُعبّأ المتغيرات من ملف الموظف والجمعية واللائحة.
 * كل تعديل يُسجَّل في سجل النموذج (من ومتى والنموذج قبل التعديل)، والنموذج لا يُحذف بل يُوقف.
 */
/** تعارض اسم النموذج من طلبين متزامنين يرفضه الفهرس الفريد، فنحوله لرسالة واضحة */
const uniqueName = (e: unknown): never => {
  if ((e as { code?: string })?.code === '23505') throw new ConflictException('يوجد نموذج عقد بهذا الاسم');
  throw e;
};

@Injectable()
export class ContractsService {
  constructor(private readonly db: DataSource, private readonly core: HrCore) {}

  /** يضيف النموذجين الجاهزين للجمعية أول مرة فقط (إن لم يكن لديها أي نموذج) */
  private async ensureDefaults(actor: OrgUser) {
    const org = actor.organizationId;
    if (await this.db.getRepository(HrContractTemplate).exists({ where: { organizationId: org } })) return;
    await this.db.transaction(async (em) => {
      // قفل صف إعدادات الجمعية يمنع إضافة النموذجين مرتين من طلبين متزامنين
      await this.core.settings(org, em);
      await em.query('SELECT organization_id FROM hr_settings WHERE organization_id = $1 FOR UPDATE', [org]);
      if (await em.getRepository(HrContractTemplate).exists({ where: { organizationId: org } })) return;
      for (const o of OFFICIAL_TEMPLATES) await em.getRepository(HrContractTemplate).save(this.fromOfficial(actor, o));
    });
  }

  private fromOfficial(actor: OrgUser, o: OfficialTemplate) {
    return this.db.getRepository(HrContractTemplate).create({
      organizationId: actor.organizationId, name: o.name, kind: o.kind, description: o.description,
      clauses: o.clauses.map((c) => ({ id: randomUUID(), ...c })), officialKey: o.key, isDefault: true, isActive: true, version: 1,
      history: [{ at: new Date().toISOString(), actorId: actor.id, actorName: actor.fullName, action: 'create', version: 1, before: null }],
      updatedByName: actor.fullName,
    });
  }

  private view(t: HrContractTemplate) {
    return {
      id: t.id, name: t.name, kind: t.kind, kindLabel: TEMPLATE_KIND_AR[t.kind], description: t.description, clauses: t.clauses,
      signatoryName: t.signatoryName, signatoryTitle: t.signatoryTitle, city: t.city, officialKey: t.officialKey,
      isDefault: t.isDefault, isActive: t.isActive, version: t.version, updatedByName: t.updatedByName, updatedAt: t.updatedAt,
      history: [...t.history].reverse().map((h) => ({ at: h.at, actorName: h.actorName, action: h.action, version: h.version })),
    };
  }

  async list(actor: OrgUser) {
    await this.ensureDefaults(actor);
    const rows = await this.db.getRepository(HrContractTemplate).find({
      where: { organizationId: actor.organizationId }, order: { isActive: 'DESC', kind: 'DESC', isDefault: 'DESC', name: 'ASC' },
    });
    return {
      templates: rows.map((t) => this.view(t)),
      variables: CONTRACT_VARIABLES,
      kinds: TEMPLATE_KIND_AR,
      officials: OFFICIAL_TEMPLATES.map((o) => ({ key: o.key, name: o.name })),
    };
  }

  private async template(org: string, id: string, em: EntityManager = this.db.manager, lock = false) {
    const t = await em.getRepository(HrContractTemplate).findOne({ where: { id, organizationId: org }, ...(lock ? { lock: { mode: 'pessimistic_write' as const } } : {}) });
    if (!t) throw new NotFoundException('نموذج العقد غير موجود');
    return t;
  }

  private clean(dto: ContractTemplateDto) {
    const clauses = dto.clauses.map((c) => ({ id: c.id && /^[\w-]{1,40}$/.test(c.id) ? c.id : randomUUID(), title: c.title, body: c.body.replace(/\r\n/g, '\n').trim() }));
    const unknown = unknownVariables(clauses);
    if (unknown.length) {
      throw new BadRequestException(`متغيرات غير معروفة في البنود: ${unknown.map((u) => `{{${u}}}`).join('، ')}. اختر المتغير من القائمة أو صحح كتابته.`);
    }
    return {
      name: dto.name, kind: dto.kind, description: dto.description ?? null, clauses,
      signatoryName: dto.signatoryName ?? null, signatoryTitle: dto.signatoryTitle ?? null, city: dto.city ?? null,
    };
  }

  /** يُبقي النموذج قبل التعديل لآخر 20 تعديلًا فقط، ويبقى من الأقدم من عدّل ومتى، حتى لا يتضخم السجل */
  private trail(history: ContractTemplateChange[], next: ContractTemplateChange) {
    const all = [...history, next];
    return all.map((h, i) => (i < all.length - 20 && h.before ? { ...h, before: null } : h));
  }

  private change(actor: OrgUser, action: ContractTemplateChange['action'], version: number, before: HrContractTemplate | null): ContractTemplateChange {
    return { at: new Date().toISOString(), actorId: actor.id, actorName: actor.fullName, action, version, before: before ? snapshot(before) : null };
  }

  /** نموذج واحد افتراضي لكل نوع: يُلغى افتراضية غيره داخل المعاملة نفسها */
  private async clearOtherDefaults(em: EntityManager, org: string, kind: ContractTemplateKind, keepId: string) {
    await em.createQueryBuilder().update(HrContractTemplate).set({ isDefault: false })
      .where('organization_id = :org AND kind = :kind AND id <> :keepId AND is_default = true', { org, kind, keepId }).execute();
  }

  async create(actor: OrgUser, dto: ContractTemplateDto) {
    const org = actor.organizationId;
    const data = this.clean(dto);
    const id = await this.db.transaction(async (em) => {
      const repo = em.getRepository(HrContractTemplate);
      if (await repo.exists({ where: { organizationId: org, name: data.name } })) throw new ConflictException('يوجد نموذج عقد بهذا الاسم');
      const t = await repo.save(repo.create({
        organizationId: org, ...data, officialKey: null, isDefault: dto.isDefault ?? false, isActive: true, version: 1,
        history: [this.change(actor, 'create', 1, null)], updatedByName: actor.fullName,
      }));
      if (t.isDefault) await this.clearOtherDefaults(em, org, t.kind, t.id);
      return t.id;
    }).catch(uniqueName);
    return this.view(await this.template(org, id));
  }

  async update(actor: OrgUser, id: string, dto: ContractTemplateDto) {
    const org = actor.organizationId;
    const data = this.clean(dto);
    await this.db.transaction(async (em) => {
      const t = await this.template(org, id, em, true);
      const repo = em.getRepository(HrContractTemplate);
      if (data.name !== t.name && await repo.exists({ where: { organizationId: org, name: data.name } })) throw new ConflictException('يوجد نموذج عقد بهذا الاسم');
      const isDefault = t.isActive ? dto.isDefault ?? t.isDefault : false;
      const version = t.version + 1;
      await repo.update({ id, organizationId: org }, {
        ...data, isDefault, version, history: this.trail(t.history, this.change(actor, 'update', version, t)), updatedByName: actor.fullName,
      });
      if (isDefault) await this.clearOtherDefaults(em, org, data.kind, id);
    }).catch(uniqueName);
    return this.view(await this.template(org, id));
  }

  /** إيقاف النموذج أو إعادة تفعيله (لا يُحذف حتى يبقى سجله) */
  async setActive(actor: OrgUser, id: string, isActive: boolean) {
    const org = actor.organizationId;
    await this.db.transaction(async (em) => {
      const t = await this.template(org, id, em, true);
      if (t.isActive === isActive) return;
      const version = t.version + 1;
      await em.getRepository(HrContractTemplate).update({ id, organizationId: org }, {
        isActive, isDefault: isActive ? t.isDefault : false, version,
        history: this.trail(t.history, this.change(actor, isActive ? 'activate' : 'archive', version, t)), updatedByName: actor.fullName,
      });
    });
    return this.view(await this.template(org, id));
  }

  /** نسخة جديدة من نموذج قائم لتعديلها (مثل عقد دوام جزئي من عقد العمل الموحد) */
  async duplicate(actor: OrgUser, id: string) {
    const org = actor.organizationId;
    const src = await this.template(org, id);
    const repo = this.db.getRepository(HrContractTemplate);
    let name = `${src.name} (نسخة)`.slice(0, 150);
    for (let i = 2; await repo.exists({ where: { organizationId: org, name } }); i++) name = `${src.name} (نسخة ${i})`.slice(0, 150);
    return this.create(actor, {
      name, kind: src.kind, description: src.description, clauses: src.clauses.map((c) => ({ title: c.title, body: c.body })),
      signatoryName: src.signatoryName, signatoryTitle: src.signatoryTitle, city: src.city, isDefault: false,
    });
  }

  /** إعادة بنود النموذج الجاهز كما جاءت أول مرة (يبقى ما قبلها في السجل) */
  async restoreOfficial(actor: OrgUser, id: string, key?: string) {
    const org = actor.organizationId;
    await this.db.transaction(async (em) => {
      const t = await this.template(org, id, em, true);
      const o = OFFICIAL_TEMPLATES.find((x) => x.key === (key || t.officialKey));
      if (!o) throw new BadRequestException('اختر النص الجاهز الذي تريد استرجاعه');
      if (o.kind !== t.kind) throw new BadRequestException('النص الجاهز المختار لنوع عقد آخر');
      const version = t.version + 1;
      await em.getRepository(HrContractTemplate).update({ id, organizationId: org }, {
        clauses: o.clauses.map((c) => ({ id: randomUUID(), ...c })), officialKey: o.key, version,
        history: this.trail(t.history, this.change(actor, 'restore', version, t)), updatedByName: actor.fullName,
      });
    });
    return this.view(await this.template(org, id));
  }

  // ---------------- العقد المعبأ للموظف ----------------

  private async variables(org: string, e: HrEmployee, t: HrContractTemplate) {
    const [[o], identity, unit, job, grade, manager, policy] = await Promise.all([
      this.db.query('SELECT name, tax_number FROM organizations WHERE id = $1', [org]) as Promise<{ name: string; tax_number: string | null }[]>,
      this.db.getRepository(OrgIdentity).findOne({ where: { organizationId: org } }),
      this.db.getRepository(HrUnit).findOne({ where: { id: e.unitId, organizationId: org } }),
      this.db.getRepository(HrJob).findOne({ where: { id: e.jobId, organizationId: org } }),
      e.gradeId ? this.db.getRepository(HrGrade).findOne({ where: { id: e.gradeId, organizationId: org } }) : null,
      e.managerId ? this.db.getRepository(HrEmployee).findOne({ where: { id: e.managerId, organizationId: org }, select: ['id', 'fullName'] }) : null,
      this.core.policy(org),
    ]);
    const allowances = e.allowances ?? [];
    const amountOf = (code: string) => allowances.find((a) => a.code === code)?.amount ?? 0;
    const gross = Math.round((e.basicSalary + allowances.reduce((s, a) => s + a.amount, 0)) * 100) / 100;
    const annual = policy.leaveTypes.find((l) => l.code === 'annual');
    const extra = Math.round((policy.work.overtimeRate - 1) * 100);
    const contractor = e.employmentKind === 'contractor';
    return {
      'اسم الجمعية': identity?.displayName || o?.name || '........',
      'رقم ترخيص الجمعية': orBlank(identity?.licenseNo),
      'جهة الترخيص': orBlank(identity?.licenseAuthority ?? 'المركز الوطني لتنمية القطاع غير الربحي'),
      'الرقم الضريبي للجمعية': orBlank(o?.tax_number),
      'اسم ممثل الجمعية': orBlank(t.signatoryName),
      'صفة ممثل الجمعية': orBlank(t.signatoryTitle),
      'مدينة العقد': orBlank(t.city),
      'تاريخ تحرير العقد': dateText(today()),
      'اسم الموظف': e.fullName,
      'الرقم الوظيفي': String(e.employeeNo),
      'رقم الهوية': orBlank(e.nationalId),
      'الجنسية': orBlank(e.nationality),
      'الجنس': e.gender === 'female' ? 'أنثى' : 'ذكر',
      'تاريخ الميلاد': dateText(e.birthDate),
      'جوال الموظف': orBlank(e.phone),
      'بريد الموظف': orBlank(e.email),
      'المسمى الوظيفي': orBlank(job?.title),
      'الوحدة الإدارية': orBlank(unit?.name),
      'المدير المباشر': orBlank(manager?.fullName),
      'المرتبة': grade ? `${grade.code} ${grade.name}` : '........',
      'نوع العقد': CONTRACT_AR[e.contractType] ?? e.contractType,
      'تاريخ المباشرة': dateText(e.hireDate),
      'تاريخ بداية العقد': dateText(e.contractStart),
      'تاريخ نهاية العقد': e.contractEnd ? dateText(e.contractEnd) : 'لا يوجد (عقد غير محدد المدة)',
      'مدة العقد': durationText(e.contractStart, e.contractEnd),
      'مدة فترة التجربة': daysText(e.contractStart, e.probationEnd),
      'تاريخ نهاية فترة التجربة': dateText(e.probationEnd),
      'الراتب الأساسي': contractor ? '........' : sarText(e.basicSalary),
      'بدل السكن': amountOf('housing') ? sarText(amountOf('housing')) : 'لا يوجد',
      'بدل النقل': amountOf('transport') ? sarText(amountOf('transport')) : 'لا يوجد',
      'تفاصيل البدلات': allowances.filter((a) => a.amount > 0).map((a) => `${a.name} ${sarText(a.amount)}`).join('، ') || 'لا توجد بدلات',
      'إجمالي الأجر الشهري': contractor ? '........' : sarText(gross),
      'رقم الآيبان': orBlank(e.iban),
      'أساس أجر المتعاون': e.payBasis ? PAY_BASIS_PHRASE[e.payBasis] ?? PAY_BASIS_AR[e.payBasis] : '........',
      'أجر المتعاون': e.payRate !== null && e.payRate !== undefined ? sarText(e.payRate) : '........',
      'ساعات العمل اليومية': String(policy.work.dailyHours),
      'ساعات العمل الأسبوعية': String(policy.work.weeklyHours),
      'ساعات العمل في رمضان': String(policy.work.ramadanHours),
      'أجر الساعة الإضافية': extra > 0 ? `أجر الساعة مضافًا إليه ${extra}% من الأجر الأساسي` : 'أجر الساعة',
      'مدة الإشعار من العامل': String(policy.work.noticeDaysEmployee),
      'مدة الإشعار من صاحب العمل': String(policy.work.noticeDaysEmployer),
      'الإجازة السنوية': String(annual?.days ?? 21),
      'الإجازة السنوية بعد خمس سنوات': String(annual?.daysAfter?.days ?? annual?.days ?? 30),
    } as Record<string, string>;
  }

  /** عقد الموظف معبأً من النموذج المختار (أو الافتراضي لنوعه) للمعاينة والطباعة */
  async employeeContract(actor: OrgUser, employeeId: string, templateId?: string) {
    const org = actor.organizationId;
    await this.ensureDefaults(actor);
    const e = await this.db.getRepository(HrEmployee).findOne({ where: { id: employeeId, organizationId: org } });
    if (!e) throw new NotFoundException('الموظف غير موجود');
    const kind: ContractTemplateKind = e.employmentKind === 'contractor' ? 'contractor' : 'staff';
    const repo = this.db.getRepository(HrContractTemplate);
    const active = await repo.find({ where: { organizationId: org, isActive: true }, order: { isDefault: 'DESC', name: 'ASC' } });
    let t: HrContractTemplate | undefined;
    if (templateId) {
      t = await this.template(org, templateId);
      if (!t.isActive) throw new BadRequestException('هذا النموذج موقوف، فعّله من إعدادات الموارد البشرية أولًا');
    } else {
      t = active.find((x) => x.kind === kind && x.isDefault) ?? active.find((x) => x.kind === kind) ?? active[0];
    }
    if (!t) throw new BadRequestException('لا يوجد نموذج عقد مفعّل. أضف نموذجًا من إعدادات الموارد البشرية ← نماذج العقود');
    const vars = await this.variables(org, e, t);
    const missing = [...new Set(t.clauses.flatMap((c) => [...`${c.title}\n${c.body}`.matchAll(/\{\{\s*([^{}]+?)\s*\}\}/g)].map((m) => m[1])))]
      .filter((k) => vars[k] === '........');
    return {
      template: { id: t.id, name: t.name, kind: t.kind, kindLabel: TEMPLATE_KIND_AR[t.kind], version: t.version, mismatch: t.kind !== kind },
      templates: active.map((x) => ({ id: x.id, name: x.name, kind: x.kind, kindLabel: TEMPLATE_KIND_AR[x.kind] })),
      organizationName: vars['اسم الجمعية'],
      employee: { id: e.id, fullName: e.fullName, employeeNo: e.employeeNo, employmentKind: e.employmentKind, qiwaStatus: e.qiwaStatus },
      signatoryName: t.signatoryName, signatoryTitle: t.signatoryTitle,
      clauses: renderClauses(t.clauses, vars),
      missing,
    };
  }

  /** يُستخدم في الجمعية التجريبية: القوالب الجاهزة ثم نموذج إضافي */
  async seedDefaults(actor: OrgUser) {
    await this.ensureDefaults(actor);
    return this.db.getRepository(HrContractTemplate).find({ where: { organizationId: actor.organizationId, officialKey: In(OFFICIAL_TEMPLATES.map((o) => o.key)) } });
  }
}
