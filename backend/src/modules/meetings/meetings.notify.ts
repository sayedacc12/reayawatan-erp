import { Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { MailService } from '../../core/mail/mail.service';
import { mailLayout, publicOrigin } from '../../core/mail/mail-templates';
import { MessagingService } from '../../core/messaging/messaging.service';
import { MessagingEvent } from '../../core/messaging/messaging.entity';
import { HistoryEntry, MtgAgendaItem, MtgAttendee, MtgBody, MtgMeeting } from './entities/meetings.entity';
import { MeetingInvitees } from './invitee.service';
import { MODE_AR, MeetingsCore, ROLE_AR, addDays, signCredentials, today } from './meetings-core.service';

const TICK_MS = 30 * 60_000;
/** علامات في سجل الاجتماع: ما أرسله النظام، وتمنع تكرار الإرسال */
export const NOTIFY = { invite: 'notify-invite', change: 'notify-change', cancel: 'notify-cancel', sign: 'notify-sign', remind: 'notify-remind', signRemind: 'notify-sign-remind' } as const;

type Reason = 'invite' | 'reschedule' | 'cancel';
interface Contact { a: MtgAttendee; email: string | null; mobile: string | null }

/** تاريخ عربي مقروء: الخميس، 5 ديسمبر 2026 */
export function arDate(d: string) {
  try {
    return new Date(`${d}T12:00:00Z`).toLocaleDateString('ar-SA-u-ca-gregory-nu-latn', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' });
  } catch {
    return d;
  }
}

const compact = (d: string, t: string) => `${d.replace(/-/g, '')}T${t.replace(':', '')}00`;
function endOf(m: Pick<MtgMeeting, 'meetingDate' | 'startTime' | 'endTime'>) {
  if (m.endTime) return { date: m.meetingDate, time: m.endTime };
  const [h, mi] = m.startTime.split(':').map(Number);
  const total = h * 60 + mi + 120;
  return total >= 24 * 60 ? { date: addDays(m.meetingDate, 1), time: `${String(Math.floor(total / 60) - 24).padStart(2, '0')}:${String(mi).padStart(2, '0')}` }
    : { date: m.meetingDate, time: `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(mi).padStart(2, '0')}` };
}

/** روابط إضافة الموعد إلى تقويم Google وOutlook (بتوقيت الرياض) */
export function calendarLinks(m: Pick<MtgMeeting, 'title' | 'meetingDate' | 'startTime' | 'endTime' | 'location' | 'onlineLink' | 'mode'>, details: string) {
  const end = endOf(m);
  const where = [m.mode !== 'online' ? m.location : null, m.mode !== 'in_person' ? m.onlineLink : null].filter(Boolean).join(' - ');
  const g = new URLSearchParams({ action: 'TEMPLATE', text: m.title, dates: `${compact(m.meetingDate, m.startTime)}/${compact(end.date, end.time)}`, ctz: 'Asia/Riyadh', details, location: where });
  const o = new URLSearchParams({
    path: '/calendar/action/compose', rru: 'addevent', subject: m.title, body: details, location: where,
    startdt: `${m.meetingDate}T${m.startTime}:00+03:00`, enddt: `${end.date}T${end.time}:00+03:00`,
  });
  return [
    { label: 'أضف الموعد إلى تقويم Google', url: `https://calendar.google.com/calendar/render?${g}` },
    { label: 'أضف الموعد إلى تقويم Outlook', url: `https://outlook.office.com/calendar/0/deeplink/compose?${o}` },
  ];
}

/**
 * إشعارات الاجتماعات خارج النظام: الدعوات وتغيير الموعد والإلغاء، وطلبات توقيع المحضر (مع رابط ورمز لمن هو خارج النظام)،
 * والتذكير قبل الاجتماع وقبل انتهاء مهلة التوقيع. بالبريد دائمًا (إن كان مضبوطًا)، وبالنصية أو الواتساب إن فعّلتها الشركة لهذا الحدث.
 * لا يفشل أي إجراء بسببها: كل خطأ يُسجل ويُتجاوز. ولا يُرسل شيء لاجتماع لم تُرسل دعوته بهذا النظام (اعتُمد قبل تفعيله).
 */
@Injectable()
export class MeetingsNotifier implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger('MeetingsNotify');
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private readonly db: DataSource, private readonly core: MeetingsCore, private readonly mail: MailService, private readonly messaging: MessagingService,
    private readonly invitees: MeetingInvitees,
  ) {}

  onApplicationBootstrap() {
    if (process.env.JEST_WORKER_ID || process.env.MEETINGS_WORKER === 'off') return;
    this.timer = setInterval(() => this.remind().catch((e) => this.logger.error(`Reminders failed: ${(e as Error).message}`)), TICK_MS);
  }

  onApplicationShutdown() {
    if (this.timer) clearInterval(this.timer);
  }

  private async contacts(org: string, attendees: MtgAttendee[]): Promise<Contact[]> {
    const ids = attendees.map((a) => a.userId).filter(Boolean) as string[];
    const users: { id: string; email: string | null }[] = ids.length
      ? await this.db.query('SELECT id, email FROM users WHERE organization_id = $1 AND id = ANY($2::uuid[]) AND is_active', [org, ids]) : [];
    const umap = new Map(users.map((u) => [u.id, u.email]));
    return attendees
      .filter((a) => !a.userId || umap.has(a.userId))
      .map((a) => ({ a, email: a.email || (a.userId ? umap.get(a.userId) ?? null : null), mobile: a.mobile || null }));
  }

  private async load(org: string, id: string) {
    const m = await this.db.getRepository(MtgMeeting).findOne({ where: { id, organizationId: org } });
    if (!m) return null;
    const body = await this.db.getRepository(MtgBody).findOneOrFail({ where: { id: m.bodyId, organizationId: org } });
    const attendees = await this.db.getRepository(MtgAttendee).find({ where: { meetingId: id, organizationId: org }, order: { sortOrder: 'ASC' } });
    const origin = publicOrigin();
    return { m, body, attendees, origin };
  }

  private async mark(org: string, id: string, action: string, note: string) {
    const h: HistoryEntry = { at: new Date().toISOString(), by: 'النظام', action, note };
    await this.db.query(`UPDATE mtg_meetings SET history = history || $3::jsonb WHERE id = $1 AND organization_id = $2`, [id, org, JSON.stringify([h])]);
  }

  /** يحجز إرسال علامة مرة واحدة (آمن مع أكثر من عملية): يعيد true إن حجزها هذا الاستدعاء */
  private async claim(org: string, id: string, action: string, note: string) {
    const h: HistoryEntry = { at: new Date().toISOString(), by: 'النظام', action, note };
    const r = await this.db.query(
      `UPDATE mtg_meetings SET history = history || $3::jsonb WHERE id = $1 AND organization_id = $2 AND NOT history @> $4::jsonb RETURNING id`,
      [id, org, JSON.stringify([h]), JSON.stringify([{ action, note }])],
    );
    return (Array.isArray(r[0]) ? r[0] : r).length > 0;
  }

  /** عنوان الاجتماع في الموضوع والرسائل النصية: «اجتماع سري» للاجتماعات السرية (يبقى الموضوع في سجل البريد بعد مسح النص) */
  private label(m: MtgMeeting) {
    return m.isConfidential ? 'اجتماع سري' : m.title;
  }

  private where(m: MtgMeeting) {
    return [m.mode !== 'online' ? m.location : null, m.mode !== 'in_person' && m.onlineLink ? m.onlineLink : null].filter(Boolean).join(' - ') || '—';
  }

  private async send(org: string, c: Contact, event: MessagingEvent, mail: Parameters<typeof mailLayout>[0], sms: { text: string; params: string[] }, key: string) {
    let n = 0;
    // كل رسائل الاجتماعات تُعامل حساسة: يُمسح نصها بعد الإرسال فلا يطلع عليه فريق المنصة في سجل البريد
    if (c.email) n += (await this.mail.queue({ to: c.email, ...mailLayout(mail), kind: `meeting-${event}`, event: 'meetings', organizationId: org, dedupeKey: key, sensitive: true }).catch(() => [])).length;
    if (c.mobile && (await this.messaging.notify(org, event, { to: c.mobile, toName: c.a.name, text: sms.text, params: sms.params, dedupeKey: key, sensitive: true }))) n += 1;
    return n;
  }

  /** الدعوة بعد اعتماد الخطة، أو إشعار تغيير الموعد أو الإلغاء لمن وصلته الدعوة */
  async invite(org: string, id: string, reason: Reason) {
    try {
      const s = await this.core.settings(org);
      if (!s.notifyEnabled) return;
      const ctx = await this.load(org, id);
      if (!ctx) return;
      const { m, body, attendees, origin } = ctx;
      const invited = m.history.some((h) => h.action === NOTIFY.invite);
      if (reason === 'invite' ? invited : !invited) return;
      const items = m.isConfidential ? [] : await this.db.getRepository(MtgAgendaItem).find({ where: { meetingId: m.id, organizationId: org }, order: { seq: 'ASC' } });
      const when = `${arDate(m.meetingDate)} الساعة ${m.startTime}`;
      const details = `${body.name} - ${m.refNo}`;
      const head = reason === 'invite' ? { title: 'دعوة لحضور اجتماع', lead: `يسرنا دعوتكم لحضور اجتماع «${m.title}» لـ${body.name}.` }
        : reason === 'reschedule' ? { title: 'تغيير موعد اجتماع', lead: `تغيّر موعد اجتماع «${m.title}» لـ${body.name}. نأمل تأكيد حضوركم من جديد.` }
          : { title: 'إلغاء اجتماع', lead: `نعتذر عن إلغاء اجتماع «${m.title}» لـ${body.name} المقرر ${when}.` };
      let sent = 0;
      const contacts = await this.contacts(org, attendees);
      // رابط شخصي لكل مدعو له بريد أو جوال: صفحة فيها الموعد وجدول الأعمال والملفات المتاحة والرد على الدعوة.
      // الدعوة الجديدة وتغيير الموعد يصدران روابط جديدة تلغي السابقة
      const links = reason === 'cancel' || !origin ? new Map<string, string>() : await this.db.transaction(async (em) => {
        const locked = await em.getRepository(MtgMeeting).findOne({ where: { id: m.id, organizationId: org }, lock: { mode: 'pessimistic_write' } });
        if (!locked || locked.status !== 'scheduled') return new Map<string, string>();
        // الرابط يصل بالبريد (والرسالة النصية لغير السري)، فلا يُصدر لمن لا تصله رسالة حتى لا يُلغى رابط أرسله أمين السر يدويًا
        const mailOk = await this.mail.ready('meetings');
        const smsOk = !locked.isConfidential && (await this.messaging.ready(org, 'meetingInvite'));
        return this.invitees.issue(em, locked, contacts.filter((c) => (c.email && mailOk) || (c.mobile && smsOk)).map((c) => c.a.id));
      });
      for (const c of contacts) {
        const facts = reason === 'cancel' ? [{ label: 'رقم الاجتماع', value: m.refNo, ltr: true }] : [
          { label: 'الجهة', value: body.name }, { label: 'رقم الاجتماع', value: m.refNo, ltr: true }, { label: 'الموعد', value: when },
          { label: 'طريقة الانعقاد', value: MODE_AR[m.mode] }, { label: 'المكان أو الرابط', value: this.where(m) }, { label: 'صفتكم', value: ROLE_AR[c.a.role] ?? '' },
          ...(items.length ? [{ label: 'جدول الأعمال', value: items.map((i) => `${i.seq}. ${i.title}`).join('  ') }] : []),
        ];
        const personal = links.get(c.a.id);
        const button = personal ? { label: 'تفاصيل الاجتماع والملفات وتأكيد الحضور', url: personal }
          : c.a.userId && origin && reason !== 'cancel' ? { label: 'عرض الاجتماع وتأكيد الحضور', url: `${origin}/meetings/m/${m.id}` } : undefined;
        sent += await this.send(org, c, 'meetingInvite', {
          title: head.title, subject: `${head.title}: ${this.label(m)}`, greeting: `السلام عليكم ${c.a.name}`, paragraphs: [head.lead], facts, button,
          links: reason === 'cancel' ? undefined : calendarLinks(m, details),
          note: m.isConfidential
            ? (personal ? 'اجتماع سري: يطلب الرابط رمز تحقق يصلكم عند فتحه. الرابط شخصي فلا تشاركوه.' : 'اجتماع سري: تفاصيل جدول الأعمال في النظام فقط.')
            : personal ? 'الرابط شخصي لكم، فلا تشاركوه.' : c.a.userId ? undefined : 'للاعتذار أو الاستفسار تواصلوا مع أمين سر الجهة.',
        }, {
          text: `${head.title}: ${this.label(m)} - ${reason === 'cancel' ? 'أُلغي' : `${when}، ${this.where(m)}`}${personal && !m.isConfidential ? ` - التفاصيل: ${personal}` : ''}`,
          params: [c.a.name, this.label(m), reason === 'cancel' ? 'أُلغي الاجتماع' : when],
        // كل تغيير موعد يصدر روابط جديدة، فيُرقّم مفتاحه حتى لا يمنع الإرسال تغييرٌ سابق إلى الموعد نفسه
        }, `mtg:${m.id}:${reason}:${reason === 'reschedule' ? `${m.meetingDate}-${m.startTime}-${m.history.filter((h) => h.action === 'reschedule').length}` : '1'}`);
      }
      const action = reason === 'invite' ? NOTIFY.invite : reason === 'reschedule' ? NOTIFY.change : NOTIFY.cancel;
      await this.mark(org, m.id, action, `أُرسلت ${sent} رسالة`);
    } catch (e) {
      this.logger.warn(`invite ${reason} ${id} failed: ${(e as Error).message}`);
    }
  }

  /**
   * بعد إصدار المحضر: إشعار الموقعين من الموظفين، ورابط ورمز لكل حاضر من خارج النظام له بريد أو جوال تصل إليه الرسائل.
   * الرابط والرمز في رسالتين منفصلتين، وعبر قناتين مختلفتين متى أمكن. من لا وسيلة لديه يبقى لأمين السر يصدر له الرابط يدويًا.
   */
  async signRequests(org: string, id: string) {
    try {
      const s = await this.core.settings(org);
      if (!s.notifyEnabled) return;
      const ctx = await this.load(org, id);
      if (!ctx || ctx.m.status !== 'signing' || !ctx.m.history.some((h) => h.action === NOTIFY.invite)) return;
      const { m, body, origin } = ctx;
      const deadline = m.signDeadline ? arDate(m.signDeadline) : '—';
      const signers = await this.contacts(org, ctx.attendees.filter((a) => a.signStatus === 'pending'));
      const mailOk = await this.mail.ready('meetings');
      const smsOk = await this.messaging.ready(org, 'minutesSign');
      // الرابط والرمز لمن هو خارج النظام: تُحفظ بصمتاهما في معاملة واحدة ثم يُرسلان
      const creds: { c: Contact; token: string; code: string; viaMail: boolean; viaSms: boolean }[] = [];
      const externals = signers.filter((c) => !c.a.userId && ((c.email && mailOk) || (c.mobile && smsOk)));
      if (externals.length && origin) {
        await this.db.transaction(async (em) => {
          const locked = await em.getRepository(MtgMeeting).findOne({ where: { id: m.id, organizationId: org }, lock: { mode: 'pessimistic_write' } });
          if (!locked || locked.status !== 'signing' || locked.minutesVersion !== m.minutesVersion) return;
          for (const c of externals) {
            const k = signCredentials(c.a.id, locked.signDeadline);
            const u = await em.getRepository(MtgAttendee).update({ id: c.a.id, organizationId: org, signStatus: 'pending' }, k.fields);
            if (!u.affected) continue;
            creds.push({ c, token: k.token, code: k.code, viaMail: !!c.email && mailOk, viaSms: !!c.mobile && smsOk });
            locked.history.push({ at: new Date().toISOString(), by: 'النظام', action: 'link', note: `${c.a.name} (أُرسل آليًا)` });
          }
          await em.getRepository(MtgMeeting).save(locked);
        });
      }
      let sent = 0;
      const key = `mtg:${m.id}:sign:v${m.minutesVersion}`;
      for (const c of signers.filter((x) => x.a.userId)) {
        sent += await this.send(org, { ...c, mobile: null }, 'minutesSign', {
          title: 'محضر بانتظار توقيعك', subject: `محضر بانتظار توقيعك: ${this.label(m)}`, greeting: `السلام عليكم ${c.a.name}`,
          paragraphs: [`صدر محضر اجتماع «${m.title}» لـ${body.name}، ونرجو مراجعته وتوقيعه من حسابك في النظام بكلمة المرور.`],
          facts: [{ label: 'رقم الاجتماع', value: m.refNo, ltr: true }, { label: 'آخر موعد للتوقيع', value: deadline }],
          button: origin ? { label: 'مراجعة المحضر وتوقيعه', url: `${origin}/meetings/m/${m.id}?tab=minutes` } : undefined,
        }, { text: '', params: [] }, key);
      }
      for (const x of creds) {
        const url = `${origin}/minutes/sign/${x.token}`;
        const linkMail = { title: 'محضر اجتماع بانتظار توقيعكم', subject: `محضر بانتظار توقيعكم: ${this.label(m)}`, greeting: `السلام عليكم ${x.c.a.name}`,
          paragraphs: [`صدر محضر اجتماع «${m.title}» لـ${body.name}. افتحوا الرابط لمراجعته، ثم أدخلوا رمز التحقق الذي يصلكم في رسالة منفصلة.`],
          facts: [{ label: 'رقم الاجتماع', value: m.refNo, ltr: true }, { label: 'آخر موعد للتوقيع', value: deadline }],
          button: { label: 'مراجعة المحضر وتوقيعه', url }, note: 'الرابط شخصي لكم، فلا تشاركوه مع أحد.' };
        const codeMail = { title: 'رمز التحقق لتوقيع المحضر', subject: `رمز التحقق: ${this.label(m)}`, greeting: `السلام عليكم ${x.c.a.name}`,
          paragraphs: [`رمز التحقق لتوقيع محضر «${m.title}» هو: ${x.code}`, 'أدخلوه في صفحة التوقيع التي وصلكم رابطها في رسالة منفصلة.'], note: 'لا تشاركوا الرمز مع أحد.' };
        const ksuffix = x.c.a.id;
        // الرابط بالبريد إن أمكن، والرمز بالنصية أو الواتساب إن أمكن (وإلا في رسالة ثانية من القناة نفسها)
        if (x.viaMail) sent += (await this.mail.queue({ to: x.c.email ?? [], ...mailLayout(linkMail), kind: 'meeting-sign-link', event: 'meetings', organizationId: org, dedupeKey: `${key}:l:${ksuffix}`, sensitive: true }).catch(() => [])).length;
        else if (await this.messaging.notify(org, 'minutesSign', { to: x.c.mobile, toName: x.c.a.name, text: `محضر «${this.label(m)}» بانتظار توقيعكم: ${url}`, params: [x.c.a.name, this.label(m), url], dedupeKey: `${key}:l:${ksuffix}`, sensitive: true })) sent += 1;
        if (x.viaSms) {
          if (await this.messaging.notify(org, 'minutesSign', { to: x.c.mobile, toName: x.c.a.name, text: `رمز التحقق لتوقيع محضر «${this.label(m)}»: ${x.code}`, params: [x.c.a.name, this.label(m), x.code], dedupeKey: `${key}:c:${ksuffix}`, sensitive: true })) sent += 1;
        } else sent += (await this.mail.queue({ to: x.c.email ?? [], ...mailLayout(codeMail), kind: 'meeting-sign-code', event: 'meetings', organizationId: org, dedupeKey: `${key}:c:${ksuffix}`, sensitive: true }).catch(() => [])).length;
      }
      await this.mark(org, m.id, NOTIFY.sign, `أُرسلت ${sent} رسالة لطلب التوقيع (الإصدار ${m.minutesVersion})`);
    } catch (e) {
      this.logger.warn(`sign requests ${id} failed: ${(e as Error).message}`);
    }
  }

  /**
   * التذكيرات الدورية (كل نصف ساعة، من 8 صباحًا إلى 9 مساءً بتوقيت الرياض):
   * قبل الاجتماع بعدد الأيام المحدد في الإعدادات لمن لم يعتذر، وقبل انتهاء مهلة التوقيع بيوم لمن لم يوقع.
   * يعيد عدد الاجتماعات التي ذُكّر بها.
   */
  async remind(day = today(), hour = new Date(Date.now() + 3 * 3600000).getUTCHours()) {
    if (this.running || hour < 8 || hour >= 21) return 0;
    this.running = true;
    let n = 0;
    try {
      const meetings: { id: string; org: string }[] = await this.db.query(
        `SELECT m.id, m.organization_id AS org FROM mtg_meetings m JOIN mtg_settings s ON s.organization_id = m.organization_id
          WHERE m.status = 'scheduled' AND s.notify_enabled AND s.remind_days > 0
            AND m.meeting_date >= $1::date AND m.meeting_date <= $1::date + s.remind_days
            AND m.history @> $2::jsonb
            AND NOT m.history @> jsonb_build_array(jsonb_build_object('action', $3::text, 'note', m.meeting_date::text))
          LIMIT 200`, [day, JSON.stringify([{ action: NOTIFY.invite }]), NOTIFY.remind],
      );
      for (const r of meetings) if (await this.safe(() => this.meetingReminder(r.org, r.id), r.id)) n += 1;
      const signing: { id: string; org: string }[] = await this.db.query(
        `SELECT m.id, m.organization_id AS org FROM mtg_meetings m JOIN mtg_settings s ON s.organization_id = m.organization_id
          WHERE m.status = 'signing' AND s.notify_enabled AND s.sign_remind AND m.sign_deadline >= $1::date AND m.sign_deadline <= $1::date + 1
            AND m.history @> $2::jsonb
            AND NOT m.history @> jsonb_build_array(jsonb_build_object('action', $3::text, 'note', 'الإصدار ' || m.minutes_version))
          LIMIT 200`, [day, JSON.stringify([{ action: NOTIFY.sign }]), NOTIFY.signRemind],
      );
      for (const r of signing) if (await this.safe(() => this.signReminder(r.org, r.id), r.id)) n += 1;
    } finally {
      this.running = false;
    }
    return n;
  }

  /** خطأ في اجتماع واحد لا يوقف تذكيرات بقية الشركات */
  private async safe(fn: () => Promise<boolean>, id: string) {
    try {
      return await fn();
    } catch (e) {
      this.logger.warn(`reminder ${id} failed: ${(e as Error).message}`);
      return false;
    }
  }

  private async meetingReminder(org: string, id: string) {
    const ctx = await this.load(org, id);
    if (!ctx) return false;
    const { m, body, origin } = ctx;
    // دعوة أُرسلت قبل أقل من 12 ساعة تكفي عن التذكير
    const last = [...m.history].reverse().find((h) => h.action === NOTIFY.invite || h.action === NOTIFY.change);
    const fresh = !!last && Date.now() - new Date(last.at).getTime() < 12 * 3600000;
    // العلامة تحمل تاريخ الاجتماع: إن تغير الموعد يُذكَّر بالموعد الجديد
    if (!(await this.claim(org, id, NOTIFY.remind, m.meetingDate))) return false;
    if (fresh) return false;
    const when = `${arDate(m.meetingDate)} الساعة ${m.startTime}`;
    for (const c of await this.contacts(org, ctx.attendees.filter((a) => a.rsvp !== 'declined'))) {
      await this.send(org, c, 'meetingReminder', {
        title: 'تذكير باجتماع', subject: `تذكير: ${this.label(m)}`, greeting: `السلام عليكم ${c.a.name}`,
        paragraphs: [`نذكّركم باجتماع «${m.title}» لـ${body.name}.`],
        facts: [{ label: 'الموعد', value: when }, { label: 'المكان أو الرابط', value: this.where(m) }],
        button: c.a.userId && origin ? { label: 'عرض الاجتماع', url: `${origin}/meetings/m/${m.id}` } : undefined,
        links: calendarLinks(m, `${body.name} - ${m.refNo}`),
      }, { text: `تذكير: اجتماع ${this.label(m)} ${when}، ${this.where(m)}`, params: [c.a.name, this.label(m), when] }, `mtg:${m.id}:remind:${m.meetingDate}`);
    }
    return true;
  }

  private async signReminder(org: string, id: string) {
    const ctx = await this.load(org, id);
    if (!ctx || !(await this.claim(org, id, NOTIFY.signRemind, `الإصدار ${ctx.m.minutesVersion}`))) return false;
    const { m, body, origin } = ctx;
    const deadline = m.signDeadline ? arDate(m.signDeadline) : '—';
    for (const c of await this.contacts(org, ctx.attendees.filter((a) => a.signStatus === 'pending'))) {
      await this.send(org, c, 'meetingReminder', {
        title: 'تذكير بتوقيع المحضر', subject: `تذكير بتوقيع المحضر: ${this.label(m)}`, greeting: `السلام عليكم ${c.a.name}`,
        paragraphs: [`لم يصلنا توقيعكم على محضر اجتماع «${m.title}» لـ${body.name}، وتنتهي المهلة ${deadline}.`,
          c.a.userId ? 'يمكنكم التوقيع من حسابكم في النظام.' : 'استخدموا رابط التوقيع الذي وصلكم سابقًا، أو اطلبوا رابطًا جديدًا من أمين السر.'],
        facts: [{ label: 'رقم الاجتماع', value: m.refNo, ltr: true }, { label: 'آخر موعد للتوقيع', value: deadline }],
        button: c.a.userId && origin ? { label: 'مراجعة المحضر وتوقيعه', url: `${origin}/meetings/m/${m.id}?tab=minutes` } : undefined,
      }, { text: `تذكير: آخر موعد لتوقيع محضر ${this.label(m)} هو ${deadline}`, params: [c.a.name, this.label(m), deadline] }, `mtg:${m.id}:sign-remind:v${m.minutesVersion}`);
    }
    return true;
  }
}
