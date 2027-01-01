import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { PairingSession, PairingLimit } from './pairing.entity.js';
import { PairingController, PairingThrottle } from './pairing.controller.js';
import { PairingService } from './pairing.service.js';
@Module({
  imports: [TypeOrmModule.forFeature([PairingSession, PairingLimit])],
  controllers: [PairingController],
  providers: [PairingService, PairingThrottle],
  exports: [PairingService, TypeOrmModule],
})
export class PairingModule {}
