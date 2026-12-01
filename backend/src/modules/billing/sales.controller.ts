import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { CurrentOrgUser, OrgUser, RequireAnyPermission, RequirePermissions } from '../../core/auth/decorators';
import { ACC_PERMISSIONS as ACC } from '../accounting/accounting.manifest';
import {
  AgingQueryDto, CustomerReceiptDto, DecisionDto, FollowupDto, QuotationDto, QuoteListQueryDto, QuoteStatusDto, TargetsDto, WriteoffDto, WriteoffListQueryDto, YearQueryDto,
} from './billing.dto';
import { BILLING_PERMISSIONS as P } from './billing.manifest';
import { CollectionsService } from './collections.service';
import { QuotationsService } from './quotations.service';
import { TargetsService } from './targets.service';

const uuid = new ParseUUIDPipe();
const READ = [P.read, P.invoices, P.issue, P.reports, P.customers, ACC.receipts];
const COLLECT_VIEW = [P.read, P.collections, P.reports, P.writeoff, P.invoices, P.issue, ACC.receipts];

/** دورة المبيعات: عروض الأسعار، والتحصيل وأعمار الديون والمتابعات وإعدام الديون، والمستهدفات والموازنة */
@Controller('billing')
export class SalesController {
  constructor(private readonly quotes: QuotationsService, private readonly collections: CollectionsService, private readonly targets: TargetsService) {}

  // ---------------- عروض الأسعار ----------------

  @Get('quotations') @RequireAnyPermission(...READ)
  listQuotes(@CurrentOrgUser() a: OrgUser, @Query() q: QuoteListQueryDto) {
    return this.quotes.list(a, q);
  }

  @Post('quotations') @HttpCode(200) @RequirePermissions(P.invoices)
  createQuote(@CurrentOrgUser() a: OrgUser, @Body() dto: QuotationDto) {
    return this.quotes.create(a, dto);
  }

  @Get('quotations/:id') @RequireAnyPermission(...READ)
  getQuote(@CurrentOrgUser() a: OrgUser, @Param('id', uuid) id: string) {
    return this.quotes.get(a, id);
  }

  @Put('quotations/:id') @RequirePermissions(P.invoices)
  updateQuote(@CurrentOrgUser() a: OrgUser, @Param('id', uuid) id: string, @Body() dto: QuotationDto) {
    return this.quotes.update(a, id, dto);
  }

  @Post('quotations/:id/status') @HttpCode(200) @RequirePermissions(P.invoices)
  quoteStatus(@CurrentOrgUser() a: OrgUser, @Param('id', uuid) id: string, @Body() dto: QuoteStatusDto) {
    return this.quotes.setStatus(a, id, dto);
  }

  @Post('quotations/:id/convert') @HttpCode(200) @RequirePermissions(P.invoices)
  convertQuote(@CurrentOrgUser() a: OrgUser, @Param('id', uuid) id: string) {
    return this.quotes.convert(a, id);
  }

  // ---------------- التحصيل ----------------

  @Get('collections/aging') @RequireAnyPermission(...COLLECT_VIEW)
  aging(@CurrentOrgUser() a: OrgUser, @Query() q: AgingQueryDto) {
    return this.collections.aging(a, { asOf: q.asOf, salespersonId: q.salesperson ?? null });
  }

  @Get('collections/agenda') @RequireAnyPermission(...COLLECT_VIEW)
  agenda(@CurrentOrgUser() a: OrgUser) {
    return this.collections.agenda(a);
  }

  @Get('collections/customers/:id') @RequireAnyPermission(...COLLECT_VIEW)
  customer(@CurrentOrgUser() a: OrgUser, @Param('id', uuid) id: string) {
    return this.collections.customer(a, id);
  }

  @Post('collections/followups') @HttpCode(200) @RequirePermissions(P.collections)
  followup(@CurrentOrgUser() a: OrgUser, @Body() dto: FollowupDto) {
    return this.collections.addFollowup(a, dto);
  }

  @Post('collections/followups/:id/close') @HttpCode(200) @RequirePermissions(P.collections)
  closeFollowup(@CurrentOrgUser() a: OrgUser, @Param('id', uuid) id: string) {
    return this.collections.closeFollowup(a, id);
  }

  /** دفعة واحدة من العميل موزعة على فواتيره بسندات قبض في النظام المالي */
  @Post('collections/receipts') @HttpCode(200) @RequirePermissions(ACC.receipts)
  receipt(@CurrentOrgUser() a: OrgUser, @Body() dto: CustomerReceiptDto) {
    return this.collections.receipt(a, dto);
  }

  @Post('documents/:id/remind') @HttpCode(200) @RequirePermissions(P.collections) @Throttle({ default: { limit: 20, ttl: 60_000 } })
  remind(@CurrentOrgUser() a: OrgUser, @Param('id', uuid) id: string) {
    return this.collections.remind(a, id);
  }

  // ---------------- إعدام الديون ----------------

  @Get('writeoffs') @RequireAnyPermission(P.read, P.writeoff, P.reports)
  writeoffs(@CurrentOrgUser() a: OrgUser, @Query() q: WriteoffListQueryDto) {
    return this.collections.writeoffs(a, q.status);
  }

  @Post('documents/:id/writeoff') @HttpCode(200) @RequirePermissions(P.writeoff)
  requestWriteoff(@CurrentOrgUser() a: OrgUser, @Param('id', uuid) id: string, @Body() dto: WriteoffDto) {
    return this.collections.requestWriteoff(a, id, dto);
  }

  @Post('writeoffs/:id/decide') @HttpCode(200) @RequirePermissions(P.writeoff)
  decideWriteoff(@CurrentOrgUser() a: OrgUser, @Param('id', uuid) id: string, @Body() dto: DecisionDto) {
    return this.collections.decideWriteoff(a, id, dto);
  }

  // ---------------- المستهدفات والموازنة ----------------

  @Get('targets') @RequireAnyPermission(P.targets, P.reports, P.read)
  getTargets(@CurrentOrgUser() a: OrgUser, @Query() q: YearQueryDto) {
    return this.targets.get(a, q.year ?? new Date().getFullYear(), q.month);
  }

  @Put('targets') @RequirePermissions(P.targets)
  saveTargets(@CurrentOrgUser() a: OrgUser, @Body() dto: TargetsDto) {
    return this.targets.save(a, dto);
  }
}
