import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * سجل الجهات (المجالس واللجان وفرق العمل) وإلغاء تشكيلها.
 *
 * - mtg_bodies.history: من أنشأ الجهة أو عدّلها أو أنهى تشكيلها أو حذفها، ومتى، وما تغيّر.
 *   الجهات القائمة تبدأ بسجل فارغ، ولا يتغير فيها شيء آخر.
 * - mtg_bodies.deleted_at: الحذف ناعم. الجهة المحذوفة (التي لم تعقد أي اجتماع) تختفي من الشاشات
 *   ويبقى صفها وسجلها ولقطة أعضائها، ويتحرر رمزها لإعادة استخدامه.
 *
 * الترحيل إضافي فقط. التراجع يرفض إن وُجدت جهات محذوفة حذفًا ناعمًا، حتى لا تعود للظهور؛ وإلا يحذف العمودين.
 */
export class MeetingBodyHistory1798900000000 implements MigrationInterface {
  name = 'MeetingBodyHistory1798900000000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "mtg_bodies" ADD "history" jsonb NOT NULL DEFAULT '[]'`);
    await q.query(`ALTER TABLE "mtg_bodies" ADD "deleted_at" TIMESTAMP WITH TIME ZONE`);
  }

  public async down(q: QueryRunner): Promise<void> {
    const [{ n }] = await q.query(`SELECT COUNT(*)::int AS n FROM "mtg_bodies" WHERE "deleted_at" IS NOT NULL`);
    if (n) throw new Error(`لا يمكن التراجع: توجد ${n} جهة محذوفة حذفًا ناعمًا وستعود للظهور`);
    await q.query(`ALTER TABLE "mtg_bodies" DROP COLUMN "deleted_at"`);
    await q.query(`ALTER TABLE "mtg_bodies" DROP COLUMN "history"`);
  }
}
