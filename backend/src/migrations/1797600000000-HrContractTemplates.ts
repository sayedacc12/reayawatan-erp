import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * نماذج العقود في الموارد البشرية (hr_contract_templates): بنود بنصوص فيها متغيرات تُعبّأ من ملف الموظف عند الطباعة.
 * تُضاف لكل جمعية النماذج الجاهزة تلقائيًا عند أول فتح لتبويب «نماذج العقود»، فلا تتغير البيانات القائمة.
 * التبويب داخل شاشة إعدادات الموارد البشرية وطباعة العقد داخل ملف الموظف، فلا حاجة لإضافة شاشة للشاشات المسموحة.
 */
export class HrContractTemplates1797600000000 implements MigrationInterface {
  name = 'HrContractTemplates1797600000000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE IF NOT EXISTS "hr_contract_templates" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "organization_id" uuid NOT NULL,
        "name" varchar(150) NOT NULL,
        "kind" varchar(12) NOT NULL,
        "description" varchar(500),
        "clauses" jsonb NOT NULL DEFAULT '[]',
        "signatory_name" varchar(200),
        "signatory_title" varchar(200),
        "city" varchar(100),
        "official_key" varchar(30),
        "is_default" boolean NOT NULL DEFAULT false,
        "is_active" boolean NOT NULL DEFAULT true,
        "version" int NOT NULL DEFAULT 1,
        "history" jsonb NOT NULL DEFAULT '[]',
        "updated_by_name" varchar(200),
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "PK_hr_contract_templates" PRIMARY KEY ("id")
      )`);
    await q.query(`CREATE UNIQUE INDEX IF NOT EXISTS "UQ_hr_contract_templates_name" ON "hr_contract_templates" ("organization_id", "name")`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE IF EXISTS "hr_contract_templates"`);
  }
}
