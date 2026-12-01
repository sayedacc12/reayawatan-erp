import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { OrgUser } from '../auth/decorators';
import { MessageRuleDto, MessageTemplateDto } from './messaging.dto';
import { Channel, MessageRule, MessageTemplate } from './messaging.entity';
import { MessagingService } from './messaging.service';

/** حدث يمكن ربط قاعدة إرسال به */
export interface MessagingEventDef {
  code: string;
  name: string;
  /** يحتاج اختيار مرحلة (مثل «الوصول إلى مرحلة») */
  needsStage?: boolean;
}

/**
 * مصدر أحداث تسجله وحدة (مثل المساعدات الاجتماعية): أحداثها، والخانات المتاحة في نصوصها، ومراحلها إن وُجدت.
 * الوحدة تسجل نفسها عند التشغيل، فلا يقرأ نظام الرسائل جداولها مباشرة.
 */
export interface MessagingEventSource {
  code: string;
  name: string;
  events: MessagingEventDef[];
  /** الخانات المتاحة في نصوص هذه الأحداث، بدون الأقواس: «اسم المستفيد» */
  placeholders: string[];
  /** المراحل التي يمكن اختيارها لحدث «الوصول إلى مرحلة» */
  stages?: (org: string) => Promise<{ id: string; label: string }[]>;
}

export interface EventInput {
  to: string | null | undefined;
  toName?: string | null;
  vars: Record<string, string>;
  stageId?: string | null;
  dedupeKey?: string;
  sensitive?: boolean;
}

/** خانات متاحة في كل النماذج */
export const GENERAL_PLACEHOLDERS = ['الاسم', 'اسم الجمعية'];
const PLACEHOLDER = /\{([^{}\n]{1,40})\}/g;

export const placeholdersOf = (body: string) => [...body.matchAll(PLACEHOLDER)].map((m) => m[1].trim());

/** يملأ الخانات بقيمها، وما لا قيمة له يُترك فارغًا */
export const render = (body: string, vars: Record<string, string>) =>
  body.replace(PLACEHOLDER, (_, k: string) => vars[k.trim()] ?? '').replace(/[ \t]{2,}/g, ' ').trim();

/**
 * نماذج الرسائل وقواعد الإرسال: الجمعية تكتب نماذجها، وتربط كل حدث (ومرحلة) بنموذج وقناة.
 * عند وقوع الحدث تُرسل كل القواعد المفعلة المطابقة له عبر طابور الرسائل.
 */
@Injectable()
export class MessageRulesService {
  private readonly logger = new Logger('MessageRules');
  private readonly sources = new Map<string, MessagingEventSource>();

  constructor(private readonly db: DataSource, private readonly messaging: MessagingService) {}

  registerSource(source: MessagingEventSource) {
    this.sources.set(source.code, source);
  }

  private eventDef(code: string) {
    for (const s of this.sources.values()) {
      const e = s.events.find((x) => x.code === code);
      if (e) return { source: s, event: e };
    }
    return null;
  }

  private allPlaceholders() {
    return new Set([...GENERAL_PLACEHOLDERS, ...[...this.sources.values()].flatMap((s) => s.placeholders)]);
  }

  private async orgName(org: string) {
    const [o] = await this.db.query('SELECT name FROM organizations WHERE id = $1', [org]);
    return (o?.name as string | undefined) ?? '';
  }

