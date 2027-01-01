import { BullModule } from '@nestjs/bullmq';
import { Module, forwardRef } from '@nestjs/common';

import { OrganizationController } from './controllers/organization.controller';
import { TENANT_REPOSITORY_TOKEN } from './domain/tenant.repository.interface';
import { WorkspaceClearProcessor } from './queues/workspace-clear.processor';
import { PrismaTenantRepository } from './repositories/prisma-tenant.repository';
import { OrganizationService } from './services/organization.service';
import { WorkspaceClearService } from './services/workspace-clear.service';
import { PrismaModule } from '../../core/prisma/prisma.module';
import { IdentityModule } from '../identity/identity.module';

@Module({
  imports: [
    forwardRef(() => IdentityModule),
    PrismaModule,
    BullModule.registerQueue({
      name: 'workspace-jobs',
      defaultJobOptions: { removeOnComplete: 100, removeOnFail: 200 },
    }),
    BullModule.registerQueue({ name: 'statement-processing' }),
  ],
  controllers: [OrganizationController],
  providers: [
    OrganizationService,
    WorkspaceClearService,
    WorkspaceClearProcessor,
    {
      provide: TENANT_REPOSITORY_TOKEN,
      useClass: PrismaTenantRepository,
    },
  ],
  exports: [OrganizationService, TENANT_REPOSITORY_TOKEN, WorkspaceClearProcessor],
})
export class OrganizationModule {}
