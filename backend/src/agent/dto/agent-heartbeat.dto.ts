import { Transform } from 'class-transformer';
import {
  ValidateIf,
  Min,
  IsISO8601,
  IsObject,
  MaxLength,
} from 'class-validator';
import { IsInt, IsNotEmpty, IsOptional, IsString } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class AgentHeartbeatDto {
  @ApiPropertyOptional({
    description: 'Unique installation ID of the reporting agent',
    example: 'inst-1234-abcd',
  })
  @IsString()
  @IsNotEmpty()
  @ValidateIf((_, value) => value !== undefined)
  installationId?: string;

  @ApiPropertyOptional({
    description: 'Device ID associated with the agent',
    example: 1,
  })
  @Transform(({ value }) =>
    typeof value === 'string' && /^[1-9]\d*$/.test(value)
      ? Number(value)
      : value,
  )
  @IsInt()
  @Min(1)
  @ValidateIf((_, value) => value !== undefined)
  deviceId?: number;

  @ApiPropertyOptional({
    description: 'Agent software version',
    example: '1.0.0',
  })
  @IsString()
  @IsOptional()
  @MaxLength(128)
  agentVersion?: string;

  @ApiPropertyOptional({
    description: 'Current status reported by the agent',
    example: 'ACTIVE',
  })
  @IsString()
  @IsOptional()
  status?: string;

  @ApiPropertyOptional({
    description: 'Diagnostic or performance metrics reported with heartbeat',
    example: { cpuPercent: 12.5, memoryMb: 128 },
  })
  @IsOptional()
  @IsObject()
  metrics?: Record<string, unknown>;

  @IsOptional() @IsInt() @Min(0) uptimeSeconds?: number;
  @IsOptional() @IsInt() @Min(0) pendingQueueCount?: number;
  @IsOptional() @IsISO8601() observedAt?: string;
}
