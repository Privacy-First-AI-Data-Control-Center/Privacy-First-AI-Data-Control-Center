import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import QR from 'qrcode';
import { endpoint, pair, start } from '../windows/pair.mjs';

const agentVersion = JSON.parse(readFileSync(new URL('./package.json', import.meta.url))).version;
const platform = process.platform === 'win32' ? 'windows' : 'linux';
const secret = () => randomBytes(32).toString('hex');
const hex = /^[a-f0-9]{64}$/;
class Notice extends Error {}
class Revoked extends Notice {}
async function post(base, path, body, profile) {
  const headers = { 'content-type': 'application/json' };
  if (profile) {
    headers.Authorization = 'Bearer ' + profile.agentCredential;
    headers['x-agent-device-id'] = profile.deviceId;
  }
  const r = await fetch(base + path, {
    headers,
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(10000),
    body: JSON.stringify(body),
  });
  if (profile && [401, 403].includes(r.status))
    throw new Revoked('Access refused. Disconnect and pair again.');
  if (r.status === 429) throw new Notice('Too many requests. Please wait a minute and retry.');
  if (!r.ok) throw new Notice('Server refused the request. Check authorization and retry.');
  return r.json();
}
function validate(p, base) {
  if (p.base !== base)
    throw new Notice('Server changed. Disconnect the old workspace before pairing here.');
  if (
    !/^(?:linux-|win-)?[a-f0-9-]{36}$/.test(p.installationId) ||
    !/^\d+$/.test(p.deviceId) ||
    typeof p.deviceId !== 'string' ||
    !Number.isSafeInteger(p.workspaceId) ||
    p.workspaceId < 1 ||
    !/^pfai_dev_[a-f0-9]{64}$/.test(p.agentCredential) ||
    !hex.test(p.webhook)
  )
    throw new Notice('Invalid identity. Disconnect and pair again.');
  return p;
}
export class Pairing {
  constructor(origin) {
    this.base = endpoint(origin);
    this.origin = new URL(this.base).origin;
    if (origin !== this.origin && origin !== this.origin + '/')
      throw new Notice('Invalid release configuration.');
  }
  async begin() {
    this.session = null;
    const installationId = randomUUID(),
      proof = secret();
    const deviceName =
      (platform === 'linux' ? 'Ubuntu' : 'Windows') + ' PC ' + installationId.slice(0, 6);
    const { phrase, reference, expiresAt } = await post(this.base, '/pairing/start', {
      installationId,
      deviceName,
      platform,
      agentVersion,
      proofHash: createHash('sha256').update(proof).digest('hex'),
    });
    if (
      typeof reference !== 'string' ||
      !hex.test(reference) ||
      typeof phrase !== 'string' ||
      !phrase ||
      phrase.length > 128 ||
      !(Date.parse(expiresAt) > Date.now())
    )
      throw new Notice('Invalid pairing session. Check the computer clock and retry.');
    this.session = { installationId, reference, proof, expiresAt };
    return { deviceName, phrase, expiresAt, qr: await QR.toDataURL(this.link(), { width: 264 }) };
  }
  link() {
    if (!(Date.parse(this.session?.expiresAt) > Date.now())) {
      this.session = null;
      throw new Notice('Pairing expired. Connect again.');
    }
    return this.origin + '/pair#' + this.session.reference;
  }
  async poll() {
    this.link();
    const { reference, proof, installationId } = this.session;
    const result = await post(this.base, '/pairing/redeem', { reference, proof });
    if (result.status === 'pending') return null;
    this.session = null;
    if (result.status === 'denied') throw new Notice('Pairing denied. Connect again to retry.');
    if (result.status !== 'approved' || result.installationId !== installationId)
      throw new Notice('Pairing expired or already used. Connect again.');
    const { deviceId, workspaceId, agentCredential } = result;
    return validate(
      {
        deviceId,
        workspaceId,
        agentCredential,
        installationId,
        base: this.base,
        webhook: secret(),
      },
      this.base,
    );
  }
}

