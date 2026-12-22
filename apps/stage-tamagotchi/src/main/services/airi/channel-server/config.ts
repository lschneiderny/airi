import type { ElectronServerChannelConfig } from '../../../../shared/eventa'

/** Applies the fields that `change` names. A window names only what its user changed, so the others keep their values. */
export function mergeServerChannelConfig(change: Partial<ElectronServerChannelConfig>, current: ElectronServerChannelConfig): ElectronServerChannelConfig {
  return {
    hostname: change.hostname ?? current.hostname,
    authToken: change.authToken ?? current.authToken,
    // Null turns TLS off.
    tlsConfig: change.tlsConfig === undefined ? current.tlsConfig : change.tlsConfig,
  }
}

export function ensureServerChannelConfigDefaults(
  config: Partial<ElectronServerChannelConfig>,
  generateToken: () => string,
) {
  const nextConfig: ElectronServerChannelConfig = {
    authToken: config.authToken?.trim() || generateToken(),
    hostname: config.hostname?.trim() || '127.0.0.1',
    tlsConfig: config.tlsConfig || null,
  }

  const previousConfig: ElectronServerChannelConfig = {
    authToken: config.authToken?.trim() || '',
    hostname: config.hostname?.trim() || '127.0.0.1',
    tlsConfig: config.tlsConfig || null,
  }

  return {
    changed: JSON.stringify(previousConfig) !== JSON.stringify(nextConfig),
    config: nextConfig,
  }
}
