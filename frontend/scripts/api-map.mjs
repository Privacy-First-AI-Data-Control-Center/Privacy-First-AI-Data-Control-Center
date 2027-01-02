// Source-only inventory. Never import the application or execute its decorators.
import ts from 'typescript';
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, basename } from 'node:path';

const root = fileURLToPath(new URL('../../', import.meta.url));
const read = file => readFileSync(join(root, file), 'utf8');
const parse = file => ts.createSourceFile(file, read(file), ts.ScriptTarget.Latest, true);
function* sources(dir) {
  for (const item of readdirSync(join(root, dir), { withFileTypes: true }).sort((a,b) => a.name.localeCompare(b.name, 'en'))) {
    const file = `${dir}/${item.name}`;
    if (/^(test|__tests__)$|\.(spec|test|d)\./.test(item.name)) continue;
    if (item.isDirectory()) yield* sources(file);
    else if (/\.tsx?$/.test(file)) yield file;
  }
}
function check(value, message) {
  if (!value) throw Error(message);
  return value;
}
function location(node) {
  const src = node.getSourceFile();
  return `${src.fileName}#L${src.getLineAndCharacterOfPosition(node.getStart()).line + 1}`;
}
const text = node => node.getText();
const prop = (obj, name) => obj?.properties.find(p => p.name?.getText() === name)?.initializer;
const dec = (node, name) => ts.getDecorators(node)?.find(d => d.expression.expression?.getText() === name)?.expression.arguments;
function paths([value]) {
  if (!value) return [''];
  return (value.elements ?? [value]).map(v => check(ts.isStringLiteral(v), location(v)) && v.text);
}
function access(cls, method) {
  const guards = [cls, method].flatMap(n => dec(n, 'UseGuards')?.map(text) ?? []);
  const roles = key => (dec(method, key) ?? dec(cls, key))?.map(text).join(' ').replaceAll('Role.', '');
  if (guards.includes('WorkspaceRoleGuard')) return check(roles('WorkspaceRoles'), location(method));
  if (guards.includes('RolesGuard')) return `account ${roles('Roles')} + membership`;
  if (guards.includes('AgentCredentialGuard')) return 'agent credential';
  return guards.includes('JwtGuard') ? 'JWT' : 'no role guard';
}
export function routes() {
  const classes = new Map();
  for (const file of sources('backend/src')) {
    const src = read(file);
    if (!/@(?:Module|Controller)\s*\(/.test(src)) continue;
    for (const cls of parse(file).statements.filter(ts.isClassDeclaration)) {
      if (!dec(cls, 'Module') && !dec(cls, 'Controller')) continue;
      check(!classes.has(cls.name.text), `Duplicate ${cls.name.text}`);
      classes.set(cls.name.text, cls);
    }
  }
  const seen = new Set(), rows = [];
  function visit(name) {
    if (seen.has(name)) return;
    seen.add(name);
    const cls = check(classes.get(name), `Unknown registration ${name}`);
    const module = dec(cls, 'Module')?.[0];
    if (module) {
      for (const key of ['imports', 'controllers']) {
        for (const entry of prop(module, key)?.elements ?? []) {
          if (key === 'imports' && /^(TypeOrm|Schedule|Config|Jwt)Module\b/.test(text(entry))) continue;
          visit(text(entry));
        }
      }
      return;
    }
    for (const method of cls.members.filter(ts.isMethodDeclaration)) {
      for (const verb of ['Get','Post','Put','Delete','Patch','Head','Options','All','Sse']) {
        const args = dec(method, verb);
        if (!args) continue;
        for (const base of paths(dec(cls, 'Controller'))) for (const tail of paths(args)) {
          const path = '/' + `${base}/${tail}`.split('/').filter(Boolean).join('/');
          const key = `${verb.toUpperCase()} ${path}`;
          rows.push({ key, path, controller: name, handler: text(method.name), source: location(method), access: access(cls, method) });
        }
      }
    }
  }
  visit('AppModule');
  check(new Set(rows.map(r => r.key)).size === rows.length, 'Duplicate route');
  return rows.sort((a,b) => a.key.localeCompare(b.key, 'en'));
}

function walk(node, visit) {
  visit(node);
  ts.forEachChild(node, child => walk(child, visit));
}
// Preserve literal segments, including singular vs plural workspace and device.
const shape = key => key.replace(/\/:\w+/g, '/:');
function url(node, vars) {
  if (ts.isConditionalExpression(node) && node.whenFalse.kind === ts.SyntaxKind.NullKeyword) return url(node.whenTrue, vars);
  if (ts.isIdentifier(node)) return url(check(vars.get(text(node)), location(node)), vars);
  if (ts.isStringLiteralLike(node)) return node.text;
  check(ts.isTemplateExpression(node), `Unsupported URL ${location(node)}`);
  return node.head.text + node.templateSpans.map(({ expression, literal }) => {
    const key = text(expression);
    const part = key === 'API_BASE_URL' ? '' : key === 'path' ? url(expression, vars) : ':param';
    return part + literal.text;
  }).join('');
}
function wrapperName(node) {
  const names = [];
  for (let p = node.parent; p; p = p.parent) {
    if (ts.isPropertyAssignment(p) || ts.isMethodDeclaration(p)) names.unshift(text(p.name));
  }
  return names.join('.');
}
function screens(file, name, pages) {
  if (pages.has(file)) return [file.slice(0,-4)];
  switch (file) {
    case 'ProtectionSettings': return [...pages].filter(([,src]) => /<ProtectionSettings\b/.test(src)).map(([page]) => page.slice(0,-4));
    case 'Presence': return [...pages].filter(([,src]) => /<Presence\b/.test(src)).map(([page]) => page.slice(0,-4));
    case 'AccountActions': return name==='auth.verifyEmail'||name==='auth.resendVerification'?['Login','Settings']:name==='auth.forgotPassword'?['Login']:['Settings'];
    case 'ResetPassword': return [...pages].filter(([,src]) => /<ResetPassword\b/.test(src)).map(([page]) => page.slice(0,-4));
    case 'RecentActivity': return ['Dashboard'];
    case 'AuthContext': return ({'auth.login':['Login'], 'auth.register':['Register'], 'auth.logout':['AppShell','PhoneSession']})[name] ?? ['Session'];
    case 'WorkspaceContext': return name === 'workspaces.create' ? ['AppShell'] : ['Workspace selector'];
    case 'api': return ['Session'];
    case 'AppShell': case 'PhoneSession': return [file];
    default: throw Error(`Review screen wiring for ${file}`);
  }
}
function mounts() {
  const app = parse('frontend/src/App.tsx');
  const result = new Map();
  walk(app, node => {
    if (!ts.isJsxSelfClosingElement(node) || text(node.tagName) !== 'Route') return;
    const attrs = node.attributes.properties;
    const path = attrs.find(a => a.name?.text === 'path')?.initializer?.text ?? '';
    walk(node.attributes, child => {
      if (!ts.isJsxSelfClosingElement(child)) return;
      const name = text(child.tagName);
      if (!name.endsWith('Page')) return;
      const file = check(app.text.match(new RegExp(`\\./((?:pages|screens)/${name})['"]`)), name)[1];
      result.set(name, { file: `frontend/src/${file}.tsx`, route: link(`${name.slice(0,-4)} /${path.replace(/^\//,'')}`, location(node)) });
    });
  });
  return result;
}
function screenIndex() {
  const routes = mounts();
  const page = name => routes.get(name+'Page').file;
  const components = 'frontend/src/components/';
  const indirect = [
    evidence(page('Login'), 'await login(', 'Login submit'),
    evidence(page('Register'), 'await register(', 'Register submit'),
    evidence(page('Settings'), 'await refreshUser(', 'Profile refresh'),
    evidence(components+'AppShell.tsx', 'await logout(', 'Shell sign-out'),
    evidence(components+'PhoneSession.tsx', 'void logout()', 'Phone lock'),
    evidence(components+'CreateWorkspaceModal.tsx', 'await createWorkspace(', 'Create workspace'),
    evidence(page('Dashboard'), '<RecentActivity', 'Recent activity'),
  ];
  return ['**Screen mounts:** '+[...routes.values()].map(m => m.route).join(' · '), '',
    '**Shared call paths:** '+indirect.join(' · '), ''];
}
export function inventory() {
  const rows = routes().map(r => ({ ...r, clients: [], calls: [] }));
  const byPath = new Map(rows.map(r => [shape(r.key), r]));
  check(byPath.size === rows.length, 'Ambiguous route shape');
  const byName = new Map(), usages = [], pages = new Map();
  const mounted = mounts();
  for (const path of sources('frontend/src')) {
    const src = parse(path), file = basename(path).split('.')[0];
    if (mounted.get(file)?.file === path) pages.set(file, src.text);
    const vars = new Map();
    walk(src, node => {
      if (ts.isVariableDeclaration(node)) vars.set(text(node.name), node.initializer);
      if (!ts.isCallExpression(node)) return;
      const target = text(node.expression).replace(/\s/g, '');
      const source = location(node);
      if (/^apiClient\.\w+\.\w+$/.test(target) && target !== 'apiClient.request') {
        usages.push({ file, name: target.slice(10), source });
        return;
      }
      if (!['request','fetch','useLive','apiClient.request'].includes(target)) return;
      const [arg, options] = node.arguments;
      // Generic transports are counted at their concrete callers.
      if (file === 'api' && ['path','url'].includes(text(arg))) return;
      if (file === 'live' && text(arg) === 'path') return;
      const verb = target === 'useLive' ? 'GET' : prop(options, 'method')?.text ?? 'GET';
      if (target === 'fetch' && path.includes('/app/status/')) {
        check(text(arg) === '`${origin}/api/v1/health/${name}`' && verb === 'GET', `Review ${source}`);
        walk(src, call => {
          if (!ts.isCallExpression(call) || text(call.expression) !== 'check') return;
          const row = check(byPath.get(`GET /health/${call.arguments[0].text}`), location(call));
          row.clients.push({ name: 'server fetch', source });
          row.calls.push({ screen: 'Status', source: location(call), name: 'server fetch', file });
        });
        return;
      }
      const key = `${verb} ${url(arg, vars)}`;
      const row = check(byPath.get(shape(key)), `No registered match: ${key} ${source}`);
      const name = target === 'request' ? wrapperName(node) : target;
      row.clients.push({ name, source });
      if (target !== 'request') usages.push({ file, name, source, direct: row });
      else {
        if (!byName.has(name)) byName.set(name, new Set());
        byName.get(name).add(row);
      }
    });
  }
  for (const {file, name, source, direct} of usages) {
    for (const row of direct ? [direct] : check(byName.get(name), `Unknown wrapper ${name}`)) {
      for (const screen of screens(file, name, pages)) {
        // Presence skips its inventory request when the parent supplies devices.
        if (file === 'Presence' && row.path.endsWith('/devices') && /<Presence\s+devices=/.test(pages.get(screen+'Page'))) continue;
        row.calls.push({ screen, source, name, file });
      }
    }
  }
  return rows;
}

const specialAccess = {
  'POST /auth/forgot-password':'email', 'POST /auth/resend-verification':'email','POST /auth/verify-email':'verification token',
  'POST /auth/login': 'credentials', 'POST /auth/refresh': 'refresh token',
  'POST /auth/reset-password': 'reset token', 'POST /agent/enrollments/complete': 'enrollment code',
  'POST /pairing/redeem': 'reference + proof', 'GET /pairing/:reference': 'JWT + reference',
  'POST /workspaces/:workspaceId/pairing/:reference/decision': 'OWNER ADMIN (service)',
};
export function classify(rows) {
  return rows.map(row => {
    const { key, path, calls, clients } = row;
    let status;
    if (!calls.length && (path.startsWith('/agent/') || ['/pairing/start','/pairing/redeem','/health/live','/health/ready','/'].includes(path))) status = 'machine-only';
    else if (!calls.length && /^\/(users|workspaces)(\/|$)/.test(path) && rows.some(other=>other!==row && other.handler===row.handler && other.controller===row.controller && other.path===path.replace(/^\/(users|workspaces)(?=\/|$)/,prefix=>prefix.slice(0,-1)))) status='alias';
    else if (/\/device(\/|$)/.test(path) && !calls.length) status = 'alias';
    else if (key === 'GET /workspace' && !calls.length) status = 'alternate';
    else if (key === 'GET /user/me' && clients.length) status = 'partial';
    else status = calls.length ? 'mapped' : clients.length ? 'partial' : 'missing';
    return { ...row, status, access: specialAccess[key] ?? row.access };
  });
}

// Reviewed intent, not a claim that a matching HTTP path proves the UI works.
const actions = {
  'auth.verifyEmail':'Confirm email token','auth.forgotPassword':'Request a reset email','auth.resendVerification':'Request verification email',
  'auth.sessions':'View active sessions','auth.revokeSession':'Revoke another session',
  'invitations.send':'Invite by email','invitations.list':'Review pending invitations','invitations.cancel':'Withdraw invitation',
  'invitations.inbox':'Review invitations to your verified address','invitations.accept':'Join invited workspace',
  'GET /workspaces/:workspaceId/search':'Select Workspace search and show results',
  'GET /workspaces/:workspaceId/monitoring/coverage':'Select Monitoring coverage and show results',
  'GET /workspaces/:workspaceId/findings':'Select Findings and show results',
  'GET /workspaces/:workspaceId/findings/statistics':'Select Finding statistics and show results',
  'GET /workspaces/:workspaceId/policy-decisions':'Select Policy decisions and show results',
  'GET /workspaces/:workspaceId/enforcement-actions':'Select Enforcement actions and show results',
  'GET /workspaces/:workspaceId/risk-findings':'Select Risk findings and show results',
  'GET /workspaces/:workspaceId/risk-statistics':'Select Risk statistics and show results',
  'POST /workspaces/:workspaceId/risk-rules':'Risk rules → Show results → Create risk rule',
  'PATCH /workspaces/:workspaceId/risk-rules/:ruleId':'Risk rule details → Save risk rule (changed fields only)',
  'DELETE /workspaces/:workspaceId/risk-rules/:ruleId':'Risk rule details → Remove risk rule and confirm soft deletion',
  'GET /workspaces/:workspaceId/risk-rules':'Select Risk rules and show results',
  'GET /sensitive-data-type':'Select Sensitive data types and show results',
  'Review:workspaces.get':'Select Workspace details and show results',
  'Review:alerts.get':'Select Alert and show results',
  'Review:alerts.update':'Select Alert, load by ID and save title and severity',
  'Review:auditLogs.get':'Select Audit entry and show results',
  'Review:connectors.get':'Select Connector and show results',
  'GET /workspace/:workspaceId/deletion-requests/:requestId':'Select Deletion request and show results',
  'GET /workspaces/:workspaceId/protection':'View workspace protection settings and history',
  'POST /workspaces/:workspaceId/protection':'Confirm a revision-checked protection change',
  'Review:devices.update':'Load Device by ID and save device name',
  'Review:integrations.update':'Load Integration by ID and save display name',
  'Review:devices.get':'Select Device and show results',
  'Review:devices.status':'Select Device status and show results',
  'GET /workspaces/:workspaceId/enforcement-actions/:actionId':'Select Action details and show results',
  'GET /workspaces/:workspaceId/policy-decisions/:decisionId/enforcement-actions':'Select Decision actions and show results',
  'GET /workspace/:workspaceId/exports/:exportId':'Select Export and show results',
  'GET /workspaces/:workspaceId/events/:eventId/findings':'Select Event findings and show results',
  'GET /workspaces/:workspaceId/findings/:findingId':'Select Finding details and show results',
  'PATCH /workspaces/:workspaceId/findings/:findingId/status':'Load Finding details, choose a status and confirm the change',
  'Review:integrations.get':'Select Integration and show results',
  'Review:integrations.refreshCapabilities':'Load Integration capabilities and confirm catalog refresh',
  'Review:integrations.capabilities':'Select Integration capabilities and show results',
  'GET /workspaces/:workspaceId/monitoring/coverage/:deviceId':'Select Device coverage and show results',
  'Review:policies.rules':'Select Policy rules and show results',
  'GET /workspaces/:workspaceId/events/:eventId/decisions':'Select Event decisions and show results',
  'GET /workspaces/:workspaceId/policy-decisions/:decisionId':'Select Decision details and show results',
  'GET /workspace/:workspaceId/retention-settings/:settingId':'Select Retention setting and show results',
  'GET /workspaces/:workspaceId/risk-findings/:findingId':'Select Risk finding details and show results',
  'GET /workspaces/:workspaceId/risk-rules/:ruleId':'Select Risk rule details and show results',
  'GET /sensitive-data-type/:typeId':'Select Sensitive type details and show results',
  'reports.list':'Open Reports or refresh saved definitions', 'reports.get':'Open a saved report',
  'reports.create':'Create report', 'reports.update':'Edit → Save changes', 'reports.remove':'Delete → Confirm deletion',
  'reports.triggerRun':'Run now', 'reports.listRuns':'Open run history', 'reports.getRun':'Check status',
  'reports.downloadRun':'Download a completed run',
  'GET /health/live':'Render /status API check on the server; Check again reloads',
  'GET /health/ready':'Render /status database readiness on the server; Check again reloads',
  'auth.login':'Submit sign-in', 'auth.register':'Submit registration',
  'auth.logoutAll':'Account security → confirm sign out everywhere (persistent session revocation)',
  'auth.deleteAccount':'Account security → type DELETE and confirm soft deletion',
  'auth.resetPassword':'Use a reset token → set a new password (request a token using Forgot password)',
  'auth.logout':'Sign out', 'PhoneSession:auth.logout':'Lock now or automatic lock',
  'auth.me':'Load or refresh signed-in profile', 'auth.updateProfile':'Save profile',
  'auth.changePassword':'Change password', fetch:'Retry authenticated request after 401 (refresh token required)',
  'health.check':'Poll sidebar health indicator (signed-in shell)',
  'workspaces.listMine':'Populate switcher', 'workspaces.create':'Submit Create Workspace modal',
  'workspaces.update':'Rename workspace', 'workspaces.delete':'Confirm workspace deletion',
  'members.list':'Load members', 'Workspace selector:members.list':'Resolve role if myRole absent',
  'Alerts:members.list':'Load assignees (OWNER ADMIN only)', 'members.add':'Add member',
  'members.updateRole':'Change member role', 'members.remove':'Confirm removal',
  'dashboard.overview':'Load summary cards', 'dashboard.activity':'Show seven-day activity and recent events',
  'dashboard.risk':'Show top risks', 'dashboard.alerts':'Show status and severity totals',
  'dashboard.sensitiveData':'Show detections by type', 'dashboard.policyPerformance':'Show decisions and latency',
  'events.list':'Browse and filter events', 'Dashboard:events.list':'Page through Recent Activity',
  'events.statistics':'Show event summary', 'Dashboard:events.statistics':'Load fallback totals and categories',
  'events.get':'Open event detail', 'events.timeline':'Show event timing', 'events.attributes':'Inspect attributes',
  'events.eventTypes':'Populate type filter', 'auditLogs.list':'Browse and filter audit log',
  'devices.list':'Load device inventory', 'Policies:devices.list':'Open rule scope editor (OWNER ADMIN)',
  'devices.installations':'Open or refresh installations', 'devices.issueEnrollmentCode':'Issue one-time code',
  'devices.enroll':'Submit device enrollment', 'devices.revoke':'Confirm revocation',
  'connectors.list':'Load connector catalog (signed-in UI)', 'connectors.capabilities':'Expand catalog capabilities (signed-in UI)',
  'integrations.list':'List registrations', 'integrations.create':'Register integration',
  'integrations.test':'Test connection', 'integrations.disconnect':'Disconnect', 'integrations.delete':'Confirm removal',
  'alerts.list':'Browse and filter alerts', 'alerts.statistics':'Load triage counts', 'alerts.history':'Open history',
  'alerts.create':'Create alert', 'alerts.assign':'Assign alert', 'alerts.resolve':'Resolve alert',
  'alerts.reopen':'Reopen alert', 'alerts.acknowledge':'Acknowledge alert',
  'policies.list':'Browse policies', 'Simulator:policies.list':'Load test selector', 'policies.create':'Save new policy',
  'policies.update':'Save edited version', 'policies.delete':'Delete policy', 'policies.get':'Open policy details',
  'policies.enable':'Enable policy', 'policies.disable':'Disable policy', 'policies.versions':'Show version history',
  'Simulator:policies.versions':'Load version choices', 'policies.getVersion':'Inspect historical version',
  'policies.activateVersion':'Activate version', 'policies.test':'Test policy version',
  'policies.addRule':'Disabled policy → latest version → add a matching rule',
  'policies.updateRule':'Disabled policy → latest version → confirm effect, position and enabled state',
  'policies.removeRule':'Disabled policy → latest version → confirm removal by rule ID',
  'policies.simulate':'Run workspace simulation (including VIEWER)',
  'retention.list':'View retention settings', 'retention.create':'Add retention setting',
  'retention.update':'Toggle setting', 'retention.delete':'Delete setting', 'retention.preview':'Preview purge',
  'retention.run':'Confirm retention run', 'exports.list':'List export jobs', 'exports.create':'Request export',
  'exports.download':'Download export', 'exports.cancel':'Cancel job', 'deletions.list':'List erasure requests',
  'deletions.create':'Submit erasure request', 'deletions.cancel':'Cancel request', 'deletions.verification':'View verification',
  'GET /pairing/:reference':'Inspect pairing link and phrase',
  'POST /workspaces/:workspaceId/pairing/:reference/decision':'Confirm phrase and approve, or deny',
  'GET /workspaces/:workspaceId/approvals':'Refresh pending decisions and history',
  'POST /workspaces/:workspaceId/approvals/:id/decision':'Approve or deny pending request',
  'GET /workspaces/:workspaceId/presence':'Check computer status or policy acknowledgments',
  'GET /workspaces/:workspaceId/devices':'Resolve device names for Presence',
  'Simulator:useLive':'Populate device selector', 'PhoneSession:useLive':'Poll for optional notifications',
};
const backlog = {
  UserController:'Account settings: design a confirmed account deletion flow.',
  AuthController:'Account access: add sign-out everywhere or token-based reset as applicable.',
  WorkspaceController:'Workspace settings: fetch selected workspace detail rather than relying on the switcher list.',
  AlertController:'Alerts: add detail or edit; history and triage are separate calls.',
  AuditLogsController:'Audit log: open a single server record from the list.',
  ConnectorsController:'Catalog: fetch selected connector detail.',
  DeletionRequestsController:'Settings: refresh one erasure request, distinct from verification.',
  ExportController:'Settings: inspect a single export job.',
  RetentionController:'Settings: retrieve a specific retention setting.',
  DeviceController:'Devices: add server detail, status and edit; inventory and Presence are separate.',
  EnforcementActionController:'Events: inspect enforcement records and drill down from decisions.',
  FindingController:'Events: add findings list, statistics, detail, event links and status controls.',
  IntegrationsController:'Integrations: add detail, edit and capability snapshots; catalog capabilities differ.',
  MonitoringSearchController:'Add workspace search and workspace/device coverage views.',
  PolicyController:'Policies: decide whether to expose per-version rule operations alongside snapshot editing.',
  PolicyDecisionController:'Events: add decision history, detail and event drill-down.',
  ReportsController:'Add Reports screen with definitions, run history, triggering and downloads.',
  RiskFindingController:'Add risk list, detail and statistics; dashboard aggregates do not call these routes.',
  RiskRuleController:'Add risk rule list, detail and management controls.',
  SensitiveDataTypeController:'Add type catalog and detail lookup.',
};
const link = (label, source) => `[${label}](../${source})`;
function evidence(file, marker, label) {
  const line = read(file).split('\n').findIndex(s => s.includes(marker));
  check(line >= 0, `Review ${file}: ${marker}`);
  return link(label, `${file}#L${line + 1}`);
}
function machine({path, key}) {
  const desktop = marker => evidence('local-agent/desktop/core.mjs', `'${marker}'`, 'Desktop POST');
  const agent = (method) => evidence('local-agent/src/backend/backend-client.ts', `async ${method}(`, method);
  const approval = marker => evidence('local-agent/src/policy/remote-approval.ts', `.approval(${marker}`, 'Remote approval') + ' → ' + agent('approval');
  switch (path) {
    case '/': return ['—','Root greeting; operational scope, no business action identified.'];
    case '/health/live': case '/health/ready': return ['—','Operational probe; sidebar uses /health instead.'];
    case '/pairing/start': case '/pairing/redeem': return [desktop(path),'Desktop pairing; Pair handles inspection and decision only.'];
    case '/agent/protection': return ['No caller verified','Device-authenticated protection change; not a workspace browser action.'];
    case '/agent/presence': return [desktop(path),'Publishes status for Presence panels.'];
    case '/agent/approvals': return [approval("''"),'Request a decision in Approvals.'];
    case '/agent/approvals/:id': return [approval('`/${id}`'),'Poll decision from Approvals.'];
    case '/agent/approvals/:id/consume': return [approval('`/${id}/consume`'),'Consume an approved decision.'];
    case '/agent/credentials/rotate': return ['No caller verified','Agent credential lifecycle; not device revocation.'];
    case '/agent/enrollments/complete': return [agent('completeEnrollment'),'Exchange code issued in Devices.'];
    case '/agent/heartbeat': return [desktop(path)+'; '+agent('sendHeartbeat'),'Report agent health.'];
    case '/agent/events/batch': return [agent('submitEventsBatch'),'Send telemetry for Events.'];
    case '/agent/config': return [agent('fetchAgentConfig'),'Read agent configuration.'];
    case '/agent/connectors': return [agent('fetchConnectorsConfig'),'Read connector configuration, not catalog UI.'];
    case '/agent/policies/active': return [agent('fetchActivePolicies'),'Sync active policies.'];
    case '/agent/diagnostics': return [agent('submitDiagnostics'),'Submit diagnostics.'];
    case '/agent/enforcement-results': return [agent('reportEnforcementResult'),'Submit enforcement result.'];
    default: throw Error(`Review machine workflow ${key}`);
  }
}

function describe(row) {
  const {key, status, clients, calls, controller} = row;
  const client = clients.map(c => link(c.name, c.source)).join('<br>') || '—';
  if (status === 'machine-only') return machine(row);
  if (status === 'alias') return [client, `Same handler as ${key.match(/\/device(\/|$)/) ? key.replace('/device','/devices') : key.replace(/^([A-Z]+ \/(?:user|workspace))s/,'$1')}; no separate call.`];
  if (status === 'alternate') return [client, 'Switcher uses GET /user/me/workspaces → same WorkspaceService.getMyWorkpaces via UserService.'];
  if (!calls.length) return [client, check(backlog[controller], `Review gap ${key}`)];
  const ui = new Map();
  for (const c of calls) {
    const action = actions[`${c.screen}:${c.name}`] ?? actions[c.name] ?? actions[key];
    const label = `${c.screen}: ${check(action, `Review action ${key}`)}`;
    if (!ui.has(label)) ui.set(label, []);
    ui.get(label).push(link(c.screen, c.source));
  }
  const detail = [...ui].map(([label, refs]) => refs.join(', ') + ': ' + label.split(': ').slice(1).join(': ')).join('<br>');
  return [client, (key === 'GET /user/me' ? 'Only on /auth/me 404; not a primary action. ' : '') + detail];
}
export function render() {
  const rows = classify(inventory());
  const count = status => rows.filter(r => r.status === status).length;
  const unmatched = rows.filter(r => ['partial','missing'].includes(r.status) && !r.calls.length);
  const prefix = check(read('backend/src/main.ts').match(/setGlobalPrefix\(['"]([^'"]+)/), 'Check global prefix')[1];
  const lines = [
    '# Course API → UI map', '',
    `**${rows.length} registered method/path pairs:** ${count('mapped')} mapped · ${count('partial')} partial · ${count('missing')} missing · ${count('machine-only')} machine-only · ${count('alias')} alias · ${count('alternate')} alternate.`, '',
    `**${unmatched.length} unmatched business routes** = ${unmatched.filter(r => r.clients.length).length} client wrappers without a screen call + ${count('missing')} without a matching web request. ${rows.filter(r => r.calls.length).length} routes have a web UI call site (browser or server), including the conditional profile fallback. Counts are routes, not buttons or unique handlers.`, '',
    `Paths below follow the [Nest prefix](../backend/src/main.ts) \`/${prefix}\`. The [registration root](../backend/src/app.module.ts) is AppModule. The generator follows local module imports and controllers, expands path arrays, and matches verb plus literal segments with parameter names normalized. Only declared HTTP methods count.`, '',
    '## How to read the evidence', '', ...screenIndex(),
    '- **Mapped** means source wiring, not a successful request. Client links point to request construction; screen links point to calls, including shared components and contexts. Client names are relative to apiClient. [useLive](../frontend/src/lib/live.ts) polls through apiClient.request. Refresh uses fetch, not the unused auth.refresh wrapper. Registration has a compatibility retry.',
    '- [Screen routes and providers](../frontend/src/App.tsx) mount the pages and signed-in [shell](../frontend/src/components/AppShell.tsx). Session covers Login, profile refresh in Settings and auth initialization. Workspace selector covers the workspace provider and shell. PhoneSession is shared. RecentActivity belongs to Dashboard; Presence takes supplied inventory on Devices. See [workspace creation](../frontend/src/components/CreateWorkspaceModal.tsx).',
    '- Access lists the server gate, not a guarantee of success. Role lists mean any listed workspace role plus JWT ([guard](../backend/src/alert/guard/workspace-role.guard.ts)). Events instead check [account role](../backend/src/auth/roles/roles.guard.ts) and [membership or ownership](../backend/src/auth/workspace-member.guard.ts). JWT alone means no narrower controller role found. No role guard does not waive payload, token, throttle or service checks. [Pairing authorization](../backend/src/pairing/pairing.service.ts) checks ownership or OWNER/ADMIN membership.',
    '- [UI permissions](../frontend/src/lib/rbac.ts) are separate: OWNER alone deletes a workspace; OWNER/ADMIN manage resources, audit, pairing and approvals; MEMBER also triages alerts, reads retention settings and tests individual policies. VIEWER can simulate the workspace. Read calls may preload before a control is available. No role is inferred from navigation alone.',
    '- Action descriptions, shared-component wiring, machine workflows and proposed work are reviewed annotations. Recheck them when control flow changes. This source audit does not exercise runtime reachability, authorization, response shapes, loading, empty, success or error states.', '',
    'Regenerate from repository root with `node frontend/scripts/api-map.mjs`; compare without writing with `node frontend/scripts/api-map.mjs --check`; test with `node --test frontend/scripts/api-map.test.mjs`. Uses installed frontend TypeScript; no application startup or network.', '',
  ];
  function table(title, description, group) {
    lines.push(`## ${title} (${group.length})`, '', description, '',
      '| Method and path | Controller handler | Access | Client | Screen and action / proposed work | Status |',
      '|---|---|---|---|---|---|');
    for (const row of group.sort((a,b) => a.controller.localeCompare(b.controller, 'en'))) {
      const [client, ui] = describe(row);
      lines.push(`| \`${row.key}\` | ${link(row.controller.replace(/Controller$/, '')+'.'+row.handler, row.source)} | ${row.access} | ${client} | ${ui} | ${row.status} |`);
    }
    lines.push('');
  }
  table('Unmatched business routes', 'Proposals, not existing controls. **Partial**: wire the linked wrapper. **Missing**: add a client and UI if in course scope. A related summary, list or snapshot does not cover a separate endpoint.', unmatched);
  table('Web UI call sites', 'Includes automated session and polling work. The partial fallback is not counted in the unmatched backlog.', rows.filter(r => r.calls.length));
  table('Machine-only and operational routes', 'Not proposed as browser buttons. Agent links identify request code, not proof of execution. Operational routes are grouped here by scope, not because human access is forbidden.', rows.filter(r => r.status === 'machine-only'));
  table('Alternate paths', 'Registered but not called separately by the web UI. Do not duplicate controls to raise coverage.', rows.filter(r => ['alias','alternate'].includes(r.status)));
  return lines.join('\n');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const destination = 'docs/COURSE-API.md';
  const report = render();
  if (process.argv[2] === '--check') check(read(destination) === report, `Stale ${destination}`);
  else {
    check(!process.argv[2], 'Expected no arguments or --check');
    writeFileSync(join(root, destination), report);
  }
  console.log(report.split('\n')[2]);
}
