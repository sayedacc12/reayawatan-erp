import {
  BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException, OnApplicationBootstrap, OnApplicationShutdown, UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcryptjs';
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, randomInt } from 'crypto';
import * as QRCode from 'qrcode';
import { DataSource, In, IsNull, MoreThan } from 'typeorm';
import { toLatinDigits } from '../contact-validation';
import { User } from '../entities';
import { maskPhone, toIntlPhone } from '../messaging/messaging-providers';
import { MessagingService } from '../messaging/messaging.service';
import { AuthUser } from './decorators';
import { jwtOptionsFor } from './token-keys';

const challengeOptions = jwtOptionsFor('mfa');
import { newTotpSecret, otpauthUrl, verifyTotp } from './totp';
import { AuthEventAction, TwoFactorMethod, UserAuthEvent, UserTrustedDevice, UserTwoFactor } from './two-factor.entity';

/** معلومات الجهاز الذي جاء منه الطلب (للسجل وقائمة الأجهزة) */
export interface ClientInfo { ip?: string | null; userAgent?: string | null }

/** الرد على الدخول بكلمة مرور صحيحة لحساب فعّل التحقق بخطوتين */
export interface TwoFactorChallenge {
  token: string;
  method: TwoFactorMethod;
  /** آخر أرقام الجوال للرسائل النصية */
  phoneHint: string | null;
  /** سبب تعذر إرسال الرسالة النصية (فيستخدم المستخدم رمز استعادة) */
  smsProblem: string | null;
}

const CHALLENGE_MINUTES = 10;
const SMS_CODE_MINUTES = 5;
const SMS_RESEND_SECONDS = 60;
const SMS_PER_HOUR = 5;
const MAX_FAILURES = 5;
const LOCK_MINUTES = 15;
const RECOVERY_COUNT = 10;
export const TRUST_DAYS = 30;
const MAX_DEVICE_TOKENS = 5;
const EVENTS_KEEP_DAYS = 180;
const RECOVERY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

const WRONG_CODE = 'الرمز غير صحيح أو انتهت صلاحيته';

/** مفتاح ثابت للخزنة: من ZATCA_KEY_SECRET (لا يُغيَّر) وإلا JWT_SECRET، بتسمية مستقلة عن خزنة الرسائل والفوترة */
function baseKey(label: string) {
  const base = process.env.ZATCA_KEY_SECRET || process.env.JWT_SECRET;
  if (!base) throw new Error('JWT_SECRET must be set');
  return createHmac('sha256', createHash('sha256').update(base).digest()).update(label).digest();
}

/** hash بمفتاح سري (رموز الاستعادة ورمز الرسالة ورمز الجهاز): لا تُفيد نسخة من القاعدة وحدها في تخمينها */
const keyedHash = (value: string) => createHmac('sha256', baseKey('sanabel:2fa:hash')).update(value).digest('hex');

function seal(plain: string, userId: string) {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', baseKey('sanabel:2fa:vault'), iv, { authTagLength: 16 });
  c.setAAD(Buffer.from(`sanabel:2fa:${userId}`));
  const ct = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return `v1:${iv.toString('base64')}:${c.getAuthTag().toString('base64')}:${ct.toString('base64')}`;
}

function unseal(sealed: string, userId: string) {
  const [v, iv, tag, ct] = sealed.split(':');
  if (v !== 'v1' || !iv || !tag || !ct) throw new Error('unknown vault format');
  const d = createDecipheriv('aes-256-gcm', baseKey('sanabel:2fa:vault'), Buffer.from(iv, 'base64'), { authTagLength: 16 });
  d.setAAD(Buffer.from(`sanabel:2fa:${userId}`));
  d.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([d.update(Buffer.from(ct, 'base64')), d.final()]).toString('utf8');
}

