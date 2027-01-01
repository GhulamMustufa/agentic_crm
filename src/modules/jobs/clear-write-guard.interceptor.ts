import { InjectQueue } from '@nestjs/bullmq';
import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { Queue } from 'bullmq';
import { Observable } from 'rxjs';

import { CLEAR_RUNNING_MESSAGE } from './jobs.service';
import { ConflictError } from '../../core/errors/app-error';
import { hasTenantRunningJob } from '../../core/queue/tenant-jobs';

import type { TenantSessionContext } from '../../core/context/tenant-context.service';
import type { Request } from 'express';

/**
 * While clear-all is deleting a tenant's data, data writes and
 * uploads for that tenant are refused in easy words — otherwise
 * new rows land mid-delete and survive a "delete everything"
 * (Phase 2 round 2). Reads always pass. Auth, workspace admin
 * (members/settings are not deleted) and job cancel/retry pass;
 * retry itself rechecks the clear in JobsService.
 */
const EXEMPT_PREFIXES = ['/api/v1/auth', '/api/v1/organizations', '/api/v1/jobs'];

@Injectable()
export class ClearWriteGuardInterceptor implements NestInterceptor {
  constructor(@InjectQueue('workspace-jobs') private readonly workspaceQueue: Queue) {}

  async intercept(context: ExecutionContext, next: CallHandler): Promise<Observable<unknown>> {
    const request = context.switchToHttp().getRequest<Request & { user?: TenantSessionContext }>();
    const method = (request.method || 'GET').toUpperCase();
    if (['GET', 'HEAD', 'OPTIONS'].includes(method)) {
      return next.handle();
    }
    const path = (request.url || '').split('?')[0] ?? '';
    if (EXEMPT_PREFIXES.some((prefix) => path.startsWith(prefix))) {
      return next.handle();
    }
    const tenantId = request.user?.tenantId;
    if (!tenantId) {
      return next.handle();
    }
    // Fail closed: if we cannot tell whether a delete is running,
    // a write could survive it. Easy words, nothing changed.
    let clearing: boolean;
    try {
      clearing = await hasTenantRunningJob(this.workspaceQueue, tenantId);
    } catch {
      throw new ConflictError(
        'We could not check background jobs just now. Wait a moment, then try again. Nothing was changed.',
      );
    }
    if (clearing) {
      throw new ConflictError(CLEAR_RUNNING_MESSAGE);
    }
    return next.handle();
  }
}
