import { Type } from 'class-transformer';
import { IsArray, IsInt, IsOptional, IsString } from 'class-validator';

export class TestPolicyDto {
  @IsOptional()
  @IsInt()
  @Type(() => Number)
  versionId?: number;

  @IsOptional()
  @IsString()
  eventType?: string;

  @IsOptional()
  @IsString()
  integration?: string;

  @IsOptional()
  @IsString()
  connector?: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  sensitiveType?: string[];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  sensitiveTypes?: string[];
}
