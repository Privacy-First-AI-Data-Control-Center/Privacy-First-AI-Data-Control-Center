import { PartialType, OmitType } from '@nestjs/mapped-types';
import { CreateDeviceDto } from './create-device.dto.js';

export class UpdateDeviceDto extends PartialType(
  OmitType(CreateDeviceDto, ['workspaceId'] as const),
  { skipNullProperties: false },
) {}
