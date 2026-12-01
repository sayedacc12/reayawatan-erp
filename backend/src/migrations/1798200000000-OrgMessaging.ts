import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * الرسائل النصية والواتساب لكل جمعية:
 * - org_messaging_settings: صف إعدادات لكل جمعية (يُنشأ عند أول فتح للشاشة). الأسرار مشفرة.
 * - message_outbox: طابور الرسائل الصادرة وسجلها.
 * إضافة فقط: جدولان جديدان، ولا يتغير أي جدول أو بيان قائم. كل جمعية تبدأ والإرسال موقوف حتى تضبطه بنفسها.
 * التراجع: يحذف الجدولين.
 */
export class OrgMessaging1798200000000 implements MigrationInterface {
  name = 'OrgMessaging1798200000000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`CREATE TABLE IF NOT EXISTS "org_messaging_settings" (
      "organization_id" uuid NOT NULL,
      "sms_enabled" boolean NOT NULL DEFAULT false,
      "sms_provider" varchar(20),
      "sms_sender" varchar(20),
      "sms_username" varchar(100),
      "sms_secret" text,
      "sms_secret_hint" varchar(8),
      "wa_enabled" boolean NOT NULL DEFAULT false,
      "wa_phone_number_id" varchar(40),
      "wa_secret" text,
      "wa_secret_hint" varchar(8),
      "wa_general_template" jsonb,
      "daily_limit" integer NOT NULL DEFAULT 200,
      "events" jsonb NOT NULL DEFAULT '{}',
      "history" jsonb NOT NULL DEFAULT '[]',
      "updated_by_name" varchar(200),
      "updated_at" timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT "PK_org_messaging_settings" PRIMARY KEY ("organization_id"),
      CONSTRAINT "FK_org_messaging_settings_org" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE
    )`);
    await q.query(`CREATE TABLE IF NOT EXISTS "message_outbox" (
      "id" uuid NOT NULL DEFAULT gen_random_uuid(),
      "organization_id" uuid NOT NULL,
      "channel" varchar(10) NOT NULL,
      "provider" varchar(20),
      "to_phone" varchar(20) NOT NULL,
      "to_name" varchar(200),
      "body" text,
      "template" jsonb,
      "kind" varchar(40) NOT NULL,
      "segments" integer NOT NULL DEFAULT 1,
      "sensitive" boolean NOT NULL DEFAULT false,
      "dedupe_key" varchar(200),
      "status" varchar(16) NOT NULL DEFAULT 'queued',
      "attempts" integer NOT NULL DEFAULT 0,
      "last_error" varchar(500),
      "provider_message_id" varchar(120),
      "next_attempt_at" timestamptz NOT NULL DEFAULT now(),
      "sent_at" timestamptz,
      "created_by" uuid,
      "created_by_name" varchar(200),
      "created_at" timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT "PK_message_outbox" PRIMARY KEY ("id"),
      CONSTRAINT "FK_message_outbox_org" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE
    )`);
    await q.query(`CREATE INDEX IF NOT EXISTS "IDX_message_outbox_due" ON "message_outbox" ("status", "next_attempt_at")`);
    await q.query(`CREATE INDEX IF NOT EXISTS "IDX_message_outbox_org" ON "message_outbox" ("organization_id", "created_at")`);
    await q.query(`CREATE UNIQUE INDEX IF NOT EXISTS "UQ_message_outbox_dedupe" ON "message_outbox" ("dedupe_key")`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE IF EXISTS "message_outbox"`);
    await q.query(`DROP TABLE IF EXISTS "org_messaging_settings"`);
  }
}
