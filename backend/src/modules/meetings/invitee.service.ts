import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { randomBytes, randomInt } from 'crypto';
import { DataSource, EntityManager, MoreThan } from 'typeorm';
import { OrgUser } from '../../core/auth/decorators';
import { FileStore } from '../../core/files/file-store.service';
import { mailLayout, publicOrigin } from '../../core/mail/mail-templates';
import { MailService } from '../../core/mail/mail.service';
import { MessagingService } from '../../core/messaging/messaging.service';
import { MtgAgendaItem, MtgAttendee, MtgBody, MtgInviteView, MtgMeeting } from './entities/meetings.entity';
import { InviteRsvpDto } from './meetings.dto';
import { MODE_AR, MeetingsCore, ROLE_AR, RSVP_AR, addDays, sha } from './meetings-core.service';

const MAX_FAILURES = 5;
const LOCK_MINUTES = 15;
const CODE_MINUTES = 10;
const RESEND_SECONDS = 60;
const SESSION_HOURS = 12;
const TOKEN_RE = /^[A-Za-z0-9_-]{40,64}$/;
/** الاجتماع يُعرض للمدعو بعد اعتماد خطته (الدعوة) وحتى بعد انعقاده؛ لا قبل الاعتماد */
const VISIBLE = ['scheduled', 'in_progress', 'held', 'signing', 'adopted', 'cancelled'];
const GONE = 'الرابط غير صحيح أو انتهت صلاحيته. اطلب رابطًا جديدًا من أمين سر الجهة';

const mask = {
  email: (e: string | null) => (e ? e.replace(/^(.)[^@]*(@.*)$/, '$1•••$2') : null),
  mobile: (m: string | null) => (m ? `•••${m.replace(/\D/g, '').slice(-3)}` : null),
};

/**
 * صفحة الدعوة الشخصية لكل مدعو (من داخل النظام أو خارجه): الموعد والمكان وجدول الأعمال والملفات التي اختار
 * أمين السر إظهارها، والرد على الدعوة. يُحفظ من الرابط بصمته فقط، وينتهي بعد الاجتماع بعدد أيام من الإعدادات.
 * الاجتماع السري لا يُفتح إلا برمز تحقق يصل لبريد المدعو أو جواله، ثم جلسة اطلاع قصيرة.
 * كل فتح للصفحة وتنزيل ملف ورد على الدعوة يُسجل في mtg_invite_views.
 */
@Injectable()
export class MeetingInvitees {
  constructor(
    private readonly db: DataSource, private readonly core: MeetingsCore, private readonly files: FileStore,
    private readonly mail: MailService, private readonly messaging: MessagingService,
  ) {}

  // ---------------- إصدار الروابط ----------------

  /** آخر لحظة يصلح فيها الرابط: نهاية يوم (تاريخ الاجتماع + أيام الإعدادات) بتوقيت الرياض */
  private async expiry(org: string, m: MtgMeeting, em: EntityManager) {
    const s = await this.core.settings(org, em);
    return new Date(`${addDays(m.meetingDate, s.inviteLinkDays)}T23:59:59+03:00`);
  }

  /** يصدر رابطًا جديدًا لكل مدعو مذكور (يلغي السابق) ويعيد الروابط. يُستدعى داخل معاملة مقفلة على الاجتماع */
  async issue(em: EntityManager, m: MtgMeeting, attendeeIds: string[]) {
    const out = new Map<string, string>();
    if (!attendeeIds.length) return out;
    const exp = await this.expiry(m.organizationId, m, em);
    // نظام شركة واحدة: الروابط على دومين النظام نفسه
    const origin = publicOrigin() ?? '';
    // من له حساب في النظام يدخل من حسابه (مع التحقق بخطوتين)، فلا يُصدر له رابط يتجاوز الدخول
    const eligible = new Set((await em.getRepository(MtgAttendee).find({ where: { meetingId: m.id, organizationId: m.organizationId }, select: { id: true, userId: true } }))
      .filter((a) => !a.userId).map((a) => a.id));
    for (const id of attendeeIds.filter((x) => eligible.has(x))) {
      const token = randomBytes(32).toString('base64url');
      const r = await em.getRepository(MtgAttendee).update({ id, meetingId: m.id, organizationId: m.organizationId }, {
        inviteTokenHash: sha(token), inviteExpires: exp, inviteCodeHash: null, inviteCodeExpires: null, inviteSessionHash: null, inviteSessionExpires: null,
        inviteFailures: 0, inviteLockedUntil: null,
      });
      if (r.affected) out.set(id, `${origin}/meetings/invite/${token}`);
    }
    return out;
  }

