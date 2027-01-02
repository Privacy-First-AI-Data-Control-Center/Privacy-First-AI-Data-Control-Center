import { Transform } from 'class-transformer';
import { ValidateIf, Min, IsISO8601 } from 'class-validator';
import {
  IsObject,
  IsArray,
  ArrayMaxSize,
  MaxLength,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class AgentDiagnosticsDto {
  @ApiPropertyOptional({
    description: 'Unique installation ID of the reporting agent',
    example: 'inst-1234-abcd',
  })
  @IsString()
  @IsNotEmpty()
  @ValidateIf((_, value) => value !== undefined)
  installationId?: string;

  @ApiProperty({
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
  @IsNotEmpty()
  deviceId: number;

  @ApiPropertyOptional({
    description: 'Log level or severity of diagnostic intake',
    example: 'INFO',
  })
  @IsString()
  @IsOptional()
  @IsIn(['INFO', 'WARN', 'ERROR', 'DEBUG'])
  level?: string;

  @ApiPropertyOptional({
    description: 'Diagnostic message or summary',
    example: 'Local connector sync ok',
  })
  @IsString()
  @IsOptional()
  @MaxLength(1024)
  message?: string;

  @ApiPropertyOptional({
    description: 'System diagnostic telemetry',
    example: { os: 'linux', uptime: 3600 },
  })
  @IsOptional()
  @IsObject()
  systemInfo?: Record<string, any>;

  @ApiPropertyOptional({
    description: 'Diagnostic log entries',
    example: [{ timestamp: '2026-11-21T01:00:00Z', msg: 'Started' }],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  logs?: any[];

  @IsOptional() @IsISO8601() reportedAt?: string;
  @IsOptional() @IsObject() diagnostics?: Record<string, unknown>;
}
