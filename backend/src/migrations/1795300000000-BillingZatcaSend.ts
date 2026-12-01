import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * الفوترة المرحلة الثالثة: نتيجة إرسال كل مستند لمنصة «فاتورة» (التخليص والإبلاغ)، والنسخة المختومة بعد التخليص،
 * وعدد المحاولات وموعد التالية لطابور الإبلاغ، وفهرس جزئي للطابور. أعمدة جديدة فقط، وقابلة للتراجع.
 */
export class BillingZatcaSend1795300000000 implements MigrationInterface {
    name = 'BillingZatcaSend1795300000000'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "bl_documents" ADD "zatca_response" jsonb`);
        await queryRunner.query(`ALTER TABLE "bl_documents" ADD "cleared_xml" text`);
        await queryRunner.query(`ALTER TABLE "bl_documents" ADD "zatca_attempts" integer NOT NULL DEFAULT 0`);
        await queryRunner.query(`ALTER TABLE "bl_documents" ADD "zatca_next_at" TIMESTAMP WITH TIME ZONE`);
        await queryRunner.query(`ALTER TABLE "bl_documents" ADD "zatca_sent_at" TIMESTAMP WITH TIME ZONE`);
        await queryRunner.query(`CREATE INDEX "IDX_bl_documents_zatca_queue" ON "bl_documents" ("organization_id", "zatca_next_at") WHERE zatca_status = 'pending'`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`DROP INDEX "public"."IDX_bl_documents_zatca_queue"`);
        await queryRunner.query(`ALTER TABLE "bl_documents" DROP COLUMN "zatca_sent_at"`);
        await queryRunner.query(`ALTER TABLE "bl_documents" DROP COLUMN "zatca_next_at"`);
        await queryRunner.query(`ALTER TABLE "bl_documents" DROP COLUMN "zatca_attempts"`);
        await queryRunner.query(`ALTER TABLE "bl_documents" DROP COLUMN "cleared_xml"`);
        await queryRunner.query(`ALTER TABLE "bl_documents" DROP COLUMN "zatca_response"`);
    }
}
