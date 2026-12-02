import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException, OnApplicationBootstrap } from '@nestjs/common';
import { randomBytes } from 'crypto';
import { DataSource, EntityManager, In, IsNull } from 'typeorm';
import { ModuleCatalogService } from '../../core/modules/module-catalog.service';
import { OrgUser } from '../../core/auth/decorators';
import { findCompany } from '../../core/company';
import { User } from '../../core/entities';
import { FileStore } from '../../core/files/file-store.service';
import { mailLayout, publicOrigin } from '../../core/mail/mail-templates';
import { MailService } from '../../core/mail/mail.service';
import {
  CandidateStatus, CommitteeMember, HiringChecks, HrCandidate, HrEmployee, HrInterview, HrJob, HrJobPosting, HrSettings, InterviewCriterion,
  InterviewStatus, MemberEvaluation, RecruitmentConfig, RecruitmentHistory,
} from './entities/hr.entity';
import { HrCore, today } from './hr-core.service';
import { HR_PERMISSIONS as P } from './hr.manifest';
import {
  ApplyDto, CandidateDto, CandidateStatusDto, CandidateUpdateDto, EvaluationDto, InterviewDecisionDto, InterviewDto, PostingDto, RecommendDto,
  RecruitmentConfigDto,
} from './recruitment.dto';

const bad = (m: string): never => {
  throw new BadRequestException(m);
};
/** حد حجم السيرة الذاتية المرفوعة من الموقع */
export const CV_MAX_BYTES = 5 * 1024 * 1024;
/** حد إشعارات طلبات التوظيف لفريق الموارد البشرية في اليوم (ما زاد يبقى في النظام بلا بريد) */
const NOTIFY_PER_DAY = 30;
/** حد طلبات الموقع المحفوظة في اليوم: ما زاد يُرد عليه بالرد الموحد دون حفظ، حماية للمساحة من الإغراق */
const WEBSITE_PER_DAY = 100;

export const CANDIDATE_STATUS_AR: Record<CandidateStatus, string> = {
  new: 'طلب جديد', screening: 'قيد الفرز', interview: 'مرشح للمقابلة', pending: 'التوصية بانتظار الاعتماد', approved: 'معتمد للتعيين',
  rejected: 'غير مقبول', on_hold: 'معلق', hired: 'تم التعيين', withdrawn: 'منسحب',
};
export const INTERVIEW_STATUS_AR: Record<InterviewStatus, string> = {
  scheduled: 'مجدولة / قيد التقييم', pending: 'بانتظار الاعتماد', approved: 'اعتُمد التعيين', rejected: 'لم يُعتمد', on_hold: 'معلقة', cancelled: 'ملغاة',
};
export const RECOMMENDATION_AR = { accept: 'قبول التعيين', reject: 'عدم القبول', hold: 'تعليق (قائمة انتظار)' } as const;
export const SOURCE_AR = { website: 'صفحة التوظيف بالموقع', manual: 'إضافة من شؤون الموظفين', referral: 'ترشيح', platform: 'منصة توظيف', other: 'أخرى' } as const;
export const ENGAGEMENT_AR = { staff: 'موظف', contractor: 'متعاون' } as const;
export const MODE_AR = { in_person: 'حضوري', remote: 'عن بُعد', phone: 'هاتفية' } as const;
const ACTION_AR: Record<string, string> = {
  apply: 'تقديم من صفحة التوظيف', create: 'إضافة المرشح', update: 'تعديل البيانات', status: 'تغيير الحالة', schedule: 'جدولة مقابلة',
  evaluate: 'تقييم عضو لجنة', recommend: 'رفع توصية اللجنة', accept: 'اعتماد التعيين', reject: 'عدم اعتماد التعيين', hold: 'تعليق المرشح',
  return: 'إعادة للجنة', cancel: 'إلغاء المقابلة', hire: 'التعيين وإنشاء ملف الموظف', cv: 'إرفاق السيرة الذاتية',
};

/**
 * معايير التقييم الافتراضية لنموذج المقابلة الشخصية QF-HR-02 (معتمدة في الإجراء QP-HR-01):
 * ثمانية معايير بأوزان مجموعها 100، وكل معيار يُقيَّم من 1 (ضعيف) إلى 5 (ممتاز).
 */
export function defaultCriteria(): InterviewCriterion[] {
  return [
    { code: 'education', name: 'المؤهل العلمي والتخصص', description: 'ملاءمة المؤهل والتخصص والشهادات المهنية لمتطلبات الوصف الوظيفي', weight: 10 },
    { code: 'experience', name: 'الخبرة العملية ذات الصلة', description: 'سنوات الخبرة ونوعها ومستوى المسؤوليات السابقة في مجال الوظيفة', weight: 20 },
    { code: 'technical', name: 'المعرفة الفنية بمجال الوظيفة', description: 'إجابات الأسئلة الفنية والحالات العملية وإلمامه بأدوات العمل', weight: 20 },
    { code: 'communication', name: 'مهارات التواصل والعرض', description: 'وضوح التعبير وحسن الاستماع والقدرة على الإقناع والكتابة', weight: 15 },
    { code: 'analysis', name: 'التفكير التحليلي وحل المشكلات', description: 'تحليل المواقف وترتيب الأولويات واقتراح حلول عملية', weight: 10 },
    { code: 'values', name: 'التوافق مع قيم الشركة والقطاع غير الربحي', description: 'النزاهة والسرية وخدمة المجتمع، والإلمام بطبيعة القطاع غير الربحي والصحي', weight: 10 },
    { code: 'motivation', name: 'الدافعية والجاهزية للعمل', description: 'الرغبة في الوظيفة وفهم مهامها، والاستعداد للمباشرة والعمل بروح الفريق', weight: 10 },
    { code: 'digital', name: 'المهارات الرقمية واللغة', description: 'استخدام الأنظمة الإلكترونية وأدوات المكتب، واللغة الإنجليزية عند حاجة الوظيفة', weight: 5 },
  ];
}
export function defaultRecruitmentConfig(): RecruitmentConfig {
  return { criteria: defaultCriteria(), passScore: 70, minCommittee: 2, requireInterview: false };
}

