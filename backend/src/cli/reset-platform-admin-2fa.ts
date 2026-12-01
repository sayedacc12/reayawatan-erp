import { DataSource } from 'typeorm';
import { dataSourceOptions } from '../config/data-source';

/**
 * مالك المنصة فقد جواله ولم تبق معه رموز استعادة: يُلغى التحقق بخطوتين لحسابه وكل أجهزته الموثوقة من الخادم نفسه،
 * لأنه لا يوجد من هو أعلى منه ليلغيه. يدخل بعدها بكلمة المرور وحدها، ثم يفعّله من جديد من صفحة «حسابي».
 * التشغيل على الخادم:
 *   docker compose exec backend node dist/cli/reset-platform-admin-2fa.js
 */
async function main() {
  const db = new DataSource(dataSourceOptions());
  await db.initialize();
  try {
    const [owner] = await db.query(
      `SELECT id, username, email FROM users WHERE is_platform_admin AND platform_role IS NULL ORDER BY created_at LIMIT 1`,
    );
    if (!owner) throw new Error('No platform owner account found');
    await db.transaction(async (em) => {
      await em.query(`DELETE FROM user_two_factor WHERE user_id = $1`, [owner.id]);
      await em.query(`UPDATE user_trusted_devices SET revoked_at = now(), revoked_by_name = 'الخادم' WHERE user_id = $1 AND revoked_at IS NULL`, [owner.id]);
      await em.query(`INSERT INTO user_auth_events (user_id, action, by_name) VALUES ($1, 'two_factor_reset', 'الخادم')`, [owner.id]);
    });
    console.log(`Two-step verification turned off for ${owner.username ?? owner.email}. Sign in with the password, then turn it on again from «حسابي».`);
  } finally {
    await db.destroy();
  }
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