/** نتيجة UPDATE ... RETURNING من db.query (صفوف، أو [صفوف، عدد]) */
const rowsOf = <T>(res: unknown): T[] => (Array.isArray(res) && Array.isArray(res[0]) ? res[0] : (res as T[])) as T[];

/** الرمز كما كتبه المستخدم: أرقام عربية أو مسافات أو شرطة */
const normalizeCode = (raw: string) => toLatinDigits(raw ?? '').replace(/[\s\-‎‏]/g, '').toUpperCase();

function newRecoveryCode() {
  const pick = () => Array.from({ length: 5 }, () => RECOVERY_ALPHABET[randomInt(RECOVERY_ALPHABET.length)]).join('');
  return `${pick()}-${pick()}`;
}

/** اسم مختصر للجهاز من بيانات المتصفح: «Chrome على Windows» */
export function deviceLabel(ua: string | null | undefined): string {
  const s = ua ?? '';
  const browser = /Edg\//.test(s) ? 'Edge' : /SamsungBrowser/.test(s) ? 'Samsung Internet' : /OPR\/|Opera/.test(s) ? 'Opera'
    : /Firefox\//.test(s) ? 'Firefox' : /Chrome\/|CriOS/.test(s) ? 'Chrome' : /Safari\//.test(s) ? 'Safari' : 'متصفح';
  const os = /iPhone/.test(s) ? 'iPhone' : /iPad/.test(s) ? 'iPad' : /Android/.test(s) ? 'Android' : /Windows/.test(s) ? 'Windows'
    : /Mac OS X|Macintosh/.test(s) ? 'Mac' : /Linux/.test(s) ? 'Linux' : 'جهاز غير معروف';
  return `${browser} على ${os}`;
}

/**
 * التحقق بخطوتين: اختياري لكل مستخدم (تطبيق الرموز أو رسالة نصية عبر مزود الشركة)، مع رموز استعادة وأجهزة موثوقة.
 * - لا يتغير دخول من لم يفعّله.
 * - خمس محاولات خاطئة تقفل التحقق للحساب 15 دقيقة.
 * - مدير الجمعية يلغيه لموظف فقد جواله، ومالك المنصة لمدير الجمعية ولفريق المنصة.
 */
