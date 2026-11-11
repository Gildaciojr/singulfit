import { Body, Controller, Post, UseGuards } from '@nestjs/common';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import type { AuthenticatedUser } from '../auth/interfaces/jwt-auth-payload.interface';
import { CreatePixPaymentDto } from './dto/create-pix-payment.dto';
import { AsaasSandboxPaymentsService } from './asaas-sandbox-payments.service';

@Controller('api/v1/payments/asaas-sandbox')
@UseGuards(JwtAuthGuard)
export class AsaasSandboxController {
  constructor(private readonly service: AsaasSandboxPaymentsService) {}

  @Post('pix')
  create(
    @CurrentUser() user: AuthenticatedUser,
    @Body() input: CreatePixPaymentDto,
  ) {
    return this.service.create(user.userId, input);
  }
}