/** نتيجة عضو من 100: مجموع (الدرجة ÷ 5 × الوزن) ÷ مجموع الأوزان × 100 */
export function memberTotal(criteria: InterviewCriterion[], scores: Record<string, number>) {
  const w = criteria.reduce((s, c) => s + c.weight, 0);
  const sum = criteria.reduce((s, c) => s + ((scores[c.code] ?? 0) / 5) * c.weight, 0);
  return w ? Math.round((sum / w) * 10000) / 100 : 0;
}
const average = (list: number[]) => (list.length ? Math.round((list.reduce((s, x) => s + x, 0) / list.length) * 100) / 100 : null);

const hist = (actor: { fullName: string }, action: string, note: string | null = null): RecruitmentHistory =>
  ({ action, note, actorName: actor.fullName, at: new Date().toISOString() });

/**
 * يربط ملف الموظف الجديد بمرشح اعتُمد تعيينه (يستدعيه PeopleService داخل معاملة الإضافة)، ويرفض الإضافة
 * بلا مرشح معتمد إن كانت الإعدادات تشترط المقابلة للتعيين.
 */
/** هل التعيين مشروط بمقابلة شخصية معتمدة في هذه المنشأة؟ */
export async function interviewRequired(em: EntityManager, org: string) {
  const s = await em.getRepository(HrSettings).findOne({ where: { organizationId: org } });
  return !!s?.recruitmentConfig?.requireInterview;
}
export async function linkHire(em: EntityManager, actor: OrgUser, candidateId: string | null | undefined, jobId: string, employeeId: string) {
  const org = actor.organizationId;
  const s = await em.getRepository(HrSettings).findOne({ where: { organizationId: org } });
  const cfg = { ...defaultRecruitmentConfig(), ...(s?.recruitmentConfig ?? {}) };
  if (!candidateId) {
    if (cfg.requireInterview) bad('التعيين يكون من مرشح اعتُمد تعيينه بعد المقابلة الشخصية: افتح المرشح من «التوظيف والمقابلات» واضغط «تعيين»');
    return;
  }
  const repo = em.getRepository(HrCandidate);
  const c = await repo.createQueryBuilder('c').setLock('pessimistic_write').where('c.id = :id AND c.organization_id = :org', { id: candidateId, org }).getOne();
  if (!c) throw new NotFoundException('المرشح غير موجود');
  if (c.status !== 'approved') bad('لا يُعيَّن المرشح إلا بعد اعتماد تعيينه في المقابلة الشخصية');
  if (c.jobId !== jobId) bad('الوظيفة في ملف الموظف تختلف عن الوظيفة التي أُجريت عليها المقابلة');
  c.status = 'hired';
  c.employeeId = employeeId;
  c.history = [...c.history, hist(actor, 'hire')];
  await repo.save(c);
}

/**
 * الاستقطاب والمقابلات الشخصية (الإجراء QP-HR-01):
 * إعلان الوظيفة في صفحة التوظيف بالموقع ← طلب المتقدم (أو إضافة المرشح من شؤون الموظفين) ← الفرز ← جدولة المقابلة ولجنتها
 * (شخصان على الأقل) ← نموذج التقييم لكل عضو بمعايير مكتوبة وإقرار عدم التعارض ← توصية اللجنة مع التحقق قبل التعيين
 * ← اعتماد التعيين أو عدمه أو التعليق ← إنشاء ملف الموظف أو المتعاون من المرشح المعتمد.
 */
@Injectable()
export class RecruitmentService implements OnApplicationBootstrap {
  private readonly logger = new Logger('Recruitment');

  constructor(
    private readonly db: DataSource, private readonly core: HrCore, private readonly files: FileStore, private readonly mail: MailService,
    private readonly catalog: ModuleCatalogService,
  ) {}

  /**
   * منشأة الشركة: يُفعَّل اشتراط المقابلة للتعيين مرة واحدة (organization_starters = hr.recruitment) بقرار المالك
   * أن يكون قبول التعيين بعد المقابلة، ومعايير التقييم الافتراضية تعمل دون إدخال يدوي.
   */
  onApplicationBootstrap() {
    if (process.env.NODE_ENV === 'test') return;
    setTimeout(() => { this.applyCompanyDefaults().catch((e) => this.logger.error(`Recruitment defaults not applied: ${(e as Error).message}`)); }, 4000).unref();
  }

  async applyCompanyDefaults(): Promise<boolean> {
    // صلاحيات التوظيف يجب أن تكون في القاعدة قبل منحها للأدوار، وإلا سُجل الإعداد منفذًا بلا منح
    await this.catalog.synced();
    return this.db.transaction(async (em) => {
      const company = await findCompany(em);
      if (!company) return false;
      const director = await em.findOne(User, { where: { organizationId: company.id, isSuperadmin: true }, order: { createdAt: 'ASC' } });
      if (!director) return false;
      const done = await em.query(
        `INSERT INTO organization_starters (organization_id, module_code, status, applied_by, applied_by_id, results)
         VALUES ($1, 'hr.recruitment', 'applied', $2, $3, '[]'::jsonb) ON CONFLICT DO NOTHING RETURNING module_code`, [company.id, 'النظام (قرار المالك)', director.id]);
      if (!done.length) return false;
      await this.core.settings(company.id, em);
      const s = await em.getRepository(HrSettings).findOneOrFail({ where: { organizationId: company.id } });
      s.recruitmentConfig = { ...defaultRecruitmentConfig(), ...(s.recruitmentConfig ?? {}), requireInterview: true, updatedByName: 'النظام (قرار المالك)', updatedAt: new Date().toISOString() };
      await em.getRepository(HrSettings).save(s);
      // الأدوار القائمة: من يدير ملفات الموظفين يدير التوظيف، ومن يعتمد خطط التعيين يعتمد التعيين بعد المقابلة
      const grant = async (code: string, from: string) => (await em.query(
        `INSERT INTO role_permissions (role_id, permission_code)
         SELECT DISTINCT rp.role_id, $2 FROM role_permissions rp JOIN roles r ON r.id = rp.role_id
          WHERE r.organization_id = $1 AND rp.permission_code = $3 AND EXISTS (SELECT 1 FROM permissions WHERE code = $2)
         ON CONFLICT DO NOTHING RETURNING role_id`, [company.id, code, from])).map((x: { role_id: string }) => x.role_id) as string[];
      const manage = await grant(P.recruitment, P.employees);
      const approve = await grant(P.approveRecruitment, P.approvePlans);
      const ids = [...new Set([...manage, ...approve])];
      const names = new Map<string, string>((ids.length ? await em.query(`SELECT id, name FROM roles WHERE organization_id = $1 AND id = ANY($2)`, [company.id, ids]) : [])
        .map((r: { id: string; name: string }) => [r.id, r.name]));
      const list = (xs: string[]) => xs.map((x) => names.get(x) ?? x).join('، ') || 'لا شيء';
      await em.query(`UPDATE organization_starters SET results = $3::jsonb WHERE organization_id = $1 AND module_code = $2`, [company.id, 'hr.recruitment', JSON.stringify([
        { key: 'config', label: 'اشتراط المقابلة الشخصية للتعيين ومعايير التقييم الافتراضية', added: 1 },
        { key: 'roles', label: 'صلاحيات التوظيف للأدوار القائمة', added: manage.length + approve.length, note: `أُضيفت «${P.recruitment}» إلى: ${list(manage)}. وأُضيفت «${P.approveRecruitment}» إلى: ${list(approve)}`, roleIds: { manage, approve } },
      ])]);
      this.logger.log(`Recruitment defaults applied for org ${company.id}: manage roles=${manage.length}, approve roles=${approve.length}`);
      return true;
    });
  }

