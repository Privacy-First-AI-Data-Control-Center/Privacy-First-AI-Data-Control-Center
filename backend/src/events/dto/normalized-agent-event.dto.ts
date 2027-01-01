import {
  CODES,
  maxima,
  MODEL_CATEGORIES,
  POLICY_VERSION,
} from '../event-metadata.js';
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
  Matches,
  Min,
  MinLength,
  ValidateIf,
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
  @ValidateIf((_, value) => value !== undefined)
  @IsIn(CODES.inspectionScope)
  inspectionScope?: 'file_content' | 'tool_arguments' | 'not_inspected';

  @IsOptional()
  @IsString()
  @Matches(POLICY_VERSION)
  policyVersion?: string;

  @IsOptional()
  @IsIn(CODES.enforcement)
  enforcement?:
    'deny_requested' | 'monitor_only' | 'not_attempted' | 'rewrite_requested';

  @IsOptional()
  @IsString()
  @MaxLength(64)
  tool?: string | null;

  @IsOptional()
  @IsIn(CODES.phase)
  phase?: 'pre_execution' | 'completed' | 'failed';

  @IsOptional()
  @IsIn(CODES.operation)
  operation?:
    'read' | 'write' | 'edit' | 'search' | 'execute' | 'network' | 'tool';

  @IsOptional()
  @IsIn(CODES.pathClass)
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
  @IsIn(CODES.hostCategory)
  hostCategory?: string | null;

  @IsOptional()
  @IsIn(CODES.commandRiskLevel)
  commandRiskLevel?: 'normal' | 'elevated' | 'high';

  @IsOptional()
  @IsIn(CODES.outcome)
  outcome?: 'pending' | 'success' | 'failure';

  @IsOptional()
  @IsIn(CODES.errorCode)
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
  @IsIn(CODES.policyDecision)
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
  @IsIn(CODES.reasonCode)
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

  @ValidateIf((_, value) => value !== undefined)
  @IsIn(CODES.modelStatus)
  modelStatus?: 'onnx' | 'rules_only' | 'failed' | 'skipped';

  @ValidateIf((_, value) => value !== undefined)
  @IsArray()
  @ArrayMaxSize(20)
  @IsIn(MODEL_CATEGORIES, { each: true })
  modelCategories?: string[];

  @ValidateIf((_, value) => value !== undefined)
  @IsInt()
  @Min(0)
  @Max(maxima.modelCount)
  modelCount?: number;

  // Replacements in the local audit copy only, not enforcement.
  @ValidateIf((_, value) => value !== undefined)
  @IsInt()
  @Min(0)
  @Max(maxima.auditMaskCount)
  auditMaskCount?: number;

  @ValidateIf((_, value) => value !== undefined)
  @IsInt()
  @Min(0)
  @Max(maxima.modelLatencyMs)
  modelLatencyMs?: number;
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
