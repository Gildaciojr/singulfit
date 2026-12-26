import { IsEmail, IsString, MaxLength, MinLength } from 'class-validator';

/** Simple self-service reset: e-mail + the WhatsApp number of the account. */
export class ResetPasswordDto {
  @IsEmail()
  email!: string;

  @IsString()
  @MinLength(10)
  @MaxLength(20)
  phone!: string;

  @IsString()
  @MinLength(8)
  @MaxLength(72)
  newPassword!: string;
}
