// Browser ImageCodec on createImageBitmap + (Offscreen)Canvas.
// Not unit-tested under Node (no canvas); the policy that uses it is.

import type { EncodedImageType, ImageCodec, ImageSize } from './compression.ts'

type Canvas2D = OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D

interface Surface {
  ctx: Canvas2D
  toBlob(type: string, quality: number): Promise<Blob | null>
}

function createSurface({ width, height }: ImageSize): Surface {
  if (typeof OffscreenCanvas !== 'undefined') {
    const canvas = new OffscreenCanvas(width, height)
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('2D canvas unavailable')
    return { ctx, toBlob: (type, quality) => canvas.convertToBlob({ type, quality }) }
  }
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('2D canvas unavailable')
  return { ctx, toBlob: (type, quality) => new Promise((resolve) => canvas.toBlob(resolve, type, quality)) }
}

async function draw(image: Blob, size: ImageSize): Promise<Surface> {
  const bitmap = await createImageBitmap(image) // honours EXIF orientation by default
  try {
    const surface = createSurface(size)
    surface.ctx.imageSmoothingEnabled = true
    surface.ctx.imageSmoothingQuality = 'high'
    surface.ctx.drawImage(bitmap, 0, 0, size.width, size.height)
    return surface
  } finally {
    bitmap.close()
  }
}

export function createBrowserImageCodec(): ImageCodec {
  return {
    async dimensions(image) {
      const bitmap = await createImageBitmap(image)
      const size = { width: bitmap.width, height: bitmap.height }
      bitmap.close()
      return size
    },

    async encode(image, size, type: EncodedImageType, quality) {
      const surface = await draw(image, size)
      const blob = await surface.toBlob(type, quality)
      // Browsers that can't encode `type` quietly hand back PNG.
      return blob && blob.type === type ? blob : null
    },

    async hasAlpha(image, size) {
      const surface = await draw(image, size)
      const { data } = surface.ctx.getImageData(0, 0, size.width, size.height)
      for (let i = 3; i < data.length; i += 4) if (data[i] !== 255) return true
      return false
    },
  }
}
