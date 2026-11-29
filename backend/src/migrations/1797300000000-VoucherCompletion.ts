import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * مرحلة «إتمام الصرف» لسندات الصرف ومرفقات السندات:
 *  - acc_settings.payment_completion: تفعيل المرحلة لكل جمعية (مفعّلة افتراضيًا).
 *  - acc_vouchers.no_completion_doc: علامة «لا يوجد مستند إتمام صرف»، وcompleted_at وقت الإتمام.
 *  - acc_voucher_files: المرفقات الاختيارية ومستند إتمام الصرف (الملف في UPLOAD_DIR باسم عشوائي).
 * لا تتغير أي بيانات قائمة: السندات المعتمدة تبقى كما هي بقيودها، والحالة الجديدة completing تُستخدم للسندات القادمة فقط.
 * down يحذف الجدول والأعمدة، ويعيد أي سند في حالة completing إلى «قيد الاعتماد» على مرحلته الأخيرة
 * حتى لا يبقى سند بحالة لا يعرفها الإصدار السابق.
 */
export class VoucherCompletion1797300000000 implements MigrationInterface {
    name = 'VoucherCompletion1797300000000'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "acc_settings" ADD "payment_completion" boolean NOT NULL DEFAULT true`);
        await queryRunner.query(`ALTER TABLE "acc_vouchers" ADD "no_completion_doc" boolean NOT NULL DEFAULT false`);
        await queryRunner.query(`ALTER TABLE "acc_vouchers" ADD "completed_at" TIMESTAMP WITH TIME ZONE`);
        await queryRunner.query(`CREATE TABLE "acc_voucher_files" (
            "id" uuid NOT NULL DEFAULT gen_random_uuid(),
            "organization_id" uuid NOT NULL,
            "voucher_id" uuid NOT NULL,
            "kind" character varying(12) NOT NULL,
            "file_key" character varying(120) NOT NULL,
            "file_name" character varying(200) NOT NULL,
            "file_mime" character varying(60) NOT NULL,
            "file_size" integer NOT NULL DEFAULT 0,
            "note" character varying(500),
            "uploaded_by_id" uuid,
            "uploaded_by_name" character varying(200) NOT NULL,
            "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
            CONSTRAINT "PK_acc_voucher_files" PRIMARY KEY ("id"),
            CONSTRAINT "CHK_acc_voucher_files_kind" CHECK ("kind" IN ('attachment', 'completion')),
            CONSTRAINT "FK_acc_voucher_files_voucher" FOREIGN KEY ("voucher_id") REFERENCES "acc_vouchers"("id") ON DELETE CASCADE)`);
        await queryRunner.query(`CREATE INDEX "IDX_acc_voucher_files_voucher" ON "acc_voucher_files" ("organization_id", "voucher_id")`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`
            WITH t AS (
              SELECT v."id", (SELECT s."id" FROM "acc_voucher_stages" s WHERE s."organization_id" = v."organization_id" AND s."kind" = v."kind" ORDER BY s."sort_order" DESC LIMIT 1) AS stage_id
                FROM "acc_vouchers" v WHERE v."status" = 'completing')
            UPDATE "acc_vouchers" v SET "approved_at" = NULL, "current_stage_id" = t.stage_id,
                   "status" = CASE WHEN t.stage_id IS NULL THEN 'draft' ELSE 'pending' END
              FROM t WHERE v."id" = t."id"`);
        await queryRunner.query(`DROP TABLE "acc_voucher_files"`);
        await queryRunner.query(`ALTER TABLE "acc_vouchers" DROP COLUMN "completed_at"`);
        await queryRunner.query(`ALTER TABLE "acc_vouchers" DROP COLUMN "no_completion_doc"`);
        await queryRunner.query(`ALTER TABLE "acc_settings" DROP COLUMN "payment_completion"`);
    }
}
