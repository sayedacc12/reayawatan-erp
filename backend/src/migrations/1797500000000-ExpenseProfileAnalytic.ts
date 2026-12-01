import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * الحساب التحليلي لفئة تحميل مصروف الرواتب (hr_expense_profiles.analytic_account_id):
 * يُختار من الحسابات التحليلية الفرعية في النظام المالي، ويُحمَّل عليه مصروف رواتب وظائف الفئة.
 * إن لم يُحدد بقي الحساب التحليلي للوحدة الإدارية كما كان. العمود اختياري فلا يغيّر البيانات القائمة.
 * hr_expense_profiles.history: سجل تعديلات الفئة (من وماذا ومتى، والقيم قبل التعديل وبعده).
 */
export class ExpenseProfileAnalytic1797500000000 implements MigrationInterface {
  name = 'ExpenseProfileAnalytic1797500000000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "hr_expense_profiles" ADD COLUMN IF NOT EXISTS "analytic_account_id" uuid`);
    await q.query(`ALTER TABLE "hr_expense_profiles" ADD COLUMN IF NOT EXISTS "history" jsonb NOT NULL DEFAULT '[]'`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "hr_expense_profiles" DROP COLUMN IF EXISTS "history"`);
    await q.query(`ALTER TABLE "hr_expense_profiles" DROP COLUMN IF EXISTS "analytic_account_id"`);
  }
}
