import { normalizePhone, toLatinDigits } from '../contact-validation';
import { SmsProvider, WaTemplate } from './messaging.entity';

/**
 * محوّلات مزودي الرسائل. عناوين المزودين ثابتة هنا (لا يُرسل النظام لأي عنوان يدخله المستخدم).
 * في الاختبارات (MESSAGING_TRANSPORT=test أو داخل jest) لا يخرج أي طلب للإنترنت: تُحفظ الرسائل في testSent.
 */
export const PROVIDER_URLS = {
  taqnyat: 'https://api.taqnyat.sa/v1/messages',
  msegat: 'https://www.msegat.com/gw/sendsms.php',
  unifonic: 'https://el.cloud.unifonic.com/rest/SMS/messages',
  whatsapp: (phoneNumberId: string) => `https://graph.facebook.com/v21.0/${encodeURIComponent(phoneNumberId)}/messages`,
} as const;

/** خطأ من المزود. permanent = خطأ في الإعدادات أو الرقم لا يفيد معه تكرار المحاولة */
export class ProviderError extends Error {
  constructor(message: string, readonly permanent = false) {
    super(message.slice(0, 480));
  }
}

export interface SmsCredentials { provider: SmsProvider; sender: string; username: string | null; secret: string }
export interface WaCredentials { phoneNumberId: string; token: string }
export interface SendResult { providerMessageId: string | null }

/** رقم دولي بلا + أو null إن لم يكن صالحًا: الجوال السعودي يُوحَّد إلى 9665xxxxxxxx، والدولي يُقبل بـ + أو 00 */
export function toIntlPhone(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const p = normalizePhone(raw);
  if (/^05\d{8}$/.test(p) && !/^05(\d)\1{7}$/.test(p)) return `966${p.slice(1)}`;
  const intl = /^(?:\+|00)([1-9]\d{7,14})$/.exec(toLatinDigits(raw).replace(/[\s\-()‎‏]/g, ''));
  return intl ? intl[1] : null;
}

/** إخفاء أغلب الرقم في السجلات العامة */
export const maskPhone = (p: string) => (p.length > 6 ? `${p.slice(0, 5)}${'•'.repeat(p.length - 8)}${p.slice(-3)}` : p);

/**
 * عدد الرسائل المحتسبة: النص العربي (UCS-2) 70 حرفًا للرسالة الواحدة و67 لكل جزء من الطويلة،
 * والإنجليزي (GSM) 160 و153.
 */
export function smsSegments(text: string) {
  const len = [...text].length;
  if (!len) return 0;
  const gsm = /^[\x20-\x7E\n\r]*$/.test(text);
  const [single, multi] = gsm ? [160, 153] : [70, 67];
  return len <= single ? 1 : Math.ceil(len / multi);
}

/** متغيرات قوالب واتساب لا تقبل الأسطر الجديدة ولا المسافات المتتالية الطويلة */
export const waParam = (s: string) => s.replace(/[\r\n\t]+/g, ' ').replace(/ {4,}/g, '   ').trim().slice(0, 1000);

export function isTestTransport() {
  return process.env.MESSAGING_TRANSPORT === 'test' || !!process.env.JEST_WORKER_ID;
}

export const testSent: { channel: 'sms' | 'whatsapp'; to: string; body?: string; template?: WaTemplate & { params: string[] }; provider: string }[] = [];

async function post(url: string, init: { headers: Record<string, string>; body: string }) {
  let res: Response;
  try {
    res = await fetch(url, { method: 'POST', headers: init.headers, body: init.body, signal: AbortSignal.timeout(20_000), redirect: 'error' });
  } catch (e) {
    throw new ProviderError(`تعذر الاتصال بالمزود: ${(e as Error).message}`);
  }
  const text = await res.text();
  let json: Record<string, unknown> = {};
  try { json = text ? JSON.parse(text) : {}; } catch { json = { raw: text.slice(0, 300) }; }
  return { status: res.status, json };
}

