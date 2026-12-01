import { describe, expect, it } from 'vitest'
import { SERVABLE_IMAGE_EXTS, LEGACY_VECTOR_EXT } from './image-format'
import { PUBLISHABLE_RASTER_CONTENT_TYPES, PUBLISHABLE_RASTER_EXTS, isPublishableImage } from './ipfs-publishable'

describe('isPublishableImage', () => {
  it('accepts every raster extension in the publishable map', () => {
    for (const ext of PUBLISHABLE_RASTER_EXTS) {
      expect(isPublishableImage({ ext })).toBe(true)
    }
  })

  it('refuses vector extensions, including the legacy form the server also serves as svg', () => {
    expect(isPublishableImage({ ext: '.svg' })).toBe(false)
    expect(isPublishableImage({ ext: LEGACY_VECTOR_EXT })).toBe(false)
  })

  it('refuses a missing extension and a raster the store never keeps', () => {
    expect(isPublishableImage({ ext: null })).toBe(false)
    expect(isPublishableImage({ ext: undefined })).toBe(false)
    expect(isPublishableImage({ ext: '' })).toBe(false)
    expect(isPublishableImage({ ext: '.bmp' })).toBe(false)
    expect(isPublishableImage({ ext: '.apng' })).toBe(false)
  })

  it('does not treat an inherited object property as an extension', () => {
    expect(isPublishableImage({ ext: 'constructor' })).toBe(false)
    expect(isPublishableImage({ ext: '__proto__' })).toBe(false)
  })

  it('names only servable image extensions, each with a raster media type', () => {
    for (const ext of PUBLISHABLE_RASTER_EXTS) {
      expect(SERVABLE_IMAGE_EXTS.has(ext)).toBe(true)
      expect(PUBLISHABLE_RASTER_CONTENT_TYPES[ext]).toMatch(/^image\/(png|jpeg|gif|webp|avif)$/)
    }
  })
})
