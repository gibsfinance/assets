/**
 * @module utils/decode-picture
 * Loads one picture and waits until the browser can paint it.
 */

/**
 * @param src - The picture's absolute address.
 * @returns True when the picture decodes, false when the browser refuses it. Nothing is shown for a refused picture.
 */
export const decodePicture = async (src: string): Promise<boolean> => {
  const image = new Image()
  image.src = src
  try {
    await image.decode()
    return true
  } catch {
    return false
  }
}
