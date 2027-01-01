import { IsArray, IsOptional, IsString } from 'class-validator';

export class SimulatePolicyDto {
  @IsOptional()
  @IsString()
  deviceId?: string;
  @IsOptional()
  @IsString()
  connector?: string;

  @IsOptional()
  @IsString()
  eventType?: string;

  @IsOptional()
  @IsString()
  toolName?: string;

  @IsOptional()
  @IsString()
  pathClass?: string;

  @IsOptional()
  @IsString()
  commandRiskLevel?: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  categories?: string[];
}
