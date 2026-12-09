import { createHmac, randomBytes, timingSafeEqual } from 'crypto';

/**
 * رموز تطبيقات التحقق (RFC 6238 / RFC 4226): HMAC-SHA1، ست خانات، كل 30 ثانية.
 * تعمل مع Google Authenticator وMicrosoft Authenticator وغيرهما، بلا مكتبة خارجية.
 */
const STEP_SECONDS = 30;
const DIGITS = 6;
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Encode(buf: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(s: string): Buffer {
  const clean = s.replace(/[\s=-]/g, '').toUpperCase();
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const idx = B32.indexOf(ch);
    if (idx < 0) throw new Error('invalid base32');
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** سر جديد بطول 160 بت (المعتاد في تطبيقات الرموز) */
export const newTotpSecret = () => base32Encode(randomBytes(20));

export const currentStep = (now = Date.now()) => Math.floor(now / 1000 / STEP_SECONDS);

export function hotp(secret: Buffer, counter: number): string {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const h = createHmac('sha1', secret).update(msg).digest();
  const offset = h[h.length - 1] & 0xf;
  const code = ((h[offset] & 0x7f) << 24) | (h[offset + 1] << 16) | (h[offset + 2] << 8) | h[offset + 3];
  return String(code % 10 ** DIGITS).padStart(DIGITS, '0');
}

export const totpAt = (secretB32: string, step: number) => hotp(base32Decode(secretB32), step);

/**
 * يتحقق من الرمز في الخطوة الحالية وخطوة قبلها وبعدها (فرق ساعة الجوال حتى 30 ثانية).
 * يعيد رقم الخطوة المطابقة (ليُمنع استعمالها مرة ثانية)، أو null.
 */
export function verifyTotp(secretB32: string, code: string, now = Date.now(), window = 1): number | null {
  if (!/^\d{6}$/.test(code)) return null;
  const key = base32Decode(secretB32);
  const step = currentStep(now);
  let match: number | null = null;
  for (let i = -window; i <= window; i++) {
    const candidate = Buffer.from(hotp(key, step + i));
    if (timingSafeEqual(candidate, Buffer.from(code)) && match === null) match = step + i;
  }
  return match;
}

/** رابط otpauth يُعرض رمز QR ليقرأه تطبيق الرموز */
export function otpauthUrl(secretB32: string, account: string, issuer = 'Sanabel') {
  const label = encodeURIComponent(`${issuer}:${account}`);
  return `otpauth://totp/${label}?secret=${secretB32}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=${DIGITS}&period=${STEP_SECONDS}`;
}
