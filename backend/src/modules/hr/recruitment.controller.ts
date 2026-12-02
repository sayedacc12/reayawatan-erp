import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Query, Res, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import { memoryStorage } from 'multer';
import { CurrentOrgUser, OrgUser, Public, RequireAnyPermission, RequirePermissions } from '../../core/auth/decorators';
import { sendFile } from '../knowledge/knowledge.controller';
import { HR_PERMISSIONS as P } from './hr.manifest';
import {
  ApplyDto, CancelDto, CandidateDto, CandidateQueryDto, CandidateStatusDto, CandidateUpdateDto, EvaluationDto, InterviewDecisionDto, InterviewDto, InterviewQueryDto,
  PostingDto, RecommendDto, RecruitmentConfigDto,
} from './recruitment.dto';
import { CV_MAX_BYTES, RecruitmentService } from './recruitment.service';

const UUID = new ParseUUIDPipe({ version: '4', errorHttpStatusCode: 404 });
const cvUpload = FileInterceptor('cv', { storage: memoryStorage(), limits: { fileSize: CV_MAX_BYTES, files: 1, fields: 30, fieldSize: 8 * 1024 } });

/** التوظيف والمقابلات الشخصية داخل النظام (الإجراء QP-HR-01) */
@Controller('hr/recruitment')
export class RecruitmentController {
  constructor(private readonly rec: RecruitmentService) {}

  @Get('lookups')
  @RequireAnyPermission(P.recruitment, P.approveRecruitment)
  lookups(@CurrentOrgUser() a: OrgUser) {
    return this.rec.lookups(a);
  }

  @Get('summary')
  @RequireAnyPermission(P.recruitment, P.approveRecruitment)
  summary(@CurrentOrgUser() a: OrgUser) {
    return this.rec.summary(a.organizationId);
  }

  @Get('config')
  @RequireAnyPermission(P.settings, P.recruitment)
  config(@CurrentOrgUser() a: OrgUser) {
    return this.rec.config(a.organizationId);
  }

  @Put('config')
  @RequirePermissions(P.settings)
  saveConfig(@CurrentOrgUser() a: OrgUser, @Body() dto: RecruitmentConfigDto) {
    return this.rec.saveConfig(a, dto);
  }

  // ---------------- إعلانات الوظائف ----------------

  @Get('postings')
  @RequirePermissions(P.recruitment)
  postings(@CurrentOrgUser() a: OrgUser) {
    return this.rec.postings(a);
  }

  @Post('postings')
  @RequirePermissions(P.recruitment)
  createPosting(@CurrentOrgUser() a: OrgUser, @Body() dto: PostingDto) {
    return this.rec.savePosting(a, dto);
  }

  @Put('postings/:id')
  @RequirePermissions(P.recruitment)
  updatePosting(@CurrentOrgUser() a: OrgUser, @Param('id', UUID) id: string, @Body() dto: PostingDto) {
    return this.rec.savePosting(a, dto, id);
  }

  @Delete('postings/:id')
  @RequirePermissions(P.recruitment)
  removePosting(@CurrentOrgUser() a: OrgUser, @Param('id', UUID) id: string) {
    return this.rec.removePosting(a, id);
  }

  // ---------------- المرشحون ----------------

  @Get('candidates')
  @RequireAnyPermission(P.recruitment, P.approveRecruitment)
  candidates(@CurrentOrgUser() a: OrgUser, @Query() q: CandidateQueryDto) {
    return this.rec.candidates(a, q.status);
  }

  @Post('candidates')
  @RequirePermissions(P.recruitment)
  createCandidate(@CurrentOrgUser() a: OrgUser, @Body() dto: CandidateDto) {
    return this.rec.createCandidate(a, dto);
  }

  @Get('candidates/:id')
  @RequireAnyPermission(P.recruitment, P.approveRecruitment)
  candidate(@CurrentOrgUser() a: OrgUser, @Param('id', UUID) id: string) {
    return this.rec.candidate(a, id);
  }

  @Put('candidates/:id')
  @RequirePermissions(P.recruitment)
  updateCandidate(@CurrentOrgUser() a: OrgUser, @Param('id', UUID) id: string, @Body() dto: CandidateUpdateDto) {
    return this.rec.updateCandidate(a, id, dto);
  }

