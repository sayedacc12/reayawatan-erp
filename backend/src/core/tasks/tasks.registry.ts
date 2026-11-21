import { Injectable, Logger } from '@nestjs/common';
import { OrgUser } from '../auth/decorators';

/** مهمة معلقة عند المستخدم: إجراء ينتظره (اعتماد، مراجعة، تعديل طلب مرتجع ...) */
export interface PendingTask {
  /** معرّف فريد داخل النظام */
  id: string;
  title: string;
  subtitle?: string | null;
  /** مسار صفحة الإجراء في الواجهة */
  link: string;
  /** وقت وصول المهمة (لترتيبها) */
  at?: string | Date | null;
  /** تصنيف قصير داخل النظام، مثل: طلبات الموظفين، سندات الصرف */
  group?: string | null;
  /** المهمة متأخرة أو عاجلة */
  urgent?: boolean;
  /** مهمة سرية (معاملة أو مهمة سرية): لا يظهر عنوانها إلا لصاحبها، حتى لمدير النظام */
  confidential?: boolean;
  /**
   * من يحق له رؤية تفاصيل هذا العنصر في ملف عمل مستخدم آخر (يكفي واحدة). إن لم تُحدد فتكفي أي صلاحية في النظام.
   * لا تُرسل للواجهة.
   */
  viewAny?: string[];
}

/** مؤشر يملكه المستخدم (مؤشر خطة، هدف جودة، مؤشر وظيفته ...) */
export interface OwnedKpi {
  id: string;
  title: string;
  code?: string | null;
  /** تصنيف قصير داخل النظام، مثل: مؤشرات الخطط، أهداف الجودة */
  group?: string | null;
  /** المستهدف والفعلي نصًا جاهزًا للعرض (بالوحدة) */
  target?: string | null;
  actual?: string | null;
  /** حالة الأداء: good على المسار، warn يحتاج متابعة، bad متأخر، null بلا قراءة */
  status?: 'good' | 'warn' | 'bad' | null;
  /** وصف بديل للحالة حين لا تُقرأ للمؤشر قيمة مباشرة (مثل مؤشرات الوظيفة تقاس في تقييم الأداء) */
  statusLabel?: string | null;
  link: string;
  /**
   * من يحق له رؤية تفاصيل هذا العنصر في ملف عمل مستخدم آخر (يكفي واحدة). إن لم تُحدد فتكفي أي صلاحية في النظام.
   * لا تُرسل للواجهة.
   */
  viewAny?: string[];
}

/** طلب قدّمه المستخدم ولم يُغلق بعد (طلب شراء، طلب صرف، سلفة، إجازة ...) */
export interface OpenRequest {
  id: string;
  title: string;
  subtitle?: string | null;
  /** حالة الطلب بالعربي كما تظهر للمستخدم */
  status: string;
  link: string;
  at?: string | Date | null;
  group?: string | null;
  /** أُعيد للمستخدم للتعديل: يحتاج إجراءً منه */
  returned?: boolean;
  /**
   * من يحق له رؤية تفاصيل هذا العنصر في ملف عمل مستخدم آخر (يكفي واحدة). إن لم تُحدد فتكفي أي صلاحية في النظام.
   * لا تُرسل للواجهة.
   */
  viewAny?: string[];
}

/** مصدر المؤشرات والطلبات المفتوحة لنظام معيّن (لملف المستخدم ولوحته) */
export interface WorkloadSource {
  module: string;
  name: string;
  color?: string;
  /** صلاحيات رؤية تفاصيل عناصر هذا المصدر في ملف عمل مستخدم آخر (الافتراضي لكل عناصره) */
  viewAny?: string[];
  kpis?: (user: OrgUser) => Promise<OwnedKpi[]>;
  requests?: (user: OrgUser) => Promise<OpenRequest[]>;
}

export interface SourceGroup<T> { module: string; name: string; color: string; count: number; items: T[] }

/** مصدر مهام في نظام معيّن. يُسجل من الوحدة نفسها عند التشغيل */
export interface TaskSource {
  /** كود النظام (الوحدة) مثل hr أو accounting */
  module: string;
  /** اسم النظام بالعربي كما يظهر في تبويبات الإشعارات */
  name: string;
  /** لون تبويب النظام */
  color?: string;
  /** صلاحيات رؤية تفاصيل مهام هذا المصدر في ملف عمل مستخدم آخر (الافتراضي لكل عناصره) */
  viewAny?: string[];
  collect: (user: OrgUser) => Promise<PendingTask[]>;
}

