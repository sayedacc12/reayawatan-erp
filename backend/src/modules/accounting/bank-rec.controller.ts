import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Put, Res, StreamableFile, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Response } from 'express';
import { memoryStorage } from 'multer';
import { CurrentOrgUser, OrgUser, RequireAnyPermission, RequirePermissions } from '../../core/auth/decorators';
import { MAX_UPLOAD_BYTES } from '../../core/files/file-store.service';
import { IMPORT_FILE_BYTES } from '../../core/files/xlsx-sheets';
import { ACC_PERMISSIONS as P } from './accounting.manifest';
import {
  BankRecConfigDto, BankRecCreateDto, BankRecHeaderDto, BankRecLineDto, BankRecLineUpdateDto, BankRecMatchDto, BankRecNoteDto, BankRecReasonDto, BankRecUnmatchDto,
} from './bank-rec.dto';
import { BankRecService } from './bank-rec.service';

const uuid = new ParseUUIDPipe();
const fileUpload = FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 } });
const xlsxUpload = FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: IMPORT_FILE_BYTES, files: 1 } });
const VIEW = [P.bankRecPrepare, P.bankRecApprove, P.reports];

/** التسويات البنكية: تسوية شهرية متسلسلة لكل بنك، بلا أي قيود محاسبية */
@Controller('accounting/bank-recs')
export class BankRecController {
  constructor(private readonly recs: BankRecService) {}

  @Get()
  @RequireAnyPermission(...VIEW)
  overview(@CurrentOrgUser() actor: OrgUser) {
    return this.recs.overview(actor);
  }

  @Get('settings')
  @RequireAnyPermission(...VIEW, P.settings)
  settings(@CurrentOrgUser() actor: OrgUser) {
    return this.recs.config(actor.organizationId);
  }

  @Get('settings/history')
  @RequirePermissions(P.settings)
  settingsHistory(@CurrentOrgUser() actor: OrgUser) {
    return this.recs.configHistory(actor.organizationId);
  }

  @Put('settings')
  @RequirePermissions(P.settings)
  saveSettings(@CurrentOrgUser() actor: OrgUser, @Body() dto: BankRecConfigDto) {
    return this.recs.saveConfig(actor, dto);
  }

