import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * تسمية السنة المالية الأولى بسنة تاريخ نهايتها (القاعدة الجديدة في الافتتاحيات).
 * لا يُعدَّل إلا ما يلي معًا، حتى لا يتغير رقم أي سند صدر ولا أي سنة مغلقة:
 *  - الجمعية لديها سنة مالية واحدة فقط، وهي الأولى، وحالتها مفتوحة.
 *  - اسمها لا يطابق سنة نهايتها.
 *  - لا توجد فيها أي قيود أو سندات (فلا يتغير رقم مثل 15/2026 بأثر رجعي).
 * كل تعديل يُسجل في acc_fiscal_year_renames (من أي اسم إلى أي اسم ومتى)، والتراجع يعيد الأسماء القديمة منه.
 */
export class FirstYearName1797200000000 implements MigrationInterface {
    name = 'FirstYearName1797200000000'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`CREATE TABLE "acc_fiscal_year_renames" (
            "id" uuid NOT NULL DEFAULT gen_random_uuid(),
            "organization_id" uuid NOT NULL,
            "fiscal_year_id" uuid NOT NULL,
            "old_name" integer NOT NULL,
            "new_name" integer NOT NULL,
            "reason" character varying(200) NOT NULL,
            "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
            CONSTRAINT "PK_acc_fiscal_year_renames" PRIMARY KEY ("id"))`);
        await queryRunner.query(`CREATE INDEX "IDX_acc_fiscal_year_renames_org" ON "acc_fiscal_year_renames" ("organization_id")`);
        await queryRunner.query(`
            WITH target AS (
              SELECT y."id", y."organization_id", y."name" AS old_name, EXTRACT(YEAR FROM y."end_date")::int AS new_name
                FROM "acc_fiscal_years" y
               WHERE y."is_first" = true AND y."status" = 'open'
                 AND y."name" <> EXTRACT(YEAR FROM y."end_date")::int
                 AND NOT EXISTS (SELECT 1 FROM "acc_fiscal_years" o WHERE o."organization_id" = y."organization_id" AND o."id" <> y."id")
                 AND NOT EXISTS (SELECT 1 FROM "acc_entries" e WHERE e."organization_id" = y."organization_id" AND e."fiscal_year_id" = y."id")
                 AND NOT EXISTS (SELECT 1 FROM "acc_vouchers" v WHERE v."organization_id" = y."organization_id" AND v."fiscal_year_id" = y."id")
            ), logged AS (
              INSERT INTO "acc_fiscal_year_renames" ("organization_id", "fiscal_year_id", "old_name", "new_name", "reason")
              SELECT "organization_id", "id", old_name, new_name, 'تسمية السنة الأولى بسنة تاريخ نهايتها' FROM target
            )
            UPDATE "acc_fiscal_years" y SET "name" = t.new_name FROM target t
             WHERE y."id" = t."id" AND y."organization_id" = t."organization_id"`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`
            UPDATE "acc_fiscal_years" y SET "name" = r."old_name" FROM "acc_fiscal_year_renames" r
             WHERE y."id" = r."fiscal_year_id" AND y."organization_id" = r."organization_id" AND y."name" = r."new_name"`);
        await queryRunner.query(`DROP TABLE "acc_fiscal_year_renames"`);
    }
}
