import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';

export class EventSourceDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  sourceKind: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  connectorVersion: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  deviceId: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  integration?: string;
}

export class EventRedactionDto {
  @IsBoolean()
  applied: boolean;

  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @MaxLength(64, { each: true })
  rules: string[];

  @IsNumber()
  @Min(0)
  @Max(10000)
  redactedCount: number;
}

/**
 * Strictly allowlisted event metadata DTO.
 * Combined with global `ValidationPipe({ whitelist: true, forbidNonWhitelisted: true })`,
 * any unknown or sensitive field (`command`, `filePath`, `url`, `query`, `workingDirectory`,
 * `matchedValue`, `policyReason`, `rawPrompt`, etc.) is rejected with 400 Bad Request.
 */
export class SafeEventMetadataDto {
  @IsOptional()
  @IsString()
  @MaxLength(64)
  tool?: string | null;

  @IsOptional()
  @IsIn(['pre_execution', 'completed', 'failed'])
  phase?: 'pre_execution' | 'completed' | 'failed';

  @IsOptional()
  @IsIn(['read', 'write', 'edit', 'search', 'execute', 'network', 'tool'])
  operation?: 'read' | 'write' | 'edit' | 'search' | 'execute' | 'network' | 'tool';

  @IsOptional()
  @IsIn([
    'ENV_FILE',
    'SSH_KEY_FILE',
    'PRIVATE_KEY_FILE',
    'CLOUD_CREDENTIAL_FILE',
    'SYSTEM_AUTH_FILE',
    'CONFIG_FILE',
    'SOURCE_FILE',
    'OTHER_FILE',
  ])
  pathClass?: string | null;

  @IsOptional()
  @IsBoolean()
  isSensitivePath?: boolean;

  @IsOptional()
  @IsInt()
  @Min(0)
  contentByteLength?: number | null;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(10000)
  editCount?: number;

  @IsOptional()
  @IsBoolean()
  replaceAll?: boolean;

  @IsOptional()
  @IsInt()
  @Min(0)
  offset?: number | null;

  @IsOptional()
  @IsInt()
  @Min(0)
  limit?: number | null;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(3600000)
  timeoutMs?: number | null;

  @IsOptional()
  @IsBoolean()
  fileContentCaptured?: boolean;

  @IsOptional()
  @IsBoolean()
  payloadContentCaptured?: boolean;

  @IsOptional()
  @IsBoolean()
  promptContentCaptured?: boolean;

  @IsOptional()
  @IsIn([
    'LOCALHOST',
    'PUBLIC_DOCS',
    'CODE_HOSTING',
    'EXTERNAL_API',
    'EXTERNAL_HOST',
    'INVALID_URL',
  ])
  hostCategory?: string | null;

  @IsOptional()
  @IsIn(['normal', 'elevated', 'high'])
  commandRiskLevel?: 'normal' | 'elevated' | 'high';

  @IsOptional()
  @IsIn(['pending', 'success', 'failure'])
  outcome?: 'pending' | 'success' | 'failure';

  @IsOptional()
  @IsIn([
    'NONE',
    'PERMISSION_DENIED',
    'NOT_FOUND',
    'TIMEOUT',
    'NETWORK_ERROR',
    'VALIDATION_ERROR',
    'TOOL_EXECUTION_FAILED',
  ])
  errorCode?: string;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  permissionMode?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  hookEventName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  toolName?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  toolUseId?: string | null;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1000)
  inputKeyCount?: number;

  @IsOptional()
  @IsIn(['ALLOW', 'WARN', 'REQUIRE_APPROVAL', 'REDACT', 'BLOCK'])
  policyDecision?: 'ALLOW' | 'WARN' | 'REQUIRE_APPROVAL' | 'REDACT' | 'BLOCK';

  @IsOptional()
  @IsInt()
  @Min(1)
  policyId?: number | null;

  @IsOptional()
  @IsInt()
  @Min(1)
  policyVersionId?: number | null;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  policyName?: string | null;

  @IsOptional()
  @IsInt()
  @Min(1)
  ruleId?: number | null;

  @IsOptional()
  @IsIn([
    'NO_MATCH',
    'SENSITIVE_FILE_DENIED',
    'DANGEROUS_COMMAND_DENIED',
    'SECRET_REDACTED',
    'APPROVAL_REQUIRED',
    'APPROVAL_INVALID',
    'REDACTION_UNSUPPORTED',
    'REDACTION_VERIFICATION_FAILED',
    'POLICY_INVALID',
    'POLICY_MATCH_BLOCKED',
    'POLICY_MATCH_WARNED',
  ])
  reasonCode?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @MaxLength(64, { each: true })
  categories?: string[];

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(10000)
  redactionCount?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(60000)
  evaluationLatencyMs?: number;
}

export class NormalizedAgentEventDto {
  @IsUUID()
  eventId: string;

  @IsString()
  @MinLength(16)
  @MaxLength(128)
  dedupeKey: string;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  schemaVersion?: string;

  @ValidateNested()
  @Type(() => EventSourceDto)
  source: EventSourceDto;

  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  eventType: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  category: string;

  @IsISO8601()
  occurredAt: string;

  @IsString()
  @MaxLength(32)
  confidence: string;

  @IsString()
  @MaxLength(32)
  severity: string;

  @IsString()
  @MaxLength(1024)
  summary: string;

  @IsOptional()
  @IsString()
  @MaxLength(256)
  correlationId?: string | null;

  @IsOptional()
  @ValidateNested()
  @Type(() => SafeEventMetadataDto)
  metadata?: SafeEventMetadataDto;

  @IsOptional()
  @ValidateNested()
  @Type(() => EventRedactionDto)
  redaction?: EventRedactionDto;
}
