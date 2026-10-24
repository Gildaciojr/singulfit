import { PlanType } from '@prisma/client';
import {
  IsEmail,
  IsEnum,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  MaxLength,
  MinLength,
  Equals,
} from 'class-validator';

export class RegisterDto {
  @Equals(true, {
    message:
      'Leia e aceite os Termos de Uso e a Política de Privacidade para criar sua conta.',
  })
  termsAccepted!: boolean;

  @Equals(true, {
    message:
      'A personalização exige sua autorização específica para tratar os dados de saúde informados.',
  })
  healthDataConsent!: boolean;

  @IsString()
  @MinLength(2)
  name!: string;

  @IsString()
  @MinLength(8)
  phone!: string;

  @IsEmail()
  email!: string;

  @IsString()
  @MinLength(8)
  @MaxLength(72)
  password!: string;

  @IsEnum(PlanType)
  planType!: PlanType;

  @IsOptional()
  @IsUUID()
  offerPlanId?: string;

  @IsOptional()
  @IsString()
  @Length(11, 14)
  cpf?: string;

  @IsOptional()
  @IsString()
  @MinLength(5)
  address?: string;

  @IsOptional()
  @IsString()
  @MinLength(2)
  city?: string;

  @IsOptional()
  @IsString()
  @Length(2, 2)
  state?: string;

  @IsOptional()
  @IsString()
  @MinLength(8)
  zipCode?: string;
}
