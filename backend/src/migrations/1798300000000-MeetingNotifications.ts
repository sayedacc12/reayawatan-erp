import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * إشعارات الاجتماعات: ثلاثة أعمدة جديدة في إعدادات الاجتماعات لكل جمعية.
 * - notify_enabled: إرسال الدعوات وتعديل الموعد والإلغاء وطلبات التوقيع بالبريد (والنصية أو الواتساب إن فعّلتها الجمعية).
 * - remind_days: التذكير قبل الاجتماع بعدد أيام (0 = بلا تذكير).
 * - sign_remind: التذكير قبل انتهاء مهلة توقيع المحضر.
 * إضافة فقط، ولا يتغير أي بيان قائم. الجمعيات الموجودة تبدأ والإرسال موقوف (notify_enabled = false) حتى تفعّله من إعدادات الاجتماعات،
 * والجمعيات الجديدة يبدأ عندها مفعّلًا. والإرسال يقتصر على الاجتماعات التي تُعتمد خطتها بعد التفعيل.
 * التراجع: يحذف الأعمدة الثلاثة.
 */
export class MeetingNotifications1798300000000 implements MigrationInterface {
  name = 'MeetingNotifications1798300000000';

  public async up(q: QueryRunner): Promise<void> {
    // الصفوف الموجودة (الجمعيات القائمة) تأخذ false، ثم يصير الافتراضي true للجمعيات الجديدة
    await q.query(`ALTER TABLE "mtg_settings" ADD COLUMN IF NOT EXISTS "notify_enabled" boolean NOT NULL DEFAULT false`);
    await q.query(`ALTER TABLE "mtg_settings" ALTER COLUMN "notify_enabled" SET DEFAULT true`);
    await q.query(`ALTER TABLE "mtg_settings" ADD COLUMN IF NOT EXISTS "remind_days" integer NOT NULL DEFAULT 1`);
    await q.query(`ALTER TABLE "mtg_settings" ADD COLUMN IF NOT EXISTS "sign_remind" boolean NOT NULL DEFAULT true`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "mtg_settings" DROP COLUMN IF EXISTS "sign_remind"`);
    await q.query(`ALTER TABLE "mtg_settings" DROP COLUMN IF EXISTS "remind_days"`);
    await q.query(`ALTER TABLE "mtg_settings" DROP COLUMN IF EXISTS "notify_enabled"`);
  }
}
