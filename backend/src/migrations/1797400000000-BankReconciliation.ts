import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * التسويات البنكية في النظام المالي:
 *  - acc_bank_recs: تسوية شهرية لكل حساب بنكي (متسلسلة، تُقفل بعد الاعتماد).
 *  - acc_bank_rec_lines: بنود التسوية (حركات الكشف وحركات الدفاتر والبنود المرحّلة) ومطابقاتها.
 *  - acc_bank_rec_actions: سجل الإجراءات. acc_bank_rec_files: ملف كشف البنك الأصلي.
 *  - acc_settings.bank_rec_config: إعدادات التسويات لكل جمعية.
 * التسويات لا تُنشئ قيودًا ولا تغيّر أي بيانات قائمة.
 * وتُضاف شاشة «التسويات البنكية» لكل جمعية لها قائمة شاشات محددة وفيها «البنوك والنقدية».
 * down يحذف الجداول والعمود فقط (إضافة الشاشة forward-only في أثرها، كما في 1797200000000-StoreScreenAccess).
 */
export class BankReconciliation1797400000000 implements MigrationInterface {
  name = 'BankReconciliation1797400000000';

  async up(q: QueryRunner) {
    await q.query(`ALTER TABLE "acc_settings" ADD "bank_rec_config" jsonb NOT NULL DEFAULT '{}'`);
    await q.query(`CREATE TABLE "acc_bank_recs" (
      "id" uuid NOT NULL DEFAULT gen_random_uuid(),
      "organization_id" uuid NOT NULL,
      "cash_account_id" uuid NOT NULL,
      "month" character varying(7) NOT NULL,
      "seq" integer NOT NULL,
      "period_start" date NOT NULL,
      "period_end" date NOT NULL,
      "is_first" boolean NOT NULL DEFAULT false,
      "status" character varying(12) NOT NULL DEFAULT 'draft',
      "statement_opening" numeric(16,2) NOT NULL DEFAULT 0,
      "statement_closing" numeric(16,2),
      "book_opening" numeric(16,2) NOT NULL DEFAULT 0,
      "book_closing" numeric(16,2),
      "snapshot" jsonb,
      "note" character varying(1000),
      "prepared_by_id" uuid,
      "prepared_by_name" character varying(200) NOT NULL,
      "submitted_by_id" uuid,
      "submitted_by_name" character varying(200),
      "submitted_at" TIMESTAMP WITH TIME ZONE,
      "approved_by_id" uuid,
      "approved_by_name" character varying(200),
      "approved_at" TIMESTAMP WITH TIME ZONE,
      "was_approved" boolean NOT NULL DEFAULT false,
      "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
      "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
      CONSTRAINT "PK_acc_bank_recs" PRIMARY KEY ("id"),
      CONSTRAINT "CHK_acc_bank_recs_status" CHECK ("status" IN ('draft', 'pending', 'returned', 'approved')),
      CONSTRAINT "FK_acc_bank_recs_cash" FOREIGN KEY ("cash_account_id") REFERENCES "acc_cash_accounts"("id") ON DELETE RESTRICT)`);
    await q.query(`CREATE UNIQUE INDEX "UQ_acc_bank_recs_month" ON "acc_bank_recs" ("organization_id", "cash_account_id", "month")`);
    await q.query(`CREATE UNIQUE INDEX "UQ_acc_bank_recs_seq" ON "acc_bank_recs" ("organization_id", "cash_account_id", "seq")`);
    await q.query(`CREATE TABLE "acc_bank_rec_lines" (
      "id" uuid NOT NULL DEFAULT gen_random_uuid(),
      "organization_id" uuid NOT NULL,
      "rec_id" uuid NOT NULL,
      "cash_account_id" uuid NOT NULL,
      "side" character varying(4) NOT NULL,
      "origin" character varying(10) NOT NULL,
      "line_date" date NOT NULL,
      "description" character varying(500) NOT NULL,
      "reference" character varying(120),
      "amount" numeric(16,2) NOT NULL DEFAULT 0,
      "entry_line_id" uuid,
      "entry_id" uuid,
      "voucher_id" uuid,
      "root_id" uuid,
      "carried_from_id" uuid,
      "origin_month" character varying(7) NOT NULL,
      "adjusts_line_id" uuid,
      "match_group" uuid,
      "match_kind" character varying(8),
      "category" character varying(20),
      "note" character varying(500),
      "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
      CONSTRAINT "PK_acc_bank_rec_lines" PRIMARY KEY ("id"),
      CONSTRAINT "CHK_acc_bank_rec_lines_side" CHECK ("side" IN ('bank', 'book')),
      CONSTRAINT "CHK_acc_bank_rec_lines_origin" CHECK ("origin" IN ('statement', 'ledger', 'opening', 'carried', 'reversal', 'drift')),
      CONSTRAINT "FK_acc_bank_rec_lines_rec" FOREIGN KEY ("rec_id") REFERENCES "acc_bank_recs"("id") ON DELETE CASCADE)`);
    await q.query(`CREATE INDEX "IDX_acc_bank_rec_lines_rec" ON "acc_bank_rec_lines" ("organization_id", "rec_id")`);
    await q.query(`CREATE INDEX "IDX_acc_bank_rec_lines_entry_line" ON "acc_bank_rec_lines" ("organization_id", "cash_account_id", "entry_line_id")`);
    await q.query(`CREATE TABLE "acc_bank_rec_actions" (
      "id" uuid NOT NULL DEFAULT gen_random_uuid(),
      "organization_id" uuid NOT NULL,
      "rec_id" uuid NOT NULL,
      "action" character varying(20) NOT NULL,
      "note" character varying(1000),
      "details" jsonb,
      "actor_id" uuid,
      "actor_name" character varying(200) NOT NULL,
      "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
      CONSTRAINT "PK_acc_bank_rec_actions" PRIMARY KEY ("id"),
      CONSTRAINT "FK_acc_bank_rec_actions_rec" FOREIGN KEY ("rec_id") REFERENCES "acc_bank_recs"("id") ON DELETE CASCADE)`);
    await q.query(`CREATE INDEX "IDX_acc_bank_rec_actions_rec" ON "acc_bank_rec_actions" ("organization_id", "rec_id")`);
    await q.query(`CREATE TABLE "acc_bank_rec_files" (
      "id" uuid NOT NULL DEFAULT gen_random_uuid(),
      "organization_id" uuid NOT NULL,
      "rec_id" uuid NOT NULL,
      "file_key" character varying(120) NOT NULL,
      "file_name" character varying(200) NOT NULL,
      "file_mime" character varying(60) NOT NULL,
      "file_size" integer NOT NULL DEFAULT 0,
      "uploaded_by_id" uuid,
      "uploaded_by_name" character varying(200) NOT NULL,
      "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
      CONSTRAINT "PK_acc_bank_rec_files" PRIMARY KEY ("id"),
      CONSTRAINT "FK_acc_bank_rec_files_rec" FOREIGN KEY ("rec_id") REFERENCES "acc_bank_recs"("id") ON DELETE CASCADE)`);
    await q.query(`CREATE INDEX "IDX_acc_bank_rec_files_rec" ON "acc_bank_rec_files" ("organization_id", "rec_id")`);
    await q.query(`UPDATE organizations SET allowed_screens = allowed_screens || '["/accounting/bank-recs"]'::jsonb
      WHERE allowed_screens IS NOT NULL AND jsonb_typeof(allowed_screens) = 'array'
        AND allowed_screens ? '/accounting/banks' AND NOT allowed_screens ? '/accounting/bank-recs'`);
  }

  async down(q: QueryRunner) {
    await q.query(`DROP TABLE "acc_bank_rec_files"`);
    await q.query(`DROP TABLE "acc_bank_rec_actions"`);
    await q.query(`DROP TABLE "acc_bank_rec_lines"`);
    await q.query(`DROP TABLE "acc_bank_recs"`);
    await q.query(`ALTER TABLE "acc_settings" DROP COLUMN "bank_rec_config"`);
  }
}
