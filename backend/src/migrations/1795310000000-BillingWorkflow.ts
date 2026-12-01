import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * دورة العملاء والفواتير الجديدة: شروط الدفع والأقساط وموظف المبيعات وحد الائتمان، ومتابعات التحصيل والتذكيرات،
 * وطلبات إعدام الديون، وعروض الأسعار، ومستهدفات المبيعات والتحصيل. جداول وأعمدة جديدة فقط بقيم افتراضية، وقابلة للتراجع.
 */
export class BillingWorkflow1795310000000 implements MigrationInterface {
    name = 'BillingWorkflow1795310000000'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`CREATE TABLE "bl_followups" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "organization_id" uuid NOT NULL, "customer_id" uuid NOT NULL, "document_id" uuid, "kind" character varying(12) NOT NULL, "note" character varying(1000) NOT NULL, "promise_date" date, "promise_amount" numeric(16,2), "next_date" date, "done" boolean NOT NULL DEFAULT false, "created_by_id" uuid, "created_by_name" character varying(200) NOT NULL, "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_ef92e1122e8f91f2fad2b1eb0a3" PRIMARY KEY ("id"))`);
        await queryRunner.query(`CREATE INDEX "IDX_bl_followups_next" ON "bl_followups" ("organization_id", "next_date") `);
        await queryRunner.query(`CREATE INDEX "IDX_bl_followups_customer" ON "bl_followups" ("organization_id", "customer_id", "created_at") `);
        await queryRunner.query(`CREATE TABLE "bl_writeoffs" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "organization_id" uuid NOT NULL, "document_id" uuid NOT NULL, "amount" numeric(16,2) NOT NULL, "reason" character varying(1000) NOT NULL, "status" character varying(10) NOT NULL DEFAULT 'pending', "requested_by_id" uuid NOT NULL, "requested_by_name" character varying(200) NOT NULL, "decided_by_id" uuid, "decided_by_name" character varying(200), "decision_note" character varying(1000), "decided_at" TIMESTAMP WITH TIME ZONE, "entry_id" uuid, "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_f864a94c3e4bf7fbe31cf5cb044" PRIMARY KEY ("id"))`);
        await queryRunner.query(`CREATE INDEX "IDX_bl_writeoffs_doc" ON "bl_writeoffs" ("organization_id", "document_id") `);
        await queryRunner.query(`CREATE TABLE "bl_quotations" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "organization_id" uuid NOT NULL, "quote_no" integer NOT NULL, "customer_id" uuid, "buyer_name" character varying(250), "quote_date" date NOT NULL, "valid_until" date NOT NULL, "doc_type" character varying(12) NOT NULL, "lines" jsonb NOT NULL DEFAULT '[]', "breakdown" jsonb NOT NULL DEFAULT '[]', "gross" numeric(16,2) NOT NULL DEFAULT '0', "discount" numeric(16,2) NOT NULL DEFAULT '0', "taxable" numeric(16,2) NOT NULL DEFAULT '0', "vat" numeric(16,2) NOT NULL DEFAULT '0', "total" numeric(16,2) NOT NULL DEFAULT '0', "payment_term" character varying(14) NOT NULL DEFAULT 'net', "payment_days" integer NOT NULL DEFAULT '30', "installment_count" integer NOT NULL DEFAULT '1', "installment_months" integer NOT NULL DEFAULT '1', "salesperson_id" uuid, "salesperson_name" character varying(200), "status" character varying(10) NOT NULL DEFAULT 'draft', "invoice_id" uuid, "notes" character varying(2000), "log" jsonb NOT NULL DEFAULT '[]', "created_by_id" uuid, "created_by_name" character varying(200) NOT NULL, "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_f6448106d30f08e576db8217e7d" PRIMARY KEY ("id"))`);
        await queryRunner.query(`CREATE INDEX "IDX_bl_quotations_customer" ON "bl_quotations" ("organization_id", "customer_id") `);
        await queryRunner.query(`CREATE UNIQUE INDEX "UQ_bl_quotations_no" ON "bl_quotations" ("organization_id", "quote_no") `);
        await queryRunner.query(`CREATE TABLE "bl_targets" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "organization_id" uuid NOT NULL, "year" integer NOT NULL, "month" integer NOT NULL, "user_id" uuid, "user_key" character varying(40) NOT NULL, "sales_target" numeric(16,2) NOT NULL DEFAULT '0', "collection_target" numeric(16,2) NOT NULL DEFAULT '0', "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_7457241405ad3a6807b68cad03e" PRIMARY KEY ("id"))`);
        await queryRunner.query(`CREATE UNIQUE INDEX "UQ_bl_targets" ON "bl_targets" ("organization_id", "year", "month", "user_key") `);
        await queryRunner.query(`ALTER TABLE "bl_settings" ADD "bad_debt_account_id" uuid`);
        await queryRunner.query(`ALTER TABLE "bl_settings" ADD "payment_term" character varying(14) NOT NULL DEFAULT 'net'`);
        await queryRunner.query(`ALTER TABLE "bl_settings" ADD "reminders" jsonb NOT NULL DEFAULT '{"enabled":false,"beforeDays":3,"afterDays":[1,7,30]}'`);
        await queryRunner.query(`ALTER TABLE "bl_customers" ADD "payment_term" character varying(14)`);
        await queryRunner.query(`ALTER TABLE "bl_customers" ADD "payment_days" integer`);
        await queryRunner.query(`ALTER TABLE "bl_customers" ADD "credit_limit" numeric(16,2)`);
        await queryRunner.query(`ALTER TABLE "bl_customers" ADD "salesperson_id" uuid`);
        await queryRunner.query(`ALTER TABLE "bl_documents" ADD "payment_term" character varying(14) NOT NULL DEFAULT 'net'`);
        await queryRunner.query(`ALTER TABLE "bl_documents" ADD "payment_days" integer NOT NULL DEFAULT '30'`);
        await queryRunner.query(`ALTER TABLE "bl_documents" ADD "installment_count" integer NOT NULL DEFAULT '1'`);
        await queryRunner.query(`ALTER TABLE "bl_documents" ADD "installment_months" integer NOT NULL DEFAULT '1'`);
        await queryRunner.query(`ALTER TABLE "bl_documents" ADD "installments" jsonb NOT NULL DEFAULT '[]'`);
        await queryRunner.query(`ALTER TABLE "bl_documents" ADD "salesperson_id" uuid`);
        await queryRunner.query(`ALTER TABLE "bl_documents" ADD "salesperson_name" character varying(200)`);
        await queryRunner.query(`ALTER TABLE "bl_documents" ADD "quotation_id" uuid`);
        await queryRunner.query(`ALTER TABLE "bl_documents" ADD "written_off_amount" numeric(16,2) NOT NULL DEFAULT '0'`);
        await queryRunner.query(`ALTER TABLE "bl_documents" ADD "reminders_sent" jsonb NOT NULL DEFAULT '[]'`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "bl_documents" DROP COLUMN "reminders_sent"`);
        await queryRunner.query(`ALTER TABLE "bl_documents" DROP COLUMN "written_off_amount"`);
        await queryRunner.query(`ALTER TABLE "bl_documents" DROP COLUMN "quotation_id"`);
        await queryRunner.query(`ALTER TABLE "bl_documents" DROP COLUMN "salesperson_name"`);
        await queryRunner.query(`ALTER TABLE "bl_documents" DROP COLUMN "salesperson_id"`);
        await queryRunner.query(`ALTER TABLE "bl_documents" DROP COLUMN "installments"`);
        await queryRunner.query(`ALTER TABLE "bl_documents" DROP COLUMN "installment_months"`);
        await queryRunner.query(`ALTER TABLE "bl_documents" DROP COLUMN "installment_count"`);
        await queryRunner.query(`ALTER TABLE "bl_documents" DROP COLUMN "payment_days"`);
        await queryRunner.query(`ALTER TABLE "bl_documents" DROP COLUMN "payment_term"`);
        await queryRunner.query(`ALTER TABLE "bl_customers" DROP COLUMN "salesperson_id"`);
        await queryRunner.query(`ALTER TABLE "bl_customers" DROP COLUMN "credit_limit"`);
        await queryRunner.query(`ALTER TABLE "bl_customers" DROP COLUMN "payment_days"`);
        await queryRunner.query(`ALTER TABLE "bl_customers" DROP COLUMN "payment_term"`);
        await queryRunner.query(`ALTER TABLE "bl_settings" DROP COLUMN "reminders"`);
        await queryRunner.query(`ALTER TABLE "bl_settings" DROP COLUMN "payment_term"`);
        await queryRunner.query(`ALTER TABLE "bl_settings" DROP COLUMN "bad_debt_account_id"`);
        await queryRunner.query(`DROP TABLE "bl_targets"`);
        await queryRunner.query(`DROP TABLE "bl_quotations"`);
        await queryRunner.query(`DROP TABLE "bl_writeoffs"`);
        await queryRunner.query(`DROP TABLE "bl_followups"`);
    }
}
