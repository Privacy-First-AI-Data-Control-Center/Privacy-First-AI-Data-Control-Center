import { PartialType } from '@nestjs/mapped-types';
import { CreatePolicyRuleDto } from './create-policy-rule.dto.js';

export class UpdatePolicyRuleDto extends PartialType(CreatePolicyRuleDto) {}

export { UpdatePolicyRuleDto as updatePolicyRuleDto };
