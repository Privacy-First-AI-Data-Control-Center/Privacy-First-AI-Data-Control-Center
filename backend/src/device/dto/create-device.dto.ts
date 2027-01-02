import {
  Matches,
  MaxLength,
  IsNotEmpty,
  IsString,
  IsInt,
  IsOptional,
} from 'class-validator';

export class CreateDeviceDto {
  @IsInt()
  @IsNotEmpty()
  @IsOptional()
  workspaceId: number;

  @IsString()
  @MaxLength(128)
  @Matches(/\S/)
  @IsNotEmpty()
  deviceName: string;

  @IsString()
  @MaxLength(128)
  @Matches(/\S/)
  @IsNotEmpty()
  platform: string;

  @IsString()
  @MaxLength(128)
  @Matches(/\S/)
  @IsNotEmpty()
  osVersion: string;

  @IsString()
  @MaxLength(128)
  @Matches(/\S/)
  @IsNotEmpty()
  hostName: string;
}
