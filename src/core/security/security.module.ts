import { Global, Module } from '@nestjs/common';

import { JwtAuthGuard } from './guards/jwt-auth.guard';
import { RolesGuard } from './guards/roles.guard';
import { PasswordHasher } from './password-hasher';
import { TokenService } from './token.service';
import { OrganizationModule } from '../../modules/organization/organization.module';

@Global()
@Module({
  imports: [OrganizationModule],
  providers: [PasswordHasher, TokenService, JwtAuthGuard, RolesGuard],
  exports: [OrganizationModule, PasswordHasher, TokenService, JwtAuthGuard, RolesGuard],
})
export class SecurityModule {}
