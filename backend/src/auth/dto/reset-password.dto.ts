import { Matches, IsNotEmpty, IsString, MinLength } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

export class ResetPasswordDto {
  @ApiProperty({
    description: 'The password reset token',
    example: 'a'.repeat(64),
  })
  @IsString()
  @IsNotEmpty()
  @Matches(/^[a-f0-9]{64}$/)
  token: string;

  @ApiProperty({
    description: 'The new password (minimum 6 characters)',
    example: 'NewSecurePassword123!',
    minLength: 6,
  })
  @IsString()
  @IsNotEmpty()
  @MinLength(6)
  newPassword: string;
}
