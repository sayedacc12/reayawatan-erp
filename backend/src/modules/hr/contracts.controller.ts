import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { CurrentOrgUser, OrgUser, RequireAnyPermission, RequirePermissions } from '../../core/auth/decorators';
import { ContractsService } from './contracts.service';
import { ContractTemplateDto, ContractTemplateStatusDto } from './hr.dto';
import { HR_PERMISSIONS as P } from './hr.manifest';

const uuid = new ParseUUIDPipe();
const optionalUuid = new ParseUUIDPipe({ optional: true });

/** نماذج العقود في إعدادات الموارد البشرية، وعقد الموظف المعبأ للطباعة */
@Controller('hr')
export class ContractsController {
  constructor(private readonly contracts: ContractsService) {}

  @Get('contract-templates')
  @RequireAnyPermission(P.settings, P.employees)
  list(@CurrentOrgUser() a: OrgUser) {
    return this.contracts.list(a);
  }

  @Post('contract-templates')
  @RequirePermissions(P.settings)
  create(@CurrentOrgUser() a: OrgUser, @Body() dto: ContractTemplateDto) {
    return this.contracts.create(a, dto);
  }

  @Put('contract-templates/:id')
  @RequirePermissions(P.settings)
  update(@CurrentOrgUser() a: OrgUser, @Param('id', uuid) id: string, @Body() dto: ContractTemplateDto) {
    return this.contracts.update(a, id, dto);
  }

  @Post('contract-templates/:id/status')
  @HttpCode(200)
  @RequirePermissions(P.settings)
  status(@CurrentOrgUser() a: OrgUser, @Param('id', uuid) id: string, @Body() dto: ContractTemplateStatusDto) {
    return this.contracts.setActive(a, id, dto.isActive);
  }

  @Post('contract-templates/:id/duplicate')
  @RequirePermissions(P.settings)
  duplicate(@CurrentOrgUser() a: OrgUser, @Param('id', uuid) id: string) {
    return this.contracts.duplicate(a, id);
  }

  @Post('contract-templates/:id/restore')
  @HttpCode(200)
  @RequirePermissions(P.settings)
  restore(@CurrentOrgUser() a: OrgUser, @Param('id', uuid) id: string, @Query('key') key?: string) {
    return this.contracts.restoreOfficial(a, id, typeof key === 'string' ? key.slice(0, 30) : undefined);
  }

  /** العقد يتضمن الراتب والآيبان، فيلزم صلاحيتا إدارة الموظفين والاطلاع على الرواتب */
  @Get('employees/:id/contract')
  @RequirePermissions(P.employees, P.salaries)
  employeeContract(@CurrentOrgUser() a: OrgUser, @Param('id', uuid) id: string, @Query('templateId', optionalUuid) templateId?: string) {
    return this.contracts.employeeContract(a, id, templateId);
  }
}
