/**
 * @module ipfs/pin-name
 * The name a pin carries on the provider's dashboard.
 *
 * Pinata reads a `/` in a name as a folder path, so a file pinned as `gib list a/b` is wrapped in a
 * directory and its content identifier is the directory's. Every name this server sends goes through
 * {@link sanitizePinName}, which turns each `/` into `:`.
 */

/**
 * Makes a pin name safe to send: every `/` becomes `:`, so no path is implied.
 *
 * @param name The name as the publisher built it, for example `gib list pulsex/extended c51d`.
 * @returns The name with no `/` in it.
 */
export const sanitizePinName = (name: string): string => name.replaceAll('/', ':')
