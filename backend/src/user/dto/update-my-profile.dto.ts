import { Matches, MaxLength } from 'class-validator';
import { IsEmail, ValidateIf, IsString, MinLength } from 'class-validator';

export class UpdateMyProfileDto {
  @ValidateIf((_, v) => v !== undefined)
  @IsString()
  @MinLength(3)
  @Matches(/\S/)
  @MaxLength(128)
  displayName?: string;

  @ValidateIf((_, v) => v !== undefined)
  @IsString()
  @MinLength(2)
  @Matches(/^[^@\s]+$/)
  @MaxLength(100)
  username?: string;

  @ValidateIf((_, v) => v !== undefined)
  @IsEmail()
  email?: string;
}
