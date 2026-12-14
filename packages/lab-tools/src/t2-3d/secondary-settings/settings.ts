import type { SecondaryRig } from '@proj-airi/motion-driver-humanoid/secondary-solver'

import { applyHang } from '@proj-airi/motion-driver-humanoid/secondary-solver'

/**
 * The settings a comparison may change, each applied to a copy of a stress rig's solver tables. The inputs, the
 * measured geometry and the shipped solver stay as they are.
 */
export const SETTING_KEYS = ['damping', 'hang', 'radius'] as const
export type SettingKey = typeof SETTING_KEYS[number]
export type Settings = Partial<Record<SettingKey, number>>

export const SETTING_RANGES: Record<SettingKey, { min: number, max: number, meaning: string }> = {
  damping: { min: 0, max: 1, meaning: 'every particle\'s damping, the share of velocity relative to the skeleton lost in one second' },
  hang: { min: 0, max: 90, meaning: 'degrees for the rest-sag rule (`applyHang`); the shipped default is 8, and the stress rigs as generated have no rest spring' },
  radius: { min: 0.25, max: 4, meaning: 'a factor on every sample radius the solver collides with; readings keep measuring the drawn radius' },
}

/** The unchanged rig. Every comparison includes it, under this name, and no other configuration may use the name. */
export const BASELINE = 'baseline'
/** The most configurations one comparison runs besides the baseline. */
export const MAX_CONFIGS = 8

export interface SettingsConfig {
  name: string
  settings: Settings
}

/**
 * The settings in a fixed order, as `key=value,...`; empty for the baseline. Rows are keyed by it, so a name or the
 * order configurations are given in never changes what a row holds.
 */
export function settingsKey(settings: Settings): string {
  return SETTING_KEYS.filter(key => settings[key] !== undefined).map(key => `${key}=${settings[key]}`).join(',')
}

/** The same settings with their keys in `SETTING_KEYS` order, so equal settings hash and print alike. */
export function canonicalSettings(settings: Settings): Settings {
  return Object.fromEntries(SETTING_KEYS.filter(key => settings[key] !== undefined).map(key => [key, settings[key]]))
}

/** Parses `name:key=value,...`. */
export function parseConfig(text: string): SettingsConfig {
  const colon = text.indexOf(':')
  const name = colon < 0 ? '' : text.slice(0, colon)
  if (!/^[a-z0-9][a-z0-9-]*$/.test(name))
    throw new Error(`configuration "${text}" needs a name of lowercase letters, digits and dashes before a colon, for example frozen:damping=1`)
  if (name === BASELINE)
    throw new Error(`"${BASELINE}" is the unchanged rig, which every comparison includes; name the configuration something else`)
  const settings: Settings = {}
  for (const part of text.slice(colon + 1).split(',')) {
    const [key, value, extra] = part.split('=')
    if (!(SETTING_KEYS as readonly string[]).includes(key) || value === undefined || extra !== undefined)
      throw new Error(`configuration ${name}: "${part}" is not one of ${SETTING_KEYS.map(k => `${k}=<number>`).join(', ')}`)
    const setting = key as SettingKey
    const number = Number(value)
    const { min, max } = SETTING_RANGES[setting]
    if (value.trim() === '' || !Number.isFinite(number) || number < min || number > max)
      throw new Error(`configuration ${name}: ${setting} must be a number from ${min} to ${max}, not ${value}`)
    if (settings[setting] !== undefined)
      throw new Error(`configuration ${name}: ${setting} is given twice`)
    settings[setting] = number
  }
  return { name, settings: canonicalSettings(settings) }
}

/** Checks a set of configurations: distinct names and distinct settings, none equal to the baseline, at most `MAX_CONFIGS`. */
export function checkConfigs(configs: readonly SettingsConfig[]): void {
  if (configs.length > MAX_CONFIGS)
    throw new Error(`at most ${MAX_CONFIGS} configurations besides the baseline, not ${configs.length}`)
  const names = new Set<string>()
  const keys = new Map<string, string>([['', BASELINE]])
  for (const config of configs) {
    if (names.has(config.name))
      throw new Error(`configuration ${config.name} is given twice`)
    names.add(config.name)
    const key = settingsKey(config.settings)
    const same = keys.get(key)
    if (same !== undefined)
      throw new Error(`configurations ${same} and ${config.name} set the same values (${key || 'none'})`)
    keys.set(key, config.name)
  }
}

/**
 * The default comparison: the shipped hang default, which the stress rigs do not apply, a little more damping, thicker
 * samples, and full damping, which stops the hair and cloth following through at all and so shows a clearance won by
 * frozen motion.
 */
export const DEFAULT_CONFIGS: readonly SettingsConfig[] = [
  { name: 'hang-8', settings: { hang: 8 } },
  { name: 'damped', settings: { damping: 0.99 } },
  { name: 'thick', settings: { radius: 1.25 } },
  { name: 'frozen', settings: { damping: 1 } },
]

/** A copy of `rig` with the settings applied. `rig` itself is never written. */
export function applySettings(rig: SecondaryRig, settings: Settings): SecondaryRig {
  const copy = structuredClone(rig)
  if (settings.damping !== undefined)
    copy.damping.fill(settings.damping)
  if (settings.hang !== undefined)
    applyHang(copy, Float64Array.from(rig.segments.restoreCompliance), settings.hang)
  if (settings.radius !== undefined) {
    const scale = settings.radius
    copy.samples.radius = copy.samples.radius.map(radius => radius * scale)
  }
  return copy
}
