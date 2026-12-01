import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from 'crypto';

/**
 * تشفير أسرار مزودي الرسائل (AES-256-GCM) قبل حفظها.
 * المفتاح يُشتق من ZATCA_KEY_SECRET الموجود على السيرفر (مفتاح خزنة ثابت لا يُغيَّر)، وإلا من JWT_SECRET،
 * مع تسمية مستقلة فلا يتطابق مع مفتاح خزنة الفوترة. فلا يلزم متغير جديد في ملف .env.
 * التشفير مربوط بالجمعية: لا يصلح سر جمعية إن نُقل إلى صف جمعية أخرى.
 */
function vaultKey() {
  const base = process.env.ZATCA_KEY_SECRET || process.env.JWT_SECRET;
  if (!base) throw new Error('JWT_SECRET must be set');
  return createHmac('sha256', createHash('sha256').update(base).digest()).update('sanabel:messaging:vault').digest();
}

const aad = (org: string) => Buffer.from(`sanabel:messaging:${org}`);

export function sealSecret(plain: string, org: string) {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', vaultKey(), iv, { authTagLength: 16 });
  c.setAAD(aad(org));
  const ct = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return `v1:${iv.toString('base64')}:${c.getAuthTag().toString('base64')}:${ct.toString('base64')}`;
}

export function unsealSecret(sealed: string, org: string) {
  const [v, iv, tag, ct] = sealed.split(':');
  if (v !== 'v1' || !iv || !tag || !ct) throw new Error('unknown vault format');
  const tagBuf = Buffer.from(tag, 'base64');
  if (tagBuf.length !== 16) throw new Error('invalid vault tag');
  const d = createDecipheriv('aes-256-gcm', vaultKey(), Buffer.from(iv, 'base64'), { authTagLength: 16 });
  d.setAAD(aad(org));
  d.setAuthTag(tagBuf);
  return Buffer.concat([d.update(Buffer.from(ct, 'base64')), d.final()]).toString('utf8');
}

/** آخر 4 خانات من السر للعرض فقط */
export const secretHint = (s: string) => (s.length > 8 ? s.slice(-4) : '');