  @Post('candidates/:id/status')
  @HttpCode(200)
  @RequirePermissions(P.recruitment)
  setStatus(@CurrentOrgUser() a: OrgUser, @Param('id', UUID) id: string, @Body() dto: CandidateStatusDto) {
    return this.rec.setStatus(a, id, dto);
  }

  @Post('candidates/:id/cv')
  @HttpCode(200)
  @RequirePermissions(P.recruitment)
  @UseInterceptors(cvUpload)
  uploadCv(@CurrentOrgUser() a: OrgUser, @Param('id', UUID) id: string, @UploadedFile() file: Express.Multer.File) {
    return this.rec.uploadCv(a, id, file);
  }

  @Get('candidates/:id/cv')
  @RequireAnyPermission(P.recruitment, P.approveRecruitment)
  async cv(@CurrentOrgUser() a: OrgUser, @Param('id', UUID) id: string, @Res({ passthrough: true }) res: Response) {
    return sendFile(res, await this.rec.cv(a, id), true);
  }

  @Get('candidates/:id/hire')
  @RequirePermissions(P.employees)
  hireDraft(@CurrentOrgUser() a: OrgUser, @Param('id', UUID) id: string) {
    return this.rec.hireDraft(a, id);
  }

  // ---------------- المقابلات ----------------

  @Get('interviews')
  @RequireAnyPermission(P.recruitment, P.approveRecruitment)
  interviews(@CurrentOrgUser() a: OrgUser, @Query() q: InterviewQueryDto) {
    return this.rec.interviews(a, q.status);
  }

  @Post('interviews')
  @RequirePermissions(P.recruitment)
  schedule(@CurrentOrgUser() a: OrgUser, @Body() dto: InterviewDto) {
    return this.rec.schedule(a, dto);
  }

  @Get('interviews/:id')
  @RequireAnyPermission(P.recruitment, P.approveRecruitment)
  interview(@CurrentOrgUser() a: OrgUser, @Param('id', UUID) id: string) {
    return this.rec.interview(a, id);
  }

  @Post('interviews/:id/evaluations')
  @HttpCode(200)
  @RequirePermissions(P.recruitment)
  evaluate(@CurrentOrgUser() a: OrgUser, @Param('id', UUID) id: string, @Body() dto: EvaluationDto) {
    return this.rec.evaluate(a, id, dto);
  }

  @Post('interviews/:id/recommend')
  @HttpCode(200)
  @RequirePermissions(P.recruitment)
  recommend(@CurrentOrgUser() a: OrgUser, @Param('id', UUID) id: string, @Body() dto: RecommendDto) {
    return this.rec.recommend(a, id, dto);
  }

  @Post('interviews/:id/decision')
  @HttpCode(200)
  @RequirePermissions(P.approveRecruitment)
  decide(@CurrentOrgUser() a: OrgUser, @Param('id', UUID) id: string, @Body() dto: InterviewDecisionDto) {
    return this.rec.decide(a, id, dto);
  }

  @Post('interviews/:id/cancel')
  @HttpCode(200)
  @RequirePermissions(P.recruitment)
  cancel(@CurrentOrgUser() a: OrgUser, @Param('id', UUID) id: string, @Body() dto: CancelDto) {
    return this.rec.cancel(a, id, dto.note);
  }
}

/**
 * صفحة التوظيف في الموقع العام (بلا دخول): منشأة الشركة فقط (COMPANY_SLUG)، فلا يُقبل معرف منشأة من الطلب.
 * التقديم محدود العدد لكل عنوان، وفيه حقل مخفي لاصطياد البرامج الآلية، والسيرة الذاتية PDF حتى 5 ميجابايت، والرد موحد.
 */
@Controller('public/web/careers')
export class PublicCareersController {
  constructor(private readonly rec: RecruitmentService) {}

  @Public()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Get()
  careers() {
    return this.rec.publicPostings();
  }

  @Public()
  @Throttle({ default: { limit: 8, ttl: 60_000 } })
  @Post('apply')
  @UseInterceptors(cvUpload)
  async apply(@Body() dto: ApplyDto, @UploadedFile() file: Express.Multer.File | undefined) {
    if (dto.website) return { ok: true };
    return this.rec.apply(dto, file);
  }
}
