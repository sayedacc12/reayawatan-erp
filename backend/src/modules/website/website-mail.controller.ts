import { Body, Controller, ForbiddenException, Get, NotFoundException, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { CurrentOrgUser, OrgUser, RequirePermissions } from '../../core/auth/decorators';
import { companySlug } from '../../core/company';
import { MailSettingsDto, MailTestDto } from '../../core/mail/mail.controller';
import { MailService } from '../../core/mail/mail.service';
import { WEBSITE_PERMISSIONS as P } from './website.manifest';

const UUID = new ParseUUIDPipe({ version: undefined, errorHttpStatusCode: 404 });

/**
 * البريد الإلكتروني للشركة: حالة الإرسال والرسالة التجريبية والإعدادات وسجل الرسائل.
 * في وضع الشركة الواحدة لا يوجد مدير منصة، فتُدار هذه الشاشة من داخل الشركة بصلاحية website.mail.manage.
 * خارج وضع الشركة الواحدة (سنابل متعددة المنشآت) أو من منشأة غير الشركة: 404، لأن الإعدادات عامة للنظام كله.
 * وتغيير الإعدادات وإعادة الإرسال لمدير الشركة وحده (لا لأي دور يحمل الصلاحية)، لأنها تحدد مستلمي تنبيهات الأمان.
 * كل تغيير يُسجَّل بالقيم قبل وبعد، ويُنبَّه المستلمون السابقون.
 */
@Controller('website/mail')
@RequirePermissions(P.mail)
export class WebsiteMailController {
  constructor(private readonly mail: MailService) {}

  /** منشأة الشركة فقط، وإلا 404 دون كشف وجود الشاشة */
  private company(u: OrgUser): string {
    const slug = companySlug();
    if (!slug || u.organizationSlug !== slug) throw new NotFoundException();
    return u.organizationId;
  }

  private director(u: OrgUser) {
    if (!u.isSuperadmin) throw new ForbiddenException('تغيير إعدادات البريد لمدير الشركة فقط');
  }

  private actor(u: OrgUser) {
    return { id: u.id, name: u.fullName };
  }

  @Get()
  status(@CurrentOrgUser() u: OrgUser) {
    this.company(u);
    return this.mail.status();
  }

  @Put('settings')
  save(@CurrentOrgUser() u: OrgUser, @Body() dto: MailSettingsDto) {
    this.company(u);
    this.director(u);
    return this.mail.saveSettings(dto as never, this.actor(u));
  }

  @Post('test')
  @Throttle({ default: { limit: 10, ttl: 600_000 } })
  test(@CurrentOrgUser() u: OrgUser, @Body() dto: MailTestDto) {
    this.company(u);
    return this.mail.sendTest(dto.to, u.fullName);
  }

  @Get('history')
  history(@CurrentOrgUser() u: OrgUser) {
    this.company(u);
    return this.mail.history();
  }

  @Get('log')
  log(@CurrentOrgUser() u: OrgUser, @Query('status') status?: string, @Query('kind') kind?: string, @Query('page') page?: string) {
    return this.mail.log({ status, kind, page: Number(page) || 1 }, this.company(u));
  }

  @Get('log/:id')
  preview(@CurrentOrgUser() u: OrgUser, @Param('id', UUID) id: string) {
    return this.mail.preview(id, this.company(u));
  }

  @Post('log/:id/retry')
  retry(@CurrentOrgUser() u: OrgUser, @Param('id', UUID) id: string) {
    const org = this.company(u);
    this.director(u);
    return this.mail.retry(id, org, this.actor(u));
  }
}
