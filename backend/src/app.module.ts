import { Module } from '@nestjs/common';
import { ThrottlerModule, ThrottlerGuard } from '@nestjs/throttler';
import { APP_GUARD } from '@nestjs/core';
import { PrismaService } from './prisma.service';
import { AuthController } from './controllers/auth.controller';
import { DashboardController } from './controllers/dashboard.controller';
import { GroupsController } from './controllers/groups.controller';
import { AcademicController } from './controllers/academic.controller';
import { WorkflowController } from './controllers/workflow.controller';
import { StorageService } from './storage.service';
import { ActiveSessionGuard } from './security';

@Module({
  imports: [ThrottlerModule.forRoot([{ ttl: 60_000, limit: 100 }])],
  controllers: [AuthController, DashboardController, GroupsController, AcademicController, WorkflowController],
  providers: [
    PrismaService,
    StorageService,
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_GUARD, useClass: ActiveSessionGuard },
  ],
})
export class AppModule {}
