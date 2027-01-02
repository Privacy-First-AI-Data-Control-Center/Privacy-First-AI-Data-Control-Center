import type { MigrationInterface, QueryRunner } from 'typeorm';
export class Invitations1900000000005 implements MigrationInterface {
  async up(db: QueryRunner) {
    await db.query(`CREATE TABLE workspace_invitations(
 id uuid PRIMARY KEY, "workspaceId" integer NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
 "inviterId" integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 email text NOT NULL, role workspace_members_role_enum NOT NULL CHECK(role <> 'OWNER'),
 "expiresAt" timestamptz NOT NULL DEFAULT now()+interval '7 days',
 UNIQUE("workspaceId",email));
 CREATE INDEX invitation_recipient ON workspace_invitations(email);`);
  }
  async down(db: QueryRunner) {
    await db.query('DROP TABLE workspace_invitations');
  }
}
