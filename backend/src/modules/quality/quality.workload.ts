import { Injectable, OnModuleInit } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { OrgUser } from '../../core/auth/decorators';
import { OwnedKpi, TasksRegistry } from '../../core/tasks/tasks.registry';
import { QmsObjective } from './entities/quality.entity';
import { ImprovementService } from './improvement.service';
import { QmsCore } from './quality-core.service';

const STATUS: Record<string, OwnedKpi['status']> = { achieved: 'good', on_track: 'warn', behind: 'bad', no_data: null };

/** أهداف الجودة النشطة لهذه السنة التي مسؤولها المستخدم (باسمه) */
@Injectable()
export class QualityWorkload implements OnModuleInit {
  constructor(private readonly registry: TasksRegistry, private readonly db: DataSource, private readonly improvement: ImprovementService, private readonly core: QmsCore) {}

  onModuleInit() {
    this.registry.registerWorkload({ module: 'quality', name: 'الجودة', color: '#0891b2', kpis: (u) => this.kpis(u) });
  }

  async kpis(u: OrgUser): Promise<OwnedKpi[]> {
    const name = u.fullName.trim();
    if (!name) return [];
    const year = new Date(Date.now() + 3 * 3600000).getUTCFullYear();
    const rows = await this.db.getRepository(QmsObjective).find({ where: { organizationId: u.organizationId, ownerName: name, isActive: true, year } });
    if (!rows.length) return [];
    const depts = await this.core.deptNames(u.organizationId);
    return Promise.all(rows.map(async (o) => {
      const r = await this.improvement.objectiveRow(o, depts);
      return {
        id: o.id, title: `${o.title}: ${o.kpi}`, group: 'أهداف الجودة',
        target: `${o.target} ${o.unit}`.trim(), actual: r.current === null ? null : `${r.current} ${o.unit}`.trim(),
        status: STATUS[r.status] ?? null, link: '/quality/objectives',
      };
    }));
  }
}
