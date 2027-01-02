import type { Device } from '../types/api';
import { toolNames } from '../lib/tools';
export type Scope = { deviceIds: string[]; connectors: string[] };
export function RuleScope({
  devices,
  scope,
  onChange,
}: {
  devices: Device[] | null;
  scope: Scope;
  onChange: (scope: Scope) => void;
}) {
  const labels: Record<string, string> = Object.fromEntries(
    (devices ?? []).map((d) => [String(d.id), `${d.deviceName} · #${d.id} (${d.deviceStatus})`]),
  );
  function choices(field: keyof Scope, options: Record<string, string>) {
    const values = scope[field];
    return (
      <div className="grid sm:grid-cols-2">
        {Array.from(new Set([...Object.keys(options), ...values])).map((id) => (
          <label key={id} className="flex gap-2 items-center min-h-11">
            <input
              type="checkbox"
              checked={values.includes(id)}
              onChange={(e) =>
                onChange({
                  ...scope,
                  [field]: e.target.checked ? [...values, id] : values.filter((v) => v !== id),
                })
              }
            />
            {options[id] ?? `Unavailable: ${id}`}
          </label>
        ))}
      </div>
    );
  }
  return (
    <fieldset className="my-3 rounded-lg bg-white p-3 text-sm">
      <legend>Assignment · empty selection means all</legend>
      <b>Devices · {scope.deviceIds.length || 'Workspace default'}</b>
      {devices === null && <p>Unable to load devices. Check access before saving.</p>}
      {choices('deviceIds', labels)}
      <b>AI tools · {scope.connectors.length || 'All tools'}</b>
      {choices('connectors', toolNames)}
    </fieldset>
  );
}
