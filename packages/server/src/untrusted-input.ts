/**
 * @module untrusted-input
 * The limit on decoding an image that came from outside the server. A PNG's header states its size before any
 * pixel is decoded, and a small file can state a very large one: a 255 KB palette PNG of 16383 by 16383 pixels
 * decodes for about six seconds. sharp refuses such an input when it reads the header, if it is told the most
 * pixels it may decode. Every sharp call on bytes from outside spreads `UNTRUSTED_INPUT` into its options.
 *
 * This module has no imports beyond the constant, so the sanitizer worker can load it without the server's
 * configuration.
 */

/**
 * The most pixels one image from outside may have when it is decoded: about 5000 by 5000. A logo never needs more.
 * An image over it is refused before it is decoded, and nothing is charged beyond the refusal.
 */
export const MAX_INPUT_PIXELS = 25_000_000

/** The sharp options for bytes from outside. Spread them into `sharp(bytes, options)`. */
export const UNTRUSTED_INPUT = { limitInputPixels: MAX_INPUT_PIXELS } as const

/**
 * The most pixels an animated image from outside may hold across all its frames. sharp checks the whole animation
 * against its limit, so a 27-frame 1000 by 1000 GIF (27 million pixels, Pandora #1) is refused under
 * `MAX_INPUT_PIXELS`. Each frame is still held to that cap on its own. 32 million is about 128 MB decoded at four
 * bytes a pixel.
 */
export const MAX_ANIMATED_INPUT_PIXELS = 32_000_000

/** The sharp options for animated bytes from outside, once each frame has passed `UNTRUSTED_INPUT`. */
export const UNTRUSTED_ANIMATED_INPUT = { limitInputPixels: MAX_ANIMATED_INPUT_PIXELS } as const

/** sharp's message when an input states more pixels than `limitInputPixels` allows. */
const PIXEL_LIMIT_MESSAGE = /exceeds pixel limit/i

/**
 * Whether an error is sharp refusing an input over the pixel cap. A caller that can serve something else (the
 * original image instead of a resized copy) uses this to tell that refusal apart from a real fault.
 *
 * @param error Anything a sharp call rejected with.
 */
export const isOverPixelCap = (error: unknown): boolean =>
  error instanceof Error && PIXEL_LIMIT_MESSAGE.test(error.message)