  @Get('import-template')
  @RequirePermissions(P.bankRecPrepare)
  async template(@Res() res: Response) {
    const buf = await this.recs.template();
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="bank-statement-template.xlsx"; filename*=UTF-8''${encodeURIComponent('نموذج كشف البنك.xlsx')}`);
    res.send(buf);
  }

  @Post()
  @RequirePermissions(P.bankRecPrepare)
  create(@CurrentOrgUser() actor: OrgUser, @Body() dto: BankRecCreateDto) {
    return this.recs.create(actor, dto);
  }

  @Get(':id')
  @RequireAnyPermission(...VIEW)
  get(@CurrentOrgUser() actor: OrgUser, @Param('id', uuid) id: string) {
    return this.recs.get(actor, id);
  }

  @Patch(':id')
  @RequirePermissions(P.bankRecPrepare)
  header(@CurrentOrgUser() actor: OrgUser, @Param('id', uuid) id: string, @Body() dto: BankRecHeaderDto) {
    return this.recs.updateHeader(actor, id, dto);
  }

  @Delete(':id')
  @RequirePermissions(P.bankRecPrepare)
  remove(@CurrentOrgUser() actor: OrgUser, @Param('id', uuid) id: string) {
    return this.recs.remove(actor, id);
  }

  @Post(':id/refresh')
  @RequirePermissions(P.bankRecPrepare)
  refresh(@CurrentOrgUser() actor: OrgUser, @Param('id', uuid) id: string) {
    return this.recs.refresh(actor, id);
  }

  @Post(':id/auto-match')
  @RequirePermissions(P.bankRecPrepare)
  autoMatch(@CurrentOrgUser() actor: OrgUser, @Param('id', uuid) id: string) {
    return this.recs.autoMatch(actor, id);
  }

  @Post(':id/match')
  @RequirePermissions(P.bankRecPrepare)
  match(@CurrentOrgUser() actor: OrgUser, @Param('id', uuid) id: string, @Body() dto: BankRecMatchDto) {
    return this.recs.match(actor, id, dto.lineIds);
  }

  @Post(':id/unmatch')
  @RequirePermissions(P.bankRecPrepare)
  unmatch(@CurrentOrgUser() actor: OrgUser, @Param('id', uuid) id: string, @Body() dto: BankRecUnmatchDto) {
    return this.recs.unmatch(actor, id, dto.group);
  }

  @Post(':id/lines')
  @RequirePermissions(P.bankRecPrepare)
  addLine(@CurrentOrgUser() actor: OrgUser, @Param('id', uuid) id: string, @Body() dto: BankRecLineDto) {
    return this.recs.addLine(actor, id, dto);
  }

  @Patch(':id/lines/:lineId')
  @RequirePermissions(P.bankRecPrepare)
  updateLine(@CurrentOrgUser() actor: OrgUser, @Param('id', uuid) id: string, @Param('lineId', uuid) lineId: string, @Body() dto: BankRecLineUpdateDto) {
    return this.recs.updateLine(actor, id, lineId, dto);
  }

  @Delete(':id/lines/:lineId')
  @RequirePermissions(P.bankRecPrepare)
  removeLine(@CurrentOrgUser() actor: OrgUser, @Param('id', uuid) id: string, @Param('lineId', uuid) lineId: string) {
    return this.recs.removeLine(actor, id, lineId);
  }

  @Post(':id/import')
  @RequirePermissions(P.bankRecPrepare)
  @UseInterceptors(xlsxUpload)
  importStatement(@CurrentOrgUser() actor: OrgUser, @Param('id', uuid) id: string, @UploadedFile() file: Express.Multer.File) {
    return this.recs.importStatement(actor, id, file);
  }

  @Post(':id/submit')
  @RequirePermissions(P.bankRecPrepare)
  submit(@CurrentOrgUser() actor: OrgUser, @Param('id', uuid) id: string) {
    return this.recs.submit(actor, id);
  }

  @Post(':id/approve')
  @RequirePermissions(P.bankRecApprove)
  approve(@CurrentOrgUser() actor: OrgUser, @Param('id', uuid) id: string, @Body() dto: BankRecNoteDto) {
    return this.recs.approve(actor, id, dto.note);
  }

  @Post(':id/return')
  @RequirePermissions(P.bankRecApprove)
  returnRec(@CurrentOrgUser() actor: OrgUser, @Param('id', uuid) id: string, @Body() dto: BankRecReasonDto) {
    return this.recs.returnRec(actor, id, dto.reason);
  }

  @Post(':id/reopen')
  @RequirePermissions(P.bankRecApprove)
  reopen(@CurrentOrgUser() actor: OrgUser, @Param('id', uuid) id: string, @Body() dto: BankRecReasonDto) {
    return this.recs.reopen(actor, id, dto.reason);
  }

  @Post(':id/files')
  @RequirePermissions(P.bankRecPrepare)
  @UseInterceptors(fileUpload)
  attach(@CurrentOrgUser() actor: OrgUser, @Param('id', uuid) id: string, @UploadedFile() file: Express.Multer.File) {
    return this.recs.attach(actor, id, file);
  }

  @Delete(':id/files/:fileId')
  @RequirePermissions(P.bankRecPrepare)
  removeFile(@CurrentOrgUser() actor: OrgUser, @Param('id', uuid) id: string, @Param('fileId', uuid) fileId: string) {
    return this.recs.removeFile(actor, id, fileId);
  }

  @Get(':id/files/:fileId')
  @RequireAnyPermission(...VIEW)
  async openFile(@CurrentOrgUser() actor: OrgUser, @Param('id', uuid) id: string, @Param('fileId', uuid) fileId: string) {
    const f = await this.recs.openFile(actor, id, fileId);
    return new StreamableFile(f.stream, { type: f.mime, disposition: `attachment; filename*=UTF-8''${encodeURIComponent(f.name)}` });
  }
}
