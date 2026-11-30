import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * أرشيف مستندات الموظف (hr_employee_documents) وأنواعه في إعدادات الموارد البشرية (hr_settings.document_types)،
 * والصورة الشخصية للموظف (hr_employees.photo_key / photo_mime / photo_at). كل الأعمدة جديدة واختيارية،
 * و document_types فارغ = الأنواع الجاهزة، فلا تتغير البيانات القائمة. لا شاشة جديدة: تبويب في ملف الموظف وفي الإعدادات.
 * الصورة الشخصية السابقة تُحفظ صفًا في الأرشيف (type_code = 'photo') بحالة استُبدل/حُذف، فيبقى سجلها.
 * تنبيه: down() يحذف جدول الأرشيف وبياناته، وتبقى الملفات على القرص في UPLOAD_DIR/hr-documents و hr-photos.
 */
export class HrEmployeeDocuments1797700000000 implements MigrationInterface {
  name = 'HrEmployeeDocuments1797700000000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE IF NOT EXISTS "hr_employee_documents" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "organization_id" uuid NOT NULL,
        "employee_id" uuid NOT NULL,
        "type_code" varchar(40) NOT NULL,
        "title" varchar(200),
        "file_key" varchar(200) NOT NULL,
        "file_name" varchar(200) NOT NULL,
        "mime" varchar(40) NOT NULL,
        "size" int NOT NULL,
        "issue_date" date,
        "expiry_date" date,
        "status" varchar(10) NOT NULL DEFAULT 'active',
        "uploaded_by_name" varchar(200) NOT NULL,
        "uploaded_by" uuid,
        "removed_by" uuid,
        "removed_by_name" varchar(200),
        "removed_at" timestamptz,
        "remove_reason" varchar(300),
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "PK_hr_employee_documents" PRIMARY KEY ("id"),
        CONSTRAINT "CHK_hr_employee_documents_status" CHECK ("status" IN ('active', 'replaced', 'deleted'))
      )`);
    await q.query(`CREATE INDEX IF NOT EXISTS "IX_hr_employee_documents_emp" ON "hr_employee_documents" ("organization_id", "employee_id")`);
    await q.query(`ALTER TABLE "hr_settings" ADD COLUMN IF NOT EXISTS "document_types" jsonb`);
    await q.query(`ALTER TABLE "hr_settings" ADD COLUMN IF NOT EXISTS "document_types_log" jsonb`);
    await q.query(`ALTER TABLE "hr_employees" ADD COLUMN IF NOT EXISTS "photo_key" varchar(200)`);
    await q.query(`ALTER TABLE "hr_employees" ADD COLUMN IF NOT EXISTS "photo_mime" varchar(40)`);
    await q.query(`ALTER TABLE "hr_employees" ADD COLUMN IF NOT EXISTS "photo_at" timestamptz`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "hr_employees" DROP COLUMN IF EXISTS "photo_at"`);
    await q.query(`ALTER TABLE "hr_employees" DROP COLUMN IF EXISTS "photo_mime"`);
    await q.query(`ALTER TABLE "hr_employees" DROP COLUMN IF EXISTS "photo_key"`);
    await q.query(`ALTER TABLE "hr_settings" DROP COLUMN IF EXISTS "document_types_log"`);
    await q.query(`ALTER TABLE "hr_settings" DROP COLUMN IF EXISTS "document_types"`);
    await q.query(`DROP TABLE IF EXISTS "hr_employee_documents"`);
  }
}
