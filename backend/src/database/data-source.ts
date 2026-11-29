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
  migrations: [AddAgentCredentialsAndEnrollmentCodes1764280000000],
});
