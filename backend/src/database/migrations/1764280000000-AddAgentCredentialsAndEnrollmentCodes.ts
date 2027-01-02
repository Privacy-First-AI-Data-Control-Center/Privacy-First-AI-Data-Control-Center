import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Initial reviewed production migration adding device-scoped `agent_credentials`
 * and one-time `enrollment_codes` tables for Phase 7 security hardening.
 */
export class AddAgentCredentialsAndEnrollmentCodes1764280000000
  implements MigrationInterface
{
  public readonly name = 'AddAgentCredentialsAndEnrollmentCodes1764280000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "agent_credentials" (
        "id" SERIAL NOT NULL,
        "agentInstallationId" integer NOT NULL,
        "deviceId" integer NOT NULL,
        "workspaceId" integer NOT NULL,
        "tokenHash" character varying(128) NOT NULL,
        "tokenPrefix" character varying(24) NOT NULL,
        "expiresAt" TIMESTAMP NOT NULL,
        "revokedAt" TIMESTAMP,
        "lastUsedAt" TIMESTAMP,
        "createdAt" TIMESTAMP NOT NULL DEFAULT now(),
        CONSTRAINT "PK_agent_credentials_id" PRIMARY KEY ("id"),
        CONSTRAINT "UQ_agent_credentials_tokenHash" UNIQUE ("tokenHash"),
        CONSTRAINT "FK_agent_credentials_installation" FOREIGN KEY ("agentInstallationId") REFERENCES "agent_installations"("id") ON DELETE CASCADE,
        CONSTRAINT "FK_agent_credentials_device" FOREIGN KEY ("deviceId") REFERENCES "devices"("id") ON DELETE CASCADE,
        CONSTRAINT "FK_agent_credentials_workspace" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE
      )
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_agent_credentials_device_workspace"
      ON "agent_credentials" ("deviceId", "workspaceId")
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "enrollment_codes" (
        "id" SERIAL NOT NULL,
        "deviceId" integer NOT NULL,
        "workspaceId" integer NOT NULL,
        "codeHash" character varying(128) NOT NULL,
        "expiresAt" TIMESTAMP NOT NULL,
        "consumedAt" TIMESTAMP,
        "createdByUserId" integer,
        "createdAt" TIMESTAMP NOT NULL DEFAULT now(),
        CONSTRAINT "PK_enrollment_codes_id" PRIMARY KEY ("id"),
        CONSTRAINT "UQ_enrollment_codes_codeHash" UNIQUE ("codeHash"),
        CONSTRAINT "FK_enrollment_codes_device" FOREIGN KEY ("deviceId") REFERENCES "devices"("id") ON DELETE CASCADE,
        CONSTRAINT "FK_enrollment_codes_workspace" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE
      )
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "enrollment_codes"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_agent_credentials_device_workspace"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "agent_credentials"`);
  }
}
