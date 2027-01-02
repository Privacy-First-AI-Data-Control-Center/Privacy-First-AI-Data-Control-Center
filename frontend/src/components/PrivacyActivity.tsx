import type { EventAttribute, TelemetryEvent } from '../types/api';
import { toolNames } from '../lib/tools';

export function formatAttributeValue(attr: EventAttribute): string {
  if (attr.stringValue !== null && attr.stringValue !== undefined) {
    return attr.stringValue;
  }
  if (attr.numericValue !== null && attr.numericValue !== undefined) {
    return String(attr.numericValue);
  }
  if (attr.booleanValue !== null && attr.booleanValue !== undefined) {
    return attr.booleanValue ? 'true' : 'false';
  }
  return '—';
}

function attribute(event: TelemetryEvent, key: string) {
  return event.attributes?.find(a => !a.isSensitive && !a.isRedacted && a.attributeKey === key);
}

export function field(event: TelemetryEvent, key: string) {
  const attr = attribute(event, key);
  return attr ? formatAttributeValue(attr) : '';
}

const inspectionScopes: Record<string, string> = {
  file_content: 'File content', tool_arguments: 'Tool arguments', not_inspected: 'Not inspected',
};
const detectors: Record<string, string> = {
  onnx: 'ONNX', rules_only: 'Rules only', failed: 'Failed', skipped: 'Skipped',
};
export const signals: Record<string, string> = {
  monitor_only: 'Monitoring only', deny_requested: 'Denial requested',
  rewrite_requested: 'Rewrite requested', not_attempted: 'No enforcement attempted',
};
const modelLabels = new Set([
  'AUTH_TOKEN', 'EMAIL', 'FINANCIAL_ID', 'GOV_ID', 'LOCATION', 'NETWORK_ID',
  'PASSWORD', 'PERSON', 'PHONE', 'PRIVATE_KEY', 'SECRET_KEY',
]);
const missing = 'unreported';

function categories(attr: EventAttribute | undefined, model = false) {
  const value = attr?.jsonValue ?? attr?.stringValue;
  try {
    const labels: unknown = typeof value === 'string' ? JSON.parse(value) : value;
    if (Array.isArray(labels) && labels.every(label => typeof label === 'string' &&
      (model ? modelLabels.has(label) : /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(label)))) {
      return labels.length ? labels.join(', ') : 'none';
    }
  } catch { /* Older reports may omit classifications. */ }
  return missing;
}

export function ActivityScope() {
  return <p className="text-xs leading-5 text-slate-600">
    Masks count replacements in the local audit copy only, not tool input. Policy decisions and requests do not confirm client protection.
  </p>;
}

export function PrivacyActivity({ event }: { event: TelemetryEvent }) {
  const get = (key: string) => field(event, key);
  const count = (key: string) => {
    const n = attribute(event, key)?.numericValue;
    return typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : missing;
  };
  const latency = attribute(event, 'modelLatencyMs')?.numericValue;
  const status = get('modelStatus');
  const scope = get('inspectionScope');
  const signal = get('enforcement');
  const tool = get('connector');
  const decision = get('policyDecision');
  const phase = get('phase');
  return <div className="mt-2 grid gap-2 text-xs leading-5 text-slate-600 [overflow-wrap:anywhere] md:grid-cols-2">
    <div>
      <p className="font-semibold text-slate-900">{Object.hasOwn(toolNames, tool) ? toolNames[tool] : tool || 'Tool unreported'} · {get('operation') || event.eventType?.code || 'Action unreported'}</p>
      <p>{phase === 'pre_execution' ? 'Attempted' : phase || 'Phase unknown'} · {get('outcome') || 'Outcome unreported'}</p>
      <p>Decision: {decision || missing} · {get('reasonCode') || 'Reason not supplied'}</p>
      <p>{Object.hasOwn(signals, signal) ? signals[signal] : 'Enforcement unreported'}</p>
      {get('policyVersion') && <p>Policy snapshot: {get('policyVersion')}</p>}
      {decision && <p>Rule #{get('ruleId') || '—'} · Policy version #{get('policyVersionId') || '—'}</p>}
      {decision === 'BLOCK' && <p>Prevention not confirmed. Check the client and review this rule.</p>}
      {decision === 'REDACT' && <p>Client rewriting is not confirmed.</p>}
      {decision === 'REQUIRE_APPROVAL' && <p>Check the approval inbox.</p>}
    </div>
    <div className="rounded-lg bg-slate-50 px-3 py-2">
      <p className="font-semibold text-slate-900">Local detector: {Object.hasOwn(detectors, status) ? detectors[status] : missing}{typeof latency === 'number' && Number.isFinite(latency) && latency >= 0 && ` · ${latency} ms`}</p>
      <p>Inspection scope: {Object.hasOwn(inspectionScopes, scope) ? inspectionScopes[scope] : missing}</p>
      <p>Model findings: {count('modelCount')} · {categories(attribute(event, 'modelCategories'), true)}</p>
      <p>Rules: {categories(attribute(event, 'categories'))}</p>
      <p>Audit masks: {count('auditMaskCount')}</p>
    </div>
  </div>;
}