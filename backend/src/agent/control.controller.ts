import {
  Body,
  Controller,
  Get,
  Post,
  Param,
  Req,
  UseGuards,
  BadRequestException,
  ConflictException,
  NotFoundException,
  ParseUUIDPipe,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import { randomUUID } from 'node:crypto';
import { AgentService } from './agent.service.js';
import {
  AgentCredentialGuard,
  type AuthenticatedAgentContext,
} from './guards/agent-credential.guard.js';
import { JwtGuard } from '../auth/jwtGuard.guard.js';
import { WorkspaceRoleGuard } from '../alert/guard/workspace-role.guard.js';
import { WorkspaceRoles } from '../alert/guard/workspace-roles.decorator.js';
import { Role } from '../user/enum/role.js';
type Agent = { agentAuth: AuthenticatedAgentContext };
type Fields = Record<string, unknown>;
function check(value: unknown): asserts value {
  if (!value) throw new BadRequestException('Invalid control metadata');
}
function exact(b: Fields, keys: string) {
  check(
    b && Object.keys(b).sort().join(' ') === keys.split(' ').sort().join(' '),
  );
}
const tools = [
  'claude-code',
  'gemini-cli',
  'cursor',
  'antigravity',
  'codex',
  'hermes',
];
const ver = (s: unknown) =>
  typeof s === 'string' && /^v\d{1,10}-[a-f0-9]{16}$/.test(s);
const sem = (s: unknown) =>
  typeof s === 'string' &&
  /^\d{1,5}\.\d{1,5}\.\d{1,6}(?:-(?:beta|alpha|rc)\.?\d{0,5})?$/.test(s);
const fields = `id,device::text AS "deviceId",version,tool,action,created AS "createdAt",expires AS "expiresAt",CASE WHEN expires<=now() AND status IN ('approved','pending') THEN 'expired' ELSE status END AS status`;
@Controller()
export class ControlController {
  constructor(
    private db: DataSource,
    private agent: AgentService,
  ) {}
  @Post('agent/presence')
  @UseGuards(AgentCredentialGuard)
  async presence(@Req() { agentAuth: a }: Agent, @Body() b: Fields) {
    exact(b, 'version backlog detector tools sync agentVersion');
    check(
      sem(b.agentVersion) &&
        typeof b.detector === 'boolean' &&
        typeof b.backlog === 'number' &&
        Number.isInteger(b.backlog) &&
        b.backlog >= 0 &&
        b.backlog <= 100000,
    );
    check(
      (b.version === null || ver(b.version)) &&
        ['pending', 'failed', 'stale', 'applied'].some((x) => x === b.sync) &&
        !(b.sync === 'applied' && !b.version),
    );
    check(
      Array.isArray(b.tools) &&
        b.tools.length <= 6 &&
        new Set(b.tools.map((t) => t?.id)).size === b.tools.length,
    );
    for (const t of b.tools) {
      exact(t, 'id version state lastEvent scope');
      check(
        tools.includes(t.id) &&
          (t.version === null || sem(t.version)) &&
          [
            'missing',
            'detected',
            'configured',
            'monitoring',
            'verified',
            'broken',
            'unsupported',
          ].includes(t.state) &&
          ['none', 'project', 'user'].includes(t.scope) &&
          (t.lastEvent === null ||
            (typeof t.lastEvent === 'string' &&
              /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(
                t.lastEvent,
              ) &&
              Number.isFinite(Date.parse(t.lastEvent)))),
      );
    }
    await this.db.query(
      `INSERT INTO agent_presence(device,workspace,report) VALUES($1,$2,$3) ON CONFLICT(device) DO UPDATE SET report=excluded.report,updated=now(),workspace=excluded.workspace`,
      [a.deviceId, a.workspaceId, b],
    );
    return { ok: true };
  }
  @Get('workspaces/:workspaceId/presence')
  @UseGuards(JwtGuard, WorkspaceRoleGuard)
  @WorkspaceRoles(Role.OWNER, Role.ADMIN, Role.MEMBER, Role.VIEWER)
  async list(@Param('workspaceId') w: string) {
    const { version } = await this.agent.getActivePolicies(+w);
    const rows = await this.db.query(
      `SELECT p.device::text AS "deviceId",p.updated AS "updatedAt",p.report FROM agent_presence p JOIN devices d ON d.id=p.device AND d."workspaceId"=p.workspace WHERE p.workspace=$1 AND d."deletedAt" IS NULL AND d."deviceStatus"='ACTIVE'`,
      [+w],
    );
    return rows.map(
      ({
        report,
        ...row
      }: {
        report: Fields;
        deviceId: string;
        updatedAt: Date;
      }) => ({
        ...report,
        ...row,
        desiredVersion: version,
      }),
    );
  }
  @Post('agent/approvals')
  @UseGuards(AgentCredentialGuard)
  async create(@Req() { agentAuth: a }: Agent, @Body() b: Fields) {
    exact(b, 'binding version tool action');
    check(
      typeof b.binding === 'string' &&
        /^[a-f0-9]{64}$/.test(b.binding) &&
        ver(b.version) &&
        tools.some((x) => x === b.tool) &&
        typeof b.action === 'string' &&
        /^(read|write|edit|shell|bash|external|other|execute|command|file_read|file_write|file_edit|tool)$/i.test(
          b.action,
        ),
    );
    if (
      (await this.agent.getActivePolicies(a.workspaceId)).version !== b.version
    )
      throw new ConflictException();
    return this.db.transaction(async (m) => {
      const [row] = await m.query(
        `INSERT INTO action_requests(id,workspace,device,installation,binding,version,tool,action) VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING RETURNING ${fields}`,
        [
          randomUUID(),
          a.workspaceId,
          a.deviceId,
          a.installationId,
          b.binding,
          b.version,
          b.tool,
          b.action,
        ],
      );
      if (!row) throw new ConflictException();
      await m.query(
        `INSERT INTO "audit-logs"("workspaceId","actorType",action,"targetType","targetId") VALUES($1,'AGENT','approval.requested','approval',$2)`,
        [a.workspaceId, row.id],
      );
      return row;
    });
  }
  @Get('agent/approvals/:id')
  @UseGuards(AgentCredentialGuard)
  async status(
    @Req() { agentAuth: a }: Agent,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    const [row] = await this.db.query(
      `SELECT ${fields} FROM action_requests WHERE id=$1 AND workspace=$2 AND device=$3 AND installation=$4`,
      [id, a.workspaceId, a.deviceId, a.installationId],
    );
    if (!row) throw new NotFoundException();
    return row;
  }
  @Get('workspaces/:workspaceId/approvals')
  @UseGuards(JwtGuard, WorkspaceRoleGuard)
  @WorkspaceRoles(Role.OWNER, Role.ADMIN)
  history(@Param('workspaceId') w: string) {
    return this.db.query(
      `SELECT ${fields} FROM action_requests WHERE workspace=$1 ORDER BY created DESC LIMIT 200`,
      [+w],
    );
  }
  @Post('workspaces/:workspaceId/approvals/:id/decision')
  @UseGuards(JwtGuard, WorkspaceRoleGuard)
  @WorkspaceRoles(Role.OWNER, Role.ADMIN)
  async decide(
    @Req() r: { user: { id: number } },
    @Param('workspaceId') w: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() b: Fields,
  ) {
    exact(b, 'approve');
    check(typeof b.approve === 'boolean');
    const status = b.approve ? 'approved' : 'denied';
    const { version } = await this.agent.getActivePolicies(+w);
    return this.db.transaction(async (m) => {
      const [row] = await m.query(
        `WITH changed AS (UPDATE action_requests SET status=$3 WHERE id=$1 AND workspace=$2 AND status='pending' AND expires>clock_timestamp() AND version=$4 AND EXISTS(SELECT 1 FROM devices d WHERE d.id=device AND d."workspaceId"=workspace AND d."deviceStatus"='ACTIVE' AND d."deletedAt" IS NULL) RETURNING status) SELECT * FROM changed`,
        [id, +w, status, version],
      );
      if (!row) throw new ConflictException();
      await m.query(
        `INSERT INTO "audit-logs"("workspaceId","actorUserId",action,"targetType","targetId") VALUES($1,$2,$3,'approval',$4)`,
        [+w, r.user.id, 'approval.' + status, id],
      );
      return row;
    });
  }
  @Post('agent/approvals/:id/consume')
  @UseGuards(AgentCredentialGuard)
  async consume(
    @Req() { agentAuth: a }: Agent,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() b: Fields,
  ) {
    exact(b, 'binding version');
    check(
      typeof b.binding === 'string' &&
        /^[a-f0-9]{64}$/.test(b.binding) &&
        ver(b.version),
    );
    if (
      (await this.agent.getActivePolicies(a.workspaceId)).version !== b.version
    )
      throw new ConflictException();
    return this.db.transaction(async (m) => {
      const [row] = await m.query(
        `WITH changed AS (UPDATE action_requests SET status='consumed' WHERE id=$1 AND workspace=$2 AND device=$3 AND installation=$4 AND binding=$5 AND version=$6 AND status='approved' AND expires>clock_timestamp() RETURNING status) SELECT * FROM changed`,
        [id, a.workspaceId, a.deviceId, a.installationId, b.binding, b.version],
      );
      if (!row) throw new ConflictException();
      await m.query(
        `INSERT INTO "audit-logs"("workspaceId","actorType",action,"targetType","targetId") VALUES($1,'AGENT','approval.consumed','approval',$2)`,
        [a.workspaceId, id],
      );
      return row;
    });
  }
}
