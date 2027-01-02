import {
  IsEnum,
  NotEquals,
  Max,
  IsNotEmpty,
  IsInt,
  IsOptional,
  IsPositive,
  Min,
} from 'class-validator';
import { Role } from '../../user/enum/role.js';

export class CreateWorkspaceMemberDto {
  @IsOptional()
  @IsInt()
  @IsPositive()
  @Min(1)
  @Max(2147483647)
  workspaceId: number;
  @IsNotEmpty()
  @IsInt()
  @IsPositive()
  @Min(1)
  @Max(2147483647)
  userId: number;
  @IsNotEmpty()
  @IsEnum(Role)
  @NotEquals(Role.OWNER)
  role: Role;
}
