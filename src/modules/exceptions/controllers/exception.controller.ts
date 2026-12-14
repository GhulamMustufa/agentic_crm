import { Controller, Post, Get, Param, Body, Query, UseGuards } from '@nestjs/common';

import { type TenantSessionContext } from '../../../core/context/tenant-context.service';
import { AuthorizationError } from '../../../core/errors/app-error';
import { CurrentUser } from '../../../core/security/decorators/auth.decorators';
import { JwtAuthGuard } from '../../../core/security/guards/jwt-auth.guard';
import { ExceptionStatus } from '../domain/exception.entity';
import { CreateExceptionDto, ResolveExceptionDto } from '../dto/exception.dto';
import { ExceptionService } from '../services/exception.service';

@Controller('exceptions')
@UseGuards(JwtAuthGuard)
export class ExceptionController {
  constructor(private readonly exceptionService: ExceptionService) {}

  private requireTenant(user: TenantSessionContext): string {
    if (!user.tenantId) {
      throw new AuthorizationError('Workspace selection required');
    }
    return user.tenantId;
  }

  @Post()
  async createException(
    @Body() dto: CreateExceptionDto,
    @CurrentUser() user: TenantSessionContext,
  ) {
    return this.exceptionService.createException(this.requireTenant(user), dto);
  }

  @Get()
  async getExceptions(
    @CurrentUser() user: TenantSessionContext,
    @Query('status') status?: ExceptionStatus,
  ) {
    return this.exceptionService.getExceptions(this.requireTenant(user), status);
  }

  @Post(':id/resolve')
  async resolveException(
    @Param('id') id: string,
    @Body() dto: ResolveExceptionDto,
    @CurrentUser() user: TenantSessionContext,
  ) {
    return this.exceptionService.resolveException(this.requireTenant(user), id, user.userId, dto);
  }
}
