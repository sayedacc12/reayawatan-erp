import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { CurrentOrgUser, OrgUser, RequirePermissions } from '../auth/decorators';
import { CORE_PERMISSIONS } from '../core.manifest';
import { MessageRuleDto, MessagesQuery, MessageTemplateDto, MessagingSettingsDto, SendMessageDto, TestMessageDto } from './messaging.dto';
import { MessageRulesService } from './message-rules.service';
import { MessagingService } from './messaging.service';

/** الرسائل النصية والواتساب داخل الجمعية: الإعدادات (لمدير النظام)، والإرسال اليدوي، والسجل */
@Controller('messaging')
export class MessagingController {
  constructor(private readonly messaging: MessagingService, private readonly rules: MessageRulesService) {}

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
    return { sms: v.smsReady, whatsapp: v.waReady, waGeneral: v.waManualReady };
  }

  @Post('send')
  @RequirePermissions(CORE_PERMISSIONS.messagingSend)
  @Throttle({ default: { limit: 60, ttl: 600_000 } })
  async send(@CurrentOrgUser() u: OrgUser, @Body() dto: SendMessageDto) {
    const prepared = dto.templateId ? await this.rules.manual(u.organizationId, dto.templateId, dto.channel, dto.toName) : undefined;
    return this.messaging.send(u, dto, prepared);
  }

  /** النماذج الجاهزة للإرسال اليدوي */
  @Get('template-options')
  @RequirePermissions(CORE_PERMISSIONS.messagingSend)
  templateOptions(@CurrentOrgUser() u: OrgUser) {
    return this.rules.templateOptions(u.organizationId);
  }

  // ---------------- النماذج وقواعد الإرسال (لمدير الإعدادات) ----------------

  @Get('catalog')
  @RequirePermissions(CORE_PERMISSIONS.messagingManage)
  catalog(@CurrentOrgUser() u: OrgUser) {
    return this.rules.catalog(u.organizationId);
  }

  @Get('templates')
  @RequirePermissions(CORE_PERMISSIONS.messagingManage)
  templates(@CurrentOrgUser() u: OrgUser) {
    return this.rules.listTemplates(u.organizationId);
  }

  @Post('templates')
  @RequirePermissions(CORE_PERMISSIONS.messagingManage)
  createTemplate(@CurrentOrgUser() u: OrgUser, @Body() dto: MessageTemplateDto) {
    return this.rules.createTemplate(u, dto);
  }

  @Put('templates/:id')
  @RequirePermissions(CORE_PERMISSIONS.messagingManage)
  updateTemplate(@CurrentOrgUser() u: OrgUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: MessageTemplateDto) {
    return this.rules.updateTemplate(u, id, dto);
  }

  @Delete('templates/:id')
  @RequirePermissions(CORE_PERMISSIONS.messagingManage)
  deleteTemplate(@CurrentOrgUser() u: OrgUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.rules.deleteTemplate(u, id);
  }

  @Get('rules')
  @RequirePermissions(CORE_PERMISSIONS.messagingManage)
  listRules(@CurrentOrgUser() u: OrgUser) {
    return this.rules.listRules(u.organizationId);
  }

  @Post('rules')
  @RequirePermissions(CORE_PERMISSIONS.messagingManage)
  createRule(@CurrentOrgUser() u: OrgUser, @Body() dto: MessageRuleDto) {
    return this.rules.createRule(u, dto);
  }

  @Put('rules/:id')
  @RequirePermissions(CORE_PERMISSIONS.messagingManage)
  updateRule(@CurrentOrgUser() u: OrgUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: MessageRuleDto) {
    return this.rules.updateRule(u, id, dto);
  }

  @Delete('rules/:id')
  @RequirePermissions(CORE_PERMISSIONS.messagingManage)
  deleteRule(@CurrentOrgUser() u: OrgUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.rules.deleteRule(u, id);
  }

  @Get('messages')
  @RequirePermissions(CORE_PERMISSIONS.messagingRead)
  list(@CurrentOrgUser() u: OrgUser, @Query() q: MessagesQuery) {
    return this.messaging.list(u.organizationId, q);
  }
}
