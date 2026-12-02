import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * إلزام التحقق بخطوتين من مدير الجمعية (الافتراضي غير إلزامي).
 * - org_two_factor_policy: صف لكل جمعية يختار مديرها فيه «إلزام كل المستخدمين». لا يُنشأ صف إلا عند الحفظ،
 *   وغياب الصف = لا إلزام.
 * - user_two_factor_required: المستخدمون الذين ألزمهم المدير بالتحقق (أو ألزم المدير نفسه).
 *
 * إضافة فقط: جدولان جديدان فارغان. لا يتغير أي جدول أو بيان قائم، ولا يُلزَم أحد بعد الترحيل،
 * فلا يتغير دخول أي مستخدم حتى يختار مدير جمعيته الإلزام.
 * - user_two_factor: ثلاثة أعمدة فارغة لرمز البريد الذي يشترطه كل تفعيل جديد (الصفوف القائمة لا تتغير قيمها).
 *
 * التراجع: يحذف الجدولين والأعمدة الثلاثة، فيعود التحقق بخطوتين اختياريًا للجميع (ويبقى مفعّلًا لمن فعّله).
 */
export class TwoFactorPolicy1798450000000 implements MigrationInterface {
  name = 'TwoFactorPolicy1798450000000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`CREATE TABLE "org_two_factor_policy" (
      "organization_id" uuid NOT NULL,
      "require_all" boolean NOT NULL DEFAULT false,
      "updated_by_name" varchar(200),
      "updated_at" timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT "PK_org_two_factor_policy" PRIMARY KEY ("organization_id"),
      CONSTRAINT "FK_org_two_factor_policy_org" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE
    )`);
    await q.query(`CREATE TABLE "user_two_factor_required" (
      "user_id" uuid NOT NULL,
      "organization_id" uuid NOT NULL,
      "required_by_user_id" uuid,
      "required_by_name" varchar(200),
      "required_by_superadmin" boolean NOT NULL DEFAULT false,
      "created_at" timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT "PK_user_two_factor_required" PRIMARY KEY ("user_id"),
      CONSTRAINT "FK_user_two_factor_required_user" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE,
      CONSTRAINT "FK_user_two_factor_required_org" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE
    )`);
    await q.query(`CREATE INDEX "IDX_user_two_factor_required_org" ON "user_two_factor_required" ("organization_id")`);
    await q.query(`ALTER TABLE "user_two_factor"
      ADD COLUMN "email_code_hash" varchar(64),
      ADD COLUMN "email_code_expires_at" timestamptz,
      ADD COLUMN "email_sent_at" timestamptz`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "user_two_factor"
      DROP COLUMN IF EXISTS "email_sent_at",
      DROP COLUMN IF EXISTS "email_code_expires_at",
      DROP COLUMN IF EXISTS "email_code_hash"`);
    await q.query(`DROP TABLE IF EXISTS "user_two_factor_required"`);
    await q.query(`DROP TABLE IF EXISTS "org_two_factor_policy"`);
  }
}