/**
 * سجل المهام المعلقة: كل نظام يسجل مصدرًا يعيد ما ينتظر المستخدم من إجراءات،
 * والسجل يجمعها في استدعاء واحد لجرس الإشعارات مقسمة حسب الأنظمة.
 */
@Injectable()
export class TasksRegistry {
  private readonly log = new Logger('Tasks');
  private readonly sources: TaskSource[] = [];

  private readonly workloads: WorkloadSource[] = [];

  register(source: TaskSource) {
    this.sources.push(source);
  }

  /** يسجل مصدر مؤشرات المستخدم وطلباته المفتوحة في نظام معيّن */
  registerWorkload(source: WorkloadSource) {
    this.workloads.push(source);
  }

  /** المؤشرات التي يملكها المستخدم، مقسمة حسب الأنظمة */
  kpis(user: OrgUser) {
    return this.gather<OwnedKpi>(user, (s) => s.kpis, (a, b) => (a.code ?? a.title).localeCompare(b.code ?? b.title, 'ar'));
  }

  /** طلبات المستخدم المفتوحة، مقسمة حسب الأنظمة (المعادة له أولًا ثم الأحدث) */
  requests(user: OrgUser) {
    return this.gather<OpenRequest>(user, (s) => s.requests, (a, b) =>
      Number(!!b.returned) - Number(!!a.returned) || String(b.at ?? '').localeCompare(String(a.at ?? '')));
  }

  private async gather<T extends { viewAny?: string[] }>(user: OrgUser, pick: (s: WorkloadSource) => ((u: OrgUser) => Promise<T[]>) | undefined, sort: (a: T, b: T) => number) {
    const groups = await Promise.all(this.workloads.filter((s) => pick(s)).map(async (s) => {
      let items: T[] = [];
      try {
        items = (await pick(s)!(user)).map((i) => {
          const it = i as T & { at?: string | Date | null; viewAny?: string[] };
          const out = it.viewAny || !s.viewAny ? it : { ...it, viewAny: s.viewAny };
          return it.at ? { ...out, at: new Date(it.at).toISOString() } : out;
        });
      } catch (e) {
        this.log.warn(`Workload source ${s.module} failed: ${(e as Error).message}`);
      }
      return { module: s.module, name: s.name, color: s.color ?? '#6366f1', items };
    }));
    const merged = new Map<string, SourceGroup<T>>();
    for (const g of groups) {
      const cur = merged.get(g.module);
      if (cur) cur.items.push(...g.items);
      else merged.set(g.module, { ...g, count: 0, items: [...g.items] });
    }
    const out = [...merged.values()].filter((g) => g.items.length).map((g) => ({ ...g, count: g.items.length, items: g.items.sort(sort).slice(0, 100) }));
    return { total: out.reduce((n, g) => n + g.count, 0), groups: out };
  }

  async collect(user: OrgUser) {
    const groups = await Promise.all(this.sources.map(async (s) => {
      try {
        const items = (await s.collect(user)).map((i) => (i.viewAny || !s.viewAny ? i : { ...i, viewAny: s.viewAny }));
        return { module: s.module, name: s.name, color: s.color ?? '#6366f1', items };
      } catch (e) {
        // تعطل مصدر واحد لا يوقف جرس الإشعارات كله
        this.log.warn(`Task source ${s.module} failed: ${(e as Error).message}`);
        return { module: s.module, name: s.name, color: s.color ?? '#6366f1', items: [] as PendingTask[] };
      }
    }));
    const merged = new Map<string, { module: string; name: string; color: string; items: PendingTask[] }>();
    for (const g of groups) {
      const cur = merged.get(g.module);
      if (cur) cur.items.push(...g.items);
      else merged.set(g.module, { ...g, items: [...g.items] });
    }
    const out = [...merged.values()].filter((g) => g.items.length).map((g) => ({
      ...g,
      count: g.items.length,
      urgent: g.items.filter((i) => i.urgent).length,
      items: g.items
        .map((i) => ({ ...i, at: i.at ? new Date(i.at).toISOString() : null }))
        .sort((a, b) => Number(!!b.urgent) - Number(!!a.urgent) || (a.at ?? '').localeCompare(b.at ?? ''))
        .slice(0, 50),
    }));
    return { total: out.reduce((s, g) => s + g.count, 0), groups: out };
  }
}