  /** يضيف سطرًا لسجل تغييرات الإعدادات بإضافة ذرية (لا يضيع سطر عند حفظين متزامنين)، مع القيم قبل وبعد */
  private async history(actor: OrgUser, what: string, before: Record<string, unknown> = {}, after: Record<string, unknown> = {}) {
    await this.messaging.row(actor.organizationId); // يضمن وجود صف الإعدادات
    const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]));
    const changes = Object.fromEntries(keys.map((k) => [k, { from: before[k] ?? null, to: after[k] ?? null }]));
    const entry = { at: new Date().toISOString(), by: actor.fullName, byId: actor.id, changes, secrets: [], note: what };
    await this.db.query(
      `UPDATE org_messaging_settings
          SET history = (SELECT COALESCE(jsonb_agg(e ORDER BY i), '[]'::jsonb)
                           FROM jsonb_array_elements(jsonb_build_array($2::jsonb) || COALESCE(history, '[]'::jsonb)) WITH ORDINALITY AS x(e, i)
                          WHERE i <= 100)
        WHERE organization_id = $1`,
      [actor.organizationId, JSON.stringify(entry)],
    );
  }

  private tplSnap(t: MessageTemplate) {
    return { name: t.name, body: t.body, waName: t.waName, waLanguage: t.waLanguage, isActive: t.isActive };
  }

  private ruleSnap(r: MessageRule) {
    return { event: r.event, stageId: r.stageId, templateId: r.templateId, channel: r.channel, isActive: r.isActive };
  }

  // ---------------- الكتالوج ----------------

  async catalog(org: string) {
    const sources = await Promise.all([...this.sources.values()].map(async (s) => ({
      code: s.code, name: s.name, events: s.events, placeholders: s.placeholders,
      stages: s.stages ? await s.stages(org) : [],
    })));
    return { general: GENERAL_PLACEHOLDERS, sources };
  }

  // ---------------- النماذج ----------------

  private templates() {
    return this.db.getRepository(MessageTemplate);
  }

  private presentTemplate(t: MessageTemplate, usedBy = 0) {
    return {
      id: t.id, name: t.name, body: t.body, waName: t.waName, waLanguage: t.waLanguage, isActive: t.isActive,
      placeholders: placeholdersOf(t.body), usedBy, updatedByName: t.updatedByName, updatedAt: t.updatedAt,
    };
  }

  async listTemplates(org: string) {
    const rows = await this.templates().find({ where: { organizationId: org }, order: { name: 'ASC' } });
    const used: { template_id: string; n: number }[] = await this.db.query(
      'SELECT template_id, COUNT(*)::int AS n FROM message_rules WHERE organization_id = $1 GROUP BY template_id', [org]);
    const count = new Map(used.map((u) => [u.template_id, u.n]));
    return rows.map((t) => this.presentTemplate(t, count.get(t.id) ?? 0));
  }

  /** النماذج المفعلة للإرسال اليدوي (للموظف الذي يملك صلاحية الإرسال) */
  async templateOptions(org: string) {
    const rows = await this.templates().find({ where: { organizationId: org, isActive: true }, order: { name: 'ASC' } });
    const name = await this.orgName(org);
    // نماذج الإشعارات (فيها خانات الطلبات) لا تصلح للإرسال اليدوي
    const manual = rows.filter((t) => placeholdersOf(t.body).every((p) => GENERAL_PLACEHOLDERS.includes(p)));
    return { orgName: name, items: manual.map((t) => ({ id: t.id, name: t.name, body: t.body, hasWhatsapp: !!t.waName })) };
  }

  private checkBody(dto: MessageTemplateDto) {
    const known = this.allPlaceholders();
    const unknown = [...new Set(placeholdersOf(dto.body))].filter((p) => !known.has(p));
    if (unknown.length) {
      throw new BadRequestException(`خانات غير معروفة: ${unknown.map((u) => `{${u}}`).join('، ')}. الخانات المتاحة: ${[...known].map((k) => `{${k}}`).join('، ')}`);
    }
    if (!!dto.waName !== !!dto.waLanguage) throw new BadRequestException('اكتب اسم قالب واتساب ولغته معًا، أو اتركهما فارغين');
  }

  async createTemplate(actor: OrgUser, dto: MessageTemplateDto) {
    this.checkBody(dto);
    const t = await this.templates().save(this.templates().create({
      organizationId: actor.organizationId, name: dto.name.trim(), body: dto.body.trim(),
      waName: dto.waName || null, waLanguage: dto.waLanguage || null, isActive: dto.isActive ?? true, updatedByName: actor.fullName,
    }));
    await this.history(actor, `أضاف النموذج «${t.name}»`, {}, this.tplSnap(t));
    return this.presentTemplate(t);
  }

  async updateTemplate(actor: OrgUser, id: string, dto: MessageTemplateDto) {
    const t = await this.templates().findOne({ where: { id, organizationId: actor.organizationId } });
    if (!t) throw new NotFoundException('النموذج غير موجود');
    this.checkBody(dto);
    const before = this.tplSnap(t);
    Object.assign(t, {
      name: dto.name.trim(), body: dto.body.trim(), waName: dto.waName || null, waLanguage: dto.waLanguage || null,
      isActive: dto.isActive ?? t.isActive, updatedByName: actor.fullName,
    });
    await this.templates().save(t);
    await this.history(actor, `عدّل النموذج «${t.name}»`, before, this.tplSnap(t));
    return this.presentTemplate(t);
  }

  async deleteTemplate(actor: OrgUser, id: string) {
    const t = await this.templates().findOne({ where: { id, organizationId: actor.organizationId } });
    if (!t) throw new NotFoundException('النموذج غير موجود');
    const [{ n }] = await this.db.query('SELECT COUNT(*)::int AS n FROM message_rules WHERE organization_id = $1 AND template_id = $2', [actor.organizationId, id]);
    if (n) throw new BadRequestException('النموذج مستخدم في قواعد إرسال. احذف القواعد أولًا أو أوقف النموذج');
    await this.templates().delete({ id, organizationId: actor.organizationId });
    await this.history(actor, `حذف النموذج «${t.name}»`, this.tplSnap(t), {});
    return { ok: true };
  }

  // ---------------- القواعد ----------------

  private rules() {
    return this.db.getRepository(MessageRule);
  }

  async listRules(org: string) {
    const rows = await this.rules().find({ where: { organizationId: org }, order: { createdAt: 'ASC' } });
    const templates = new Map((await this.templates().find({ where: { organizationId: org } })).map((t) => [t.id, t]));
    const stageLabels = new Map<string, string>();
    for (const s of this.sources.values()) for (const st of (s.stages ? await s.stages(org) : [])) stageLabels.set(st.id, st.label);
    return rows.map((r) => ({
      id: r.id, event: r.event, eventName: this.eventDef(r.event)?.event.name ?? r.event,
      stageId: r.stageId, stageLabel: r.stageId ? stageLabels.get(r.stageId) ?? 'مرحلة محذوفة' : null,
      templateId: r.templateId, templateName: templates.get(r.templateId)?.name ?? '—',
      channel: r.channel, isActive: r.isActive, createdByName: r.createdByName,
    }));
  }

  private async checkRule(org: string, dto: MessageRuleDto) {
    const def = this.eventDef(dto.event);
    if (!def) throw new BadRequestException('الحدث غير معروف');
    const t = await this.templates().findOne({ where: { id: dto.templateId, organizationId: org } });
    if (!t) throw new BadRequestException('النموذج غير موجود');
    if (dto.channel === 'whatsapp' && !t.waName) throw new BadRequestException(`للإرسال بالواتساب اربط النموذج «${t.name}» بقالب واتساب معتمد`);
    const allowed = new Set([...GENERAL_PLACEHOLDERS, ...def.source.placeholders]);
    const bad = placeholdersOf(t.body).filter((p) => !allowed.has(p));
    if (bad.length) throw new BadRequestException(`النموذج فيه خانات لا تخص هذا الحدث: ${[...new Set(bad)].map((b) => `{${b}}`).join('، ')}`);
    let stageId: string | null = null;
    if (def.event.needsStage) {
      if (!dto.stageId) throw new BadRequestException('اختر المرحلة');
      const stages = def.source.stages ? await def.source.stages(org) : [];
      if (!stages.some((s) => s.id === dto.stageId)) throw new BadRequestException('المرحلة غير موجودة');
      stageId = dto.stageId;
    }
    return { t, stageId };
  }

  async createRule(actor: OrgUser, dto: MessageRuleDto) {
    const { t, stageId } = await this.checkRule(actor.organizationId, dto);
    const r = await this.rules().save(this.rules().create({
      organizationId: actor.organizationId, event: dto.event, stageId, templateId: t.id, channel: dto.channel,
      isActive: dto.isActive ?? true, createdByName: actor.fullName,
    }));
    await this.history(actor, `أضاف قاعدة: ${this.eventDef(dto.event)!.event.name} ← «${t.name}»`, {}, this.ruleSnap(r));
    return (await this.listRules(actor.organizationId)).find((x) => x.id === r.id);
  }

  async updateRule(actor: OrgUser, id: string, dto: MessageRuleDto) {
    const r = await this.rules().findOne({ where: { id, organizationId: actor.organizationId } });
    if (!r) throw new NotFoundException('القاعدة غير موجودة');
    const { t, stageId } = await this.checkRule(actor.organizationId, dto);
    const before = this.ruleSnap(r);
    Object.assign(r, { event: dto.event, stageId, templateId: t.id, channel: dto.channel, isActive: dto.isActive ?? r.isActive });
    await this.rules().save(r);
    await this.history(actor, `عدّل قاعدة: ${this.eventDef(dto.event)!.event.name} ← «${t.name}»`, before, this.ruleSnap(r));
    return (await this.listRules(actor.organizationId)).find((x) => x.id === r.id);
  }

  async deleteRule(actor: OrgUser, id: string) {
    const r = await this.rules().findOne({ where: { id, organizationId: actor.organizationId } });
    if (!r) throw new NotFoundException('القاعدة غير موجودة');
    await this.rules().delete({ id, organizationId: actor.organizationId });
    await this.history(actor, `حذف قاعدة: ${this.eventDef(r.event)?.event.name ?? r.event}`, this.ruleSnap(r), {});
    return { ok: true };
  }

  // ---------------- الإرسال ----------------

  /**
   * يرسل كل القواعد المفعلة المطابقة للحدث. يعيد عدد الرسائل المضافة للطابور، أو null إن لم توجد قاعدة صالحة
   * (لا قاعدة، أو نماذجها كلها موقوفة، أو تعذر الإرسال قبل أي رسالة) فيرجع المستدعي للإشعار الافتراضي. لا يرمي خطأ أبدًا.
   */
  async fire(org: string, event: string, input: EventInput): Promise<number | null> {
    try {
      const rules = await this.rules().find({ where: { organizationId: org, event, isActive: true } });
      const matching = rules.filter((r) => !r.stageId || r.stageId === input.stageId);
      if (!matching.length) return null;
      const vars: Record<string, string> = { 'اسم الجمعية': await this.orgName(org), الاسم: input.toName ?? '', ...input.vars };
      let queued = 0;
      let usable = 0;
      for (const r of matching) {
        const t = await this.templates().findOne({ where: { id: r.templateId, organizationId: org, isActive: true } });
        if (!t) continue;
        usable++;
        const text = render(t.body, vars);
        const row = await this.messaging.queue({
          organizationId: org, channel: r.channel, to: input.to, toName: input.toName, body: text,
          template: r.channel === 'whatsapp' && t.waName ? { name: t.waName, language: t.waLanguage ?? 'ar', params: placeholdersOf(t.body).map((p) => vars[p] ?? '') } : undefined,
          kind: event, sensitive: input.sensitive, dedupeKey: input.dedupeKey ? `${input.dedupeKey}:${r.id}` : undefined,
        });
        if (row) queued++;
      }
      return usable ? queued : null;
    } catch (e) {
      this.logger.warn(`fire ${event} failed: ${(e as Error).message}`);
      return null;
    }
  }

  /** نموذج للإرسال اليدوي: نصه بعد ملء الخانات، وقالب واتساب إن وُجد */
  async manual(org: string, templateId: string, channel: Channel, toName: string | null | undefined) {
    const t = await this.templates().findOne({ where: { id: templateId, organizationId: org, isActive: true } });
    if (!t) throw new BadRequestException('النموذج غير موجود أو موقوف');
    const vars: Record<string, string> = { 'اسم الجمعية': await this.orgName(org), الاسم: toName ?? '' };
    const bad = placeholdersOf(t.body).filter((p) => !GENERAL_PLACEHOLDERS.includes(p));
    if (bad.length) throw new BadRequestException(`هذا النموذج للإشعارات التلقائية لأن فيه خانات مثل {${bad[0]}}، ولا يصلح للإرسال اليدوي`);
    return {
      text: render(t.body, vars),
      template: channel === 'whatsapp' && t.waName ? { name: t.waName, language: t.waLanguage ?? 'ar', params: placeholdersOf(t.body).map((p) => vars[p] ?? '') } : undefined,
    };
  }
}
