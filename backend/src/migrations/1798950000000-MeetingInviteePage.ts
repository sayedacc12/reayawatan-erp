import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * صفحة خاصة لكل مدعو إلى اجتماع (طلب المستخدم 9 ديسمبر 2026).
 *
 * - mtg_attendees.invite_*: بصمة الرابط الشخصي للمدعو وانتهاؤه، ورمز التحقق للاجتماعات السرية وجلسته،
 *   وعداد المحاولات الخاطئة والقفل. كلها أعمدة جديدة فارغة، فلا يتغير أي مدعو قائم ولا يصله رابط إلا بدعوة جديدة.
 * - mtg_settings.invite_link_days: كم يومًا يبقى الرابط صالحًا بعد تاريخ الاجتماع (الافتراضي 7).
 * - mtg_invite_views: سجل من فتح صفحة الدعوة أو نزّل ملفًا أو رد على الدعوة منها، ومتى.
 * - المرفقات الحالية تبقى داخلية. لا يظهر ملف للمدعوين إلا إذا اختار أمين السر ذلك.
 *
 * الترحيل إضافي فقط. التراجع يرفض إن وُجد سجل اطلاع حتى لا يضيع، وإلا يحذف ما أضافه.
 */
export class MeetingInviteePage1798950000000 implements MigrationInterface {
  name = 'MeetingInviteePage1798950000000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "mtg_attendees"
      ADD "invite_token_hash" character varying(64),
      ADD "invite_expires" TIMESTAMP WITH TIME ZONE,
      ADD "invite_code_hash" character varying(64),
      ADD "invite_code_expires" TIMESTAMP WITH TIME ZONE,
      ADD "invite_session_hash" character varying(64),
      ADD "invite_session_expires" TIMESTAMP WITH TIME ZONE,
      ADD "invite_failures" integer NOT NULL DEFAULT 0,
      ADD "invite_locked_until" TIMESTAMP WITH TIME ZONE`);
    await q.query(`CREATE UNIQUE INDEX "UQ_mtg_attendees_invite_token" ON "mtg_attendees" ("invite_token_hash") WHERE invite_token_hash IS NOT NULL`);
    await q.query(`ALTER TABLE "mtg_settings" ADD "invite_link_days" integer NOT NULL DEFAULT 7`);
    await q.query(`CREATE TABLE "mtg_invite_views" (
      "id" uuid NOT NULL DEFAULT gen_random_uuid(),
      "organization_id" uuid NOT NULL,
      "meeting_id" uuid NOT NULL,
      "attendee_id" uuid NOT NULL,
      "action" character varying(10) NOT NULL,
      "file_id" character varying(64),
      "file_name" character varying(300),
      "ip" character varying(64),
      "at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
      CONSTRAINT "PK_mtg_invite_views" PRIMARY KEY ("id"))`);
    await q.query(`CREATE INDEX "IDX_mtg_invite_views_meeting" ON "mtg_invite_views" ("organization_id", "meeting_id")`);
  }

  public async down(q: QueryRunner): Promise<void> {
    const [{ n }] = await q.query(`SELECT COUNT(*)::int AS n FROM "mtg_invite_views"`);
    if (n) throw new Error(`لا يمكن التراجع: يوجد ${n} سجل اطلاع على صفحات الدعوة وسيضيع`);
    await q.query(`DROP TABLE "mtg_invite_views"`);
    await q.query(`ALTER TABLE "mtg_settings" DROP COLUMN "invite_link_days"`);
    await q.query(`DROP INDEX "public"."UQ_mtg_attendees_invite_token"`);
    await q.query(`ALTER TABLE "mtg_attendees"
      DROP COLUMN "invite_token_hash", DROP COLUMN "invite_expires", DROP COLUMN "invite_code_hash", DROP COLUMN "invite_code_expires",
      DROP COLUMN "invite_session_hash", DROP COLUMN "invite_session_expires", DROP COLUMN "invite_failures", DROP COLUMN "invite_locked_until"`);
  }
}