  // ---------------- الإعدادات ----------------

  async config(org: string, em: EntityManager = this.db.manager): Promise<RecruitmentConfig> {
    const c = (await this.core.settings(org, em)).recruitmentConfig ?? {};
    const d = defaultRecruitmentConfig();
    return { ...d, ...c, criteria: c.criteria?.length ? c.criteria : d.criteria };
  }

  async saveConfig(actor: OrgUser, dto: RecruitmentConfigDto) {
    const codes = new Set<string>();
    const criteria = dto.criteria.map((c, i) => {
      let code = c.code ?? `c${i + 1}`;
      while (codes.has(code)) code = `${code}_${i}`;
      codes.add(code);
      return { code, name: c.name, description: c.description ?? null, weight: c.weight };
    });
    const total = criteria.reduce((s, c) => s + c.weight, 0);
    if (total !== 100) bad(`مجموع أوزان المعايير يجب أن يكون 100 (المجموع الحالي ${total})`);
    const s = await this.core.settings(actor.organizationId);
    const before = await this.config(actor.organizationId);
    Object.assign(s, {
      recruitmentConfig: {
        criteria, passScore: dto.passScore, minCommittee: dto.minCommittee, requireInterview: dto.requireInterview,
        updatedByName: actor.fullName, updatedAt: new Date().toISOString(),
        // آخر نسخة قبل التعديل للرجوع إليها (من عدّل ومتى، وما كانت عليه)
        previous: { criteria: before.criteria, passScore: before.passScore, minCommittee: before.minCommittee, requireInterview: before.requireInterview, updatedByName: before.updatedByName ?? null, updatedAt: before.updatedAt ?? null },
      },
    });
    await this.db.getRepository(HrSettings).save(s);
    return this.config(actor.organizationId);
  }

  // ---------------- القوائم المساعدة ----------------

  async lookups(actor: OrgUser) {
    const org = actor.organizationId;
    const [jobs, employees, postings] = await Promise.all([
      this.db.getRepository(HrJob).find({ where: { organizationId: org, isActive: true }, select: { id: true, code: true, title: true, status: true }, order: { code: 'ASC' } }),
      this.db.getRepository(HrEmployee).find({ where: { organizationId: org, status: 'active' }, select: { id: true, fullName: true, jobId: true }, order: { fullName: 'ASC' } }),
      this.db.getRepository(HrJobPosting).find({ where: { organizationId: org }, select: { id: true, title: true, jobId: true, isPublished: true }, order: { createdAt: 'DESC' } }),
    ]);
    const titles = new Map(jobs.map((j) => [j.id, j.title]));
    return {
      config: await this.config(org), jobs,
      employees: employees.map((e) => ({ id: e.id, fullName: e.fullName, jobTitle: titles.get(e.jobId) ?? null })),
      postings, statuses: CANDIDATE_STATUS_AR, sources: SOURCE_AR, engagements: ENGAGEMENT_AR, modes: MODE_AR, recommendations: RECOMMENDATION_AR,
      interviewStatuses: INTERVIEW_STATUS_AR,
    };
  }

  private async job(org: string, id: string, em: EntityManager = this.db.manager) {
    const j = await em.getRepository(HrJob).findOne({ where: { id, organizationId: org } });
    if (!j || !j.isActive) throw new NotFoundException('الوظيفة غير موجودة أو موقوفة');
    return j;
  }

  // ---------------- إعلانات الوظائف ----------------

  async postings(actor: OrgUser) {
    const org = actor.organizationId;
    const rows = await this.db.getRepository(HrJobPosting).find({ where: { organizationId: org }, order: { createdAt: 'DESC' } });
    const counts: { posting_id: string; n: number }[] = await this.db.query(
      'SELECT posting_id, COUNT(*)::int AS n FROM hr_candidates WHERE organization_id = $1 AND posting_id IS NOT NULL GROUP BY posting_id', [org]);
    const n = new Map(counts.map((c) => [c.posting_id, c.n]));
    return rows.map((p) => ({ ...p, applicants: n.get(p.id) ?? 0, open: p.isPublished && (!p.closesOn || p.closesOn >= today()) }));
  }

  async savePosting(actor: OrgUser, dto: PostingDto, id?: string) {
    const org = actor.organizationId;
    await this.job(org, dto.jobId);
    const repo = this.db.getRepository(HrJobPosting);
    let p: HrJobPosting;
    if (id) {
      const found = await repo.findOne({ where: { id, organizationId: org } });
      if (!found) throw new NotFoundException('الإعلان غير موجود');
      p = found;
    } else {
      p = repo.create({ organizationId: org, createdByName: actor.fullName });
    }
    Object.assign(p, {
      jobId: dto.jobId, title: dto.title, summary: dto.summary, requirements: dto.requirements ?? null, engagement: dto.engagement,
      location: dto.location ?? null, closesOn: dto.closesOn ?? null, isPublished: dto.isPublished,
    });
    return repo.save(p);
  }

  async removePosting(actor: OrgUser, id: string) {
    const org = actor.organizationId;
    const repo = this.db.getRepository(HrJobPosting);
    const p = await repo.findOne({ where: { id, organizationId: org } });
    if (!p) throw new NotFoundException('الإعلان غير موجود');
    if (await this.db.getRepository(HrCandidate).exists({ where: { organizationId: org, postingId: id } })) {
      bad('على الإعلان طلبات تقديم، فلا يُحذف. أوقف نشره بدلًا من ذلك');
    }
    await repo.delete({ id, organizationId: org });
    return { ok: true };
  }

