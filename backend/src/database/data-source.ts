import { Invitations1900000000005 } from './migrations/1900000000005-Invitations.js';
import { Identity1900000000004 } from './migrations/1900000000004-Identity.js';
import { Protection1900000000003 } from './migrations/1900000000003-Protection.js';
import { Baseline1700000000000 } from './migrations/1700000000000-Baseline.js';
import { Pairing1900000000001 } from './migrations/1900000000001-Pairing.js';
import { Control1900000000002 } from './migrations/1900000000002-Control.js';
import 'dotenv/config';
import { DataSource } from 'typeorm';
import { AddAgentCredentialsAndEnrollmentCodes1764280000000 } from './migrations/1764280000000-AddAgentCredentialsAndEnrollmentCodes.js';

const runtimeVars = globalThis.process?.env ?? {};

/**
 * TypeORM CLI DataSource for reviewed schema migrations.
 * `synchronize` is explicitly disabled so production schema changes only run via migrations.
 */
export const AppDataSource = new DataSource({
  type: 'postgres',
  url: runtimeVars.DATABASE_URL,
  synchronize: false,
  logging: runtimeVars.TYPEORM_LOGGING === 'true',
  entities: ['dist/**/*.entity.js', 'dist/**/entity/*.js'],
  migrations: [
    Baseline1700000000000,
    AddAgentCredentialsAndEnrollmentCodes1764280000000,
    Pairing1900000000001,
    Control1900000000002,
    Protection1900000000003,
    Identity1900000000004,
    Invitations1900000000005,
  ],
});
