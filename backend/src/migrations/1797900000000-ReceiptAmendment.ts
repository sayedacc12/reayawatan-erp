import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * تعديل سند القبض المعتمد بقيد عكسي: ربط السند الأصلي الملغي بالسند الجديد وبالقيد العكسي،
 * وربط القيد العكسي بالقيد الذي يعكسه. أعمدة جديدة فارغة فقط، فلا تتغير السندات ولا القيود الحالية.
 * صلاحية «accounting.receipts.amend» تُمنح للأدوار التي تملك صلاحية طلب إلغاء سندات القبض (accounting.entries.cancel)،
 * حتى يبقى من كان يعيد سند القبض للمسودة قادرًا على تعديله بالطريقة الجديدة.
 * قابلة للتراجع: يحذف الأعمدة وإسناد الصلاحية.
 */
export class ReceiptAmendment1797900000000 implements MigrationInterface {
  name = 'ReceiptAmendment1797900000000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "acc_vouchers" ADD COLUMN IF NOT EXISTS "amended_from_id" uuid`);
    await q.query(`ALTER TABLE "acc_vouchers" ADD COLUMN IF NOT EXISTS "amended_to_id" uuid`);
    await q.query(`ALTER TABLE "acc_vouchers" ADD COLUMN IF NOT EXISTS "reversal_entry_id" uuid`);
    await q.query(`ALTER TABLE "acc_entries" ADD COLUMN IF NOT EXISTS "reverses_entry_id" uuid`);
    await q.query(`CREATE INDEX IF NOT EXISTS "IDX_acc_entries_reverses" ON "acc_entries" ("organization_id", "reverses_entry_id") WHERE "reverses_entry_id" IS NOT NULL`);
    await q.query(`INSERT INTO "permissions" ("code", "module_code", "name")
      SELECT 'accounting.receipts.amend', 'accounting', 'طلب تعديل سند قبض معتمد بقيد عكسي (يُلغى السند ويُنشأ سند جديد برقم جديد)'
      WHERE EXISTS (SELECT 1 FROM "erp_modules" WHERE "code" = 'accounting')
      ON CONFLICT ("code") DO NOTHING`);
    await q.query(`INSERT INTO "role_permissions" ("role_id", "permission_code")
      SELECT "role_id", 'accounting.receipts.amend' FROM "role_permissions" WHERE "permission_code" = 'accounting.entries.cancel'
        AND EXISTS (SELECT 1 FROM "permissions" WHERE "code" = 'accounting.receipts.amend')
      ON CONFLICT DO NOTHING`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DELETE FROM "role_permissions" WHERE "permission_code" = 'accounting.receipts.amend'`);
    await q.query(`DELETE FROM "permissions" WHERE "code" = 'accounting.receipts.amend'`);
    await q.query(`DROP INDEX IF EXISTS "IDX_acc_entries_reverses"`);
    await q.query(`ALTER TABLE "acc_entries" DROP COLUMN IF EXISTS "reverses_entry_id"`);
    await q.query(`ALTER TABLE "acc_vouchers" DROP COLUMN IF EXISTS "reversal_entry_id"`);
    await q.query(`ALTER TABLE "acc_vouchers" DROP COLUMN IF EXISTS "amended_to_id"`);
    await q.query(`ALTER TABLE "acc_vouchers" DROP COLUMN IF EXISTS "amended_from_id"`);
  }
}
