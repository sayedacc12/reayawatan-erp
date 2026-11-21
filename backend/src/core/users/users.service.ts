import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import * as bcrypt from 'bcryptjs';
import { Repository } from 'typeorm';
import { OrgUser } from '../auth/decorators';
import { User } from '../entities';
import { PermissionResolver } from '../auth/permission-resolver.service';
import { RolesService } from '../roles/roles.service';
import { propagatePerson } from './person-sync';
import { CreateUserDto, UpdateUserDto } from './users.dto';

/** صلاحية ملفات الموظفين (وحدة الموارد البشرية) */
const HR_EMPLOYEES_MANAGE = 'hr.employees.manage';

@Injectable()
export class UsersService {
  constructor(
    @InjectRepository(User) private readonly users: Repository<User>,
    private readonly roles: RolesService,
    private readonly resolver: PermissionResolver,
  ) {}

  async list(actor: OrgUser) {
    const users = await this.users.find({
      where: { organizationId: actor.organizationId },
      relations: { roles: true },
      order: { fullName: 'ASC' },
    });
    return users.map((u) => this.present(u));
  }

  async create(actor: OrgUser, dto: CreateUserDto) {
    if (dto.isSuperadmin && !actor.isSuperadmin) {
      throw new ForbiddenException('فقط مدير النظام يمكنه إنشاء مدير نظام');
    }
    const email = dto.email.trim().toLowerCase();
    await this.ensureUniqueEmail(email);
    const roles = await this.roles.loadForAssignment(actor, dto.roleIds);
    await this.roles.assertCanAssign(actor, roles);

    const user = await this.users.save(this.users.create({
      organizationId: actor.organizationId,
      fullName: dto.fullName.trim(),
      email,
      passwordHash: await bcrypt.hash(dto.password, 12),
      isActive: dto.isActive ?? true,
      isSuperadmin: dto.isSuperadmin ?? false,
      roles,
    }));
    return this.get(actor, user.id);
  }

  async update(actor: OrgUser, id: string, dto: UpdateUserDto) {
    const user = await this.find(actor, id);

    // تعديل مدير نظام أو منح/سحب صفة مدير النظام: لمدير النظام فقط
    if ((user.isSuperadmin || dto.isSuperadmin !== undefined) && !actor.isSuperadmin) {
      throw new ForbiddenException('فقط مدير النظام يمكنه تعديل حسابات مديري النظام');
    }
    if (id === actor.id && (dto.isActive === false || dto.isSuperadmin === false)) {
      throw new BadRequestException('لا يمكنك إيقاف حسابك أو سحب صلاحية مدير النظام من نفسك');
    }
    const losesAdmin =
      user.isSuperadmin && user.isActive && (dto.isActive === false || dto.isSuperadmin === false);
    if (losesAdmin && (await this.activeSuperadminCount(actor.organizationId)) <= 1) {
      throw new BadRequestException('يجب أن يبقى مدير نظام واحد نشط على الأقل');
    }

    const oldName = user.fullName;
    if (dto.fullName !== undefined) user.fullName = dto.fullName.trim();
    if (dto.email !== undefined) {
      const email = dto.email.trim().toLowerCase();
      if (email !== user.email) await this.ensureUniqueEmail(email);
      user.email = email;
    }
    if (dto.password !== undefined) user.passwordHash = await bcrypt.hash(dto.password, 12);
    if (dto.isActive !== undefined) user.isActive = dto.isActive;
    if (dto.isSuperadmin !== undefined) user.isSuperadmin = dto.isSuperadmin;
    if (dto.roleIds !== undefined) {
      const roles = await this.roles.loadForAssignment(actor, dto.roleIds);
      const current = new Set(user.roles.map((r) => r.id));
      // لا يضيف أحد لنفسه دورًا جديدًا (ومنه دور تكليف مؤقت يريد جعله دائمًا)
      if (id === actor.id && !actor.isSuperadmin && roles.some((r) => !current.has(r.id))) {
        throw new ForbiddenException('لا يمكنك إضافة أدوار لنفسك؛ يضيفها مستخدم آخر');
      }
      await this.roles.assertCanAssign(actor, roles.filter((r) => !current.has(r.id)));
      user.roles = roles;
    }
    await this.users.manager.transaction(async (em) => {
      // اسم حساب الدخول هو اسم ملف الموظف المربوط به (ما لم تنتهِ خدمته فيبقى ملفه كما أُغلق).
      // الاسم الرسمي في ملف الموظف لا يغيّره إلا من يملك صلاحية ملفات الموظفين، ولا يغيّر أحد ملفه بنفسه.
      const renamed = user.fullName !== oldName;
      const hrEditor = actor.isSuperadmin || (actor.permissions.includes(HR_EMPLOYEES_MANAGE) && id !== actor.id);
      // يُقفل ملف الموظف قبل الحساب، بترتيب مسار الموارد البشرية نفسه، حتى لا يتعارض تعديلان متزامنان
      const [emp]: { full_name: string }[] = renamed && hrEditor
        ? await em.query(`SELECT full_name FROM hr_employees WHERE organization_id = $1 AND user_id = $2 AND status <> 'terminated' FOR UPDATE`, [actor.organizationId, id])
        : [];
      await em.save(user);
      if (!renamed) return;
      let employeeName: string | null = null;
      if (emp && emp.full_name !== user.fullName) {
        employeeName = emp.full_name;
        await em.query(`UPDATE hr_employees SET full_name = $1 WHERE organization_id = $2 AND user_id = $3 AND status <> 'terminated'`, [user.fullName, actor.organizationId, id]);
      }
      // ومعه المسؤوليات والتكليفات والدعوات الجارية في الأنظمة الأخرى (لا يعمّمه أحد بتعديل حسابه بنفسه)
      if (id === actor.id && !actor.isSuperadmin) return;
      await propagatePerson(em, { org: actor.organizationId, userId: id, newName: user.fullName, oldNames: [oldName, employeeName ?? ''], byName: actor.isSuperadmin });
    });
    return this.get(actor, id);
  }

