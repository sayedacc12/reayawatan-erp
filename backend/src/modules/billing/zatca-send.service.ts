import { BadRequestException, ConflictException, Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { docCode, logEntry } from './billing-core.service';
import { BlDocument, BlZatca, DOC_KINDS, ZATCA_SEND_STATUS, ZatcaEnv, ZatcaResponse, ZatcaSendStatus } from './entities/billing.entity';
import { SubmitResult, ZatcaApi } from './einvoice/zatca-api';
import { unseal } from './einvoice/zatca-crypto';

const SWEEP_EVERY_MS = 5 * 60_000;
const BATCH = 50;
/** ساعات الإبلاغ النظامية عن المبسطة */
const REPORT_HOURS = 24;

type Outcome = { kind: 'cleared' | 'reported' | 'rejected' | 'retry'; response: ZatcaResponse; clearedXml?: string };

/** رد المنصة على تخليص الفاتورة الضريبية عند إصدارها: لا تصدر، ويبقى السبب في سجل المستند */
export class ZatcaRejection extends BadRequestException {
  constructor(readonly reasons: string[], readonly unavailable: boolean) {
    super(unavailable
      ? `تعذر تخليص الفاتورة من منصة «فاتورة» الآن${reasons.length ? ` (${reasons.join('، ')})` : ''}. الفاتورة الضريبية لا تصدر قبل تخليصها، فأعد الإصدار بعد قليل ليُرسل الملف الموقّع نفسه`
      : `رفضت منصة «فاتورة» المستند: ${reasons.join('، ') || 'دون سبب'}. أعد المستند للتعديل وصحّح البيانات ثم أعد إصداره`);
  }
}

/** صفوف UPDATE ... RETURNING (تأتي من TypeORM على شكل [الصفوف، عدد المتأثر]) */
export const returningRows = <T>(res: unknown): T[] => (Array.isArray(res) && Array.isArray(res[0]) ? res[0] : res) as T[];

const msgs = (list?: { code?: string; message?: string }[]) => (list ?? []).map((m) => [m.code, m.message].filter(Boolean).join(': ')).filter(Boolean).slice(0, 20);

/** رمز QR من ملف الفاتورة (النسخة المختومة من المنصة) */
export function qrFromXml(xml: string) {
  return /<cbc:ID>\s*QR\s*<\/cbc:ID>\s*<cac:Attachment>\s*<cbc:EmbeddedDocumentBinaryObject[^>]*>\s*([A-Za-z0-9+/=]+)\s*</.exec(xml)?.[1] ?? null;
}

/**
 * إرسال المستندات الموقّعة لمنصة «فاتورة» (المرحلة الثالثة):
 * - الفاتورة الضريبية وإشعاراتها: تُوقّع وتُحجز، ثم تُرسل للتخليص خارج أي معاملة، ولا تصدر (ولا يُنشأ قيدها) إلا بعد قبولها،
 *   وتُحفظ النسخة المختومة. عند تعذر الاتصال يُعاد إرسال الملف الموقّع نفسه، فلا تتكرر فاتورة لدى المنصة.
 * - المبسطة وإشعاراتها: تصدر فورًا وتدخل طابور الإبلاغ، ويُعاد الإرسال تلقائيًا كل 5 دقائق حتى يُقبل أو يُرفض،
 *   مع علامة على ما تجاوز 24 ساعة دون إبلاغ.
 * كل إرسال يحجز المستند بتحديث ذري قبل الاتصال بالمنصة، فلا يرسله طلبان معًا، ولا تُفتح معاملة أثناء الاتصال،
 * وتُحفظ النتيجة بتحديث ذري يُلحق بسجل المستند.
 */
@Injectable()
export class ZatcaSender implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger('ZATCA');
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly db: DataSource, private readonly api: ZatcaApi) {}

  onApplicationBootstrap() {
    if (process.env.JEST_WORKER_ID || process.env.ZATCA_WORKER === 'off') return;
    const run = () => this.sweep().catch((e) => this.logger.warn(`ZATCA sweep failed: ${(e as Error).message}`));
    setTimeout(run, 60_000).unref();
    this.timer = setInterval(run, SWEEP_EVERY_MS);
    this.timer.unref();
  }

  onApplicationShutdown() {
    if (this.timer) clearInterval(this.timer);
  }

  /** بيانات الدخول لشهادة الإنتاج في بيئة المستند (لا تُرسل مستندات بيئة إلى أخرى) */
  private async creds(org: string, env: ZatcaEnv | null) {
    const z = await this.db.getRepository(BlZatca).findOne({ where: { organizationId: org } });
    if (!z || z.stage !== 'production' || !z.productionCert || !z.productionSecretEnc || z.env !== env) return null;
    return { env: z.env, token: Buffer.from(z.productionCert).toString('base64'), secret: unseal(z.productionSecretEnc, org) };
  }

  private summarize(r: SubmitResult, status: string | null): ZatcaResponse {
    const v = r.body?.validationResults;
    return { httpStatus: r.status, status: status ?? v?.status ?? null, warnings: msgs(v?.warningMessages), errors: msgs(v?.errorMessages), at: new Date().toISOString() };
  }

  /** إرسال مستند واحد وتفسير رد المنصة */
  private async send(c: { env: ZatcaEnv; token: string; secret: string }, d: Pick<BlDocument, 'docType' | 'invoiceHash' | 'uuid' | 'xml'>): Promise<Outcome> {
    const doc = { invoiceHash: d.invoiceHash!, uuid: d.uuid!, invoice: Buffer.from(d.xml!).toString('base64') };
    if (d.docType === 'standard') {
      const r = await this.api.submit(c.env, 'clearance', c.token, c.secret, doc);
      // 303: أوقفت الهيئة التخليص مؤقتًا، فيُبلّغ عن الفاتورة بدلًا منه
      if (r.status !== 303) {
        const cleared = (r.status === 200 || r.status === 202) && r.body?.clearanceStatus === 'CLEARED';
        if (cleared) {
          const xml = r.body?.clearedInvoice ? Buffer.from(r.body.clearedInvoice, 'base64').toString('utf8') : undefined;
          return { kind: 'cleared', response: this.summarize(r, 'CLEARED'), clearedXml: xml };
        }
        return this.failure(r, r.body?.clearanceStatus ?? null);
      }
    }
    const r = await this.api.submit(c.env, 'reporting', c.token, c.secret, doc);
    if ((r.status === 200 || r.status === 202) && r.body?.reportingStatus === 'REPORTED') return { kind: 'reported', response: this.summarize(r, 'REPORTED') };
    // 409: سبق الإبلاغ عن المستند نفسه (إعادة إرسال بعد انقطاع)
    if (r.status === 409) return { kind: 'reported', response: { ...this.summarize(r, 'REPORTED'), warnings: ['سبق إرسال المستند للمنصة'] } };
    return this.failure(r, r.body?.reportingStatus ?? null);
  }

  private failure(r: SubmitResult, status: string | null): Outcome {
    const response = this.summarize(r, status);
    if (r.status === 400) return { kind: 'rejected', response };
    if (!response.errors.length) {
      response.errors = [r.status === 0 ? 'تعذر الاتصال بالمنصة' : r.status === 401 || r.status === 403 ? 'رفضت المنصة بيانات شهادة الجمعية' : r.status === 429 ? 'طلبات كثيرة على المنصة' : `ردت المنصة برمز ${r.status}`];
    }
    return { kind: 'retry', response };
  }

  /**
   * تخليص فاتورة ضريبية محجوزة (موقّعة وحالتها «جارٍ التخليص») خارج أي معاملة. يُحجز الإرسال بتحديث ذري
   * فلا يرسلها طلبان معًا، ويُرسل الملف الموقّع نفسه في كل محاولة. النتيجة تُحفظ بتحديث ذري، والإصدار والقيد بعدها عند القبول.
   */
  async clearReserved(org: string, id: string, by: string): Promise<Outcome> {
    const claimed = returningRows<{ id: string }>(await this.db.query(
      `UPDATE bl_documents SET zatca_next_at = now() + interval '2 minutes'
        WHERE organization_id = $1 AND id = $2 AND zatca_status = 'clearing' AND (zatca_next_at IS NULL OR zatca_next_at <= now()) RETURNING id`, [org, id]));
    if (!claimed.length) throw new ConflictException('يجري تخليص المستند الآن من طلب آخر. انتظر قليلًا ثم حدّث الصفحة');
    const d = await this.db.getRepository(BlDocument).findOneOrFail({ where: { id, organizationId: org } });
    const c = await this.creds(org, d.signedEnv);
    const out: Outcome = c ? await this.send(c, d).catch((e) => this.unreachable((e as Error).message)) : this.unreachable('الربط مع المنصة غير مكتمل لبيئة هذا المستند');
    // الرفض النهائي يعيد المستند لانتظار الإصدار (يُعاد توقيعه بعد التصحيح)، وتعذر الاتصال يبقيه محجوزًا لإعادة الإرسال
    const status = out.kind === 'cleared' ? 'cleared' : out.kind === 'rejected' ? 'rejected' : 'clearing';
    await this.record(org, id, status, out, by, 'clearing');
    return out;
  }

  private unreachable(msg: string): Outcome {
    return { kind: 'retry', response: { httpStatus: 0, status: null, warnings: [], errors: [msg.slice(0, 300)], at: new Date().toISOString() } };
  }

  /** حفظ نتيجة الإرسال بتحديث ذري واحد (السجل يُلحق ولا يُعاد كتابته)، بشرط أن حالة المستند لم تتغير */
  private async record(org: string, id: string, status: ZatcaSendStatus, out: Outcome, by: string, expect: ZatcaSendStatus) {
    const note = out.kind === 'retry' ? out.response.errors.join('، ') : out.kind === 'rejected' ? out.response.errors.join('، ') : out.response.warnings.join('، ') || null;
    const action = { cleared: 'خُلّص من منصة «فاتورة»', reported: 'أُبلغ عنه لمنصة «فاتورة»', rejected: 'رفضته منصة «فاتورة»', retry: 'تعذر إرساله لمنصة «فاتورة»' }[out.kind];
    const nextAt = out.kind === 'retry' && status === 'pending' ? 'backoff' : null;
    await this.db.query(
      `UPDATE bl_documents SET zatca_status = $3, zatca_response = $4::jsonb, zatca_attempts = zatca_attempts + 1, zatca_sent_at = now(),
              zatca_next_at = CASE WHEN $5::boolean THEN now() + make_interval(mins => LEAST(power(2, zatca_attempts + 1)::int, 60)) ELSE NULL END,
              cleared_xml = COALESCE($6, cleared_xml), qr = COALESCE($7, qr), log = log || $8::jsonb, updated_at = now()
        WHERE organization_id = $1 AND id = $2 AND zatca_status = $9`,
      [org, id, status, JSON.stringify(out.response), nextAt === 'backoff', out.clearedXml ?? null, out.clearedXml ? qrFromXml(out.clearedXml) : null,
        JSON.stringify([logEntry(action, by, note ? note.slice(0, 1000) : null)]), expect]);
  }

  /**
   * إرسال مستند معلق: يُحجز بتحديث ذري (موعده بعد 10 دقائق)، ثم يُرسل خارج أي معاملة، ثم تُحفظ النتيجة.
   * الإرسال اليدوي (force) يتجاوز فترات الانتظار الطويلة فقط، فلا يلتقط مستندًا محجوزًا يُرسل الآن.
   */
  async sendOne(org: string, id: string, force: boolean, by: string) {
    const claimed = returningRows<{ id: string }>(await this.db.query(
      `UPDATE bl_documents SET zatca_next_at = now() + interval '10 minutes'
        WHERE organization_id = $1 AND id = $2 AND zatca_status = 'pending'
          AND (zatca_next_at IS NULL OR zatca_next_at <= now() OR ($3 AND zatca_next_at > now() + interval '10 minutes')) RETURNING id`, [org, id, force]));
    if (!claimed.length) return null;
    const d = await this.db.getRepository(BlDocument).findOneOrFail({ where: { id, organizationId: org } });
    const c = await this.creds(org, d.signedEnv);
    const out: Outcome = c ? await this.send(c, d).catch((e) => this.unreachable((e as Error).message)) : this.unreachable('الربط مع المنصة غير مكتمل لبيئة هذا المستند');
    await this.record(org, id, out.kind === 'retry' ? 'pending' : out.kind, out, by, 'pending');
    return out.kind;
  }

  /** إرسال كل المعلق لجمعية (بترتيب العداد) */
  async sendPending(org: string, force: boolean, by: string) {
    const rows: { id: string }[] = await this.db.query(
      `SELECT id FROM bl_documents WHERE organization_id = $1 AND zatca_status = 'pending'
          AND (zatca_next_at IS NULL OR zatca_next_at <= now() OR ($2 AND zatca_next_at > now() + interval '10 minutes')) ORDER BY icv LIMIT $3`, [org, force, force ? 20 : BATCH]);
    const result: Record<string, number> = {};
    for (const r of rows) {
      const k = await this.sendOne(org, r.id, force, by);
      if (k) result[k] = (result[k] ?? 0) + 1;
    }
    return result;
  }

  /** المرور الدوري على كل الجمعيات التي لديها مستندات معلقة */
  async sweep() {
    const orgs: { organization_id: string }[] = await this.db.query(
      `SELECT DISTINCT organization_id FROM bl_documents WHERE zatca_status = 'pending' AND (zatca_next_at IS NULL OR zatca_next_at <= now())`);
    for (const o of orgs) await this.sendPending(o.organization_id, false, 'النظام').catch((e) => this.logger.warn(`ZATCA send failed for an organization: ${(e as Error).message}`));
  }

  /** لوحة متابعة الإرسال لجمعية */
  async monitor(org: string) {
    const counts: { status: string; n: number }[] = await this.db.query(
      `SELECT zatca_status AS status, COUNT(*)::int AS n FROM bl_documents WHERE organization_id = $1 AND zatca_status IS NOT NULL GROUP BY zatca_status`, [org]);
    const [{ warned, overdue }] = await this.db.query(
      `SELECT COUNT(*) FILTER (WHERE jsonb_array_length(COALESCE(zatca_response->'warnings', '[]'::jsonb)) > 0 AND zatca_status IN ('cleared', 'reported'))::int AS warned,
              COUNT(*) FILTER (WHERE zatca_status = 'pending' AND issued_at < now() - make_interval(hours => $2))::int AS overdue
         FROM bl_documents WHERE organization_id = $1`, [org, REPORT_HOURS]);
    const problems: { id: string; kind: string; docNo: number; docType: string; zatcaStatus: string; issuedAt: Date; buyer: string | null; total: number; response: ZatcaResponse | null; attempts: number }[] = await this.db.query(
      `SELECT id, kind, doc_no AS "docNo", doc_type AS "docType", zatca_status AS "zatcaStatus", issued_at AS "issuedAt", buyer->>'name' AS buyer, total::float AS total,
              zatca_response AS response, zatca_attempts AS attempts
         FROM bl_documents
        WHERE organization_id = $1 AND (zatca_status IN ('pending', 'clearing', 'rejected')
              OR (zatca_status IN ('cleared', 'reported') AND jsonb_array_length(COALESCE(zatca_response->'warnings', '[]'::jsonb)) > 0 AND issued_at > now() - interval '30 days'))
        ORDER BY (zatca_status = 'rejected') DESC, issued_at LIMIT 100`, [org]);
    const by = Object.fromEntries(counts.map((c) => [c.status, c.n]));
    return {
      counts: Object.fromEntries(Object.keys(ZATCA_SEND_STATUS).map((k) => [k, by[k] ?? 0])), labels: ZATCA_SEND_STATUS, warned, overdue,
      problems: problems.map((p) => ({
        ...p, code: docCode(p.kind as BlDocument['kind'], p.docNo), kindLabel: DOC_KINDS[p.kind as BlDocument['kind']], statusLabel: ZATCA_SEND_STATUS[p.zatcaStatus as keyof typeof ZATCA_SEND_STATUS],
        overdue: p.zatcaStatus === 'pending' && new Date(p.issuedAt).getTime() < Date.now() - REPORT_HOURS * 3600_000,
      })),
    };
  }
}
