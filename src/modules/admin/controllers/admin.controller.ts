import { Body, Controller, Get, Param, Post, UseGuards } from '@nestjs/common';

import { CurrentUser } from '../../../core/security/decorators/auth.decorators';
import { JwtAuthGuard } from '../../../core/security/guards/jwt-auth.guard';
import { AdminService } from '../services/admin.service';

import type { TenantSessionContext } from '../../../core/context/tenant-context.service';

@UseGuards(JwtAuthGuard)
@Controller('api/v1/admin')
export class AdminController {
  constructor(private readonly admin: AdminService) {}
  private actor(user: TenantSessionContext) {
    return { userId: user.userId, email: user.email };
  }
  @Get('overview')
  async overview(@CurrentUser() user: TenantSessionContext) {
    return { data: await this.admin.overview(this.actor(user)) };
  }
  @Get('companies')
  async companies(@CurrentUser() user: TenantSessionContext) {
    return { data: await this.admin.listCompanies(this.actor(user)) };
  }
  @Get('users')
  async users(@CurrentUser() user: TenantSessionContext) {
    return { data: await this.admin.listUsers(this.actor(user)) };
  }
  @Post('users/:id/disable')
  async disable(
    @CurrentUser() user: TenantSessionContext,
    @Param('id') id: string,
    @Body() body: { confirmEmail?: string },
  ) {
    return { data: await this.admin.disableUser(this.actor(user), id, body?.confirmEmail || '') };
  }
  @Post('users/:id/enable')
  async enable(
    @CurrentUser() user: TenantSessionContext,
    @Param('id') id: string,
    @Body() body: { confirmEmail?: string },
  ) {
    return { data: await this.admin.enableUser(this.actor(user), id, body?.confirmEmail || '') };
  }
  @Get('settings')
  async settings(@CurrentUser() user: TenantSessionContext) {
    return { data: await this.admin.getSettings(this.actor(user)) };
  }
  @Post('settings')
  async updateSettings(@CurrentUser() user: TenantSessionContext, @Body() body: unknown) {
    return { data: await this.admin.updateSettings(this.actor(user), body) };
  }
  @Post('companies/:id/bonus')
  async bonus(
    @CurrentUser() user: TenantSessionContext,
    @Param('id') id: string,
    @Body() body: { amount?: number },
  ) {
    return { data: await this.admin.addBonus(this.actor(user), id, Number(body?.amount)) };
  }
  @Get('health')
  async health(@CurrentUser() user: TenantSessionContext) {
    return { data: await this.admin.health(this.actor(user)) };
  }
  @Get('audit')
  async audit(@CurrentUser() user: TenantSessionContext) {
    return { data: await this.admin.recentAudit(this.actor(user)) };
  }
  @Get('companies/:id/clear-preview')
  async clearPreview(@CurrentUser() user: TenantSessionContext, @Param('id') id: string) {
    return { data: await this.admin.clearPreview(this.actor(user), id) };
  }
  @Post('companies/:id/clear-test-data')
  async clearTestData(
    @CurrentUser() user: TenantSessionContext,
    @Param('id') id: string,
    @Body() body: { confirmName?: string; confirmPhrase?: string },
  ) {
    return {
      data: await this.admin.clearTestData(
        this.actor(user),
        id,
        body?.confirmName || '',
        body?.confirmPhrase || '',
      ),
    };
  }
  @Post('companies/:id/empty')
  async empty(
    @CurrentUser() user: TenantSessionContext,
    @Param('id') id: string,
    @Body() body: { confirmName?: string },
  ) {
    return { data: await this.admin.emptyWorkspace(this.actor(user), id, body?.confirmName || '') };
  }
}

/** Public, no sign-in: announcement banner + pricing numbers + free limit. */
@Controller('api/v1/public')
export class PublicSettingsController {
  constructor(private readonly admin: AdminService) {}
  @Get('settings')
  async settings() {
    return { data: await this.admin.publicSettings() };
  }
}
