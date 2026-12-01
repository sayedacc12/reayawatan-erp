import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * سجل استيراد الموظفين من Excel (hr_employee_imports): من استورد ومتى، واسم الملف وبصمته،
 * والموظفون المضافون، والصفوف المتخطاة، وحسابات الدخول التي رُبطت. جدول جديد لا يمس البيانات القائمة.
 */
export class EmployeeImports1797800000000 implements MigrationInterface {
  name = 'EmployeeImports1797800000000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`CREATE TABLE IF NOT EXISTS "hr_employee_imports" (
      "id" uuid NOT NULL DEFAULT gen_random_uuid(),
      "organization_id" uuid NOT NULL,
      "file_name" character varying(250) NOT NULL,
      "file_sha256" character varying(64) NOT NULL,
      "created_by_id" uuid NOT NULL,
      "created_by_name" character varying(200) NOT NULL,
      "employee_ids" jsonb NOT NULL DEFAULT '[]',
      "skipped_rows" jsonb NOT NULL DEFAULT '[]',
      "links" jsonb NOT NULL DEFAULT '[]',
      "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
      CONSTRAINT "PK_hr_employee_imports" PRIMARY KEY ("id"))`);
    await q.query(`CREATE INDEX IF NOT EXISTS "IDX_hr_employee_imports_org" ON "hr_employee_imports" ("organization_id", "created_at")`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE IF EXISTS "hr_employee_imports"`);
  }
}
