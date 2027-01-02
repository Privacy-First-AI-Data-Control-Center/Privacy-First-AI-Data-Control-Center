import type { MigrationInterface, QueryRunner } from 'typeorm';
export class Control1900000000002 implements MigrationInterface {
  async up(q: QueryRunner) {
    await q.query(`
 CREATE TABLE IF NOT EXISTS agent_presence (device integer PRIMARY KEY REFERENCES devices(id) ON DELETE CASCADE, workspace integer NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, report jsonb NOT NULL, updated timestamptz NOT NULL DEFAULT now());
 CREATE TABLE IF NOT EXISTS action_requests (id uuid PRIMARY KEY, device integer NOT NULL REFERENCES devices(id) ON DELETE CASCADE, workspace integer NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, installation text NOT NULL, binding text NOT NULL, version text NOT NULL, tool text NOT NULL, action text NOT NULL, status text NOT NULL DEFAULT 'pending', created timestamptz NOT NULL DEFAULT now(), expires timestamptz NOT NULL DEFAULT now()+interval '2 minutes', UNIQUE(device,installation,binding));
 CREATE INDEX IF NOT EXISTS action_workspace ON action_requests(workspace,created DESC);`);
  }
  async down(q: QueryRunner) {
    await q.query('DROP TABLE action_requests,agent_presence');
  }
}
