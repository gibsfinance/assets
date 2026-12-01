/**
 * @module ipfs/settings
 * Settings for publishing token lists to IPFS and serving them back, read from the environment.
 *
 * | Setting | Default | Meaning |
 * | --- | --- | --- |
 * | `IPFS_PUBLIC_BASE_URL` | `https://gib.show` | Address logos and gateway links are built on, whatever host asked. |
 * | `IPFS_PUBLISH_PINATA_TOKEN` | none (secret) | Pinata bearer token. Read from the environment only; never logged. Required for `--no-dry-run`. |
 * | `IPFS_PUBLISH_PINATA_API_URL` | `https://api.pinata.cloud` | Address of the Pinata pinning API. |
 * | `IPFS_PUBLISH_REQUESTS_PER_MINUTE` | `120` | Pinning requests per minute. Pinata's paid plan allows 250. |
 */

/** The default public address. */
export const DEFAULT_PUBLIC_BASE_URL = 'https://gib.show'
/** The default Pinata API address. */
export const DEFAULT_PINATA_API_URL = 'https://api.pinata.cloud'
/** Two thirds of Pinata's paid-plan limit, so a retry or a second process has room. */
export const DEFAULT_PUBLISH_REQUESTS_PER_MINUTE = 120
/** The name of the secret that holds the Pinata token. */
export const PINATA_TOKEN_SETTING = 'IPFS_PUBLISH_PINATA_TOKEN'

/** The environment as a map of names to text. `process.env` fits. */
export type IpfsSettingsEnvironment = Readonly<Record<string, string | undefined>>

/** The settings after defaults are applied. */
export type IpfsSettings = {
  /** The public address, with no trailing slash. */
  publicBaseUrl: string
  /** The Pinata API address, with no trailing slash. */
  pinataApiUrl: string
  /** The Pinata bearer token, or null when it is not set. */
  pinataToken: string | null
  /** The most pinning requests the publisher sends in a minute. */
  requestsPerMinute: number
}

/** A setting that is missing or unusable. The message names the setting. */
export class IpfsSettingError extends Error {
  /** The name of the setting at fault. */
  readonly setting: string

  /**
   * @param setting The name of the setting, as the environment spells it.
   * @param message What is wrong, for the operator.
   */
  constructor(setting: string, message: string) {
    super(message)
    this.name = 'IpfsSettingError'
    this.setting = setting
  }
}

/** Text with surrounding spaces removed, or null when nothing is left. */
const presentText = (value: string | undefined): string | null => {
  const trimmed = value?.trim() ?? ''
  return trimmed === '' ? null : trimmed
}

/** Parses a whole number of at least one. Anything else gives the fallback, as `config.ts` does. */
const wholeNumberOrFallback = (value: string | undefined, fallback: number): number => {
  const parsed = Number(presentText(value) ?? Number.NaN)
  return Number.isInteger(parsed) && parsed >= 1 ? parsed : fallback
}

/** Removes trailing slashes, so an address can have a path appended. */
const withoutTrailingSlashes = (address: string): string => address.replace(/\/+$/, '')

/**
 * Reads the publishing settings and applies the defaults.
 *
 * @param environment Usually `process.env`.
 * @returns The settings. Nothing is required here: the command checks what each run needs.
 */
export function readIpfsSettings(environment: IpfsSettingsEnvironment): IpfsSettings {
  return {
    publicBaseUrl: withoutTrailingSlashes(presentText(environment.IPFS_PUBLIC_BASE_URL) ?? DEFAULT_PUBLIC_BASE_URL),
    pinataApiUrl: withoutTrailingSlashes(
      presentText(environment.IPFS_PUBLISH_PINATA_API_URL) ?? DEFAULT_PINATA_API_URL,
    ),
    pinataToken: presentText(environment[PINATA_TOKEN_SETTING]),
    requestsPerMinute: wholeNumberOrFallback(
      environment.IPFS_PUBLISH_REQUESTS_PER_MINUTE,
      DEFAULT_PUBLISH_REQUESTS_PER_MINUTE,
    ),
  }
}

/**
 * Returns the Pinata token, or throws when it is not set. Only a run that pins needs it.
 *
 * @param settings The settings from {@link readIpfsSettings}.
 * @returns The token.
 * @throws IpfsSettingError naming {@link PINATA_TOKEN_SETTING}.
 */
export function requirePinataToken(settings: IpfsSettings): string {
  if (settings.pinataToken === null) {
    throw new IpfsSettingError(
      PINATA_TOKEN_SETTING,
      `${PINATA_TOKEN_SETTING} is not set. Set it in the environment before running with --no-dry-run.`,
    )
  }
  return settings.pinataToken
}
