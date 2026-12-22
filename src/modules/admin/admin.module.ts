import { Module } from '@nestjs/common';

import { PrismaModule } from '../../core/prisma/prisma.module';
import { StorageModule } from '../../core/storage/storage.module';
import { AdminController, PublicSettingsController } from './controllers/admin.controller';
import { AdminService } from './services/admin.service';

@Module({
  imports: [PrismaModule, StorageModule],
  controllers: [AdminController, PublicSettingsController],
  providers: [AdminService],
})
export class AdminModule {}
