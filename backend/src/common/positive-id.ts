import { BadRequestException } from '@nestjs/common';
export function positiveId(value: string) {
  if (!/^[1-9]\d*$/.test(value) || Number(value) > 2147483647)
    throw new BadRequestException('Invalid id');
  return Number(value);
}
