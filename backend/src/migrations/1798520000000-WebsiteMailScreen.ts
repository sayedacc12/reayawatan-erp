import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * شاشة «البريد الإلكتروني» (/website/mail) لكل منشأة لها قائمة شاشات محددة وفيها «إعدادات الموقع»،
 * حتى تظهر الشاشة وتعمل صلاحيتها بعد التحديث (الشاشة غير المدرجة في القائمة تُخفى وتُسحب صلاحياتها، حتى عن المدير).
 * forward-only في أثرها كما في 1797200000000-StoreScreenAccess: down لا يحذف الشاشة حتى لا يسحب ما أضافه المدير يدويًا.
 */
export class WebsiteMailScreen1798520000000 implements MigrationInterface {
  name = 'WebsiteMailScreen1798520000000';

  async up(q: QueryRunner) {
    await q.query(`UPDATE organizations SET allowed_screens = allowed_screens || '["/website/mail"]'::jsonb
      WHERE allowed_screens IS NOT NULL AND jsonb_typeof(allowed_screens) = 'array'
        AND allowed_screens ? '/website/settings' AND NOT allowed_screens ? '/website/mail'`);
  }

  async down(): Promise<void> {
    // forward-only (انظر أعلاه)
  }
}
