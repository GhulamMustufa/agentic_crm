import { Module } from '@nestjs/common';

import { AdminController, PublicSettingsController } from './controllers/admin.controller';
import { AdminService } from './services/admin.service';
import { PrismaModule } from '../../core/prisma/prisma.module';
import { StorageModule } from '../../core/storage/storage.module';

@Module({
  imports: [PrismaModule, StorageModule],
  controllers: [AdminController, PublicSettingsController],
  providers: [AdminService],
})
export class AdminModule {}
