import { type CanActivate, type ExecutionContext, Inject, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';

import {
  TENANT_REPOSITORY_TOKEN,
  type ITenantRepository,
} from '../../../modules/organization/domain/tenant.repository.interface';
import { type TenantSessionContext } from '../../context/tenant-context.service';
import { AuthenticationError, AuthorizationError } from '../../errors/app-error';
import { IS_PUBLIC_KEY } from '../decorators/auth.decorators';
import { TokenService } from '../token.service';

import type { Request } from 'express';

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly tokenService: TokenService,
    private readonly reflector: Reflector,
    @Inject(TENANT_REPOSITORY_TOKEN) private readonly tenants: ITenantRepository,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    if (isPublic) {
      return true;
    }

    const request = context.switchToHttp().getRequest<Request & { user?: TenantSessionContext }>();
    const authHeader = request.headers.authorization;

    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      throw new AuthenticationError('Missing or malformed Authorization header');
    }

    const token = authHeader.split(' ')[1];
    if (!token) {
      throw new AuthenticationError('Token not provided');
    }

    const payload = this.tokenService.verifyAccessToken(token);
    const requestedTenant = request.headers['x-tenant-id'];
    if (Array.isArray(requestedTenant)) {
      throw new AuthorizationError('Select one workspace');
    }
    const tenantId = payload.tenantId || requestedTenant || '';
    let roleCode = 'USER';
    // Creating or listing your own workspaces must work even when the token
    // points at a workspace whose membership is no longer active; otherwise
    // /setup is a catch-22 (setup needs a workspace, workspace needs setup).
    const path = (request.url || '').split('?')[0];
    const isWorkspaceBootstrap =
      path === '/api/v1/organizations' && ['POST', 'GET'].includes(request.method);
    if (tenantId && !isWorkspaceBootstrap) {
      const membership = await this.tenants.findMembership(tenantId, payload.sub);
      if (membership?.status !== 'ACTIVE') {
        throw new AuthorizationError('Active workspace membership required');
      }
      roleCode = membership.roleCode;
      if (roleCode === 'AUDITOR' && !['GET', 'HEAD', 'OPTIONS'].includes(request.method)) {
        throw new AuthorizationError('This workspace role is read-only');
      }
    }
    const correlationId =
      (request.headers['x-correlation-id'] as string) ||
      'req_' + Math.random().toString(36).substring(2, 9);

    const sessionContext: TenantSessionContext = {
      userId: payload.sub,
      email: payload.email,
      tenantId,
      roleCode,
      permissions: [],
      correlationId,
    };

    request.user = sessionContext;

    return true;
  }
}
