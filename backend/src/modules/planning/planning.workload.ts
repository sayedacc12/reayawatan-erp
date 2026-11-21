import { Injectable, OnModuleInit } from '@nestjs/common';
import { OrgUser } from '../../core/auth/decorators';
import { OwnedKpi, TasksRegistry } from '../../core/tasks/tasks.registry';
import { OrgAnalysis, PlanningAnalysis } from './planning-analysis.service';

const fmt = (v: number | null, unit: string) => (v === null ? null : `${Number(v.toFixed(2)).toLocaleString('en-US')} ${unit}`.trim());
const BAND: Record<string, OwnedKpi['status']> = { green: 'good', amber: 'warn', red: 'bad' };

/**
 * مؤشرات الخطط التي يملكها المستخدم: مؤشر مالكه باسمه، أو مؤشر على عنصر خطة هو مسؤوله.
 * تظهر في ملفه بشاشة المستخدمين وفي لوحته. التحليل يُحفظ مؤقتًا 30 ثانية لكل جمعية حتى لا يتكرر لكل مستخدم.
 */
@Injectable()
export class PlanningWorkload implements OnModuleInit {
  private readonly memo = new Map<string, { at: number; value: Promise<OrgAnalysis> }>();

  constructor(private readonly registry: TasksRegistry, private readonly analysis: PlanningAnalysis) {}

  onModuleInit() {
    this.registry.registerWorkload({ module: 'planning', name: 'التخطيط والموازنات', color: '#7c3aed', kpis: (u) => this.kpis(u) });
  }

  private analyze(org: string) {
    const hit = this.memo.get(org);
    if (hit && Date.now() - hit.at < 30000) return hit.value;
    const value = this.analysis.analyze(org);
    this.memo.set(org, { at: Date.now(), value });
    value.catch(() => this.memo.delete(org));
    return value;
  }

  async kpis(u: OrgUser): Promise<OwnedKpi[]> {
    const a = await this.analyze(u.organizationId);
    const name = u.fullName.trim();
    return a.kpis.filter((k) => {
      const plan = a.plans.get(k.planId);
      if (!plan || plan.status === 'rejected') return false;
      const item = k.itemId ? a.itemById.get(k.itemId) : null;
      return (k.ownerName?.trim() === name && !!name) || item?.ownerUserId === u.id;
    }).map((k) => {
      const plan = a.plans.get(k.planId)!;
      const st = a.kpiStat.get(k.id);
      return {
        id: k.id, code: k.code, title: k.name, group: `${plan.code} ${plan.title}`,
        target: fmt(st?.target ?? null, k.unit), actual: fmt(st?.actual ?? null, k.unit),
        status: st?.band ? BAND[st.band] ?? null : null, link: `/planning/kpis?kpi=${k.id}`,
      };
    });
  }
}