  private async get(actor: OrgUser, id: string) {
    return this.present(await this.find(actor, id));
  }

  /**
   * المستخدم كما يراه النظام (بصلاحياته الفعلية) لحساب ملف عمله. الموقوف يُعرض بلا صلاحيات،
   * فتظهر مؤشراته وطلباته المسجلة باسمه دون مهام الاعتماد.
   */
  async asOrgUser(actor: OrgUser, id: string): Promise<OrgUser> {
    const user = await this.find(actor, id);
    const resolved = user.isActive ? await this.resolver.resolve(user.id) : null;
    if (resolved?.organizationId === actor.organizationId) return resolved as OrgUser;
    return {
      id: user.id, organizationId: actor.organizationId, organizationName: actor.organizationName, organizationSlug: actor.organizationSlug,
      email: user.email, username: user.username, fullName: user.fullName, isSuperadmin: false, isPlatformAdmin: false, permissions: [],
    };
  }

  /** كل مستخدمي الجمعية بصلاحياتهم الفعلية (لأعداد جدول المستخدمين) */
  async allAsOrgUsers(actor: OrgUser): Promise<OrgUser[]> {
    const rows = await this.users.find({ where: { organizationId: actor.organizationId }, select: { id: true } });
    const out: OrgUser[] = [];
    for (const r of rows) out.push(await this.asOrgUser(actor, r.id));
    return out;
  }

  private async find(actor: OrgUser, id: string) {
    const user = await this.users.findOne({
      where: { id, organizationId: actor.organizationId },
      relations: { roles: true },
    });
    if (!user) throw new NotFoundException('المستخدم غير موجود');
    return user;
  }

  private async ensureUniqueEmail(email: string) {
    if (await this.users.exist({ where: { email } })) {
      throw new ConflictException('البريد الإلكتروني مستخدم بالفعل');
    }
  }

  private activeSuperadminCount(organizationId: string) {
    return this.users.count({ where: { organizationId, isSuperadmin: true, isActive: true } });
  }

  private present(u: User) {
    return {
      id: u.id,
      fullName: u.fullName,
      email: u.email,
      isActive: u.isActive,
      isSuperadmin: u.isSuperadmin,
      lastLoginAt: u.lastLoginAt,
      createdAt: u.createdAt,
      roles: u.roles.map((r) => ({ id: r.id, name: r.name })),
    };
  }
}
