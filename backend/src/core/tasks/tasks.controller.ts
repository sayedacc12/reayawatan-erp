import { Controller, Get } from '@nestjs/common';
import { AuthenticatedOnly, AuthUser, CurrentOrgUser, CurrentUser, OrgUser } from '../auth/decorators';
import { TasksRegistry } from './tasks.registry';
import { WorkloadService } from './workload.service';

/** جرس الإشعارات: المهام المعلقة عند المستخدم في كل الأنظمة */
@Controller('tasks')
export class TasksController {
  constructor(private readonly registry: TasksRegistry, private readonly workload: WorkloadService) {}

  @Get()
  async mine(@CurrentUser() user: AuthUser) {
    if (!user.organizationId) return { total: 0, groups: [] };
    return this.registry.collect(user as AuthUser & { organizationId: string });
  }

  /** ملف عملي: مهامي ومؤشراتي وطلباتي المفتوحة في كل الأنظمة (للوحتي) */
  @Get('workload')
  @AuthenticatedOnly('ملف عمل المستخدم نفسه فقط: يُحسب من حسابه الحالي ولا يقبل معرّف مستخدم آخر')
  mineWorkload(@CurrentOrgUser() user: OrgUser) {
    return this.workload.of(user);
  }
}
