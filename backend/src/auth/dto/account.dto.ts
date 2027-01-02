import { ApiProperty } from '@nestjs/swagger';
import { IsEmail, Matches } from 'class-validator';
export class EmailRequestDto {
  @ApiProperty({ example: 'user@example.test' }) @IsEmail() email: string;
}
export class VerificationDto {
  @ApiProperty({
    description: '64 hexadecimal characters from your verification email',
  })
  @Matches(/^[a-f0-9]{64}$/)
  token: string;
}
