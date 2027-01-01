import { InjectQueue } from '@nestjs/bullmq';
import {
  Controller,
  Post,
  Get,
  Patch,
  Delete,
  Body,
  Param,
  UseGuards,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { Queue } from 'bullmq';

import { ConflictError } from '../../../core/errors/app-error';
import { hasTenantRunningJob } from '../../../core/queue/tenant-jobs';
import { CurrentUser } from '../../../core/security/decorators/auth.decorators';
import { JwtAuthGuard } from '../../../core/security/guards/jwt-auth.guard';
import { OrganizationService } from '../services/organization.service';
import { WorkspaceClearService } from '../services/workspace-clear.service';

import type { TenantSessionContext } from '../../../core/context/tenant-context.service';
import type {
  CreateTenantDto,
  InviteMemberDto,
  UpdateTenantSettingsDto,
} from '../dto/organization.dto';

@UseGuards(JwtAuthGuard)
@Controller('api/v1/organizations')
export class OrganizationController {
  constructor(
    private readonly orgService: OrganizationService,
    private readonly clearService: WorkspaceClearService,
    @InjectQueue('workspace-jobs') private readonly workspaceQueue: Queue,
    @InjectQueue('statement-processing') private readonly statementQueue: Queue,
  ) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  async createOrganization(
    @CurrentUser() user: TenantSessionContext,
    @Body() dto: CreateTenantDto,
  ) {
    const tenant = await this.orgService.createOrganization(user.userId, dto);
    return { data: tenant };
  }

  @Get()
  @HttpCode(HttpStatus.OK)
  async getMyOrganizations(@CurrentUser() user: TenantSessionContext) {
    const tenants = await this.orgService.getUserOrganizations(user.userId);
    return { data: tenants };
  }

  @Get(':id')
  @HttpCode(HttpStatus.OK)
  async getOrganization(@CurrentUser() user: TenantSessionContext, @Param('id') tenantId: string) {
    const tenant = await this.orgService.getTenantById(tenantId, user.userId);
    return { data: tenant };
  }

  @Patch(':id')
  @HttpCode(HttpStatus.OK)
  async updateOrganization(
    @CurrentUser() user: TenantSessionContext,
    @Param('id') tenantId: string,
    @Body() dto: { legalName?: string; timezone?: string; baseCurrency?: string },
  ) {
    const tenant = await this.orgService.updateOrganization(tenantId, user.userId, dto);
    return { data: tenant };
  }

  @Post(':id/members')
  @HttpCode(HttpStatus.CREATED)
  async inviteMember(
    @CurrentUser() user: TenantSessionContext,
    @Param('id') tenantId: string,
    @Body() dto: InviteMemberDto,
  ) {
    const result = await this.orgService.inviteMember(tenantId, user.userId, dto);
    return { data: result };
  }

  @Get(':id/members')
  @HttpCode(HttpStatus.OK)
  async getMembers(@CurrentUser() user: TenantSessionContext, @Param('id') tenantId: string) {
    const members = await this.orgService.getMembers(tenantId, user.userId);
    return { data: members };
  }

  @Get(':id/invitations')
  @HttpCode(HttpStatus.OK)
  async getPendingInvitations(
    @CurrentUser() user: TenantSessionContext,
    @Param('id') tenantId: string,
  ) {
    const invitations = await this.orgService.listPendingInvitations(tenantId, user.userId);
    return { data: invitations };
  }

  @Delete(':id/invitations/:inviteId')
  @HttpCode(HttpStatus.OK)
  async revokeInvitation(
    @CurrentUser() user: TenantSessionContext,
    @Param('id') tenantId: string,
    @Param('inviteId') inviteId: string,
  ) {
    const result = await this.orgService.revokeInvitation(tenantId, user.userId, inviteId);
    return { data: result };
  }

  @Get(':id/settings')
  @HttpCode(HttpStatus.OK)
  async getSettings(@CurrentUser() user: TenantSessionContext, @Param('id') tenantId: string) {
    const settings = await this.orgService.getSettings(tenantId, user.userId);
    return {
      data: {
        ...settings,
        maxAutoPostAmountCents: settings.maxAutoPostAmountCents.toString(),
        requireReceiptAboveCents: settings.requireReceiptAboveCents.toString(),
      },
    };
  }

  @Patch(':id/settings')
  @HttpCode(HttpStatus.OK)
  async updateSettings(
    @CurrentUser() user: TenantSessionContext,
    @Param('id') tenantId: string,
    @Body() dto: UpdateTenantSettingsDto,
  ) {
    const settings = await this.orgService.updateSettings(tenantId, user.userId, dto);
    return {
      data: {
        ...settings,
        maxAutoPostAmountCents: settings.maxAutoPostAmountCents.toString(),
        requireReceiptAboveCents: settings.requireReceiptAboveCents.toString(),
      },
    };
  }

  @Post(':id/clear-all-data')
  @HttpCode(HttpStatus.ACCEPTED)
  async clearAllData(
    @CurrentUser() user: TenantSessionContext,
    @Param('id') tenantId: string,
    @Body() dto: { confirmName?: string; confirmPhrase?: string },
  ) {
    // Fast check first (owner + confirm words), then background job:
    // confirm returns in well under 10s, Job Center shows progress.
    await this.clearService.assertCanClear(
      tenantId,
      user.userId,
      dto?.confirmName,
      dto?.confirmPhrase,
    );
    // Never delete under a running statement job (it would keep
    // writing rows back), and never queue two clears (round 2).
    if (await hasTenantRunningJob(this.statementQueue, tenantId)) {
      throw new ConflictError(
        'A bank file is still being read. Wait for it to finish, or stop it in Background jobs, then delete.',
      );
    }
    if (await hasTenantRunningJob(this.workspaceQueue, tenantId)) {
      throw new ConflictError('Old data is already being deleted. Wait a moment.');
    }
    // Confirm words stop here: Redis only gets who + when the
    // owner confirmed. The worker rechecks OWNER at run time.
    const job = await this.workspaceQueue.add(
      'clear-all-data',
      {
        tenantId,
        userId: user.userId,
        authorizedAt: Date.now(),
      },
      { attempts: 1 },
    );
    return { data: { jobId: job.id, status: 'QUEUED' } };
  }
}
