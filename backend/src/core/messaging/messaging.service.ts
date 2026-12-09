import { BadRequestException, Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { OrgUser } from '../auth/decorators';
import { MessagesQuery, MessagingSettingsDto, SendMessageDto, TestMessageDto } from './messaging.dto';
import {
  Channel, EventSetting, MESSAGING_EVENTS, MessagingEvent, MessageStatus, OrgMessagingSettings, OutboundMessage,
  SMS_PROVIDER_NAMES, SMS_PROVIDERS, WaTemplate,
} from './messaging.entity';
import {
  isTestTransport, ProviderError, sendSms, sendWhatsapp, smsSegments, toIntlPhone,
} from './messaging-providers';
import { secretHint, sealSecret, unsealSecret } from './messaging-vault';

/** مهلة إعادة المحاولة بالدقائق بعد كل فشل مؤقت */
const RETRY_MINUTES = [1, 5, 15, 60];
export const MAX_MESSAGE_ATTEMPTS = RETRY_MINUTES.length + 1;
const TICK_MS = 15_000;
const BATCH = 30;

export interface QueueMessage {
  organizationId: string;
  channel: Channel;
  to: string | null | undefined;
  toName?: string | null;
  /** نص الرسالة النصية، أو نص الرسالة اليدوية في القالب العام للواتساب */
  body?: string;
  /** قالب واتساب ومتغيراته (للإشعارات) */
  template?: WaTemplate & { params: string[] };
  kind: string;
  sensitive?: boolean;
  /** مفتاح يمنع تكرار نفس الإشعار */
  dedupeKey?: string;
  createdBy?: { id: string; name: string } | null;
  /** للرسالة التجريبية: يرسلها المستدعي بنفسه فورًا، فلا يُنبَّه العامل حتى لا يسبقه إليها */
  noKick?: boolean;
}

export interface NotifyInput {
  to: string | null | undefined;
  toName?: string | null;
  /** نص الرسالة النصية */
  text: string;
  /** متغيرات قالب واتساب بالترتيب المعروض في الإعدادات */
  params: string[];
  dedupeKey?: string;
  /** بيانات شخصية (مثل رابط توقيع المحضر): يُمسح نصها بعد الإرسال ولا يظهر في السجل */
  sensitive?: boolean;
}

const clean = (s: string | null | undefined) => (s ?? '').trim() || null;

/**
 * الرسائل النصية والواتساب لكل شركة: الإعدادات بحساب الشركة لدى المزود، والطابور والسجل، والإشعارات.
 * كل رسالة تُحفظ في صندوق الصادر أولًا، والعامل يرسلها ويعيد المحاولة ويحترم الحد اليومي للشركة.
 * لا يفشل أي إجراء في النظام بسبب الرسائل: الإشعارات تُضاف للطابور فقط.
 */
@Injectable()
export class MessagingService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger('Messaging');
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(private readonly db: DataSource) {}

  onApplicationBootstrap() {
    if (process.env.JEST_WORKER_ID || process.env.MESSAGING_WORKER === 'off') return;
    this.timer = setInterval(() => {
      this.processQueue().catch((e) => this.logger.error(`Messaging worker failed: ${(e as Error).message}`));
    }, TICK_MS);
    this.timer.unref();
  }

  onApplicationShutdown() {
    if (this.timer) clearInterval(this.timer);
  }

  private repo() {
    return this.db.getRepository(OrgMessagingSettings);
  }

  async row(org: string) {
    const found = await this.repo().findOne({ where: { organizationId: org } });
    if (found) return found;
    await this.repo().createQueryBuilder().insert().values({ organizationId: org }).orIgnore().execute();
    return this.repo().findOneOrFail({ where: { organizationId: org } });
  }

  private eventSetting(s: OrgMessagingSettings, e: MessagingEvent): EventSetting {
    return { channel: 'off', template: null, ...(s.events?.[e] ?? {}) };
  }

  /** هل يصل إشعار هذا الحدث للشركة الآن (القناة مختارة وجاهزة وقالب الواتساب محدد)؟ */
  async ready(org: string, event: MessagingEvent) {
    try {
      const s = await this.row(org);
      const e = this.eventSetting(s, event);
      if (e.channel === 'off' || this.channelProblem(s, e.channel)) return false;
      return e.channel === 'sms' || !!e.template;
    } catch {
      return false;
    }
  }

  /** هل الرسائل النصية جاهزة للجمعية (للتحقق بخطوتين)؟ null = جاهزة، وإلا سبب عدم الجاهزية */
  async smsProblem(org: string): Promise<string | null> {
    try {
      return this.channelProblem(await this.row(org), 'sms');
    } catch {
      return 'تعذر قراءة إعدادات الرسائل النصية';
    }
  }

  /** ما الذي ينقص لتشغيل القناة (null = جاهزة) */
  private channelProblem(s: OrgMessagingSettings, channel: Channel): string | null {
    if (channel === 'sms') {
      if (!s.smsEnabled) return 'الرسائل النصية غير مفعلة في إعدادات الرسائل';
      if (!s.smsProvider || !s.smsSender || !s.smsSecret) return 'بيانات مزود الرسائل النصية غير مكتملة';
      if (s.smsProvider === 'msegat' && !s.smsUsername) return 'اسم مستخدم Msegat مطلوب';
      return null;
    }
    if (!s.waEnabled) return 'الواتساب غير مفعل في إعدادات الرسائل';
    if (!s.waPhoneNumberId || !s.waSecret) return 'بيانات حساب واتساب للأعمال غير مكتملة';
    return null;
  }

  // ---------------- الإعدادات ----------------

  async view(org: string) {
    const s = await this.row(org);
    const [usage] = await this.db.query(
      `SELECT COUNT(*) FILTER (WHERE channel = 'sms' AND status = 'sent')::int AS "smsSent",
              COALESCE(SUM(segments) FILTER (WHERE channel = 'sms' AND status = 'sent'), 0)::int AS "smsSegments",
              COUNT(*) FILTER (WHERE channel = 'whatsapp' AND status = 'sent')::int AS "waSent",
              COUNT(*) FILTER (WHERE status = 'failed')::int AS failed
         FROM message_outbox
        WHERE organization_id = $1 AND created_at >= date_trunc('month', now() AT TIME ZONE 'Asia/Riyadh') AT TIME ZONE 'Asia/Riyadh'`, [org]);
    const [day] = await this.db.query(
      `SELECT COUNT(*)::int AS n FROM message_outbox WHERE organization_id = $1 AND status = 'sent' AND sent_at > now() - interval '24 hours'`, [org]);
    return {
      smsEnabled: s.smsEnabled, smsProvider: s.smsProvider, smsSender: s.smsSender, smsUsername: s.smsUsername,
      hasSmsSecret: !!s.smsSecret, smsSecretHint: s.smsSecretHint,
      waEnabled: s.waEnabled, waPhoneNumberId: s.waPhoneNumberId, hasWaToken: !!s.waSecret, waTokenHint: s.waSecretHint,
      waGeneralTemplate: s.waGeneralTemplate, dailyLimit: s.dailyLimit,
      events: Object.fromEntries((Object.keys(MESSAGING_EVENTS) as MessagingEvent[]).map((e) => [e, this.eventSetting(s, e)])),
      smsReady: !this.channelProblem(s, 'sms'), waReady: !this.channelProblem(s, 'whatsapp'),
      waManualReady: !this.channelProblem(s, 'whatsapp') && !!s.waGeneralTemplate,
      updatedByName: s.updatedByName, updatedAt: s.updatedAt, history: (s.history ?? []).slice(0, 20),
      usage: { ...usage, sentLast24h: day.n as number },
      providers: SMS_PROVIDERS.map((code) => ({ code, name: SMS_PROVIDER_NAMES[code] })),
      eventsCatalog: Object.entries(MESSAGING_EVENTS).map(([code, e]) => ({ code, name: e.name, params: e.params })),
    };
  }

  async save(actor: OrgUser, dto: MessagingSettingsDto) {
    const org = actor.organizationId;
    const s = await this.row(org);
    const before = this.auditable(s);
    // مفتاح مزود لا يصلح لمزود آخر: تغيير المزود دون مفتاح جديد يحذف المحفوظ حتى لا يُرسل لجهة أخرى
    if ((dto.smsProvider ?? null) !== s.smsProvider && !dto.smsSecret) Object.assign(s, { smsSecret: null, smsSecretHint: null });
    s.smsProvider = dto.smsProvider ?? null;
    s.smsSender = clean(dto.smsSender);
    s.smsUsername = s.smsProvider === 'msegat' ? clean(dto.smsUsername) : null;
    if (dto.clearSmsSecret) Object.assign(s, { smsSecret: null, smsSecretHint: null });
    if (dto.smsSecret) Object.assign(s, { smsSecret: sealSecret(dto.smsSecret, org), smsSecretHint: secretHint(dto.smsSecret) });
    s.smsEnabled = dto.smsEnabled;
    s.waPhoneNumberId = clean(dto.waPhoneNumberId);
    if (dto.clearWaToken) Object.assign(s, { waSecret: null, waSecretHint: null });
    if (dto.waToken) Object.assign(s, { waSecret: sealSecret(dto.waToken, org), waSecretHint: secretHint(dto.waToken) });
    s.waGeneralTemplate = dto.waGeneralTemplate ? { name: dto.waGeneralTemplate.name, language: dto.waGeneralTemplate.language } : null;
    s.waEnabled = dto.waEnabled;
    s.dailyLimit = dto.dailyLimit;

    if (s.smsEnabled && this.channelProblem(s, 'sms')) throw new BadRequestException(`لتفعيل الرسائل النصية: ${this.channelProblem(s, 'sms')}`);
    if (s.waEnabled && this.channelProblem(s, 'whatsapp')) throw new BadRequestException(`لتفعيل الواتساب: ${this.channelProblem(s, 'whatsapp')}`);

    const events: Partial<Record<MessagingEvent, EventSetting>> = {};
    for (const e of Object.keys(MESSAGING_EVENTS) as MessagingEvent[]) {
      const v = dto.events[e];
      if (!v || v.channel === 'off') { events[e] = { channel: 'off', template: null }; continue; }
      const name = MESSAGING_EVENTS[e].name;
      if (v.channel === 'sms' && !s.smsEnabled) throw new BadRequestException(`«${name}»: فعّل الرسائل النصية أولًا`);
      if (v.channel === 'whatsapp') {
        if (!s.waEnabled) throw new BadRequestException(`«${name}»: فعّل الواتساب أولًا`);
        if (!v.template) throw new BadRequestException(`«${name}»: اكتب اسم قالب واتساب المعتمد لهذا الإشعار`);
      }
      events[e] = { channel: v.channel, template: v.channel === 'whatsapp' && v.template ? { name: v.template.name, language: v.template.language } : null };
    }
    s.events = events;
    s.updatedByName = actor.fullName;
    const after = this.auditable(s);
    const changes = Object.keys(after).filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]));
    const secrets = [dto.smsSecret ? 'smsKeyReplaced' : '', before.smsKey && !after.smsKey ? 'smsKeyCleared' : '',
      dto.waToken ? 'waTokenReplaced' : '', before.waToken && !after.waToken ? 'waTokenCleared' : ''].filter(Boolean);
    if (changes.length || secrets.length) {
      const entry = {
        at: new Date().toISOString(), by: actor.fullName, byId: actor.id,
        changes: Object.fromEntries(changes.map((k) => [k, { from: before[k], to: after[k] }])), secrets,
      };
      s.history = [entry, ...(s.history ?? [])].slice(0, 100);
    }
    await this.repo().save(s);
    return this.view(org);
  }

  // ---------------- الإرسال ----------------

  /**
   * يضيف رسالة إلى الطابور. إن كانت القناة غير جاهزة تُسجَّل «متجاوزة» بلا نص ليظهر السبب في السجل.
   * يعيد الصف المضاف، أو null إن كان الرقم غير صالح أو الرسالة مكررة.
   */
  async queue(m: QueueMessage): Promise<OutboundMessage | null> {
    const to = toIntlPhone(m.to);
    // الرسائل النصية للجوالات السعودية فقط (حماية رصيد الشركة من الأرقام الدولية مرتفعة التكلفة)
    if (!to || (m.channel === 'sms' && !to.startsWith('966'))) return null;
    const s = await this.row(m.organizationId);
    let skip = this.channelProblem(s, m.channel);
    let template = m.template ?? null;
    if (!skip && m.channel === 'whatsapp' && !template) {
      if (!s.waGeneralTemplate) skip = 'لم يُحدد القالب العام للرسائل اليدوية في إعدادات الواتساب';
      else template = { ...s.waGeneralTemplate, params: [m.body ?? ''] };
    }
    const body = m.body ?? (template ? template.params.join(' | ') : '');
    const row = {
      organizationId: m.organizationId, channel: m.channel, toPhone: to, toName: clean(m.toName)?.slice(0, 200) ?? null,
      provider: m.channel === 'sms' ? s.smsProvider : 'whatsapp', kind: m.kind,
      segments: m.channel === 'sms' ? Math.max(1, smsSegments(body)) : 1,
      sensitive: !!m.sensitive, dedupeKey: m.dedupeKey ? `${m.organizationId}:${m.dedupeKey}:${to}`.slice(0, 200) : null,
      status: (skip ? 'skipped' : 'queued') as MessageStatus, lastError: skip,
      body: skip && m.sensitive ? null : body.slice(0, 2000), template: skip ? null : template,
      createdBy: m.createdBy?.id ?? null, createdByName: m.createdBy?.name ?? null,
    };
    const res = await this.db.createQueryBuilder().insert().into(OutboundMessage).values(row).orIgnore().returning(['id']).execute();
    const id = (res.raw as { id: string }[])[0]?.id;
    if (!id) return null;
    if (!skip && !m.noKick) this.kick();
    return this.db.getRepository(OutboundMessage).findOneOrFail({ where: { id, organizationId: m.organizationId } });
  }

  /** إشعار تلقائي من النظام حسب اختيار الشركة لهذا الحدث (موقوف أو نصية أو واتساب). لا يرمي خطأ أبدًا */
  async notify(org: string, event: MessagingEvent, n: NotifyInput) {
    try {
      const s = await this.row(org);
      const e = this.eventSetting(s, event);
      if (e.channel === 'off') return null;
      if (e.channel === 'sms') return await this.queue({ organizationId: org, channel: 'sms', to: n.to, toName: n.toName, body: n.text, kind: event, dedupeKey: n.dedupeKey, sensitive: n.sensitive });
      if (!e.template) return null;
      return await this.queue({ organizationId: org, channel: 'whatsapp', to: n.to, toName: n.toName, body: n.text, template: { ...e.template, params: n.params }, kind: event, dedupeKey: n.dedupeKey, sensitive: n.sensitive });
    } catch (err) {
      this.logger.warn(`notify ${event} failed: ${(err as Error).message}`);
      return null;
    }
  }

  /** رسالة يدوية من موظف */
  async send(actor: OrgUser, dto: SendMessageDto, prepared?: { text: string; template?: WaTemplate & { params: string[] } }) {
    const to = toIntlPhone(dto.to);
    if (!to) throw new BadRequestException('رقم الجوال غير صحيح: جوال سعودي يبدأ بـ 05، أو رقم دولي يبدأ بـ +');
    if (dto.channel === 'sms' && !to.startsWith('966')) throw new BadRequestException('الرسائل النصية للجوالات السعودية فقط. للأرقام الدولية استخدم الواتساب');
    const s = await this.row(actor.organizationId);
    const problem = this.channelProblem(s, dto.channel);
    if (problem) throw new BadRequestException(problem);
    if (dto.channel === 'whatsapp' && !s.waGeneralTemplate && !prepared?.template) {
      throw new BadRequestException('لإرسال واتساب يدويًا حدّد «القالب العام» في إعدادات الرسائل: قالب معتمد من Meta فيه متغير واحد {{1}}');
    }
    const row = await this.queue({
      organizationId: actor.organizationId, channel: dto.channel, to, toName: dto.toName,
      // عند الإرسال بقالب واتساب معتمد يُسجل نص النموذج الفعلي، لا النص المرسل من المتصفح
      body: dto.channel === 'whatsapp' && prepared?.template ? prepared.text : dto.body.trim(),
      template: dto.channel === 'whatsapp' ? prepared?.template : undefined, kind: 'manual', createdBy: { id: actor.id, name: actor.fullName },
    });
    return this.present(row!);
  }

  /** رسالة تجريبية تُرسل فورًا وتُعرض نتيجتها (تُسجل في السجل أيضًا) */
  async test(actor: OrgUser, dto: TestMessageDto) {
    const to = toIntlPhone(dto.to);
    if (!to) throw new BadRequestException('رقم الجوال غير صحيح: جوال سعودي يبدأ بـ 05، أو رقم دولي يبدأ بـ +');
    const s = await this.row(actor.organizationId);
    const problem = this.channelProblem(s, dto.channel);
    if (problem) throw new BadRequestException(problem);
    if (dto.channel === 'whatsapp' && !s.waGeneralTemplate) throw new BadRequestException('حدّد القالب العام أولًا لإرسال رسالة واتساب تجريبية');
    const row = await this.queue({
      organizationId: actor.organizationId, channel: dto.channel, to, toName: actor.fullName,
      body: 'رسالة تجريبية من النظام: الربط يعمل بنجاح.', kind: 'test', createdBy: { id: actor.id, name: actor.fullName }, noKick: true,
    });
    if (!row) throw new BadRequestException('تعذر إضافة الرسالة');
    if ((await this.roomToday(actor.organizationId)) <= 0) {
      await this.db.query(`UPDATE message_outbox SET status = 'skipped', last_error = $3 WHERE id = $1 AND organization_id = $2`,
        [row.id, actor.organizationId, 'بلغت الشركة الحد اليومي للرسائل']);
      return { ok: false, status: 'skipped', error: 'بلغت الشركة الحد اليومي للرسائل. ارفعه من الإعدادات أو انتظر حتى الغد' };
    }
    const claimed = await this.claim(row.id, actor.organizationId);
    if (claimed) await this.deliver(claimed);
    const done = await this.db.getRepository(OutboundMessage).findOneOrFail({ where: { id: row.id, organizationId: actor.organizationId } });
    return { ok: done.status === 'sent', status: done.status, error: done.lastError };
  }

  // ---------------- العامل ----------------

  private kick() {
    if (process.env.JEST_WORKER_ID || process.env.MESSAGING_WORKER === 'off') return;
    setImmediate(() => this.processQueue().catch((e) => this.logger.error(`Messaging worker failed: ${(e as Error).message}`)));
  }

  /** حجز رسالة واحدة بعينها (للرسالة التجريبية) */
  private async claim(id: string, org: string): Promise<OutboundMessage | null> {
    const res = await this.db.query(
      `UPDATE message_outbox SET status = 'sending', attempts = attempts + 1, next_attempt_at = now() + interval '10 minutes'
        WHERE id = $1 AND organization_id = $2 AND status = 'queued' RETURNING *`, [id, org]);
    const rows = Array.isArray(res[0]) ? res[0] : res;
    return rows[0] ? this.db.getRepository(OutboundMessage).create(this.fromRaw(rows[0])) : null;
  }

  private fromRaw(r: Record<string, unknown>): Partial<OutboundMessage> {
    return {
      id: r.id as string, organizationId: r.organization_id as string, channel: r.channel as Channel, toPhone: r.to_phone as string,
      body: r.body as string | null, template: r.template as OutboundMessage['template'], attempts: r.attempts as number,
      sensitive: r.sensitive as boolean, kind: r.kind as string,
    };
  }

  /**
   * يرسل الرسائل المستحقة لكل الشركات. يحجز الدفعة بقفل لتجنب الإرسال المكرر،
   * ولا يتجاوز الحد اليومي لكل شركة (ما زاد يبقى في الطابور ويُرسل لاحقًا).
   */
  async processQueue(): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    try {
      const res = await this.db.query(
        `UPDATE message_outbox SET status = 'sending', attempts = attempts + 1, next_attempt_at = now() + interval '10 minutes'
          WHERE id IN (
            SELECT m.id FROM message_outbox m
             WHERE m.status IN ('queued', 'sending') AND m.next_attempt_at <= now()
               AND (SELECT COUNT(*) FROM message_outbox x WHERE x.organization_id = m.organization_id AND x.status = 'sent' AND x.sent_at > now() - interval '24 hours')
                   < COALESCE((SELECT daily_limit FROM org_messaging_settings st WHERE st.organization_id = m.organization_id), 200)
             ORDER BY m.created_at LIMIT $1 FOR UPDATE OF m SKIP LOCKED)
          RETURNING *`, [BATCH]);
      const claimed: Record<string, unknown>[] = Array.isArray(res[0]) ? res[0] : res;
      // الحد اليومي داخل الدفعة نفسها
      const room = new Map<string, number>();
      let sent = 0;
      for (const raw of claimed) {
        const m = this.db.getRepository(OutboundMessage).create(this.fromRaw(raw));
        if (!room.has(m.organizationId)) room.set(m.organizationId, await this.roomToday(m.organizationId));
        if (room.get(m.organizationId)! <= 0) {
          await this.db.query(
            `UPDATE message_outbox SET status = 'queued', attempts = attempts - 1, next_attempt_at = now() + interval '30 minutes',
                    last_error = 'بلغت الشركة الحد اليومي للرسائل، وستُرسل لاحقًا' WHERE id = $1 AND organization_id = $2`, [m.id, m.organizationId]);
          continue;
        }
        if (await this.deliver(m)) {
          sent++;
          room.set(m.organizationId, room.get(m.organizationId)! - 1);
        }
      }
      return sent;
    } finally {
      this.running = false;
    }
  }

  /** المتبقي من الحد اليومي للشركة (آخر 24 ساعة) */
  private async roomToday(org: string) {
    const [r] = await this.db.query(
      `SELECT COALESCE((SELECT daily_limit FROM org_messaging_settings WHERE organization_id = $1), 200)
              - (SELECT COUNT(*) FROM message_outbox WHERE organization_id = $1 AND status = 'sent' AND sent_at > now() - interval '24 hours')::int AS n`,
      [org]);
    return Number(r.n);
  }

  /** الحقول غير السرية التي يُسجَّل تغييرها، وعلامة وجود الأسرار فقط */
  private auditable(s: OrgMessagingSettings): Record<string, unknown> {
    return {
      smsEnabled: s.smsEnabled, smsProvider: s.smsProvider, smsSender: s.smsSender, smsUsername: s.smsUsername, smsKey: !!s.smsSecret,
      waEnabled: s.waEnabled, waPhoneNumberId: s.waPhoneNumberId, waToken: !!s.waSecret, waGeneralTemplate: s.waGeneralTemplate,
      dailyLimit: s.dailyLimit, events: s.events ?? {},
    };
  }

  private async deliver(m: OutboundMessage) {
    const repo = this.db.getRepository(OutboundMessage);
    const where = { id: m.id, organizationId: m.organizationId };
    const s = await this.row(m.organizationId);
    const problem = this.channelProblem(s, m.channel);
    if (problem) {
      await repo.update(where, { status: 'skipped', lastError: problem, ...(m.sensitive ? { body: null, template: null } : {}) });
      return false;
    }
    let secret: string;
    try {
      secret = unsealSecret(m.channel === 'sms' ? s.smsSecret! : s.waSecret!, s.organizationId);
    } catch {
      await repo.update(where, { status: 'failed', lastError: 'تعذر قراءة مفتاح المزود المحفوظ. أعد إدخاله من إعدادات الرسائل', ...(m.sensitive ? { body: null, template: null } : {}) });
      return false;
    }
    try {
      const r = m.channel === 'sms'
        ? await sendSms({ provider: s.smsProvider!, sender: s.smsSender!, username: s.smsUsername, secret }, m.toPhone, m.body ?? '')
        : await sendWhatsapp({ phoneNumberId: s.waPhoneNumberId!, token: secret }, m.toPhone, m.template!);
      await repo.update(where, {
        status: 'sent', sentAt: new Date(), lastError: null, providerMessageId: r.providerMessageId?.slice(0, 120) ?? null,
        ...(m.sensitive ? { body: null, template: null } : {}),
      });
      return true;
    } catch (e) {
      const pe = e instanceof ProviderError ? e : new ProviderError((e as Error).message ?? String(e));
      const final = pe.permanent || m.attempts >= MAX_MESSAGE_ATTEMPTS;
      await repo.update(where, final
        ? { status: 'failed', lastError: pe.message, ...(m.sensitive ? { body: null, template: null } : {}) }
        : { status: 'queued', lastError: pe.message, nextAttemptAt: new Date(Date.now() + RETRY_MINUTES[Math.min(m.attempts - 1, RETRY_MINUTES.length - 1)] * 60_000) });
      if (!isTestTransport()) this.logger.warn(`Message ${m.id} (${m.channel}) attempt ${m.attempts} failed: ${pe.message}`);
      return false;
    }
  }

  // ---------------- السجل ----------------

  private present(m: OutboundMessage) {
    return {
      id: m.id, channel: m.channel, provider: m.provider, to: m.toPhone, toName: m.toName,
      body: m.sensitive ? null : m.body, template: m.template ? { name: m.template.name, language: m.template.language } : null,
      kind: m.kind, segments: m.segments, status: m.status, attempts: m.attempts, lastError: m.lastError,
      createdByName: m.createdByName, createdAt: m.createdAt, sentAt: m.sentAt,
    };
  }

  async list(org: string, q: MessagesQuery) {
    const size = 50;
    const page = q.page ?? 1;
    const qb = this.db.getRepository(OutboundMessage).createQueryBuilder('m').where('m.organization_id = :org', { org });
    if (q.channel) qb.andWhere('m.channel = :channel', { channel: q.channel });
    if (q.status) qb.andWhere('m.status = :status', { status: q.status });
    const digits = (toIntlPhone(q.q) ?? (q.q ?? '').replace(/\D/g, '')).replace(/^0/, '');
    if (digits) qb.andWhere('m.to_phone LIKE :phone', { phone: `%${digits}%` });
    const [rows, total] = await qb.orderBy('m.created_at', 'DESC').skip((page - 1) * size).take(size).getManyAndCount();
    return { items: rows.map((m) => this.present(m)), total, page, pageSize: size };
  }
}

