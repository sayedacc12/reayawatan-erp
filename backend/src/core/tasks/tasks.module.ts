import { Global, Module } from '@nestjs/common';
import { TasksController } from './tasks.controller';
import { TasksRegistry } from './tasks.registry';
import { WorkloadService } from './workload.service';

/**
 * المهام المعلقة (جرس الإشعارات). وحدة عامة: أي نظام يحقن TasksRegistry
 * ويسجل مصدر مهامه في onModuleInit.
 */
@Global()
@Module({
  controllers: [TasksController],
  providers: [TasksRegistry, WorkloadService],
  exports: [TasksRegistry, WorkloadService],
})
export class TasksModule {}