const str = (v: unknown) => (v === undefined || v === null ? '' : String(v));
const authStatus = (s: number) => s === 401 || s === 403;

export async function sendSms(c: SmsCredentials, to: string, body: string): Promise<SendResult> {
  if (isTestTransport()) {
    if (c.secret === 'fail-auth') throw new ProviderError('رفض المزود مفتاح الحساب', true);
    testSent.push({ channel: 'sms', to, body, provider: c.provider });
    return { providerMessageId: `test-${testSent.length}` };
  }
  if (c.provider === 'taqnyat') {
    const r = await post(PROVIDER_URLS.taqnyat, {
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${c.secret}` },
      body: JSON.stringify({ recipients: [to], body, sender: c.sender }),
    });
    if (r.status >= 200 && r.status < 300) return { providerMessageId: str(r.json.messageId) || null };
    throw new ProviderError(`تقنيات: ${str(r.json.message) || `رمز ${r.status}`}`, authStatus(r.status) || r.status === 400);
  }
  if (c.provider === 'msegat') {
    const r = await post(PROVIDER_URLS.msegat, {
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userName: c.username ?? '', numbers: to, userSender: c.sender, apiKey: c.secret, msg: body, msgEncoding: 'UTF8' }),
    });
    const code = str(r.json.code);
    if (code === '1' || code === 'M0000') return { providerMessageId: str(r.json.id) || null };
    // M0002 و1010 وما شابه: بيانات الحساب أو المرسل غير صحيحة
    throw new ProviderError(`Msegat: ${str(r.json.message) || `رمز ${code || r.status}`}`, /^(M000[1-9]|10\d\d)$/.test(code) || authStatus(r.status));
  }
  const form = new URLSearchParams({ AppSid: c.secret, SenderID: c.sender, Body: body, Recipient: to, responseType: 'JSON' });
  const r = await post(PROVIDER_URLS.unifonic, { headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: form.toString() });
  if (r.json.success === true || r.json.success === 'true') {
    const data = (r.json.data ?? {}) as Record<string, unknown>;
    return { providerMessageId: str(data.MessageID) || null };
  }
  throw new ProviderError(`يونيفونك: ${str(r.json.message) || `رمز ${str(r.json.errorCode) || r.status}`}`, authStatus(r.status) || str(r.json.errorCode).startsWith('ER-0'));
}

export async function sendWhatsapp(c: WaCredentials, to: string, template: WaTemplate & { params: string[] }): Promise<SendResult> {
  if (isTestTransport()) {
    if (c.token === 'fail-auth') throw new ProviderError('رفض واتساب رمز الوصول', true);
    testSent.push({ channel: 'whatsapp', to, template, provider: 'whatsapp' });
    return { providerMessageId: `wamid.test-${testSent.length}` };
  }
  const payload = {
    messaging_product: 'whatsapp', recipient_type: 'individual', to, type: 'template',
    template: {
      name: template.name, language: { code: template.language },
      ...(template.params.length ? { components: [{ type: 'body', parameters: template.params.map((t) => ({ type: 'text', text: waParam(t) })) }] } : {}),
    },
  };
  const r = await post(PROVIDER_URLS.whatsapp(c.phoneNumberId), {
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${c.token}` },
    body: JSON.stringify(payload),
  });
  if (r.status >= 200 && r.status < 300) {
    const msgs = (r.json.messages ?? []) as { id?: string }[];
    return { providerMessageId: msgs[0]?.id ?? null };
  }
  const err = (r.json.error ?? {}) as { message?: string; code?: number };
  // 190 رمز منتهي، 132xxx مشكلة في القالب، 131030 رقم غير مسموح في وضع التجربة
  const permanent = authStatus(r.status) || err.code === 190 || (err.code !== undefined && (String(err.code).startsWith('132') || err.code === 131030 || err.code === 100));
  throw new ProviderError(`واتساب: ${err.message ?? `رمز ${r.status}`}`, permanent);
}
