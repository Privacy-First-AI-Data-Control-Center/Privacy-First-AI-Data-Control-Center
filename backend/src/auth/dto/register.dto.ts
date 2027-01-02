import { Matches, MaxLength } from 'class-validator';
import {
  IsEmail,
  Equals,
  IsNotEmpty,
  IsOptional,
  IsString,
  MinLength,
} from 'class-validator';
import { Role } from '../../user/enum/role.js';

export class RegisterDto {
  @IsNotEmpty()
  @IsString()
  @IsEmail()
  email: string;

  @IsNotEmpty()
  @IsString()
  @Matches(/^[^@\s]+$/)
  @MaxLength(100)
  username: string;

  @IsOptional()
  @IsString()
  @MinLength(6)
  password?: string;

  @IsOptional()
  @IsString()
  @MinLength(6)
  passwordHash?: string;

  @IsNotEmpty()
  @IsString()
  @MinLength(3)
  @Matches(/\S/)
  @MaxLength(128)
  displayName: string;

  @IsOptional()
  @Equals(Role.MEMBER)
  role?: Role;
}
