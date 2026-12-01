import { Body, Controller, Get, Post, Put, Query } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { CurrentOrgUser, OrgUser, RequirePermissions } from '../auth/decorators';
import { CORE_PERMISSIONS } from '../core.manifest';
import { MessagesQuery, MessagingSettingsDto, SendMessageDto, TestMessageDto } from './messaging.dto';
import { MessagingService } from './messaging.service';

/** الرسائل النصية والواتساب داخل الجمعية: الإعدادات (لمدير النظام)، والإرسال اليدوي، والسجل */
@Controller('messaging')
export class MessagingController {
  constructor(private readonly messaging: MessagingService) {}

  @Get('settings')
  @RequirePermissions(CORE_PERMISSIONS.messagingManage)
  settings(@CurrentOrgUser() u: OrgUser) {
    return this.messaging.view(u.organizationId);
  }

  @Put('settings')
  @RequirePermissions(CORE_PERMISSIONS.messagingManage)
  save(@CurrentOrgUser() u: OrgUser, @Body() dto: MessagingSettingsDto) {
    return this.messaging.save(u, dto);
  }

  @Post('test')
  @RequirePermissions(CORE_PERMISSIONS.messagingManage)
  @Throttle({ default: { limit: 10, ttl: 600_000 } })
  test(@CurrentOrgUser() u: OrgUser, @Body() dto: TestMessageDto) {
    return this.messaging.test(u, dto);
  }

  /** هل القنوات جاهزة؟ لزر «إرسال رسالة» في ملفات الأشخاص */
  @Get('status')
  @RequirePermissions(CORE_PERMISSIONS.messagingSend)
  async status(@CurrentOrgUser() u: OrgUser) {
    const v = await this.messaging.view(u.organizationId);
    return { sms: v.smsReady, whatsapp: v.waManualReady };
  }

  @Post('send')
  @RequirePermissions(CORE_PERMISSIONS.messagingSend)
  @Throttle({ default: { limit: 60, ttl: 600_000 } })
  send(@CurrentOrgUser() u: OrgUser, @Body() dto: SendMessageDto) {
    return this.messaging.send(u, dto);
  }

  @Get('messages')
  @RequirePermissions(CORE_PERMISSIONS.messagingRead)
  list(@CurrentOrgUser() u: OrgUser, @Query() q: MessagesQuery) {
    return this.messaging.list(u.organizationId, q);
  }
}
