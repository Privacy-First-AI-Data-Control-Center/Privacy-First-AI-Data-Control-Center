import type { ConnectorSlug } from '../connectors/claude-code/event-mapper.js';

export interface ConnectorCapabilities {
  readonly connector: ConnectorSlug;
  readonly canDeny: boolean;
  readonly canWarn: boolean;
  readonly canRewriteInput: boolean;
  readonly canObserveOutput: boolean;
  readonly canEnforceNetworkEgress: boolean;
}

/**
 * Default per-connector capability matrix (Section 7.4 & 14.2).
 * `canRewriteInput` defaults to false (fail-closed) unless a specific verified
 * client version explicitly enables input rewriting.
 */
export const DEFAULT_CONNECTOR_CAPABILITIES: Readonly<
  Record<ConnectorSlug, ConnectorCapabilities>
> = Object.freeze({
  'claude-code': Object.freeze({
    connector: 'claude-code',
    canDeny: true,
    canWarn: true,
    canRewriteInput: false,
    canObserveOutput: true,
    canEnforceNetworkEgress: false,
  }),
  cursor: Object.freeze({
    connector: 'cursor',
    canDeny: true,
    canWarn: true,
    canRewriteInput: false,
    canObserveOutput: true,
    canEnforceNetworkEgress: false,
  }),
  antigravity: Object.freeze({
    connector: 'antigravity',
    canDeny: true,
    canWarn: true,
    canRewriteInput: false,
    canObserveOutput: true,
    canEnforceNetworkEgress: false,
  }),
  'gemini-cli': Object.freeze({
    connector: 'gemini-cli',
    canDeny: true,
    canWarn: true,
    canRewriteInput: false,
    canObserveOutput: true,
    canEnforceNetworkEgress: false,
  }),
  codex: Object.freeze({
    connector: 'codex',
    canDeny: true,
    canWarn: true,
    canRewriteInput: false,
    canObserveOutput: true,
    canEnforceNetworkEgress: false,
  }),
});

export type ConnectorCapabilityOverrides = Partial<
  Record<ConnectorSlug, Partial<Omit<ConnectorCapabilities, 'connector'>>>
>;

export function resolveConnectorCapabilities(
  connector: ConnectorSlug,
  overrides?: ConnectorCapabilityOverrides,
): ConnectorCapabilities {
  const base = DEFAULT_CONNECTOR_CAPABILITIES[connector];
  const override = overrides?.[connector];
  if (!override) {
    return base;
  }
  return Object.freeze({
    ...base,
    ...override,
    connector,
  });
}
