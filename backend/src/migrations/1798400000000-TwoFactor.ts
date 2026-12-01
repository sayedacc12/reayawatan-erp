import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * التحقق بخطوتين (اختياري لكل مستخدم) والأجهزة الموثوقة وسجل الدخول.
 * - user_two_factor: صف واحد لمن بدأ التفعيل أو فعّله (تطبيق الرموز أو رسالة نصية)، مع رموز الاستعادة مجزّأة (hash).
 *   سر تطبيق الرموز مشفر (AES-256-GCM). الصف بلا enabled_at = تفعيل لم يكتمل، ولا يؤثر على الدخول.
 * - user_trusted_devices: الأجهزة التي اختار صاحبها «تذكّر هذا الجهاز» فلا يُطلب فيها الرمز 30 يومًا. يُحفظ hash الرمز فقط.
 * - user_auth_events: سجل الدخول وأحداث التحقق (تفعيل، إلغاء، إلغاء من المدير، جهاز جديد...).
 *
 * إضافة فقط: ثلاثة جداول جديدة مرتبطة بالمستخدم (تُحذف مع حذفه). لا يتغير أي جدول أو بيان قائم،
 * ولا يتغير دخول أي مستخدم حالي لأن أحدًا لا يملك صفًا في user_two_factor بعد الترحيل.
 * لا تحمل organization_id لأنها بيانات دخول للحساب نفسه (مثل كلمة المرور)، فلا تدخل في تصدير بيانات الجمعية،
 * والوصول إليها من شاشات الجمعية يمر عبر users.organization_id دائمًا.
 * التراجع: يحذف الجداول الثلاثة، فيعود الدخول بكلمة المرور وحدها للجميع.
 */
export class TwoFactor1798400000000 implements MigrationInterface {
  name = 'TwoFactor1798400000000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`CREATE TABLE IF NOT EXISTS "user_two_factor" (
      "user_id" uuid NOT NULL,
      "method" varchar(8) NOT NULL,
      "totp_secret" text,
      "phone" varchar(20),
      "enabled_at" timestamptz,
      "last_totp_step" bigint,
      "sms_code_hash" varchar(64),
      "sms_code_expires_at" timestamptz,
      "sms_sent_at" timestamptz,
      "sms_window_start" timestamptz,
      "sms_window_count" integer NOT NULL DEFAULT 0,
      "recovery_codes" jsonb NOT NULL DEFAULT '[]',
      "failed_attempts" integer NOT NULL DEFAULT 0,
      "locked_until" timestamptz,
      "created_at" timestamptz NOT NULL DEFAULT now(),
      "updated_at" timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT "PK_user_two_factor" PRIMARY KEY ("user_id"),
      CONSTRAINT "CHK_user_two_factor_method" CHECK ("method" IN ('totp', 'sms')),
      CONSTRAINT "FK_user_two_factor_user" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE
    )`);

    await q.query(`CREATE TABLE IF NOT EXISTS "user_trusted_devices" (
      "id" uuid NOT NULL DEFAULT gen_random_uuid(),
      "user_id" uuid NOT NULL,
      "token_hash" varchar(64) NOT NULL,
      "label" varchar(120) NOT NULL,
      "ip" varchar(64),
      "created_at" timestamptz NOT NULL DEFAULT now(),
      "last_used_at" timestamptz,
      "expires_at" timestamptz NOT NULL,
      "revoked_at" timestamptz,
      "revoked_by_name" varchar(200),
      CONSTRAINT "PK_user_trusted_devices" PRIMARY KEY ("id"),
      CONSTRAINT "UQ_user_trusted_devices_token" UNIQUE ("token_hash"),
      CONSTRAINT "FK_user_trusted_devices_user" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE
    )`);
    await q.query(`CREATE INDEX IF NOT EXISTS "IDX_user_trusted_devices_user" ON "user_trusted_devices" ("user_id")`);

    await q.query(`CREATE TABLE IF NOT EXISTS "user_auth_events" (
      "id" uuid NOT NULL DEFAULT gen_random_uuid(),
      "user_id" uuid NOT NULL,
      "action" varchar(32) NOT NULL,
      "detail" varchar(200),
      "device" varchar(120),
      "ip" varchar(64),
      "by_user_id" uuid,
      "by_name" varchar(200),
      "created_at" timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT "PK_user_auth_events" PRIMARY KEY ("id"),
      CONSTRAINT "FK_user_auth_events_user" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE
    )`);
    await q.query(`CREATE INDEX IF NOT EXISTS "IDX_user_auth_events_user_at" ON "user_auth_events" ("user_id", "created_at")`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE IF EXISTS "user_auth_events"`);
    await q.query(`DROP TABLE IF EXISTS "user_trusted_devices"`);
    await q.query(`DROP TABLE IF EXISTS "user_two_factor"`);
  }
}
