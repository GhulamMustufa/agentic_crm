import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';

import { ClearWriteGuardInterceptor } from './clear-write-guard.interceptor';
import { JobsController } from './jobs.controller';
import { JobsService } from './jobs.service';
import { OrganizationModule } from '../organization/organization.module';

@Module({
  imports: [
    // Tenant repository: clear retry verifies current DB OWNER
    // membership of the retrying user (reviewer round 2).
    OrganizationModule,
    BullModule.registerQueue({ name: 'statement-processing' }),
    BullModule.registerQueue({
      name: 'workspace-jobs',
      defaultJobOptions: { removeOnComplete: 100, removeOnFail: 200 },
    }),
  ],
  controllers: [JobsController],
  providers: [JobsService, { provide: APP_INTERCEPTOR, useClass: ClearWriteGuardInterceptor }],
})
export class JobsModule {}
