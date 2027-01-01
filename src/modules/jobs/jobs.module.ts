import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';

import { ClearWriteGuardInterceptor } from './clear-write-guard.interceptor';
import { JobsController } from './jobs.controller';
import { JobsService } from './jobs.service';

@Module({
  imports: [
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
