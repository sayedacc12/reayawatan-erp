import { Throttle } from '@nestjs/throttler';
import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Req } from '@nestjs/common';
import type { Request } from 'express';
import { CurrentOrgUser, OrgUser, RequirePermissions } from '../auth/decorators';
import { PasswordResetService } from '../auth/password-reset.service';
import { CORE_PERMISSIONS } from '../core.manifest';
import { WorkloadService } from '../tasks/workload.service';
import { AssignmentsService } from './assignments.service';
import {
  CreateAssignmentDto, CreateUserDto, EmailTempPasswordDto, TempPasswordDto, TwoFactorRequireAllDto, TwoFactorRequiredDto, UpdateUserDto,
} from './users.dto';
import { UsersService } from './users.service';

@Controller('users')
export class UsersController {
  constructor(
    private readonly users: UsersService,
    private readonly resets: PasswordResetService,
    private readonly assignments: AssignmentsService,
    private readonly workload: WorkloadService,
  ) {}

  @Get()
  @RequirePermissions(CORE_PERMISSIONS.usersRead)
  list(@CurrentOrgUser() actor: OrgUser) {
    return this.users.list(actor);
  }

  /** أعداد مهام كل مستخدم ومؤشراته وطلباته المفتوحة (أرقام فقط) لجدول المستخدمين */
  @Get('workload-counts')
  @RequirePermissions(CORE_PERMISSIONS.usersRead)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  workloadCounts(@CurrentOrgUser() actor: OrgUser) {
    return this.workload.counts(actor.organizationId, () => this.users.allAsOrgUsers(actor));
  }

  /** ملف عمل مستخدم: المؤشرات التي يملكها، ومهامه، وطلباته المفتوحة في كل الأنظمة */
  @Get(':id/workload')
  @RequirePermissions(CORE_PERMISSIONS.usersRead)
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  async userWorkload(@CurrentOrgUser() actor: OrgUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.workload.view(await this.users.asOrgUser(actor, id), actor);
  }

  /** طلبات «نسيت كلمة المرور» من موظفي الشركة وسجل كلمات المرور المؤقتة */
  @Get('password-resets')
  @RequirePermissions(CORE_PERMISSIONS.usersManage)
  passwordResets(@CurrentOrgUser() actor: OrgUser) {
    return this.resets.orgOverview(actor);
  }

  /** كلمة مرور مؤقتة لموظف: تظهر مرة واحدة، صالحة 24 ساعة، ويغيّرها عند أول دخول، وتُرسل لبريده إن طُلب */
  @Post(':id/temp-password')
  @RequirePermissions(CORE_PERMISSIONS.usersManage)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  tempPassword(@CurrentOrgUser() actor: OrgUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: TempPasswordDto) {
    return this.resets.issueByOrg(actor, id, { sendEmail: dto?.sendEmail });
  }

  /** زر «إرسال إلى البريد» في نافذة الكلمة المؤقتة: يرسل الكلمة الصالحة الحالية لبريد صاحب الحساب */
  @Post(':id/temp-password/email')
  @RequirePermissions(CORE_PERMISSIONS.usersManage)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  emailTempPassword(@CurrentOrgUser() actor: OrgUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: EmailTempPasswordDto) {
    return this.resets.emailByOrg(actor, id, dto.password);
  }

  /** إلزام التحقق بخطوتين في الجمعية: الكل، ومن أُلزم بعينه */
  @Get('two-factor-policy')
  @RequirePermissions(CORE_PERMISSIONS.usersManage)
  twoFactorPolicy(@CurrentOrgUser() actor: OrgUser) {
    return this.users.twoFactorPolicy(actor);
  }

  /** إلزام كل مستخدمي الجمعية أو إلغاؤه (مدير النظام فقط) */
  @Put('two-factor-policy')
  @RequirePermissions(CORE_PERMISSIONS.usersManage)
  setTwoFactorPolicy(@CurrentOrgUser() actor: OrgUser, @Body() dto: TwoFactorRequireAllDto, @Req() req: Request) {
    return this.users.setRequireAll(actor, dto.requireAll, { ip: req.ip ?? null, userAgent: req.get('user-agent') ?? null });
  }

  /** إلزام مستخدم بعينه بالتحقق بخطوتين أو إلغاؤه */
  @Put(':id/two-factor/required')
  @RequirePermissions(CORE_PERMISSIONS.usersManage)
  setTwoFactorRequired(@CurrentOrgUser() actor: OrgUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: TwoFactorRequiredDto, @Req() req: Request) {
    return this.users.setTwoFactorRequired(actor, id, dto.required, { ip: req.ip ?? null, userAgent: req.get('user-agent') ?? null });
  }

  /** التحقق بخطوتين لموظف: حالته وأجهزته الموثوقة وسجل دخوله */
  @Get(':id/two-factor')
  @RequirePermissions(CORE_PERMISSIONS.usersManage)
  twoFactor(@CurrentOrgUser() actor: OrgUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.users.twoFactorView(actor, id);
  }

  /** موظف فقد جواله: إلغاء التحقق بخطوتين وكل أجهزته الموثوقة */
  @Post(':id/two-factor/reset')
  @RequirePermissions(CORE_PERMISSIONS.usersManage)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @HttpCode(200)
  twoFactorReset(@CurrentOrgUser() actor: OrgUser, @Param('id', ParseUUIDPipe) id: string, @Req() req: Request) {
    return this.users.twoFactorReset(actor, id, { ip: req.ip ?? null, userAgent: req.get('user-agent') ?? null });
  }

  /** إلغاء جهاز موثوق لموظف */
  @Post(':id/devices/:deviceId/revoke')
  @RequirePermissions(CORE_PERMISSIONS.usersManage)
  @HttpCode(200)
  revokeDevice(
    @CurrentOrgUser() actor: OrgUser, @Param('id', ParseUUIDPipe) id: string, @Param('deviceId', ParseUUIDPipe) deviceId: string, @Req() req: Request,
  ) {
    return this.users.revokeDevice(actor, id, deviceId, { ip: req.ip ?? null, userAgent: req.get('user-agent') ?? null });
  }

  @Post()
  @RequirePermissions(CORE_PERMISSIONS.usersManage)
  create(@CurrentOrgUser() actor: OrgUser, @Body() dto: CreateUserDto) {
    return this.users.create(actor, dto);
  }

  @Patch(':id')
  @RequirePermissions(CORE_PERMISSIONS.usersManage)
  update(@CurrentOrgUser() actor: OrgUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateUserDto) {
    return this.users.update(actor, id, dto);
  }

  /** التكليفات: أدوار مؤقتة بتاريخ بداية ونهاية تسقط تلقائيًا */
  @Get('assignments')
  @RequirePermissions(CORE_PERMISSIONS.usersRead)
  listAssignments(@CurrentOrgUser() actor: OrgUser) {
    return this.assignments.list(actor);
  }

  @Post(':id/assignments')
  @RequirePermissions(CORE_PERMISSIONS.usersManage)
  assign(@CurrentOrgUser() actor: OrgUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CreateAssignmentDto) {
    return this.assignments.create(actor, id, dto);
  }

  @Post('assignments/:aid/end')
  @RequirePermissions(CORE_PERMISSIONS.usersManage)
  endAssignment(@CurrentOrgUser() actor: OrgUser, @Param('aid', ParseUUIDPipe) aid: string) {
    return this.assignments.end(actor, aid);
  }
}
