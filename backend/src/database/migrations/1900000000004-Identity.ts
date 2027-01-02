import type { MigrationInterface, QueryRunner } from 'typeorm';

export class Identity1900000000004 implements MigrationInterface {
  async up(db: QueryRunner) {
    await db.query(`
 CREATE TABLE auth_sessions (
   id uuid PRIMARY KEY, "userId" integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
   "refreshHash" text NOT NULL, "createdAt" timestamptz NOT NULL DEFAULT now(),
   "expiresAt" timestamptz NOT NULL
 );
 CREATE INDEX auth_sessions_user ON auth_sessions("userId");
 CREATE TABLE account_tokens (
   "userId" integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
   purpose text NOT NULL CHECK (purpose IN ('verify','reset')),
   digest text NOT NULL UNIQUE, email text NOT NULL,
   "issuedAt" timestamptz NOT NULL DEFAULT now(), "expiresAt" timestamptz NOT NULL,
   PRIMARY KEY ("userId",purpose)
 );
 CREATE UNIQUE INDEX m1_user_email ON users(email);
 CREATE UNIQUE INDEX m1_username ON users(username);
 CREATE UNIQUE INDEX m1_installation ON agent_installations("installationId");
 CREATE UNIQUE INDEX m1_credential_hash ON agent_credentials("tokenHash");
 CREATE UNIQUE INDEX m1_enrollment_hash ON enrollment_codes("codeHash");
 CREATE UNIQUE INDEX active_workspace_membership
   ON workspace_members ("workspaceId","userId") WHERE "deletedAt" IS NULL;
 ALTER TABLE devices ALTER COLUMN "revokedAt" DROP NOT NULL,
   ALTER COLUMN "revokedAt" DROP DEFAULT;
 UPDATE devices SET "revokedAt"=NULL WHERE "deviceStatus" <> 'REVOKED';
 `);
  }
  async down(db: QueryRunner) {
    await db.query(`
 DROP TABLE account_tokens,auth_sessions;
 DROP INDEX active_workspace_membership,m1_user_email,m1_username,m1_installation,m1_credential_hash,m1_enrollment_hash;
 UPDATE devices SET "revokedAt"=now() WHERE "revokedAt" IS NULL;
 ALTER TABLE devices ALTER COLUMN "revokedAt" SET DEFAULT now(),
   ALTER COLUMN "revokedAt" SET NOT NULL;
 `);
  }
}