  // ---------------- أمين السر ----------------

  private async managed(em: EntityManager, actor: OrgUser, id: string, lock = false) {
    const m = await em.getRepository(MtgMeeting).findOne({ where: { id, organizationId: actor.organizationId }, ...(lock ? { lock: { mode: 'pessimistic_write' as const } } : {}) });
    if (!m) this.core.notFound('الاجتماع');
    const body = await em.getRepository(MtgBody).findOneOrFail({ where: { id: m!.bodyId, organizationId: actor.organizationId } });
    if (!this.core.canManage(actor, m!, body)) throw new ForbiddenException('تنظيم هذا الاجتماع لأمين السر أو منشئه');
    return m!;
  }

  /** رابط الدعوة لمدعو واحد ينسخه أمين السر ويرسله بنفسه (لمن لا بريد ولا جوال له، أو عند إيقاف الإشعارات) */
  async link(actor: OrgUser, id: string, attendeeId: string) {
    return this.db.transaction(async (em) => {
      const m = await this.managed(em, actor, id, true);
      if (!['scheduled', 'in_progress', 'held', 'signing', 'adopted'].includes(m.status)) throw new ConflictException('رابط الدعوة بعد اعتماد خطة الاجتماع');
      const a = await em.getRepository(MtgAttendee).findOne({ where: { id: attendeeId, meetingId: m.id, organizationId: actor.organizationId } });
      if (!a) this.core.notFound('المدعو');
      if (a!.userId) throw new BadRequestException('هذا المدعو له حساب في النظام، فيفتح الاجتماع ويرد على الدعوة من حسابه');
      const url = (await this.issue(em, m, [a!.id])).get(a!.id)!;
      m.history.push({ at: new Date().toISOString(), by: actor.fullName, action: 'invite-link', note: a!.name });
      await em.getRepository(MtgMeeting).save(m);
      return {
        name: a!.name, url,
        note: m.isConfidential
          ? 'اجتماع سري: يطلب الرابط رمز تحقق يصل إلى بريد المدعو أو جواله المسجل. الرابط الجديد يلغي السابق.'
          : 'أرسل الرابط للمدعو بنفسك. الرابط الجديد يلغي السابق.',
      };
    });
  }

  /** إظهار ملف للمدعوين في صفحة الدعوة أو إخفاؤه */
  async share(actor: OrgUser, id: string, fileId: string, shared: boolean) {
    await this.db.transaction(async (em) => {
      const m = await this.managed(em, actor, id, true);
      const f = m.attachments.find((a) => a.id === fileId);
      if (!f) this.core.notFound('الملف');
      if (!!f!.shared === shared) return;
      m.attachments = m.attachments.map((a) => (a.id === fileId ? { ...a, shared } : a));
      m.history.push({ at: new Date().toISOString(), by: actor.fullName, action: shared ? 'file-share' : 'file-unshare', note: f!.name });
      await em.getRepository(MtgMeeting).save(m);
    });
  }

  /** سجل الاطلاع لأمين السر: من فتح الصفحة، ومن نزّل أي ملف، ومن رد منها */
  async views(actor: OrgUser, id: string) {
    const m = await this.managed(this.db.manager, actor, id);
    const rows: { action: string; file_name: string | null; at: Date; name: string }[] = await this.db.query(
      `SELECT v.action, v.file_name, v.at, a.name FROM mtg_invite_views v JOIN mtg_attendees a ON a.id = v.attendee_id AND a.organization_id = v.organization_id
        WHERE v.organization_id = $1 AND v.meeting_id = $2 ORDER BY v.at DESC LIMIT 300`, [actor.organizationId, m.id]);
    const label: Record<string, string> = { open: 'فتح صفحة الدعوة', file: 'نزّل ملفًا', rsvp: 'رد على الدعوة' };
    return rows.map((r) => ({ name: r.name, action: r.action, actionLabel: label[r.action] ?? r.action, fileName: r.file_name, at: r.at }));
  }

