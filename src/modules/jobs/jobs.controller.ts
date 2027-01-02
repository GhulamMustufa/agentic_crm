import { Controller, Get, HttpCode, HttpStatus, Param, Post, UseGuards } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';

import { JobsService, type JobKind } from './jobs.service';
import { AuthorizationError } from '../../core/errors/app-error';
import { CurrentUser } from '../../core/security/decorators/auth.decorators';
import { JwtAuthGuard } from '../../core/security/guards/jwt-auth.guard';

import type { TenantSessionContext } from '../../core/context/tenant-context.service';

@UseGuards(JwtAuthGuard)
@Controller('api/v1/jobs')
export class JobsController {
  constructor(private readonly jobsService: JobsService) {}

  private requireTenant(user: TenantSessionContext): string {
    if (!user.tenantId) {
      throw new AuthorizationError('Tenant context required');
    }
    return user.tenantId;
  }

  @SkipThrottle()
  @Get()
  @HttpCode(HttpStatus.OK)
  async list(@CurrentUser() user: TenantSessionContext) {
    const jobs = await this.jobsService.listJobs(this.requireTenant(user), user.roleCode);
    return { data: { jobs } };
  }

  @Post(':kind/:id/cancel')
  @HttpCode(HttpStatus.OK)
  async cancel(
    @CurrentUser() user: TenantSessionContext,
    @Param('kind') kind: JobKind,
    @Param('id') id: string,
  ) {
    const result = await this.jobsService.cancelJob(
      this.requireTenant(user),
      kind,
      id,
      user.roleCode,
    );
    return { data: result };
  }

  @Post(':kind/:id/retry')
  @HttpCode(HttpStatus.OK)
  async retry(
    @CurrentUser() user: TenantSessionContext,
    @Param('kind') kind: JobKind,
    @Param('id') id: string,
  ) {
    const result = await this.jobsService.retryJob(
      this.requireTenant(user),
      kind,
      id,
      user.roleCode,
      user.userId,
    );
    return { data: result };
  }
}
