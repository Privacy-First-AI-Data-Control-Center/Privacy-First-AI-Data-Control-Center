import { PartialType, OmitType } from '@nestjs/mapped-types';
import { CreateWorkspaceDto } from './create-workspace.dto.js';

export class UpdateWorkspaceDto extends PartialType(
  OmitType(CreateWorkspaceDto, ['ownerUserId'] as const),
  { skipNullProperties: false },
) {}