@Injectable()
export class TwoFactorService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger('TwoFactor');
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly db: DataSource,
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
    private readonly messaging: MessagingService,
  ) {}

  /** سجل الدخول يحفظ عناوين IP (بيانات شخصية): يُحذف ما مضى عليه أكثر من 180 يومًا، مرة كل يوم */
  onApplicationBootstrap() {
    if (process.env.JEST_WORKER_ID) return;
    const purge = () => this.purgeOldEvents().catch((e) => this.logger.warn(`auth events purge failed: ${(e as Error).message}`));
    this.timer = setInterval(purge, 86400_000);
    this.timer.unref();
    setTimeout(purge, 60_000).unref();
  }

  onApplicationShutdown() {
    if (this.timer) clearInterval(this.timer);
  }

  async purgeOldEvents(days = EVENTS_KEEP_DAYS) {
    await this.db.query(`DELETE FROM user_auth_events WHERE created_at < now() - make_interval(days => $1)`, [days]);
    await this.db.query(`DELETE FROM user_trusted_devices WHERE expires_at < now() - make_interval(days => $1) OR revoked_at < now() - make_interval(days => $1)`, [days]);
  }

  /** تغيير كلمة المرور أو إصدار كلمة مؤقتة: تُلغى الأجهزة الموثوقة فيُطلب الرمز في الدخول القادم */
  async revokeDevicesAfterPasswordChange(userId: string, em = this.db.manager) {
    await em.query(
      `UPDATE user_trusted_devices SET revoked_at = now(), revoked_by_name = 'تغيير كلمة المرور' WHERE user_id = $1 AND revoked_at IS NULL`, [userId],
    );
  }

  private get rows() {
    return this.db.getRepository(UserTwoFactor);
  }

  private get devices() {
    return this.db.getRepository(UserTrustedDevice);
  }

  /** مفتاح توقيع رمز التحدي: مشتق من JWT_SECRET بنوع مستقل (mfa) فلا يصلح جلسةً ولا رمز بوابة */
  private challengeSecret() {
    return challengeOptions(this.config).secret;
  }

  /** التحقق المفعّل للمستخدم (null = غير مفعّل) */
  enabledFor(userId: string) {
    return this.rows.findOne({ where: { userId, enabledAt: MoreThan(new Date(0)) } });
  }

  // ---------------- السجل ----------------

  async log(userId: string, action: AuthEventAction, extra: { detail?: string | null; client?: ClientInfo; by?: { id: string | null; name: string } } = {}) {
    try {
      await this.db.getRepository(UserAuthEvent).insert({
        userId, action, detail: extra.detail?.slice(0, 200) ?? null,
        device: extra.client ? deviceLabel(extra.client.userAgent) : null, ip: extra.client?.ip?.slice(0, 64) ?? null,
        byUserId: extra.by?.id ?? null, byName: extra.by?.name.slice(0, 200) ?? null,
      });
    } catch (e) {
      // السجل لا يعطل الدخول أبدًا
      this.logger.warn(`auth event ${action} not recorded: ${(e as Error).message}`);
    }
  }

  // ---------------- الدخول ----------------

  /**
   * بعد كلمة مرور صحيحة: null إن لم يلزم رمز (التحقق غير مفعّل أو الجهاز موثوق)، وإلا تحدٍّ يُكمله المستخدم بالرمز.
   */
  async challengeFor(user: { id: string; organizationId: string | null }, deviceTokens: string[] | undefined, client: ClientInfo): Promise<TwoFactorChallenge | null> {
    const tf = await this.enabledFor(user.id);
    if (!tf) return null;
    if (await this.useTrustedDevice(user.id, deviceTokens)) {
      await this.log(user.id, 'login_trusted_device', { client });
      return null;
    }
    let smsProblem: string | null = null;
    if (tf.method === 'sms') smsProblem = await this.sendSmsCode(tf, user.organizationId, false);
    const token = await this.jwt.signAsync({ sub: user.id, typ: 'mfa' }, { secret: this.challengeSecret(), expiresIn: `${CHALLENGE_MINUTES}m` });
    return { token, method: tf.method, phoneHint: tf.phone ? tf.phone.slice(-3) : null, smsProblem };
  }

  private async challengeUser(token: string) {
    let payload: { sub?: string; typ?: string };
    try {
      payload = await this.jwt.verifyAsync(token, { secret: this.challengeSecret() });
    } catch {
      throw new UnauthorizedException('انتهت مهلة إدخال الرمز. سجّل الدخول مرة أخرى');
    }
    if (payload.typ !== 'mfa' || !payload.sub) throw new UnauthorizedException('انتهت مهلة إدخال الرمز. سجّل الدخول مرة أخرى');
    const user = await this.db.getRepository(User).findOne({ where: { id: payload.sub } });
    const tf = user ? await this.enabledFor(user.id) : null;
    if (!user || !tf) throw new UnauthorizedException('انتهت مهلة إدخال الرمز. سجّل الدخول مرة أخرى');
    return { user, tf };
  }

  /** إكمال الدخول بالرمز. يعيد المستخدم ورمز الجهاز الموثوق إن طلب «تذكّر هذا الجهاز» */
  async completeLogin(token: string, code: string, remember: boolean, client: ClientInfo) {
    const { user, tf } = await this.challengeUser(token);
    const how = await this.checkCode(tf, code, client);
    let deviceToken: string | null = null;
    if (remember) deviceToken = await this.trustDevice(user.id, client);
    return { userId: user.id, deviceToken, usedRecovery: how === 'recovery' };
  }

  /** إعادة إرسال رمز الرسالة النصية أثناء الدخول */
  async resendLogin(token: string) {
    const { user, tf } = await this.challengeUser(token);
    if (tf.method !== 'sms') throw new BadRequestException('طريقة التحقق لهذا الحساب تطبيق الرموز، فلا تُرسل رسالة');
    const problem = await this.sendSmsCode(tf, user.organizationId, true);
    if (problem) throw new BadRequestException(problem);
    return { phoneHint: tf.phone?.slice(-3) ?? null };
  }

  // ---------------- الرموز ----------------

  /** يتحقق من الرمز (تطبيق أو رسالة أو رمز استعادة) مع قفل مؤقت بعد خمس محاولات خاطئة */
  private async checkCode(tf: UserTwoFactor, raw: string, client: ClientInfo, pending = false): Promise<'code' | 'recovery'> {
    // تُحجز المحاولة قبل فحص الرمز (ذرّيًا)، فلا تتجاوز الطلبات المتزامنة حد المحاولات الخمس
    const claimed = rowsOf<{ failed_attempts: number }>(await this.db.query(
      `UPDATE user_two_factor SET failed_attempts = failed_attempts + 1, updated_at = now()
        WHERE user_id = $1 AND failed_attempts < $2 AND (locked_until IS NULL OR locked_until <= now())
        RETURNING failed_attempts`,
      [tf.userId, MAX_FAILURES],
    ));
    if (!claimed.length) {
      throw new ForbiddenException('أُوقف إدخال الرمز مؤقتًا بعد محاولات خاطئة متكررة. حاول بعد 15 دقيقة');
    }
    const attempt = claimed[0].failed_attempts;
    const code = normalizeCode(raw);
    let ok: 'code' | 'recovery' | null = null;
    if (/^\d{6}$/.test(code)) {
      ok = (tf.method === 'totp' ? await this.checkTotp(tf.userId, code) : await this.checkSms(tf.userId, code)) ? 'code' : null;
    } else if (!pending && /^[A-Z0-9]{10}$/.test(code)) {
      ok = (await this.useRecovery(tf.userId, `${code.slice(0, 5)}-${code.slice(5)}`)) ? 'recovery' : null;
    }
    if (!ok) {
      if (attempt >= MAX_FAILURES) {
        await this.rows.update({ userId: tf.userId }, { failedAttempts: 0, lockedUntil: new Date(Date.now() + LOCK_MINUTES * 60_000) });
        await this.log(tf.userId, 'two_factor_locked', { client, detail: `${MAX_FAILURES} محاولات خاطئة` });
      } else {
        await this.log(tf.userId, 'two_factor_failed', { client });
      }
      throw new UnauthorizedException(WRONG_CODE);
    }
    await this.rows.update({ userId: tf.userId }, { failedAttempts: 0, lockedUntil: null });
    if (ok === 'recovery') {
      const left = await this.recoveryLeft(tf.userId);
      await this.log(tf.userId, 'recovery_used', { client, detail: `بقي ${left} من رموز الاستعادة` });
    }
    return ok;
  }

  private async checkTotp(userId: string, code: string) {
    const row = await this.rows.findOne({ where: { userId }, select: { userId: true, totpSecret: true, lastTotpStep: true } });
    if (!row?.totpSecret) return false;
    let secret: string;
    try {
      secret = unseal(row.totpSecret, userId);
    } catch {
      return false;
    }
    const step = verifyTotp(secret, code);
    if (step === null) return false;
    // ذرّي: الخطوة نفسها لا تُقبل مرتين ولو وصل طلبان معًا
    const res = await this.db.query(
      `UPDATE user_two_factor SET last_totp_step = $2 WHERE user_id = $1 AND (last_totp_step IS NULL OR last_totp_step < $2) RETURNING user_id`,
      [userId, step],
    );
    return rowsOf(res).length > 0;
  }

  private async checkSms(userId: string, code: string) {
    const res = await this.db.query(
      `UPDATE user_two_factor SET sms_code_hash = NULL, sms_code_expires_at = NULL
        WHERE user_id = $1 AND sms_code_hash = $2 AND sms_code_expires_at > now() RETURNING user_id`,
      [userId, keyedHash(`sms:${userId}:${code}`)],
    );
    return rowsOf(res).length > 0;
  }

  private async useRecovery(userId: string, code: string) {
    const h = keyedHash(`rc:${userId}:${code}`);
    const res = await this.db.query(
      `UPDATE user_two_factor SET recovery_codes = recovery_codes - $2::text WHERE user_id = $1 AND recovery_codes ? $2::text RETURNING user_id`,
      [userId, h],
    );
    return rowsOf(res).length > 0;
  }

  private async recoveryLeft(userId: string) {
    const [r] = await this.db.query(`SELECT jsonb_array_length(recovery_codes) AS n FROM user_two_factor WHERE user_id = $1`, [userId]);
    return Number(r?.n ?? 0);
  }

  private async newRecoveryCodes(userId: string) {
    const codes = Array.from({ length: RECOVERY_COUNT }, newRecoveryCode);
    await this.db.query(`UPDATE user_two_factor SET recovery_codes = $2::jsonb WHERE user_id = $1`, [userId, JSON.stringify(codes.map((c) => keyedHash(`rc:${userId}:${c}`)))]);
    return codes;
  }

  /**
   * يرسل رمز الرسالة النصية عبر مزود الشركة. يعيد سبب التعذر (أو null عند الإرسال).
   * دقيقة على الأقل بين رسالتين، وخمس رسائل في الساعة لكل حساب (حماية لرصيد الشركة).
   */
  private async sendSmsCode(tf: UserTwoFactor, org: string | null, manual: boolean): Promise<string | null> {
    if (!org || !tf.phone) return 'الرسائل النصية غير متاحة لهذا الحساب. استخدم رمز استعادة';
    const now = Date.now();
    if (tf.smsSentAt && now - tf.smsSentAt.getTime() < SMS_RESEND_SECONDS * 1000) {
      return manual ? 'انتظر دقيقة قبل طلب رسالة جديدة' : null;
    }
    const windowFresh = tf.smsWindowStart && now - tf.smsWindowStart.getTime() < 3600_000;
    if (windowFresh && tf.smsWindowCount >= SMS_PER_HOUR) return 'وصلت إلى حد الرسائل في الساعة. حاول لاحقًا أو استخدم رمز استعادة';
    const problem = await this.messaging.smsProblem(org);
    if (problem) {
      this.logger.warn(`2FA SMS unavailable for org ${org}: ${problem}`);
      return 'تعذر إرسال الرسالة النصية الآن لأن إعدادات الرسائل في الشركة غير مكتملة. استخدم رمز استعادة، أو اطلب من مدير النظام';
    }
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    await this.db.query(
      `UPDATE user_two_factor SET sms_code_hash = $2, sms_code_expires_at = $3, sms_sent_at = now(),
              sms_window_start = CASE WHEN $4 THEN sms_window_start ELSE now() END,
              sms_window_count = CASE WHEN $4 THEN sms_window_count + 1 ELSE 1 END
        WHERE user_id = $1`,
      [tf.userId, keyedHash(`sms:${tf.userId}:${code}`), new Date(now + SMS_CODE_MINUTES * 60_000), !!windowFresh],
    );
    const queued = await this.messaging.queue({
      organizationId: org, channel: 'sms', to: tf.phone, kind: 'two_factor', sensitive: true,
      body: `رمز الدخول إلى نظام رعاية وطن: ${code}\nصالح ${SMS_CODE_MINUTES} دقائق. لا تشاركه مع أحد.`,
    });
    if (!queued || queued.status === 'skipped') return 'تعذر إرسال الرسالة النصية. استخدم رمز استعادة، أو اطلب من مدير النظام';
    return null;
  }

  // ---------------- الأجهزة الموثوقة ----------------

  private async useTrustedDevice(userId: string, tokens: string[] | undefined) {
    const list = (tokens ?? []).filter((t) => typeof t === 'string' && t.length >= 40 && t.length <= 64).slice(0, MAX_DEVICE_TOKENS);
    if (!list.length) return false;
    const found = await this.devices.findOne({
      where: { userId, tokenHash: In(list.map((t) => keyedHash(`dev:${t}`))), revokedAt: IsNull(), expiresAt: MoreThan(new Date()) },
    });
    if (!found) return false;
    await this.devices.update({ id: found.id }, { lastUsedAt: new Date() });
    return true;
  }

  private async trustDevice(userId: string, client: ClientInfo) {
    const token = randomBytes(32).toString('base64url');
    await this.devices.insert({
      userId, tokenHash: keyedHash(`dev:${token}`), label: deviceLabel(client.userAgent), ip: client.ip?.slice(0, 64) ?? null,
      expiresAt: new Date(Date.now() + TRUST_DAYS * 86400_000), lastUsedAt: new Date(),
    });
    await this.log(userId, 'device_trusted', { client });
    return token;
  }

  private async revokeAllDevices(userId: string, byName: string) {
    await this.devices.update({ userId, revokedAt: IsNull() }, { revokedAt: new Date(), revokedByName: byName.slice(0, 200) });
  }

  private async activeDevices(userId: string) {
    const rows = await this.devices.find({
      where: { userId, revokedAt: IsNull(), expiresAt: MoreThan(new Date()) }, order: { lastUsedAt: 'DESC' }, take: 50,
    });
    return rows.map((d) => ({ id: d.id, label: d.label, ip: d.ip, createdAt: d.createdAt, lastUsedAt: d.lastUsedAt, expiresAt: d.expiresAt }));
  }

  private async revokeDevice(userId: string, deviceId: string, by: { id: string; name: string }, client?: ClientInfo) {
    const res = await this.devices.update({ id: deviceId, userId, revokedAt: IsNull() }, { revokedAt: new Date(), revokedByName: by.name.slice(0, 200) });
    if (!res.affected) throw new NotFoundException('الجهاز غير موجود');
    await this.log(userId, 'device_revoked', { by, client });
  }

  private async recentEvents(userId: string) {
    const rows = await this.db.getRepository(UserAuthEvent).find({ where: { userId }, order: { createdAt: 'DESC' }, take: 30 });
    return rows.map((e) => ({ id: e.id, action: e.action, detail: e.detail, device: e.device, ip: e.ip, byName: e.byName, createdAt: e.createdAt }));
  }

  // ---------------- المستخدم لنفسه ----------------

  private async checkPassword(userId: string, password: string) {
    const u = await this.db.getRepository(User).findOne({ where: { id: userId }, select: { id: true, passwordHash: true } });
    if (!u || !(await bcrypt.compare(password ?? '', u.passwordHash))) throw new BadRequestException('كلمة المرور غير صحيحة');
  }

  /** حالة التحقق بخطوتين للمستخدم وأجهزته وسجل دخوله */
  async status(user: AuthUser) {
    const tf = await this.rows.findOne({ where: { userId: user.id } });
    const enabled = !!tf?.enabledAt;
    const smsProblem = user.organizationId ? await this.messaging.smsProblem(user.organizationId) : 'الرسائل النصية متاحة لموظفي الجمعيات فقط';
    return {
      enabled,
      method: enabled ? tf!.method : null,
      phoneHint: enabled && tf!.phone ? maskPhone(tf!.phone) : null,
      enabledAt: tf?.enabledAt ?? null,
      recoveryLeft: enabled ? await this.recoveryLeft(user.id) : 0,
      smsAvailable: !smsProblem,
      smsProblem,
      devices: await this.activeDevices(user.id),
      events: await this.recentEvents(user.id),
    };
  }

  /** الخطوة الأولى للتفعيل: يُنشئ سرًا جديدًا (تطبيق) أو يرسل رمزًا للجوال (رسالة). لا يتغير الدخول حتى التأكيد */
  async setup(user: AuthUser, dto: { method: TwoFactorMethod; password: string; phone?: string }) {
    await this.checkPassword(user.id, dto.password);
    const existing = await this.rows.findOne({ where: { userId: user.id } });
    if (existing?.enabledAt) throw new BadRequestException('التحقق بخطوتين مفعّل. ألغِه أولًا إن أردت تغيير الطريقة');
    if (existing) await this.rows.delete({ userId: user.id });

    if (dto.method === 'totp') {
      const secret = newTotpSecret();
      await this.rows.insert({ userId: user.id, method: 'totp', totpSecret: seal(secret, user.id) });
      const url = otpauthUrl(secret, user.username ?? user.email, user.organizationName ? `Sanabel ${user.organizationSlug ?? ''}`.trim() : 'Sanabel');
      return { method: 'totp' as const, secret, otpauthUrl: url, qr: await QRCode.toDataURL(url, { margin: 1, width: 220 }) };
    }

    if (!user.organizationId) throw new BadRequestException('الرسائل النصية متاحة لموظفي الجمعيات فقط. استخدم تطبيق الرموز');
    const problem = await this.messaging.smsProblem(user.organizationId);
    if (problem) throw new BadRequestException(`لا يمكن استخدام الرسائل النصية الآن: ${problem}. اطلب من مدير النظام ضبطها، أو استخدم تطبيق الرموز`);
    const phone = toIntlPhone(dto.phone);
    if (!phone || !phone.startsWith('966')) throw new BadRequestException('اكتب رقم جوال سعودي صحيح يبدأ بـ 05');
    await this.rows.insert({ userId: user.id, method: 'sms', phone });
    const tf = await this.rows.findOneOrFail({ where: { userId: user.id } });
    const sendProblem = await this.sendSmsCode(tf, user.organizationId, true);
    if (sendProblem) throw new BadRequestException(sendProblem);
    return { method: 'sms' as const, phoneHint: maskPhone(phone) };
  }

  /** إعادة إرسال رمز التفعيل بالرسالة النصية */
  async resendSetup(user: AuthUser) {
    const tf = await this.rows.findOne({ where: { userId: user.id } });
    if (!tf || tf.enabledAt || tf.method !== 'sms') throw new BadRequestException('ابدأ التفعيل من جديد');
    const problem = await this.sendSmsCode(tf, user.organizationId, true);
    if (problem) throw new BadRequestException(problem);
    return { phoneHint: tf.phone ? maskPhone(tf.phone) : null };
  }

  /** تأكيد التفعيل بأول رمز صحيح، ويعيد رموز الاستعادة مرة واحدة */
  async enable(user: AuthUser, code: string, client: ClientInfo) {
    const tf = await this.rows.findOne({ where: { userId: user.id } });
    if (!tf) throw new BadRequestException('ابدأ التفعيل أولًا');
    if (tf.enabledAt) throw new BadRequestException('التحقق بخطوتين مفعّل بالفعل');
    await this.checkCode(tf, code, client, true);
    await this.rows.update({ userId: user.id }, { enabledAt: new Date() });
    const recoveryCodes = await this.newRecoveryCodes(user.id);
    await this.log(user.id, 'two_factor_enabled', { client, detail: tf.method === 'totp' ? 'تطبيق الرموز' : 'رسالة نصية', by: { id: user.id, name: user.fullName } });
    return { recoveryCodes };
  }

  /** إلغاء التحقق من صاحب الحساب: بكلمة المرور ورمز حالي أو رمز استعادة */
  async disable(user: AuthUser, password: string, code: string, client: ClientInfo) {
    await this.checkPassword(user.id, password);
    const tf = await this.enabledFor(user.id);
    if (!tf) {
      await this.rows.delete({ userId: user.id });
      return { ok: true };
    }
    await this.checkCode(tf, code, client);
    await this.rows.delete({ userId: user.id });
    await this.revokeAllDevices(user.id, user.fullName);
    await this.log(user.id, 'two_factor_disabled', { client, by: { id: user.id, name: user.fullName } });
    return { ok: true };
  }

  /** رمز جديد لإلغاء التحقق برسالة نصية (حين لا يتذكر المستخدم رمزًا) */
  async sendDisableCode(user: AuthUser) {
    const tf = await this.enabledFor(user.id);
    if (!tf || tf.method !== 'sms') throw new BadRequestException('طريقة التحقق لهذا الحساب تطبيق الرموز');
    const problem = await this.sendSmsCode(tf, user.organizationId, true);
    if (problem) throw new BadRequestException(problem);
    return { phoneHint: tf.phone ? maskPhone(tf.phone) : null };
  }

  /** رموز استعادة جديدة (تُلغى القديمة كلها) */
  async regenerate(user: AuthUser, password: string, client: ClientInfo) {
    await this.checkPassword(user.id, password);
    if (!(await this.enabledFor(user.id))) throw new BadRequestException('التحقق بخطوتين غير مفعّل');
    const recoveryCodes = await this.newRecoveryCodes(user.id);
    await this.log(user.id, 'recovery_regenerated', { client, by: { id: user.id, name: user.fullName } });
    return { recoveryCodes };
  }

  async revokeOwnDevice(user: AuthUser, deviceId: string, client: ClientInfo) {
    await this.revokeDevice(user.id, deviceId, { id: user.id, name: user.fullName }, client);
    return { ok: true };
  }

  // ---------------- المسؤولون (مدير الجمعية، ومالك المنصة) ----------------
  // المستدعي يتحقق من نطاق المستخدم (جمعيته) قبل الوصول هنا

  async adminView(userId: string) {
    const tf = await this.rows.findOne({ where: { userId } });
    const enabled = !!tf?.enabledAt;
    return {
      enabled,
      method: enabled ? tf!.method : null,
      phoneHint: enabled && tf!.phone ? maskPhone(tf!.phone) : null,
      enabledAt: tf?.enabledAt ?? null,
      lockedUntil: tf?.lockedUntil && tf.lockedUntil.getTime() > Date.now() ? tf.lockedUntil : null,
      devices: await this.activeDevices(userId),
      events: await this.recentEvents(userId),
    };
  }

  /** إلغاء التحقق بخطوتين لمستخدم فقد جواله، وإلغاء كل أجهزته الموثوقة. يدخل بعدها بكلمة المرور وحدها */
  async adminReset(userId: string, by: { id: string; name: string }, client: ClientInfo) {
    const had = await this.rows.findOne({ where: { userId } });
    await this.rows.delete({ userId });
    await this.revokeAllDevices(userId, by.name);
    await this.log(userId, 'two_factor_reset', { by, client, detail: had?.enabledAt ? null : 'لم يكن مفعّلًا' });
    return { ok: true };
  }

  async adminRevokeDevice(userId: string, deviceId: string, by: { id: string; name: string }, client: ClientInfo) {
    await this.revokeDevice(userId, deviceId, by, client);
    return { ok: true };
  }

  /** من فعّل التحقق بخطوتين من قائمة مستخدمين (لعرض شارة في جدول المستخدمين) */
  async enabledMap(userIds: string[]): Promise<Map<string, TwoFactorMethod>> {
    if (!userIds.length) return new Map();
    const rows = await this.rows.find({ where: { userId: In(userIds), enabledAt: MoreThan(new Date(0)) }, select: { userId: true, method: true } });
    return new Map(rows.map((r) => [r.userId, r.method]));
  }
}
