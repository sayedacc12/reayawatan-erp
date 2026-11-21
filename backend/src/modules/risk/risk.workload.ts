import { Injectable, OnModuleInit } from '@nestjs/common';
import { DataSource, Not } from 'typeorm';
import { OrgUser } from '../../core/auth/decorators';
import { OwnedKpi, TasksRegistry } from '../../core/tasks/tasks.registry';
import { RiskItem } from './entities/risk.entity';

/** مؤشرات المخاطر الرئيسية (KRI) للمخاطر غير المغلقة التي مالكها المستخدم (باسمه) */
@Injectable()
export class RiskWorkload implements OnModuleInit {
  constructor(private readonly registry: TasksRegistry, private readonly db: DataSource) {}

  onModuleInit() {
    this.registry.registerWorkload({ module: 'risk', name: 'المخاطر والالتزام', color: '#dc2626', kpis: (u) => this.kpis(u) });
  }

  async kpis(u: OrgUser): Promise<OwnedKpi[]> {
    const name = u.fullName.trim();
    if (!name) return [];
    const risks = await this.db.getRepository(RiskItem).find({ where: { organizationId: u.organizationId, ownerName: name, riskState: Not('closed') } });
    return risks.flatMap((r) => (r.kris ?? []).map((k, i) => ({
      id: `${r.id}:${i}`, code: r.code, title: k.name, group: `${r.code} ${r.title}`,
      target: k.threshold || null, actual: k.current || null, status: k.breached ? 'bad' as const : k.current ? 'good' as const : null,
      link: `/risk/register/${r.id}`,
    })));
  }
}
