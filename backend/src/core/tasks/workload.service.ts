import { Injectable } from '@nestjs/common';
import { OrgUser } from '../auth/decorators';
import { PendingTask, SourceGroup, TasksRegistry } from './tasks.registry';

type Item = { id: string; viewAny?: string[]; confidential?: boolean };
/** hiddenCount: عناصر في المجموعة لا يحق للمشاهد رؤية تفاصيلها. hidden: لا يظهر منها شيء */
type Group<T> = SourceGroup<T> & { urgent?: number; hidden?: boolean; hiddenCount?: number };
type Part<T> = { total: number; groups: Group<T>[] };
export interface Workload {
  tasks: Part<PendingTask>;
  kpis: Part<Item>;
  requests: Part<Item>;
}
type Counts = Record<string, { tasks: number; urgent: number; kpis: number; requests: number }>;

/**
 * ملف عمل المستخدم: المهام التي تنتظره، والمؤشرات التي يملكها، وطلباته المفتوحة في كل الأنظمة.
 * يراه صاحبه كاملًا في لوحته، ويراه من يملك صلاحية عرض المستخدمين في شاشة المستخدمين، بقيود:
 * - كل عنصر يظهر بتفاصيله فقط لمن يملك صلاحية رؤيته في نظامه (viewAny، وإلا فأي صلاحية في النظام)،
 *   وغيره يُحسب في العدد ولا تظهر تفاصيله.
 * - المهام السرية لا يظهر عنوانها لغير صاحبها، حتى لمدير النظام.
 */
@Injectable()
export class WorkloadService {
  /** أعداد جدول المستخدمين تُحفظ دقيقة لكل جمعية، فتكرار فتح الشاشة لا يعيد الحساب */
  private readonly countsMemo = new Map<string, { at: number; value: Promise<Counts> }>();

  constructor(private readonly registry: TasksRegistry) {}

  async of(target: OrgUser): Promise<Workload> {
    const [tasks, kpis, requests] = await Promise.all([this.registry.collect(target), this.registry.kpis(target), this.registry.requests(target)]);
    return this.strip({ tasks, kpis, requests } as Workload);
  }

  /** ملف عمل مستخدم آخر كما يحق للمشاهد أن يراه */
  async view(target: OrgUser, viewer: OrgUser): Promise<Workload> {
    const [tasks, kpis, requests] = await Promise.all([this.registry.collect(target), this.registry.kpis(target), this.registry.requests(target)]);
    const w = { tasks, kpis, requests } as Workload;
    if (target.id === viewer.id) return this.strip(w);
    const may = (module: string, it: Item) => viewer.isSuperadmin || (it.viewAny
      ? it.viewAny.some((p) => viewer.permissions.includes(p))
      : viewer.permissions.some((p) => p.startsWith(`${module}.`)));
    const filter = <T extends Item>(part: Part<T>, mask?: (it: T) => T): Part<T> => ({
      total: part.total,
      groups: part.groups.map((g) => {
        const shown = g.items.filter((it) => may(g.module, it)).map((it) => (mask ? mask(it) : it));
        const hiddenCount = g.count - shown.length;
        return { ...g, items: shown, hiddenCount, hidden: !shown.length };
      }),
    });
    const maskTask = (t: PendingTask): PendingTask => (t.confidential
      ? { id: `conf:${t.id}`, title: 'مهمة سرية', subtitle: 'لا يظهر عنوانها إلا لصاحبها', link: '', at: t.at, group: t.group, urgent: t.urgent, confidential: true }
      : t);
    return this.strip({ tasks: filter(w.tasks, maskTask), kpis: filter(w.kpis), requests: filter(w.requests) });
  }

  /** صلاحيات الرؤية للاستخدام الداخلي فقط، لا تُرسل للواجهة */
  private strip(w: Workload): Workload {
    const clean = <T extends Item>(p: Part<T>): Part<T> => ({
      ...p, groups: p.groups.map((g) => ({ ...g, items: g.items.map(({ viewAny: _v, ...rest }) => rest as T) })),
    });
    return { tasks: clean(w.tasks), kpis: clean(w.kpis), requests: clean(w.requests) };
  }

  /** أعداد المهام والمؤشرات والطلبات لمستخدمي جمعية (لجدول المستخدمين)، بتوازٍ محدود وتخزين مؤقت دقيقة */
  counts(org: string, load: () => Promise<OrgUser[]>): Promise<Counts> {
    const hit = this.countsMemo.get(org);
    if (hit && Date.now() - hit.at < 60_000) return hit.value;
    const value = load().then((targets) => this.compute(targets));
    this.countsMemo.set(org, { at: Date.now(), value });
    value.catch(() => this.countsMemo.delete(org));
    return value;
  }

  private async compute(targets: OrgUser[]) {
    const out: Counts = {};
    const queue = [...targets];
    const worker = async () => {
      for (let u = queue.shift(); u; u = queue.shift()) {
        const [tasks, kpis, requests] = await Promise.all([this.registry.collect(u), this.registry.kpis(u), this.registry.requests(u)]);
        out[u.id] = { tasks: tasks.total, urgent: tasks.groups.reduce((n, g) => n + (g.urgent ?? 0), 0), kpis: kpis.total, requests: requests.total };
      }
    };
    await Promise.all(Array.from({ length: 3 }, worker));
    return out;
  }
}