  // ---------------- صفحة المدعو (عامة) ----------------

  private async byToken(token: string) {
    if (!TOKEN_RE.test(token)) throw new NotFoundException(GONE);
    const a = await this.db.getRepository(MtgAttendee).findOne({ where: { inviteTokenHash: sha(token), inviteExpires: MoreThan(new Date()) } });
    if (!a || a.userId) throw new NotFoundException(GONE);
    const m = await this.db.getRepository(MtgMeeting).findOne({ where: { id: a.meetingId, organizationId: a.organizationId } });
    if (!m || !VISIBLE.includes(m.status)) throw new NotFoundException(GONE);
    return { a, m };
  }

  /** الاجتماع السري يحتاج جلسة اطلاع سارية بعد إدخال الرمز */
  private unlocked(a: MtgAttendee, m: MtgMeeting, session: string | undefined) {
    if (!m.isConfidential) return true;
    return !!session && TOKEN_RE.test(session) && a.inviteSessionHash === sha(session) && !!a.inviteSessionExpires && a.inviteSessionExpires > new Date();
  }

  private gate(a: MtgAttendee, m: MtgMeeting, session: string | undefined) {
    if (!this.unlocked(a, m, session)) throw new ForbiddenException('أدخل رمز التحقق أولًا');
  }

  private async log(a: MtgAttendee, action: MtgInviteView['action'], ip: string, file?: { id: string; name: string }) {
    const repo = this.db.getRepository(MtgInviteView);
    // فتح الصفحة يُسجل مرة كل 30 دقيقة لكل مدعو، حتى لا يمتلئ السجل بإعادة التحميل
    if (action === 'open' && (await repo.exist({ where: { organizationId: a.organizationId, attendeeId: a.id, action: 'open', at: MoreThan(new Date(Date.now() - 30 * 60000)) } }))) return;
    await repo.insert({ organizationId: a.organizationId, meetingId: a.meetingId, attendeeId: a.id, action, fileId: file?.id ?? null, fileName: file?.name?.slice(0, 300) ?? null, ip: ip.slice(0, 64) || null });
  }

  private async contact(a: MtgAttendee) {
    let email = a.email;
    if (!email && a.userId) {
      const [u] = await this.db.query('SELECT email FROM users WHERE id = $1 AND organization_id = $2 AND is_active', [a.userId, a.organizationId]);
      email = u?.email ?? null;
    }
    return { email: email || null, mobile: a.mobile || null };
  }

  async view(token: string, session: string | undefined, ip: string) {
    const { a, m } = await this.byToken(token);
    const [org] = await this.db.query('SELECT name FROM organizations WHERE id = $1', [m.organizationId]);
    const base = { organization: org?.name ?? null, name: a.name, role: ROLE_AR[a.role] ?? '', confidential: m.isConfidential };
    if (!this.unlocked(a, m, session)) {
      const c = await this.contact(a);
      return { ...base, needCode: true, channels: { email: mask.email(c.email), mobile: mask.mobile(c.mobile) } };
    }
    await this.log(a, 'open', ip);
    const body = await this.db.getRepository(MtgBody).findOneOrFail({ where: { id: m.bodyId, organizationId: m.organizationId } });
    if (m.status === 'cancelled') return { ...base, needCode: false, cancelled: true, title: m.title, refNo: m.refNo, body: body.name, date: m.meetingDate, startTime: m.startTime };
    const items = await this.db.getRepository(MtgAgendaItem).find({ where: { meetingId: m.id, organizationId: m.organizationId }, order: { seq: 'ASC' } });
    return {
      ...base, needCode: false, cancelled: false,
      title: m.title, refNo: m.refNo, body: body.name, date: m.meetingDate, startTime: m.startTime, endTime: m.endTime,
      mode: m.mode, modeLabel: MODE_AR[m.mode], location: m.mode !== 'online' ? m.location : null, onlineLink: m.mode !== 'in_person' && m.onlineLink && /^https:\/\//i.test(m.onlineLink) ? m.onlineLink : null,
      objectives: m.objectives, status: m.status,
      agenda: items.map((i) => ({ seq: i.seq, title: i.title, presenterName: i.presenterName, durationMinutes: i.durationMinutes })),
      files: m.attachments.filter((f) => f.shared).map((f) => ({ id: f.id, name: f.name, size: f.size, mime: f.mime })),
      rsvp: a.rsvp, rsvpLabel: RSVP_AR[a.rsvp], rsvpNote: a.rsvpNote, canRsvp: m.status === 'scheduled',
      expires: a.inviteExpires,
    };
  }

