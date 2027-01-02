import type {MigrationInterface, QueryRunner} from 'typeorm';

export class Protection1900000000003 implements MigrationInterface {
  async up(q:QueryRunner){
    // First default applies to existing rows only. No automatic widening on upgrade.
    await q.query(`ALTER TABLE workspaces ADD COLUMN protection jsonb NOT NULL
      DEFAULT '{"revision":0,"defaultMode":"strict","floor":"strict","overrides":[]}';
      ALTER TABLE workspaces ALTER COLUMN protection SET DEFAULT
      '{"revision":0,"defaultMode":"moderate","floor":"normal","overrides":[]}'`);
  }
  async down(q:QueryRunner){
    await q.query('ALTER TABLE workspaces DROP COLUMN protection');
  }
}
