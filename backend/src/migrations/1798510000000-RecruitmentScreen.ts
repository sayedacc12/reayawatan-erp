import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * شاشة «التوظيف والمقابلات» (/hr/recruitment) لكل منشأة لها قائمة شاشات محددة وفيها «الموظفون»،
 * حتى تظهر الشاشة وتعمل صلاحياتها بعد التحديث (الشاشة غير المدرجة في القائمة تُخفى وتُسحب صلاحياتها).
 * forward-only في أثرها كما في 1797200000000-StoreScreenAccess: down لا يحذف الشاشة حتى لا يسحب ما أضافه المدير يدويًا.
 */
export class RecruitmentScreen1798510000000 implements MigrationInterface {
  name = 'RecruitmentScreen1798510000000';

  async up(q: QueryRunner) {
    await q.query(`UPDATE organizations SET allowed_screens = allowed_screens || '["/hr/recruitment"]'::jsonb
      WHERE allowed_screens IS NOT NULL AND jsonb_typeof(allowed_screens) = 'array'
        AND allowed_screens ? '/hr/employees' AND NOT allowed_screens ? '/hr/recruitment'`);
  }

  async down(): Promise<void> {
    // forward-only (انظر أعلاه)
  }
}
