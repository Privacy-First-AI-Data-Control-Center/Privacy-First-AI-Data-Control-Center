import { IsBoolean, IsIn, IsUUID, Matches } from 'class-validator';
export const HEX = /^[a-fA-F0-9]{64}$/;
export class StartPairing {
  @Matches(HEX) proofHash: string;
  @IsUUID() installationId: string;
  @IsIn(['windows', 'linux']) platform: 'windows' | 'linux';
  @Matches(/^[\p{L}\p{N}][\p{L}\p{N} ._()-]{0,63}$/u) deviceName: string;
  @Matches(/^[a-zA-Z0-9][a-zA-Z0-9.+_-]{0,47}$/) agentVersion: string;
}
export class PairingDecision {
  @IsBoolean() approve: boolean;
  @Matches(/^[A-F0-9]{4}-[A-F0-9]{4}$/) phrase: string;
}
export class RedeemPairing {
  @Matches(HEX) reference: string;
  @Matches(HEX) proof: string;
}