  /** يرسل رمز التحقق لبريد المدعو أو جواله المسجل (لا يقبل عنوانًا من الطلب) */
  async sendCode(token: string) {
    const { a, m } = await this.byToken(token);
    if (!m.isConfidential) throw new BadRequestException('هذا الاجتماع لا يحتاج رمز تحقق');
    this.assertUnlockedAttempts(a);
    if (a.inviteCodeExpires && a.inviteCodeExpires.getTime() - (CODE_MINUTES * 60 - RESEND_SECONDS) * 1000 > Date.now()) {
      throw new BadRequestException('أُرسل رمز قبل قليل. انتظر دقيقة ثم اطلب رمزًا جديدًا');
    }
    const c = await this.contact(a);
    if (!c.email && !c.mobile) throw new BadRequestException('لا يوجد بريد أو جوال مسجل لك. تواصل مع أمين سر الجهة');
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    await this.db.getRepository(MtgAttendee).update({ id: a.id, organizationId: a.organizationId }, {
      inviteCodeHash: sha(`${a.id}:invite:${code}`), inviteCodeExpires: new Date(Date.now() + CODE_MINUTES * 60000),
    });
    const key = `mtg:${m.id}:invite-code:${a.id}:${Date.now()}`;
    let via = 0;
    // الرمز عبر قناة غير قناة الرابط متى أمكن: الرابط يصل بالبريد، فالرمز بالجوال إن وُجد، وإلا بالبريد
    const smsFirst = !!c.mobile && (await this.messaging.ready(m.organizationId, 'minutesSign'));
    if (smsFirst && (await this.messaging.notify(m.organizationId, 'minutesSign', {
      to: c.mobile!, toName: a.name, text: `رمز الاطلاع على اجتماع سري: ${code} (صالح ${CODE_MINUTES} دقائق)`, params: [a.name, 'اجتماع سري', code], dedupeKey: key, sensitive: true,
    }))) via += 1;
    if (!via && c.email) {
      via += (await this.mail.queue({
        to: c.email, kind: 'meeting-invite-code', organizationId: m.organizationId, dedupeKey: key, sensitive: true,
        ...mailLayout({
          title: 'رمز الاطلاع على اجتماع', subject: 'رمز الاطلاع على اجتماع سري', greeting: `السلام عليكم ${a.name}`,
          paragraphs: [`رمز التحقق لفتح صفحة الاجتماع هو: ${code}`, `الرمز صالح ${CODE_MINUTES} دقائق. لا تشاركه مع أحد.`],
        }),
      }).catch(() => [])).length;
    }
    if (!via) throw new BadRequestException('تعذر إرسال الرمز الآن. تواصل مع أمين سر الجهة');
    return { sent: true, channels: smsFirst ? { email: null, mobile: mask.mobile(c.mobile) } : { email: mask.email(c.email), mobile: null }, minutes: CODE_MINUTES };
  }

  private assertUnlockedAttempts(a: MtgAttendee) {
    if (a.inviteLockedUntil && a.inviteLockedUntil > new Date()) {
      throw new ForbiddenException(`أُوقف الدخول مؤقتًا بعد ${MAX_FAILURES} محاولات خاطئة. حاول بعد ${Math.ceil((a.inviteLockedUntil.getTime() - Date.now()) / 60000)} دقيقة`);
    }
  }

