import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * نماذج الرسائل وقواعد الإرسال لكل جمعية:
 * - message_templates: نماذج تكتبها الجمعية بخانات تُملأ تلقائيًا، مع قالب واتساب اختياري.
 * - message_rules: عند حدث (ومرحلة إن لزم) يُرسل نموذج بقناة معينة.
 * إضافة فقط: جدولان جديدان، ولا يتغير أي جدول أو بيان قائم. لا توجد قواعد لأي جمعية حتى تضيفها بنفسها،
 * والإشعار القائم «حالة طلب المستفيد» يبقى يعمل كما هو ما لم تُضف قاعدة لنفس الحدث.
 * التراجع: يحذف الجدولين.
 */
export class MessageTemplatesRules1798300000000 implements MigrationInterface {
  name = 'MessageTemplatesRules1798300000000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`CREATE TABLE IF NOT EXISTS "message_templates" (
      "id" uuid NOT NULL DEFAULT gen_random_uuid(),
      "organization_id" uuid NOT NULL,
      "name" varchar(120) NOT NULL,
      "body" text NOT NULL,
      "wa_name" varchar(512),
      "wa_language" varchar(10),
      "is_active" boolean NOT NULL DEFAULT true,
      "updated_by_name" varchar(200),
      "created_at" timestamptz NOT NULL DEFAULT now(),
      "updated_at" timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT "PK_message_templates" PRIMARY KEY ("id"),
      CONSTRAINT "FK_message_templates_org" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE
    )`);
    await q.query(`CREATE INDEX IF NOT EXISTS "IDX_message_templates_org" ON "message_templates" ("organization_id", "name")`);
    await q.query(`CREATE TABLE IF NOT EXISTS "message_rules" (
      "id" uuid NOT NULL DEFAULT gen_random_uuid(),
      "organization_id" uuid NOT NULL,
      "event" varchar(60) NOT NULL,
      "stage_id" uuid,
      "template_id" uuid NOT NULL,
      "channel" varchar(10) NOT NULL,
      "is_active" boolean NOT NULL DEFAULT true,
      "created_by_name" varchar(200),
      "created_at" timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT "PK_message_rules" PRIMARY KEY ("id"),
      CONSTRAINT "FK_message_rules_org" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE,
      CONSTRAINT "FK_message_rules_template" FOREIGN KEY ("template_id") REFERENCES "message_templates"("id") ON DELETE RESTRICT
    )`);
    await q.query(`CREATE INDEX IF NOT EXISTS "IDX_message_rules_event" ON "message_rules" ("organization_id", "event")`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE IF EXISTS "message_rules"`);
    await q.query(`DROP TABLE IF EXISTS "message_templates"`);
  }
}
