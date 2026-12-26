import { AutomationService } from './automation.service';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { AuthenticatedUser } from '../auth/interfaces/jwt-auth-payload.interface';
import {
  Body,
  Param,
  Post,
  Controller,
  Get,
  Query,
  UseGuards,
} from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { Roles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { CoachExperienceService } from './coach-experience.service';
import { CoachIntelligenceService } from './coach-intelligence.service';
import { ListCoachAdminDto } from './dto/list-coach-admin.dto';

@Controller('api/v1/admin/coach')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN)
export class CoachAdminController {
  constructor(
    private readonly coach: CoachIntelligenceService,
    private readonly experience: CoachExperienceService,
    private readonly automation: AutomationService,
  ) {}

  @Get('workout-delivery-alerts')
  deliveryAlerts() {
    return this.automation.listWorkoutDeliveryAlerts();
  }

  @Post('workout-delivery-alerts/:id/confirm-observed')
  confirmObserved(
    @Param('id') id: string,
    @Body('reference') reference: unknown,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.automation.confirmObservedWorkout(id, reference, user.userId);
  }

  @Post('workout-delivery-alerts/:id/requeue-missing')
  requeueMissing(
    @Param('id') id: string,
    @Body('reference') reference: unknown,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.automation.requeueMissingWorkout(id, reference, user.userId);
  }

  @Get('users')
  listUsers(@Query() query: ListCoachAdminDto) {
    return this.coach.listUsers(query);
  }

  @Get('engagement')
  listEngagement(@Query() query: ListCoachAdminDto) {
    return this.coach.listEngagement(query);
  }

  @Get('churn')
  listChurn(@Query() query: ListCoachAdminDto) {
    return this.coach.listChurn(query);
  }

  @Get('reviews')
  listReviews(@Query() query: ListCoachAdminDto) {
    return this.coach.listReviews(query);
  }

  @Get('profiles')
  listProfiles(@Query() query: ListCoachAdminDto) {
    return this.experience.listProfiles(query);
  }

  @Get('fatigue')
  listFatigue(@Query() query: ListCoachAdminDto) {
    return this.experience.listFatigue(query);
  }

  @Get('momentum')
  listMomentum(@Query() query: ListCoachAdminDto) {
    return this.experience.listMomentum(query);
  }

  @Get('retention')
  listRetention(@Query() query: ListCoachAdminDto) {
    return this.experience.listRetention(query);
  }
}