  /** يتحقق من الرمز ويعيد جلسة اطلاع (تُرسل في الترويسة x-invite-session) */
  async verify(token: string, code: string) {
    const { a, m } = await this.byToken(token);
    if (!m.isConfidential) throw new BadRequestException('هذا الاجتماع لا يحتاج رمز تحقق');
    this.assertUnlockedAttempts(a);
    const ok = !!a.inviteCodeHash && !!a.inviteCodeExpires && a.inviteCodeExpires > new Date() && a.inviteCodeHash === sha(`${a.id}:invite:${code}`);
    if (!ok) {
      // عداد ذري: الطلبات المتزامنة لا تقرأ القيمة نفسها، فلا يُتجاوز حد المحاولات
      const r: { invite_failures: number }[][] | { invite_failures: number }[] = await this.db.query(
        `UPDATE mtg_attendees SET invite_failures = invite_failures + 1 WHERE id = $1 AND organization_id = $2 RETURNING invite_failures`, [a.id, a.organizationId]);
      const rows = (Array.isArray(r[0]) ? r[0] : r) as { invite_failures: number }[];
      const failures = rows[0]?.invite_failures ?? MAX_FAILURES;
      const locked = failures >= MAX_FAILURES;
      if (locked) {
        await this.db.query(
          `UPDATE mtg_attendees SET invite_failures = 0, invite_code_hash = NULL, invite_locked_until = $3 WHERE id = $1 AND organization_id = $2`,
          [a.id, a.organizationId, new Date(Date.now() + LOCK_MINUTES * 60000)]);
      }
      throw new ForbiddenException(locked ? `الرمز غير صحيح. أُوقف الدخول ${LOCK_MINUTES} دقيقة` : `الرمز غير صحيح أو انتهت صلاحيته (بقي ${MAX_FAILURES - failures} محاولات)`);
    }
    const session = randomBytes(32).toString('base64url');
    const exp = new Date(Math.min(Date.now() + SESSION_HOURS * 3600000, a.inviteExpires!.getTime()));
    // الرمز يُستخدم مرة واحدة
    const r = await this.db.getRepository(MtgAttendee).update({ id: a.id, organizationId: a.organizationId, inviteCodeHash: a.inviteCodeHash! }, {
      inviteCodeHash: null, inviteCodeExpires: null, inviteFailures: 0, inviteSessionHash: sha(session), inviteSessionExpires: exp,
    });
    if (!r.affected) throw new ForbiddenException('الرمز غير صحيح أو انتهت صلاحيته');
    return { session, expires: exp };
  }

  async file(token: string, session: string | undefined, fileId: string, ip: string) {
    const { a, m } = await this.byToken(token);
    this.gate(a, m, session);
    const f = m.status === 'cancelled' ? undefined : m.attachments.find((x) => x.id === fileId && x.shared);
    if (!f) throw new NotFoundException('الملف غير موجود');
    const stream = this.files.open(f.key);
    await this.log(a, 'file', ip, { id: f.id, name: f.name });
    return { doc: { mimeType: f.mime, fileName: f.name }, stream };
  }

  async rsvp(token: string, session: string | undefined, dto: InviteRsvpDto, ip: string) {
    const { a, m } = await this.byToken(token);
    this.gate(a, m, session);
    if (m.status !== 'scheduled') throw new ConflictException('الرد على الدعوة متاح قبل انعقاد الاجتماع فقط');
    if (dto.rsvp === 'declined' && !dto.note) throw new BadRequestException('اكتب سبب الاعتذار');
    await this.db.transaction(async (em) => {
      await em.getRepository(MtgAttendee).update({ id: a.id, organizationId: a.organizationId, meetingId: m.id }, { rsvp: dto.rsvp, rsvpNote: dto.note ?? null, rsvpAt: new Date() });
      const h = { at: new Date().toISOString(), by: a.name, action: 'invite-rsvp', note: `${RSVP_AR[a.rsvp]} ← ${RSVP_AR[dto.rsvp]}${dto.note ? `: ${dto.note}` : ''} (من صفحة الدعوة)` };
      await em.query(`UPDATE mtg_meetings SET history = history || $3::jsonb WHERE id = $1 AND organization_id = $2`, [m.id, m.organizationId, JSON.stringify([h])]);
    });
    await this.log(a, 'rsvp', ip);
    return { rsvp: dto.rsvp, rsvpLabel: RSVP_AR[dto.rsvp] };
  }
}

