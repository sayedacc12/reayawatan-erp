import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Req } from '@nestjs/common';
import type { Request } from 'express';
import { Throttle } from '@nestjs/throttler';
import { AuthUser, CurrentUser, RequirePermissions } from '../auth/decorators';
import { PasswordResetService } from '../auth/password-reset.service';
import { originOf } from '../subscriptions/subscriptions.controller';
import { ResetPasswordDto } from '../subscriptions/subscriptions.dto';
import { PLATFORM_PERMISSIONS } from '../core.manifest';
import { CreateOrganizationDto, SetOrganizationModulesDto, UpdateOrganizationDto } from './organizations.dto';
import { OrganizationsService } from './organizations.service';
import { EmailTempPasswordDto } from '../users/users.dto';

@Controller('platform')
@RequirePermissions(PLATFORM_PERMISSIONS.organizationsManage)
export class OrganizationsController {
  constructor(private readonly orgs: OrganizationsService, private readonly resets: PasswordResetService) {}

  @Get('modules')
  optionalModules() {
    return this.orgs.optionalModules();
  }

  @Get('organizations')
  list() {
    return this.orgs.list();
  }

  @Post('organizations')
  create(@Body() dto: CreateOrganizationDto) {
    return this.orgs.create(dto);
  }

  @Patch('organizations/:id')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateOrganizationDto) {
    return this.orgs.update(id, dto);
  }

  @Get('organizations/:id/admins')
  admins(@Param('id', ParseUUIDPipe) id: string) {
    return this.orgs.admins(id);
  }

  @Post('organizations/:id/admins/:userId/two-factor/reset')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @HttpCode(200)
  resetAdminTwoFactor(
    @CurrentUser() actor: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Param('userId', ParseUUIDPipe) userId: string, @Req() req: Request,
  ) {
    return this.orgs.resetAdminTwoFactor(id, userId, { id: actor.id, name: `${actor.fullName} (إدارة المنصة)` }, { ip: req.ip ?? null, userAgent: req.get('user-agent') ?? null });
  }

  @Post('organizations/:id/admins/:userId/reset-password')
  resetAdminPassword(
    @CurrentUser() actor: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Param('userId', ParseUUIDPipe) userId: string,
    @Body() dto: ResetPasswordDto, @Req() req: Request,
  ) {
    return this.orgs.resetAdminPassword(id, userId, `${actor.fullName} (إدارة المنصة)`, { sendEmail: dto?.sendEmail, origin: originOf(req) });
  }

  /** طلبات «نسيت كلمة المرور» من مديري أنظمة الجمعيات وفريق المنصة، وسجلها */
  @Get('password-resets')
  passwordResets() {
    return this.resets.platformOverview();
  }

  @Post('password-resets/:id/issue')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  issuePasswordReset(@CurrentUser() actor: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ResetPasswordDto) {
    return this.resets.issueByPlatform(actor, id, { sendEmail: dto?.sendEmail });
  }

  @Post('password-resets/:id/email')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  emailPasswordReset(@CurrentUser() actor: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: EmailTempPasswordDto) {
    return this.resets.emailByPlatform(actor, id, dto.password);
  }

  /** تفعيل/إيقاف الوحدات الاختيارية لجمعية */
  @Put('organizations/:id/modules')
  setModules(@Param('id', ParseUUIDPipe) id: string, @Body() dto: SetOrganizationModulesDto) {
    return this.orgs.setModules(id, dto.modules);
  }
}