const known = ['claude-code', 'gemini-cli', 'cursor', 'antigravity', 'codex', 'hermes'];
const states = [
  'missing',
  'detected',
  'configured',
  'monitoring',
  'verified',
  'broken',
  'unsupported',
];
function iso(value) {
  return typeof value === 'string' &&
    /^\d{4}-\d\d-\d\dT/.test(value) &&
    Number.isFinite(Date.parse(value))
    ? new Date(value).toISOString()
    : null;
}
function inventory(rows) {
  return known.flatMap((id) => {
    const t = rows.find((row) => row.id === id);
    if (!t) return [];
    return [
      {
        id,
        version:
          typeof t.version === 'string' &&
          /^\d{1,5}\.\d{1,5}\.\d{1,6}(?:-(?:beta|alpha|rc)\.?\d{0,5})?$/.test(t.version)
            ? t.version
            : null,
        state: states.includes(t.state) ? t.state : 'unsupported',
        scope: ['user', 'project'].includes(t.scope) ? t.scope : 'none',
        lastEvent: iso(t.lastEvent),
      },
    ];
  });
}
const modes = ['normal', 'moderate', 'strict'];
const supported = ['antigravity', 'claude-code', 'gemini-cli', 'codex', 'cursor'];
function policyView(p) {
  if (!p || !Number.isSafeInteger(p.revision) || p.revision < 0 ||
      !modes.includes(p.minimum) || modes.indexOf(p.mode) < modes.indexOf(p.minimum) ||
      (p.nextExpiry !== null && !iso(p.nextExpiry))) return null;
  const tools = {}, floors = {};
  for (const id of supported) {
    if (!modes.includes(p.floors?.[id]) || modes.indexOf(p.tools?.[id]) < modes.indexOf(p.floors[id]) ||
        modes.indexOf(p.floors[id]) < modes.indexOf(p.minimum)) return null;
    tools[id] = p.tools[id];
    floors[id] = p.floors[id];
  }
  return { revision: p.revision, mode: p.mode, minimum: p.minimum, tools, floors, nextExpiry: p.nextExpiry };
}
export class Controller {
  constructor({ origin, store, dir, tools, port = 0 }) {
    this.pairing = new Pairing(origin);
    Object.assign(this, { store, dir, tools, port });
    this.reset();
  }
  reset() {
    this.profile = null;
    this.selection = null;
    this.pairing.session = null;
    this.view = {
      agentVersion,
      origin: this.pairing.origin,
      connection: 'Not connected',
      workspace: null,
      device: null,
      port: null,
      pairing: null,
      tools: [],
      message: '',
      preview: null,
      error: '',
      selective:process.env.PFAI_AGY_SELECTIVE==='1',
      projectPilot: process.env.PFAI_AGY_PROJECT !== undefined,
      detector: false,
      version: null,
      sync: 'pending',
      protection: null,
      acknowledged: false,
      lastSync: null,
      lastContact: null,
      backlog: null,
      failed: 0,
    };
  }
  // Never merge vault replies into view, heartbeat, or ordinary action errors.
  async vault({ op, id, value, text, service, spec, until }) {
    const vault = this.server?.privateVault;
    if (!vault) return { off: true };
    const failed = { failed: true };
    try {
      const name = (token) => createHash('sha256').update(token).digest('hex').slice(0, 12);
      if (op === 'put' && typeof value === 'string' && value.trim() && value.length <= 8192)
        return { id: name(vault.put('SECRET_KEY', value)) };
      if (op === 'restore' && typeof text === 'string' && text && text.length <= 100000)
        return { text: vault.restore(text) };
      const rows = vault.list();
      if (op === 'list') {
        return {
          items: rows.map(({ token, kind, expiresAt, uses }) => ({ id: name(token), kind, expiresAt, uses })),
        };
      }
      const matches = rows.filter((row) => name(row.token) === id);
      if (matches.length !== 1) return failed;
      const { token } = matches[0];
      if (op === 'execute') {
        if (!Number.isSafeInteger(until) || until <= Date.now() || until > Date.now()+30000 ||
            !['SECRET_KEY','AUTH_TOKEN'].includes(matches[0].kind) ||
            !['github-profile','openai-models','custom'].includes(service)) return failed;
        const status = await vault.request(token, service, spec, until);
        return Number.isInteger(status) && status >= 100 && status < 600 ? {status} : failed;
      }
      if (op === 'copy') return { token };
      if (op === 'revoke' || op === 'remove') {
        vault[op](token);
        return { ok: true };
      }
      if (op === 'request' && ['github-profile', 'openai-models'].includes(service)) {
        const status = await vault.request(token, service);
        if (Number.isInteger(status) && status >= 100 && status <= 599) return { status };
      }
      return failed;
    } catch {
      return failed;
    }
  }
  async stop() {
    if (!this.server) return;
    try {
      await this.tools.deactivate();
    } finally {
      await this.server.close();
      this.server = null;
      this.view.port = null;
      this.view.protection = null;
      this.view.acknowledged = false;
      this.view.detector = false;
    }
  }
  async act(action, data) {
    const v = this.view;
    if (action !== 'tick') {
      v.error = '';
      v.message = '';
    }
    let fallback = 'Check your network and retry.';
    try {
      switch (action) {
        case 'disconnect':
          fallback =
            'Could not restore hooks or clear credentials. Unlock storage, resolve configuration conflicts and retry.';
          try {
            await this.tools.disconnect();
          } catch (e) {
            // The adapter closes its broker before attempting the reversible merge.
            if (this.server)
              await this.tools.activate({ port: v.port, webhook: this.profile.webhook });
            throw e;
          }
          await this.stop();
          v.connection = 'Stopped';
          this.store.clear();
          this.reset();
          this.view.message = 'Disconnected locally. Revoke this device in the dashboard.';
          break;
        case 'repair':
        case 'boot': {
          await this.stop();
          this.reset();
          fallback = 'Unlock your OS credential store and click Repair.';
          this.view.connection = 'Checking storage';
          const saved = this.store.read();
          if (saved) await this.resume(saved);
          else this.view.connection = 'Not connected';
          break;
        }
        case 'connect':
        case 'manual': {
          if (v.connection !== 'Not connected' || v.pairing) break;
          if (action === 'connect') v.pairing = await this.pairing.begin();
          else await this.enroll(await pair(this.pairing.base, data, platform));
          break;
        }
        case 'cancel':
          this.pairing.session = null;
          v.pairing = null;
          break;
        case 'tick':
          if (v.pairing) {
            const p = await this.pairing.poll();
            v.error = '';
            if (p) await this.enroll(p);
          } else if (this.server) await this.sync();
          break;
        case 'protection': {
          fallback = 'Could not confirm mode change. Sync and check your workspace minimum.';
          const p = v.protection;
          if (!this.server || !this.profile || !p || v.connection !== 'Online' || v.sync !== 'applied' ||
              !data || Object.keys(data).sort().join(',') !== 'minutes,mode,tool') throw Error();
          const { tool, minutes, mode } = data;
          const minimum = tool === null ? p.minimum : p.floors[tool];
          if ((tool !== null && !supported.includes(tool)) || ![null, 15, 60, 480].includes(minutes) ||
              (mode === null ? minutes !== null : modes.indexOf(mode) < modes.indexOf(minimum))) throw Error();
          v.acknowledged = false;
          try {
            const saved = await post(this.profile.base, '/agent/protection',
              { revision: p.revision, tool, mode, minutes }, this.profile);
            if (saved.revision !== p.revision + 1) throw Error();
            await this.sync(true);
            if (!v.protection || v.protection.revision < saved.revision) v.acknowledged = false;
            v.message = v.acknowledged ? 'Agent acknowledged the updated policy.' : 'Saved. Waiting for policy acknowledgement.';
          } catch (e) {
            if (e instanceof Revoked && this.profile) return this.revoke(e);
            throw e;
          }
          break;
        }
        case 'refresh':
          if (this.server) await this.sync(true);
          break;
        case 'preview':
        case 'configure':
        case 'test': {
          fallback = 'Check the tool configuration and permissions, then preview again.';
          if (
            !this.server ||
            !Array.isArray(data) ||
            !data.length ||
            !data.every((id) =>
              v.tools.some((t) => t.id === id && !['unsupported', 'missing'].includes(t.state)),
            )
          )
            throw new Notice('Select supported tools with a running listener.');
          const params = { port: v.port, webhook: this.profile.webhook };
          if (action === 'preview') {
            v.preview = await this.tools.preview(data);
            this.selection = [...data];
          } else if (action === 'configure') {
            if (
              !v.preview ||
              JSON.stringify(this.selection) !== JSON.stringify(data) ||
              (await this.tools.preview(data)) !== v.preview
            )
              throw new Notice('Preview the selected changes first.');
            this.selection = null;
            v.preview = null;
            await this.tools.configure(data, params);
            v.message = 'Changes saved. Restart selected tools and test them.';
            await this.sync();
          } else v.message = await this.tools.test(data, params);
          break;
        }
      }
    } catch (e) {
      if (!this.pairing.session) this.view.pairing = null;
      this.view.error = e instanceof Notice ? e.message : fallback;
    }
    return this.view;
  }
  async enroll(p) {
    this.view.pairing = null;
    try {
      this.store.save(p);
    } catch {
      throw new Notice(
        'Could not save credentials. Revoke this device in the dashboard, unlock storage and pair again.',
      );
    }
    await this.resume(p);
  }
  async heartbeat() {
    const p = this.profile;
    const reply = await post(
      p.base,
      '/agent/heartbeat',
      { installationId: p.installationId, agentVersion },
      p,
    );
    if (reply.command === 'SHUTDOWN')
      throw new Revoked('Device revoked. Disconnect before pairing again.');
    if (reply.acknowledged !== true) throw new Notice('Heartbeat refused. Check device access.');
    this.view.lastContact = new Date().toISOString();
  }
  async revoke(error) {
    this.view.connection = 'Revoked';
    try {
      // A restart without network must not reactivate a known revoked identity.
      this.store.save({ revoked: true });
    } catch {
      try {
        this.store.clear();
      } catch {
        throw new Notice('Revoked. Unlock storage and disconnect before restarting.');
      }
    } finally {
      await this.stop();
      this.profile = null;
    }
    throw error;
  }
  async resume(p) {
    if (p.revoked) {
      this.view.connection = 'Revoked';
      throw new Notice('Device revoked. Disconnect before pairing again.');
    }
    this.profile = validate(p, this.pairing.base);
    Object.assign(this.view, {
      workspace: p.workspaceId,
      device: p.deviceId,
      connection: 'Starting',
    });
    try {
      await this.heartbeat();
    } catch (e) {
      if (e instanceof Revoked) return this.revoke(e);
      // A network outage must not prevent starting the local listener.
    }
    try {
      this.server = await start(p, this.dir, this.store, this.port);
      this.view.port = this.server.server.address().port;
      await this.tools.activate({ port: this.view.port, webhook: p.webhook });
    } catch (e) {
      await this.stop();
      this.view.connection = 'Stopped';
      throw new Notice(
        e.code === 'EADDRINUSE'
          ? 'Local port busy. Stop any old agent and click Repair.'
          : 'Unlock OS storage, check the local queue and click Repair.',
      );
    }
    await this.sync(false, true);
  }
  async local(url, method = 'GET') {
    const r = await this.server.inject({
      url,
      method,
      headers: { 'x-webhook-token': this.profile.webhook },
    });
    if (r.statusCode !== 200) throw new Notice('Listener check failed. Click Repair.');
    return r.json();
  }
  async sync(force = false, initial = false) {
    const v = this.view,
      p = this.profile;
    v.acknowledged = false;
    try {
      if (!initial) await this.heartbeat();
      v.connection = v.lastContact ? 'Online' : 'Offline';
    } catch (e) {
      if (e instanceof Revoked) return this.revoke(e);
      v.connection = 'Offline';
    }
    const policy = force
      ? await this.local('/policies/sync', 'POST')
      : await this.local('/policies');
    const { queue } = await this.local('/health');
    v.protection = policyView(policy.protection);
    v.detector = policy.detector === true;
    v.backlog = queue.pendingCount;
    v.failed = queue.failedCount;
    v.lastSync = iso(policy.lastSyncedAt);
    v.version =
      typeof policy.version === 'string' && /^v\d{1,10}-[a-f0-9]{16}$/.test(policy.version)
        ? policy.version
        : null;
    v.sync = ['pending', 'failed', 'stale', 'applied'].includes(policy.sync)
      ? policy.sync
      : 'pending';
    if (v.sync === 'applied' && (!v.version || !v.lastSync)) v.sync = 'failed';
    try {
      v.tools = inventory(await this.tools.discover());
    } catch {
      throw new Notice('Cannot inspect tools. Check permissions and refresh.');
    }
    if (v.connection !== 'Online')
      throw new Notice('Offline. Listener still running; reconnection is automatic.');
    const { version, backlog, detector, tools, sync } = v;
    try {
      const reply = await post(
        p.base,
        '/agent/presence',
        { version, backlog, detector, tools, sync, agentVersion },
        p,
      );
      if (reply.ok !== true) throw new Notice('Inventory not acknowledged.');
      v.acknowledged = !!v.protection && sync === 'applied' && !!version &&
        reply.acknowledged === true && reply.desiredVersion === version;
      v.error = '';
    } catch (e) {
      if (e instanceof Revoked) return this.revoke(e);
      throw new Notice('Inventory upload failed. Check server compatibility and retry.');
    }
  }
}