  /** الإعلانات المفتوحة في صفحة التوظيف بالموقع (منشأة الشركة فقط) */
  async publicPostings() {
    const company = await findCompany(this.db.manager);
    if (!company || !company.isActive) throw new NotFoundException('الموقع غير متاح');
    const rows: HrJobPosting[] = await this.db.getRepository(HrJobPosting).createQueryBuilder('p')
      .where('p.organization_id = :org AND p.is_published = true AND (p.closes_on IS NULL OR p.closes_on >= :d)', { org: company.id, d: today() })
      .orderBy('p.created_at', 'DESC').getMany();
    return {
      postings: rows.map((p) => ({ id: p.id, title: p.title, summary: p.summary, requirements: p.requirements, engagement: p.engagement, engagementLabel: ENGAGEMENT_AR[p.engagement], location: p.location, closesOn: p.closesOn })),
    };
  }

  // ---------------- المرشحون ----------------

  async candidates(actor: OrgUser, status?: string) {
    const org = actor.organizationId;
    const rows = await this.db.getRepository(HrCandidate).find({
      where: { organizationId: org, ...(status ? { status: status as CandidateStatus } : {}) }, order: { createdAt: 'DESC' }, take: 1000,
    });
    const jobs = await this.jobTitles(org, rows.map((r) => r.jobId));
    const scores: { candidate_id: string; score: string | null; status: string }[] = rows.length ? await this.db.query(
      `SELECT DISTINCT ON (candidate_id) candidate_id, score, status FROM hr_interviews
        WHERE organization_id = $1 AND candidate_id = ANY($2) AND status <> 'cancelled' ORDER BY candidate_id, round DESC`, [org, rows.map((r) => r.id)]) : [];
    const sc = new Map(scores.map((s) => [s.candidate_id, s]));
    return rows.map((c) => ({
      id: c.id, candidateNo: c.candidateNo, fullName: c.fullName, email: c.email, phone: c.phone, source: c.source, sourceLabel: SOURCE_AR[c.source],
      jobId: c.jobId, jobTitle: c.jobId ? jobs.get(c.jobId) ?? null : null, engagement: c.engagement, education: c.education, experienceYears: c.experienceYears,
      status: c.status, statusLabel: CANDIDATE_STATUS_AR[c.status], hasCv: !!c.cvKey, createdAt: c.createdAt,
      score: sc.get(c.id)?.score != null ? Number(sc.get(c.id)!.score) : null,
    }));
  }

  private async jobTitles(org: string, ids: (string | null)[]) {
    const list = [...new Set(ids.filter((x): x is string => !!x))];
    if (!list.length) return new Map<string, string>();
    const rows = await this.db.getRepository(HrJob).find({ where: { organizationId: org, id: In(list) }, select: { id: true, title: true } });
    return new Map(rows.map((r) => [r.id, r.title]));
  }

  private async candidateRow(org: string, id: string, em: EntityManager = this.db.manager, lock = false) {
    const qb = em.getRepository(HrCandidate).createQueryBuilder('c').where('c.id = :id AND c.organization_id = :org', { id, org });
    if (lock) qb.setLock('pessimistic_write');
    const c = await qb.getOne();
    if (!c) throw new NotFoundException('المرشح غير موجود');
    return c;
  }

  async candidate(actor: OrgUser, id: string) {
    const org = actor.organizationId;
    const c = await this.candidateRow(org, id);
    const interviews = await this.db.getRepository(HrInterview).find({ where: { organizationId: org, candidateId: id }, order: { round: 'ASC' } });
    const jobs = await this.jobTitles(org, [c.jobId, ...interviews.map((i) => i.jobId)]);
    const posting = c.postingId ? await this.db.getRepository(HrJobPosting).findOne({ where: { id: c.postingId, organizationId: org }, select: { id: true, title: true } }) : null;
    const employee = c.employeeId ? await this.db.getRepository(HrEmployee).findOne({ where: { id: c.employeeId, organizationId: org }, select: { id: true, fullName: true, employeeNo: true } }) : null;
    const { cvKey, ...rest } = c;
    return {
      ...rest, hasCv: !!cvKey, statusLabel: CANDIDATE_STATUS_AR[c.status], sourceLabel: SOURCE_AR[c.source], engagementLabel: ENGAGEMENT_AR[c.engagement],
      jobTitle: c.jobId ? jobs.get(c.jobId) ?? null : null, postingTitle: posting?.title ?? null, employee,
      interviews: interviews.map((i) => ({ id: i.id, interviewNo: i.interviewNo, round: i.round, interviewDate: i.interviewDate, jobTitle: jobs.get(i.jobId) ?? null, score: i.score, recommendation: i.recommendation, status: i.status, statusLabel: INTERVIEW_STATUS_AR[i.status] })),
      history: c.history.map((h) => ({ ...h, actionLabel: ACTION_AR[h.action] ?? h.action })),
    };
  }

