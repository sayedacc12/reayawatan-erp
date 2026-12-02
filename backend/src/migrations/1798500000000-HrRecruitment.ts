import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * الاستقطاب والمقابلات الشخصية: إعلانات الوظائف (صفحة التوظيف بالموقع)، والمرشحون، والمقابلات بلجانها وتقييمها وتوصيتها
 * واعتماد التعيين، وإعدادات معايير التقييم في إعدادات الموارد البشرية. جداول وعمود جديد بقيمة افتراضية فقط، وقابلة للتراجع.
 */
export class HrRecruitment1798500000000 implements MigrationInterface {
    name = 'HrRecruitment1798500000000'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "hr_settings" ADD "recruitment_config" jsonb NOT NULL DEFAULT '{}'`);
        await queryRunner.query(`CREATE TABLE "hr_job_postings" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "organization_id" uuid NOT NULL, "job_id" uuid NOT NULL, "title" character varying(200) NOT NULL, "summary" character varying(3000) NOT NULL, "requirements" character varying(3000), "engagement" character varying(12) NOT NULL DEFAULT 'staff', "location" character varying(120), "closes_on" date, "is_published" boolean NOT NULL DEFAULT false, "created_by_name" character varying(200) NOT NULL, "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_hr_job_postings" PRIMARY KEY ("id"))`);
        await queryRunner.query(`CREATE INDEX "IDX_hr_job_postings_org" ON "hr_job_postings" ("organization_id", "is_published") `);
        await queryRunner.query(`CREATE TABLE "hr_candidates" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "organization_id" uuid NOT NULL, "candidate_no" integer NOT NULL, "full_name" character varying(200) NOT NULL, "email" character varying(200) NOT NULL, "phone" character varying(20), "city" character varying(100), "nationality" character varying(100), "gender" character varying(6), "education" character varying(40), "specialization" character varying(200), "experience_years" integer, "current_employer" character varying(200), "availability" character varying(100), "cover_letter" character varying(3000), "relative_disclosure" character varying(500), "source" character varying(12) NOT NULL DEFAULT 'manual', "posting_id" uuid, "job_id" uuid, "engagement" character varying(12) NOT NULL DEFAULT 'staff', "cv_key" character varying(200), "cv_name" character varying(200), "status" character varying(12) NOT NULL DEFAULT 'new', "note" character varying(1000), "employee_id" uuid, "consent_at" TIMESTAMP WITH TIME ZONE, "history" jsonb NOT NULL DEFAULT '[]', "created_by_name" character varying(200) NOT NULL, "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_hr_candidates" PRIMARY KEY ("id"))`);
        await queryRunner.query(`CREATE UNIQUE INDEX "UQ_hr_candidates_no" ON "hr_candidates" ("organization_id", "candidate_no") `);
        await queryRunner.query(`CREATE INDEX "IDX_hr_candidates_status" ON "hr_candidates" ("organization_id", "status") `);
        await queryRunner.query(`CREATE TABLE "hr_interviews" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "organization_id" uuid NOT NULL, "interview_no" integer NOT NULL, "candidate_id" uuid NOT NULL, "job_id" uuid NOT NULL, "round" integer NOT NULL DEFAULT '1', "interview_date" date NOT NULL, "interview_time" character varying(5), "mode" character varying(10) NOT NULL DEFAULT 'in_person', "location" character varying(200), "committee" jsonb NOT NULL DEFAULT '[]', "criteria" jsonb NOT NULL DEFAULT '[]', "pass_score" integer NOT NULL, "evaluations" jsonb NOT NULL DEFAULT '[]', "score" numeric(5,2), "recommendation" character varying(6), "recommendation_note" character varying(2000), "checks" jsonb, "recommended_by_name" character varying(200), "recommended_at" TIMESTAMP WITH TIME ZONE, "status" character varying(10) NOT NULL DEFAULT 'scheduled', "decision_note" character varying(2000), "board_decision_ref" character varying(100), "decided_by_id" uuid, "decided_by_name" character varying(200), "decided_at" TIMESTAMP WITH TIME ZONE, "history" jsonb NOT NULL DEFAULT '[]', "created_by_name" character varying(200) NOT NULL, "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_hr_interviews" PRIMARY KEY ("id"))`);
        await queryRunner.query(`CREATE UNIQUE INDEX "UQ_hr_interviews_no" ON "hr_interviews" ("organization_id", "interview_no") `);
        await queryRunner.query(`CREATE INDEX "IDX_hr_interviews_candidate" ON "hr_interviews" ("organization_id", "candidate_id") `);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`DROP INDEX "public"."IDX_hr_interviews_candidate"`);
        await queryRunner.query(`DROP INDEX "public"."UQ_hr_interviews_no"`);
        await queryRunner.query(`DROP TABLE "hr_interviews"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_hr_candidates_status"`);
        await queryRunner.query(`DROP INDEX "public"."UQ_hr_candidates_no"`);
        await queryRunner.query(`DROP TABLE "hr_candidates"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_hr_job_postings_org"`);
        await queryRunner.query(`DROP TABLE "hr_job_postings"`);
        await queryRunner.query(`ALTER TABLE "hr_settings" DROP COLUMN "recruitment_config"`);
    }
}
