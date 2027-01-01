import { BullModule, BullRegistrar } from '@nestjs/bullmq';
import { Module, OnModuleInit } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerModule, ThrottlerGuard } from '@nestjs/throttler';

import { AppController } from './app.controller';
import { AiModule } from './core/ai/ai.module';
import { ConfigModule } from './core/config/config.module';
import { AppConfigService } from './core/config/config.service';
import { ContextModule } from './core/context/context.module';
import { EmailModule } from './core/email/email.module';
import { FeatureFlagModule } from './core/feature-flags/feature-flag.module';
import { LoggingModule } from './core/logging/logging.module';
import { PrismaModule } from './core/prisma/prisma.module';
import { QueueModule } from './core/queue/queue.module';
import { SecurityModule } from './core/security/security.module';
import { SettingsModule } from './core/settings/settings.module';
import { StorageModule } from './core/storage/storage.module';
import { AdminModule } from './modules/admin/admin.module';
import { AgentsModule } from './modules/agents/agents.module';
import { AuditModule } from './modules/audit/audit.module';
import { BankingModule } from './modules/banking/banking.module';
import { CounterpartyModule } from './modules/counterparties/counterparty.module';
import { ExceptionsModule } from './modules/exceptions/exceptions.module';
import { IdentityModule } from './modules/identity/identity.module';
import { InventoryModule } from './modules/inventory/inventory.module';
import { InvoiceModule } from './modules/invoices/invoice.module';
import { JobsModule } from './modules/jobs/jobs.module';
import { LedgerModule } from './modules/ledger/ledger.module';
import { OrganizationModule } from './modules/organization/organization.module';
import { WorkspaceClearProcessor } from './modules/organization/queues/workspace-clear.processor';
import { PayrollModule } from './modules/payroll/payroll.module';

@Module({
  imports: [
    ThrottlerModule.forRoot([
      {
        ttl: 60000,
        limit: 100,
      },
    ]),
    BullModule.forRootAsync({
      extraOptions: { manualRegistration: true },
      imports: [ConfigModule],
      inject: [AppConfigService],
      useFactory: (config: AppConfigService) => ({
        connection: {
          url: config.get('REDIS_URL'),
        },
      }),
    }),
    ConfigModule,
    PrismaModule,
    SettingsModule,
    LoggingModule,
    ContextModule,
    SecurityModule,
    StorageModule,
    EmailModule,
    QueueModule,
    AiModule,
    FeatureFlagModule,
    IdentityModule,
    OrganizationModule,
    AuditModule,
    LedgerModule,
    CounterpartyModule,
    InvoiceModule,
    BankingModule,
    JobsModule,
    PayrollModule,
    InventoryModule,
    AgentsModule,
    ExceptionsModule,
    AdminModule,
  ],
  controllers: [AppController],
  providers: [
    {
      provide: APP_GUARD,
      useClass: ThrottlerGuard,
    },
  ],
})
export class AppModule implements OnModuleInit {
  constructor(
    private readonly bullRegistrar: BullRegistrar,
    private readonly config: AppConfigService,
    private readonly workspaceClearProcessor: WorkspaceClearProcessor,
  ) {}

  onModuleInit(): void {
    if (this.config.get('BANKING_WORKER_ENABLED')) {
      this.bullRegistrar.register();
    } else {
      // Api-only: statement jobs wait for the worker process, but
      // clear-all must still run — never queue it into silence.
      // Fails fast at boot if Redis is not configured.
      this.workspaceClearProcessor.startStandalone();
    }
  }
}