  private async nextNo(em: EntityManager, org: string, table: 'hr_candidates' | 'hr_interviews') {
    await em.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`${table}:${org}`]);
    const sql = table === 'hr_candidates'
      ? 'SELECT COALESCE(MAX(candidate_no), 0) + 1 AS next FROM hr_candidates WHERE organization_id = $1'
      : 'SELECT COALESCE(MAX(interview_no), 0) + 1 AS next FROM hr_interviews WHERE organization_id = $1';
    const [{ next }] = await em.query(sql, [org]);
    return Number(next);
  }

  private fields(dto: CandidateDto | CandidateUpdateDto | ApplyDto) {
    return {
      fullName: dto.fullName, email: dto.email.toLowerCase(), phone: dto.phone ?? null, city: dto.city ?? null, nationality: dto.nationality ?? null,
      gender: dto.gender ?? null, education: dto.education ?? null, specialization: dto.specialization ?? null, experienceYears: dto.experienceYears ?? null,
      currentEmployer: dto.currentEmployer ?? null, availability: dto.availability ?? null, coverLetter: dto.coverLetter ?? null,
      relativeDisclosure: dto.relativeDisclosure ?? null,
    };
  }

  /** إضافة مرشح من شؤون الموظفين لمن لم يتقدم من الموقع (نموذج بيانات المرشح QF-HR-01) */
  async createCandidate(actor: OrgUser, dto: CandidateDto) {
    const org = actor.organizationId;
    if (dto.jobId) await this.job(org, dto.jobId);
    const c = await this.db.transaction(async (em) => {
      const no = await this.nextNo(em, org, 'hr_candidates');
      const repo = em.getRepository(HrCandidate);
      return repo.save(repo.create({
        organizationId: org, candidateNo: no, ...this.fields(dto), jobId: dto.jobId ?? null, engagement: dto.engagement, source: dto.source,
        note: dto.note ?? null, status: 'new', createdByName: actor.fullName, history: [hist(actor, 'create', SOURCE_AR[dto.source])],
      }));
    });
    return this.candidate(actor, c.id);
  }

  async updateCandidate(actor: OrgUser, id: string, dto: CandidateUpdateDto) {
    const org = actor.organizationId;
    if (dto.jobId) await this.job(org, dto.jobId);
    await this.db.transaction(async (em) => {
      const c = await this.candidateRow(org, id, em, true);
      if (c.status === 'hired') bad('المرشح عُيِّن، وبياناته الآن في ملف الموظف');
      const locked = ['interview', 'pending', 'approved'].includes(c.status);
      if (locked && (dto.jobId ?? null) !== c.jobId) bad('لا تتغير الوظيفة بعد جدولة المقابلة. ألغِ المقابلة أولًا');
      const before = { ...this.fields(c as never), jobId: c.jobId, engagement: c.engagement };
      Object.assign(c, this.fields(dto), { jobId: dto.jobId ?? null, engagement: dto.engagement, note: dto.note ?? null });
      const now = c as unknown as Record<string, unknown>;
      const changed = Object.entries(before).filter(([k, v]) => now[k] !== v).map(([k, v]) => `${k}: «${v ?? '—'}» ← «${now[k] ?? '—'}»`);
      c.history = [...c.history, hist(actor, 'update', changed.length ? changed.join('، ').slice(0, 2000) : null)];
      await em.save(c);
    });
    return this.candidate(actor, id);
  }

  /** الفرز اليدوي: قيد الفرز، أو عدم القبول قبل المقابلة، أو الانسحاب */
  async setStatus(actor: OrgUser, id: string, dto: CandidateStatusDto) {
    const org = actor.organizationId;
    await this.db.transaction(async (em) => {
      const c = await this.candidateRow(org, id, em, true);
      const open = await em.getRepository(HrInterview).exists({ where: { organizationId: org, candidateId: id, status: In(['scheduled', 'pending']) } });
      if (c.status === 'hired') bad('المرشح عُيِّن بالفعل');
      if (open) bad('للمرشح مقابلة مفتوحة. ألغِها أو أكمل اعتمادها أولًا');
      const allowed: Record<string, CandidateStatus[]> = {
        new: ['screening', 'rejected', 'withdrawn'], screening: ['new', 'rejected', 'withdrawn'], on_hold: ['rejected', 'withdrawn', 'screening'],
        approved: ['withdrawn'], rejected: ['screening'], withdrawn: ['screening'],
      };
      if (!(allowed[c.status] ?? []).includes(dto.status)) bad(`لا يمكن تغيير الحالة من «${CANDIDATE_STATUS_AR[c.status]}» إلى «${CANDIDATE_STATUS_AR[dto.status]}»`);
      if (dto.status === 'rejected' && !dto.note) bad('اكتب سبب عدم القبول');
      c.history = [...c.history, hist(actor, 'status', `${CANDIDATE_STATUS_AR[c.status]} ← ${CANDIDATE_STATUS_AR[dto.status]}${dto.note ? `: ${dto.note}` : ''}`)];
      c.status = dto.status;
      await em.save(c);
    });
    return this.candidate(actor, id);
  }

  private async saveCv(org: string, file: Express.Multer.File | undefined) {
    if (!file?.buffer?.length) return null;
    if (file.size > CV_MAX_BYTES) bad('حجم السيرة الذاتية أكبر من 5 ميجابايت');
    const saved = await this.files.save(`hr-cv/${org}`, file, 'السيرة الذاتية');
    if (saved.mime !== 'application/pdf') {
      await this.files.remove(saved.key);
      bad('السيرة الذاتية بصيغة PDF فقط');
    }
    return saved;
  }

  async uploadCv(actor: OrgUser, id: string, file: Express.Multer.File | undefined) {
    const org = actor.organizationId;
    await this.candidateRow(org, id);
    if (!file?.buffer?.length) bad('أرفق السيرة الذاتية');
    const saved = (await this.saveCv(org, file))!;
    let old: string | null = null;
    try {
      await this.db.transaction(async (em) => {
        const c = await this.candidateRow(org, id, em, true);
        old = c.cvKey;
        Object.assign(c, { cvKey: saved.key, cvName: saved.name, history: [...c.history, hist(actor, 'cv', saved.name)] });
        await em.save(c);
      });
    } catch (e) {
      await this.files.remove(saved.key);
      throw e;
    }
    if (old) await this.files.remove(old);
    return this.candidate(actor, id);
  }

  async cv(actor: OrgUser, id: string) {
    const c = await this.candidateRow(actor.organizationId, id);
    if (!c.cvKey) throw new NotFoundException('لا توجد سيرة ذاتية مرفقة');
    return { stream: this.files.open(c.cvKey), mime: 'application/pdf', name: c.cvName ?? `cv-${c.candidateNo}.pdf` };
  }

  /**
   * طلب التوظيف من صفحة التوظيف بالموقع (منشأة الشركة فقط). الرد موحد في كل الحالات،
   * والطلب المكرر (البريد نفسه للإعلان نفسه وما زال قيد النظر) لا يُنشئ مرشحًا جديدًا.
   */
  async apply(dto: ApplyDto, file: Express.Multer.File | undefined) {
    const company = await findCompany(this.db.manager);
    if (!company || !company.isActive) throw new NotFoundException('الموقع غير متاح');
    const org = company.id;
    let posting: HrJobPosting | null = null;
    if (dto.postingId) {
      posting = await this.db.getRepository(HrJobPosting).findOne({ where: { id: dto.postingId, organizationId: org, isPublished: true } });
      if (!posting || (posting.closesOn && posting.closesOn < today())) bad('انتهى التقديم على هذه الوظيفة. يمكنكم إرسال طلب توظيف عام');
    }
    if (!file?.buffer?.length) bad('أرفقوا السيرة الذاتية (PDF)');
    const email = dto.email.toLowerCase();
    const [{ n }] = await this.db.query(
      `SELECT COUNT(*)::int AS n FROM hr_candidates WHERE organization_id = $1 AND source = 'website' AND created_at >= now() - interval '1 day'`, [org]);
    if (n >= WEBSITE_PER_DAY) {
      this.logger.warn(`Careers: daily cap of ${WEBSITE_PER_DAY} website applications reached; application dropped`);
      return { ok: true };
    }
    const saved = await this.saveCv(org, file);
    try {
      const c = await this.db.transaction(async (em) => {
        // الرقم يُحجز بقفل المنشأة، فيُفحص التكرار بعده حتى لا يمر طلبان متزامنان بالبريد نفسه
        const no = await this.nextNo(em, org, 'hr_candidates');
        const repo = em.getRepository(HrCandidate);
        const dup = await repo.exists({
          where: { organizationId: org, email, postingId: posting ? posting.id : IsNull(), status: In(['new', 'screening', 'interview', 'pending', 'on_hold']) },
        });
        if (dup) return null;
        return repo.save(repo.create({
          organizationId: org, candidateNo: no, ...this.fields(dto), source: 'website', postingId: posting?.id ?? null, jobId: posting?.jobId ?? null,
          engagement: posting?.engagement ?? 'staff', cvKey: saved?.key ?? null, cvName: saved?.name ?? null, status: 'new', consentAt: new Date(),
          createdByName: SOURCE_AR.website, history: [{ action: 'apply', note: posting ? posting.title : 'طلب توظيف عام', actorName: dto.fullName, at: new Date().toISOString() }],
        }));
      });
      if (!c) {
        if (saved) await this.files.remove(saved.key);
        return { ok: true };
      }
      await this.notifyHr(org, c, posting);
    } catch (e) {
      if (saved) await this.files.remove(saved.key);
      throw e;
    }
    return { ok: true };
  }

  /** إشعار فريق الموارد البشرية (من له صلاحية إدارة التوظيف، ومدير النظام) بطلب جديد */
  private async notifyHr(org: string, c: HrCandidate, posting: HrJobPosting | null) {
    try {
      const [{ n }] = await this.db.query(
        `SELECT COUNT(*)::int AS n FROM hr_candidates WHERE organization_id = $1 AND source = 'website' AND created_at >= now() - interval '1 day'`, [org]);
      if (n > NOTIFY_PER_DAY) return;
      const rows: { email: string }[] = await this.db.query(
        `SELECT DISTINCT u.email FROM users u
          WHERE u.organization_id = $1 AND u.is_active = true AND (u.is_superadmin = true OR EXISTS (
            SELECT 1 FROM user_roles ur JOIN role_permissions rp ON rp.role_id = ur.role_id WHERE ur.user_id = u.id AND rp.permission_code = $2))`, [org, P.recruitment]);
      if (!rows.length) return;
      const origin = publicOrigin();
      const m = mailLayout({
        title: 'طلب توظيف جديد من الموقع',
        subject: `[التوظيف] ${posting ? posting.title : 'طلب عام'}: ${c.fullName}`,
        paragraphs: ['وصل طلب توظيف جديد من صفحة التوظيف في موقع رعاية وطن، وهو الآن في «التوظيف والمقابلات» بانتظار الفرز.'],
        facts: [
          { label: 'رقم المرشح', value: String(c.candidateNo) },
          { label: 'الاسم', value: c.fullName },
          { label: 'الوظيفة', value: posting?.title ?? 'طلب توظيف عام' },
        ],
        button: origin ? { label: 'فتح الطلب في النظام', url: `${origin}/hr/recruitment/candidates/${c.id}` } : undefined,
      });
      await this.mail.queue({ ...m, to: rows.map((r) => r.email), kind: 'hr.application', organizationId: org, dedupeKey: `candidate:${c.id}` });
    } catch (e) {
      this.logger.error(`Application notification failed: ${(e as Error).message}`);
    }
  }

  // ---------------- المقابلات ----------------

  async interviews(actor: OrgUser, status?: string) {
    const org = actor.organizationId;
    const rows = await this.db.getRepository(HrInterview).find({
      where: { organizationId: org, ...(status ? { status: status as InterviewStatus } : {}) }, order: { interviewDate: 'DESC', interviewNo: 'DESC' }, take: 1000,
    });
    const jobs = await this.jobTitles(org, rows.map((r) => r.jobId));
    const cands = rows.length ? await this.db.getRepository(HrCandidate).find({ where: { organizationId: org, id: In([...new Set(rows.map((r) => r.candidateId))]) }, select: { id: true, fullName: true, candidateNo: true } }) : [];
    const cm = new Map(cands.map((c) => [c.id, c]));
    return rows.map((i) => ({
      id: i.id, interviewNo: i.interviewNo, round: i.round, interviewDate: i.interviewDate, interviewTime: i.interviewTime, mode: i.mode,
      candidateId: i.candidateId, candidateName: cm.get(i.candidateId)?.fullName ?? null, jobTitle: jobs.get(i.jobId) ?? null,
      committee: i.committee.map((m) => m.name), evaluated: i.evaluations.length, members: i.committee.length,
      score: i.score, passScore: i.passScore, recommendation: i.recommendation, status: i.status, statusLabel: INTERVIEW_STATUS_AR[i.status],
    }));
  }

  private async interviewRow(org: string, id: string, em: EntityManager = this.db.manager, lock = false) {
    const qb = em.getRepository(HrInterview).createQueryBuilder('i').where('i.id = :id AND i.organization_id = :org', { id, org });
    if (lock) qb.setLock('pessimistic_write');
    const i = await qb.getOne();
    if (!i) throw new NotFoundException('المقابلة غير موجودة');
    return i;
  }

  async interview(actor: OrgUser, id: string) {
    const org = actor.organizationId;
    const i = await this.interviewRow(org, id);
    const c = await this.candidateRow(org, i.candidateId);
    const job = await this.db.getRepository(HrJob).findOne({ where: { id: i.jobId, organizationId: org } });
    const cfg = await this.config(org);
    return {
      ...i, statusLabel: INTERVIEW_STATUS_AR[i.status], modeLabel: MODE_AR[i.mode],
      recommendationLabel: i.recommendation ? RECOMMENDATION_AR[i.recommendation] : null, minCommittee: cfg.minCommittee,
      job: job ? { id: job.id, code: job.code, title: job.title, qualifications: job.qualifications, experienceYears: job.experienceYears, purpose: job.purpose, qualityCode: job.qualityCode } : null,
      candidate: {
        id: c.id, candidateNo: c.candidateNo, fullName: c.fullName, email: c.email, phone: c.phone, city: c.city, nationality: c.nationality, gender: c.gender,
        education: c.education, specialization: c.specialization, experienceYears: c.experienceYears, currentEmployer: c.currentEmployer,
        availability: c.availability, relativeDisclosure: c.relativeDisclosure, engagement: c.engagement, engagementLabel: ENGAGEMENT_AR[c.engagement],
        sourceLabel: SOURCE_AR[c.source], status: c.status, statusLabel: CANDIDATE_STATUS_AR[c.status], hasCv: !!c.cvKey, employeeId: c.employeeId,
      },
      history: i.history.map((h) => ({ ...h, actionLabel: ACTION_AR[h.action] ?? h.action })),
      canDecide: actor.isSuperadmin || actor.permissions.includes(P.approveRecruitment),
    };
  }

  private async committee(org: string, list: InterviewDto['committee'], em: EntityManager): Promise<CommitteeMember[]> {
    const ids = list.map((m) => m.employeeId).filter((x): x is string => !!x);
    const emps = ids.length ? await em.getRepository(HrEmployee).find({ where: { organizationId: org, id: In(ids), status: 'active' }, select: { id: true, fullName: true, jobId: true } }) : [];
    const byId = new Map(emps.map((e) => [e.id, e]));
    const titles = await this.jobTitles(org, emps.map((e) => e.jobId));
    const out = list.map((m, i) => {
      if (m.employeeId) {
        const e = byId.get(m.employeeId);
        if (!e) throw new NotFoundException(`عضو اللجنة ${i + 1} غير موجود في الموظفين`);
        return { key: randomBytes(4).toString('hex'), employeeId: e.id, name: e.fullName, title: m.title ?? titles.get(e.jobId) ?? null, role: m.role };
      }
      const name = m.name ?? bad(`اكتب اسم عضو اللجنة ${i + 1} أو اختره من الموظفين`);
      return { key: randomBytes(4).toString('hex'), employeeId: null, name, title: m.title ?? null, role: m.role };
    });
    if (new Set(out.map((m) => m.employeeId ?? `n:${m.name}`)).size !== out.length) bad('عضو مكرر في لجنة المقابلة');
    if (out.filter((m) => m.role === 'chair').length !== 1) bad('حدد رئيسًا واحدًا للجنة المقابلة');
    return out;
  }

  /** جدولة مقابلة لمرشح: لجنة من شخصين على الأقل، وتُنسخ معايير التقييم الحالية إلى المقابلة */
  async schedule(actor: OrgUser, dto: InterviewDto) {
    const org = actor.organizationId;
    const id = await this.db.transaction(async (em) => {
      const c = await this.candidateRow(org, dto.candidateId, em, true);
      if (!['new', 'screening', 'on_hold'].includes(c.status)) bad(`لا تُجدول مقابلة لمرشح حالته «${CANDIDATE_STATUS_AR[c.status]}»`);
      const jobId = dto.jobId ?? c.jobId ?? bad('حدد الوظيفة المرشح لها قبل جدولة المقابلة');
      await this.job(org, jobId, em);
      const cfg = await this.config(org, em);
      const committee = await this.committee(org, dto.committee, em);
      if (committee.length < cfg.minCommittee) bad(`لجنة المقابلة ${cfg.minCommittee} أعضاء على الأقل (لائحة الموارد البشرية: شخصان على الأقل)`);
      const [{ round }] = await em.query(`SELECT COALESCE(MAX(round), 0) + 1 AS round FROM hr_interviews WHERE organization_id = $1 AND candidate_id = $2`, [org, c.id]);
      const no = await this.nextNo(em, org, 'hr_interviews');
      const repo = em.getRepository(HrInterview);
      const i = await repo.save(repo.create({
        organizationId: org, interviewNo: no, candidateId: c.id, jobId, round: Number(round), interviewDate: dto.interviewDate, interviewTime: dto.interviewTime ?? null,
        mode: dto.mode, location: dto.location ?? null, committee, criteria: cfg.criteria, passScore: cfg.passScore, evaluations: [], status: 'scheduled',
        createdByName: actor.fullName, history: [hist(actor, 'schedule', `${dto.interviewDate}${dto.interviewTime ? ` ${dto.interviewTime}` : ''}، اللجنة: ${committee.map((m) => m.name).join('، ')}`)],
      }));
      c.jobId = jobId;
      c.history = [...c.history, hist(actor, 'schedule', `المقابلة رقم ${no} بتاريخ ${dto.interviewDate}`)];
      c.status = 'interview';
      await em.save(c);
      return i.id;
    });
    return this.interview(actor, id);
  }

  /** نموذج تقييم عضو اللجنة (QF-HR-02): درجة لكل معيار من 1 إلى 5، مع إقرار عدم التعارض. يُعاد إدخاله ما دامت المقابلة قيد التقييم */
  async evaluate(actor: OrgUser, id: string, dto: EvaluationDto) {
    const org = actor.organizationId;
    await this.db.transaction(async (em) => {
      const i = await this.interviewRow(org, id, em, true);
      if (i.status !== 'scheduled') bad('المقابلة ليست قيد التقييم');
      const m = i.committee.find((x) => x.key === dto.memberKey) ?? bad('عضو اللجنة غير موجود في هذه المقابلة');
      const scores: Record<string, number> = {};
      for (const c of i.criteria) {
        const v = dto.scores?.[c.code];
        if (!Number.isInteger(v) || v < 1 || v > 5) bad(`قيّم معيار «${c.name}» من 1 إلى 5`);
        scores[c.code] = v;
      }
      const ev: MemberEvaluation = {
        memberKey: m.key, scores, total: memberTotal(i.criteria, scores), strengths: dto.strengths ?? null, weaknesses: dto.weaknesses ?? null,
        recommendation: dto.recommendation, note: dto.note ?? null, noConflict: true, enteredByName: actor.fullName, at: new Date().toISOString(),
      };
      const prev = i.evaluations.find((e) => e.memberKey === m.key);
      i.evaluations = [...i.evaluations.filter((e) => e.memberKey !== m.key), ev];
      i.score = average(i.evaluations.map((e) => e.total));
      const was = prev ? ` (تعديل؛ كان ${prev.total} من 100، توصية «${RECOMMENDATION_AR[prev.recommendation]}»، الدرجات ${JSON.stringify(prev.scores)}، أدخله ${prev.enteredByName})` : '';
      i.history = [...i.history, hist(actor, 'evaluate', `أدخله ${actor.fullName} عن العضو ${m.name}: ${ev.total} من 100، توصية «${RECOMMENDATION_AR[ev.recommendation]}»${was}`)];
      await em.save(i);
    });
    return this.interview(actor, id);
  }

  /** توصية اللجنة (QF-HR-03) بعد تقييم كل الأعضاء، مع التحقق قبل التعيين */
  async recommend(actor: OrgUser, id: string, dto: RecommendDto) {
    const org = actor.organizationId;
    await this.db.transaction(async (em) => {
      const i = await this.interviewRow(org, id, em, true);
      if (i.status !== 'scheduled') bad('المقابلة ليست قيد التقييم');
      const missing = i.committee.filter((m) => !i.evaluations.some((e) => e.memberKey === m.key));
      if (missing.length) bad(`لم يُدخل تقييم: ${missing.map((m) => m.name).join('، ')}`);
      const score = i.score ?? 0;
      const checks: HiringChecks = { ...dto.checks };
      if (dto.recommendation === 'accept') {
        if (score < i.passScore) bad(`نتيجة المقابلة ${score} أقل من درجة النجاح ${i.passScore}، فلا توصية بالقبول`);
        if (!checks.qualifications || !checks.experience || !checks.noLegalBar || !checks.noRelative) {
          bad('توصية القبول تحتاج التحقق من المؤهلات والخبرات وعدم وجود مانع نظامي وعدم وجود قرابة ممنوعة (لائحة الموارد البشرية)');
        }
      }
      const c = await this.candidateRow(org, i.candidateId, em, true);
      Object.assign(i, {
        recommendation: dto.recommendation, recommendationNote: dto.note, checks, recommendedByName: actor.fullName, recommendedAt: new Date(), status: 'pending',
        history: [...i.history, hist(actor, 'recommend', `${RECOMMENDATION_AR[dto.recommendation]} (${score} من 100): ${dto.note}`)],
      });
      await em.save(i);
      c.status = 'pending';
      c.history = [...c.history, hist(actor, 'recommend', RECOMMENDATION_AR[dto.recommendation])];
      await em.save(c);
    });
    return this.interview(actor, id);
  }

  /**
   * اعتماد صاحب الصلاحية (المدير التنفيذي حسب لائحة الصلاحيات): اعتماد التعيين لا يكون إلا بتوصية قبول من اللجنة،
   * وللمعتمد عدم القبول أو التعليق (بسبب مكتوب إن خالف التوصية)، أو إعادة المقابلة للجنة.
   */
  async decide(actor: OrgUser, id: string, dto: InterviewDecisionDto) {
    const org = actor.organizationId;
    await this.db.transaction(async (em) => {
      const i = await this.interviewRow(org, id, em, true);
      if (i.status !== 'pending') bad('المقابلة ليست بانتظار الاعتماد');
      const c = await this.candidateRow(org, i.candidateId, em, true);
      if (dto.decision === 'accept' && i.recommendation !== 'accept') bad('لا يُعتمد التعيين إلا بتوصية قبول من لجنة المقابلة. أعدها للجنة إن لزم');
      if ((dto.decision === 'return' || dto.decision !== i.recommendation) && !dto.note) bad('اكتب سبب القرار');
      if (dto.decision === 'return') {
        Object.assign(i, { status: 'scheduled', recommendation: null, recommendationNote: null, checks: null, recommendedByName: null, recommendedAt: null });
        c.status = 'interview';
      } else {
        const map = { accept: ['approved', 'approved'], reject: ['rejected', 'rejected'], hold: ['on_hold', 'on_hold'] } as const;
        i.status = map[dto.decision][0];
        c.status = map[dto.decision][1];
        Object.assign(i, { decisionNote: dto.note ?? null, boardDecisionRef: dto.boardDecisionRef ?? null, decidedById: actor.id, decidedByName: actor.fullName, decidedAt: new Date() });
      }
      i.history = [...i.history, hist(actor, dto.decision, dto.note ?? null)];
      c.history = [...c.history, hist(actor, dto.decision, dto.note ?? null)];
      await em.save(i);
      await em.save(c);
    });
    return this.interview(actor, id);
  }

  async cancel(actor: OrgUser, id: string, note: string) {
    const org = actor.organizationId;
    await this.db.transaction(async (em) => {
      const i = await this.interviewRow(org, id, em, true);
      if (!['scheduled', 'pending'].includes(i.status)) bad('لا تُلغى إلا مقابلة قيد التقييم أو بانتظار الاعتماد');
      const c = await this.candidateRow(org, i.candidateId, em, true);
      i.status = 'cancelled';
      i.history = [...i.history, hist(actor, 'cancel', note)];
      c.status = 'screening';
      c.history = [...c.history, hist(actor, 'cancel', `المقابلة رقم ${i.interviewNo}: ${note}`)];
      await em.save(i);
      await em.save(c);
    });
    return this.interview(actor, id);
  }

  /** بيانات المرشح المعتمد لتعبئة نموذج الموظف الجديد عند التعيين */
  async hireDraft(actor: OrgUser, id: string) {
    const c = await this.candidateRow(actor.organizationId, id);
    if (c.status !== 'approved') bad('لا يُعيَّن المرشح إلا بعد اعتماد تعيينه في المقابلة الشخصية');
    return {
      candidateId: c.id, fullName: c.fullName, email: c.email, phone: c.phone, nationality: c.nationality, isSaudi: c.nationality ? /سعود/.test(c.nationality) : true,
      gender: c.gender, jobId: c.jobId, employmentKind: c.engagement,
    };
  }

  async summary(org: string) {
    const [row] = await this.db.query(
      `SELECT COUNT(*) FILTER (WHERE status = 'new')::int AS "new", COUNT(*) FILTER (WHERE status IN ('screening','interview'))::int AS "inProgress",
              COUNT(*) FILTER (WHERE status = 'pending')::int AS pending, COUNT(*) FILTER (WHERE status = 'approved')::int AS approved
         FROM hr_candidates WHERE organization_id = $1`, [org]);
    return row as { new: number; inProgress: number; pending: number; approved: number };
  }
}
