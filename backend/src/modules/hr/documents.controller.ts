import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Res, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { memoryStorage } from 'multer';
import { pipeline } from 'stream';
import { AuthenticatedOnly, CurrentOrgUser, OrgUser, RequireAnyPermission, RequirePermissions } from '../../core/auth/decorators';
import { MAX_UPLOAD_BYTES } from '../../core/files/file-store.service';
import { DocumentsService, PHOTO_MAX_BYTES } from './documents.service';
import { DocumentTypesDto, EmployeeDocumentDto, RemoveDocumentDto } from './hr.dto';
import { HR_PERMISSIONS as P } from './hr.manifest';

const uuid = new ParseUUIDPipe();
const one = (bytes: number) => UseInterceptors(FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: bytes, files: 1 } }));

/** أرشيف مستندات الموظف وأنواعها، والصورة الشخصية */
@Controller('hr')
export class DocumentsController {
  constructor(private readonly docs: DocumentsService) {}

  @Get('document-types')
  @RequireAnyPermission(P.settings, P.employees)
  types(@CurrentOrgUser() a: OrgUser) {
    return this.docs.getTypes(a);
  }

  @Put('document-types')
  @RequirePermissions(P.settings)
  saveTypes(@CurrentOrgUser() a: OrgUser, @Body() dto: DocumentTypesDto) {
    return this.docs.saveTypes(a, dto.types);
  }

  @Get('employees/:id/documents')
  @RequirePermissions(P.employees)
  archive(@CurrentOrgUser() a: OrgUser, @Param('id', uuid) id: string) {
    return this.docs.archive(a, id);
  }

  @Post('employees/:id/documents')
  @RequirePermissions(P.employees)
  @one(MAX_UPLOAD_BYTES)
  upload(@CurrentOrgUser() a: OrgUser, @Param('id', uuid) id: string, @Body() dto: EmployeeDocumentDto, @UploadedFile() file: Express.Multer.File) {
    return this.docs.upload(a, id, dto, file);
  }

  @Get('employees/:id/documents/:docId/file')
  @RequirePermissions(P.employees)
  async file(@CurrentOrgUser() a: OrgUser, @Param('id', uuid) id: string, @Param('docId', uuid) docId: string, @Res() res: Response) {
    const f = await this.docs.file(a, id, docId);
    res.setHeader('Content-Type', f.mime);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(f.fileName)}`);
    pipeline(f.stream, res, () => undefined);
  }

  @Post('employees/:id/documents/:docId/remove')
  @HttpCode(200)
  @RequirePermissions(P.employees)
  remove(@CurrentOrgUser() a: OrgUser, @Param('id', uuid) id: string, @Param('docId', uuid) docId: string, @Body() dto: RemoveDocumentDto) {
    return this.docs.remove(a, id, docId, dto.reason);
  }

  @Post('employees/:id/photo')
  @HttpCode(200)
  @RequirePermissions(P.employees)
  @one(PHOTO_MAX_BYTES)
  setPhoto(@CurrentOrgUser() a: OrgUser, @Param('id', uuid) id: string, @UploadedFile() file: Express.Multer.File) {
    return this.docs.setPhoto(a, id, file);
  }

  @Delete('employees/:id/photo')
  @RequirePermissions(P.employees)
  removePhoto(@CurrentOrgUser() a: OrgUser, @Param('id', uuid) id: string) {
    return this.docs.removePhoto(a, id);
  }

  @Get('employees/:id/photo')
  @AuthenticatedOnly('صورة الموظف لشؤون الموظفين وللموظف نفسه ولمديريه في خط الإشراف؛ الخدمة تتحقق وترد 404 لغيرهم')
  async photo(@CurrentOrgUser() a: OrgUser, @Param('id', uuid) id: string, @Res() res: Response) {
    const p = await this.docs.photo(a, id);
    res.setHeader('Content-Type', p.mime);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Disposition', 'attachment; filename="photo"');
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    // الرابط ثابت والصورة قد تتغير، والتخزين المؤقت لا يميز المستخدم: لا تخزين في المتصفح
    res.setHeader('Cache-Control', 'private, no-store');
    pipeline(p.stream, res, () => undefined);
  }
}
