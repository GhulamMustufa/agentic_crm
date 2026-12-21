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
  async disable(@CurrentUser() user: TenantSessionContext, @Param('id') id: string, @Body() body: { confirmEmail?: string }) {
    return { data: await this.admin.disableUser(this.actor(user), id, body?.confirmEmail || '') };
  }
  @Post('users/:id/enable')
  async enable(@CurrentUser() user: TenantSessionContext, @Param('id') id: string, @Body() body: { confirmEmail?: string }) {
    return { data: await this.admin.enableUser(this.actor(user), id, body?.confirmEmail || '') };
  }
  @Post('companies/:id/empty')
  async empty(@CurrentUser() user: TenantSessionContext, @Param('id') id: string, @Body() body: { confirmName?: string }) {
    return { data: await this.admin.emptyWorkspace(this.actor(user), id, body?.confirmName || '') };
  }
}
