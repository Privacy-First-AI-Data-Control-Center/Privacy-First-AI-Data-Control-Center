import { IsInt, IsNotEmpty, IsOptional, IsString, MinLength } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class CompleteEnrollmentDto {
  @ApiProperty({
    description: 'One-time short-lived enrollment code issued by a workspace administrator',
    example: 'pfai_enroll_9f8a7b6c5d4e3f2a1b0c9d8e7f6a5b4c',
  })
  @IsString()
  @IsNotEmpty()
  @MinLength(16)
  enrollmentToken: string;

  @ApiPropertyOptional({ description: 'Optional numeric device ID (validated against enrollment code)', example: 1 })
  @IsInt()
  @IsOptional()
  deviceId?: number;

  @ApiProperty({ description: 'Unique agent installation identifier', example: 'inst-1234-abcd' })
  @IsString()
  @IsNotEmpty()
  installationId: string;

  @ApiProperty({ description: 'Version of the installed agent software', example: '1.0.0' })
  @IsString()
  @IsNotEmpty()
  agentVersion: string;

  @ApiPropertyOptional({ description: 'Human-readable device display name', example: 'dev-workstation' })
  @IsString()
  @IsOptional()
  deviceName?: string;

  @ApiPropertyOptional({ description: 'Platform OS type', example: 'linux' })
  @IsString()
  @IsOptional()
  platform?: string;

  @ApiPropertyOptional({ description: 'OS version details', example: 'Ubuntu 22.04' })
  @IsString()
  @IsOptional()
  osVersion?: string;

  @ApiPropertyOptional({ description: 'Machine hostname or hostname hash', example: 'dev-box' })
  @IsString()
  @IsOptional()
  hostName?: string;

  @ApiPropertyOptional({ description: 'SHA-256 hash of local hostname' })
  @IsString()
  @IsOptional()
  hostnameHash?: string;
}
