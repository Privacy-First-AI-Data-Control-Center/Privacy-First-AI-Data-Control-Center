import type { MigrationInterface, QueryRunner } from 'typeorm';
export class Pairing1900000000001 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await runner.query(`CREATE TABLE pairing_sessions (
 "referenceHash" varchar(64) PRIMARY KEY, "proofHash" varchar(64) NOT NULL,
 "startedAt" timestamptz NOT NULL DEFAULT clock_timestamp(), "consumedAt" timestamptz,
 "installationId" uuid NOT NULL, platform varchar NOT NULL, "deviceName" varchar NOT NULL,
 "agentVersion" varchar NOT NULL, phrase varchar NOT NULL, "expiresAt" timestamptz NOT NULL,
 status varchar NOT NULL DEFAULT 'pending', "workspaceId" integer, "actorId" integer
 );
 CREATE INDEX pairing_expiry ON pairing_sessions ("expiresAt");
 CREATE INDEX pairing_installation ON pairing_sessions ("installationId");
 CREATE TABLE pairing_limits (bucket varchar(64) PRIMARY KEY, until timestamptz NOT NULL, hits integer NOT NULL);
 CREATE INDEX pairing_limit_expiry ON pairing_limits (until);`);
  }
  async down(runner: QueryRunner) {
    await runner.query('DROP TABLE pairing_limits, pairing_sessions');
  }
}
