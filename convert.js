import { encodeGif } from './gif.js'
import { MAX_IMAGE_BYTES, MAX_IMAGE_SIDE, SLACK_TYPES } from './core.js'

const MAX_FRAMES = 200
const GIF_PLANS = [
  { side: 128, colors: 255, step: 1 },
  { side: 128, colors: 128, step: 1 },
  { side: 128, colors: 128, step: 2 },
  { side: 112, colors: 96, step: 2 },
  { side: 96, colors: 64, step: 2 },
  { side: 96, colors: 64, step: 3 },
  { side: 72, colors: 48, step: 3 },
  { side: 64, colors: 32, step: 4 },
]
const STATIC_SIDES = [128, 112, 96, 72, 64]

export class ConvertError extends Error {
  constructor(message) {
    super(message)
    this.name = 'ConvertError'
  }
}

export async function sniffType(blob) {
  const head = new Uint8Array(await blob.slice(0, 512).arrayBuffer())
  const ascii = (from, to) => String.fromCharCode(...head.slice(from, to))
  if (ascii(0, 4) === 'GIF8') return 'image/gif'
  if (head[0] === 0x89 && ascii(1, 4) === 'PNG') return 'image/png'
  if (head[0] === 0xff && head[1] === 0xd8) return 'image/jpeg'
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'image/webp'
  if (ascii(4, 12) === 'ftypavif' || ascii(4, 12) === 'ftypavis') return 'image/avif'
  if (ascii(0, 2) === 'BM') return 'image/bmp'
  if (/<svg[\s>]/i.test(new TextDecoder().decode(head))) return 'image/svg+xml'
  return blob.type || 'application/octet-stream'
}

async function decodeFrames(blob, type) {
  if (type !== 'image/svg+xml' && typeof ImageDecoder !== 'undefined' && (await ImageDecoder.isTypeSupported(type))) {
    const decoder = new ImageDecoder({ data: blob.stream(), type })
    try {
      await decoder.tracks.ready
      const track = decoder.tracks.selectedTrack
      await decoder.completed
      const count = Math.max(1, track?.frameCount ?? 1)
      const frames = []
      for (let i = 0; i < Math.min(count, MAX_FRAMES); i += 1) {
        const { image } = await decoder.decode({ frameIndex: i })
        const bitmap = await createImageBitmap(image)
        frames.push({ bitmap, delay: image.duration ? image.duration / 1000 : 100 })
        image.close()
      }
      return { frames, width: frames[0].bitmap.width, height: frames[0].bitmap.height, animated: frames.length > 1, truncated: count > MAX_FRAMES }
    } finally {
      decoder.close()
    }
  }
  const bitmap = await rasterize(blob, type)
  return { frames: [{ bitmap, delay: 0 }], width: bitmap.width, height: bitmap.height, animated: false, truncated: false }
}

async function rasterize(blob, type) {
  if (type !== 'image/svg+xml') return createImageBitmap(blob)
  const url = URL.createObjectURL(blob)
  try {
    const img = new Image()
    img.src = url
    await img.decode()
    const width = img.naturalWidth || 512
    const height = img.naturalHeight || 512
    const scale = Math.min(1, 512 / Math.max(width, height))
    return await createImageBitmap(img, { resizeWidth: Math.round(width * scale), resizeHeight: Math.round(height * scale), resizeQuality: 'high' })
  } finally {
    URL.revokeObjectURL(url)
  }
}

export function cropRect(width, height, square) {
  if (!square || width === height) return { x: 0, y: 0, width, height }
  const side = Math.min(width, height)
  return { x: Math.floor((width - side) / 2), y: Math.floor((height - side) / 2), width: side, height: side }
}

function fitSize(width, height, side) {
  const scale = Math.min(1, side / Math.max(width, height))
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) }
}

function draw(bitmap, crop, width, height) {
  const canvas = new OffscreenCanvas(width, height)
  const ctx = canvas.getContext('2d')
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  ctx.clearRect(0, 0, width, height)
  ctx.drawImage(bitmap, crop.x, crop.y, crop.width, crop.height, 0, 0, width, height)
  return canvas
}

async function encodeStatic(bitmap, crop) {
  for (const side of STATIC_SIDES) {
    const size = fitSize(crop.width, crop.height, side)
    const blob = await draw(bitmap, crop, size.width, size.height).convertToBlob({ type: 'image/png' })
    if (blob.size <= MAX_IMAGE_BYTES) return { blob, ...size, frames: 1 }
  }
  throw new ConvertError('64px로 줄여도 128KB를 넘습니다')
}

function encodeAnimated(decoded, crop) {
  for (const plan of GIF_PLANS) {
    const size = fitSize(crop.width, crop.height, plan.side)
    const frames = []
    for (let i = 0; i < decoded.frames.length; i += plan.step) {
      const group = decoded.frames.slice(i, i + plan.step)
      const delay = group.reduce((sum, frame) => sum + frame.delay, 0)
      const canvas = draw(decoded.frames[i].bitmap, crop, size.width, size.height)
      frames.push({ rgba: canvas.getContext('2d').getImageData(0, 0, size.width, size.height).data, delay })
    }
    const bytes = encodeGif({ width: size.width, height: size.height, frames, colors: plan.colors })
    if (bytes.length <= MAX_IMAGE_BYTES) return { blob: new Blob([bytes], { type: 'image/gif' }), ...size, frames: frames.length }
  }
  throw new ConvertError('64px, 32색으로 줄여도 128KB를 넘습니다')
}

function extensionOf(type) {
  return { 'image/gif': 'gif', 'image/png': 'png', 'image/jpeg': 'jpg' }[type] ?? 'png'
}

export function describeImage({ type, width, height, bytes, frames }) {
  const format = type.replace('image/', '').replace('svg+xml', 'svg').toUpperCase()
  const motion = frames > 1 ? `, ${frames}프레임` : ''
  return `${format} ${width}x${height}, ${Math.max(1, Math.round(bytes / 1024))}KB${motion}`
}

export async function fitToSpec(blob, baseName, { square = false } = {}) {
  const type = await sniffType(blob)
  let decoded
  try {
    decoded = await decodeFrames(blob, type)
  } catch {
    throw new ConvertError('이미지를 읽지 못했습니다')
  }
  try {
    const before = { type, width: decoded.width, height: decoded.height, bytes: blob.size, frames: decoded.frames.length }
    const crop = cropRect(decoded.width, decoded.height, square)
    const reasons = []
    if (crop.width !== decoded.width || crop.height !== decoded.height) reasons.push('정사각형으로 자름')
    if (Math.max(crop.width, crop.height) > MAX_IMAGE_SIDE) reasons.push(`사이즈가 ${MAX_IMAGE_SIDE}px를 넘음`)
    if (blob.size > MAX_IMAGE_BYTES) reasons.push('용량이 128KB를 넘음')
    if (!SLACK_TYPES.includes(type)) reasons.push('Slack이 받지 않는 형식')
    if (reasons.length === 0) {
      return { file: new File([blob], `${baseName}.${extensionOf(type)}`, { type }), changed: false, before, after: before, reasons }
    }
    const encoded = decoded.animated ? encodeAnimated(decoded, crop) : await encodeStatic(decoded.frames[0].bitmap, crop)
    const outType = encoded.blob.type
    const after = { type: outType, width: encoded.width, height: encoded.height, bytes: encoded.blob.size, frames: encoded.frames }
    if (decoded.truncated) reasons.push(`앞 ${MAX_FRAMES}프레임만 사용`)
    return { file: new File([encoded.blob], `${baseName}.${extensionOf(outType)}`, { type: outType }), changed: true, before, after, reasons }
  } finally {
    for (const frame of decoded.frames) frame.bitmap.close()
  }
}
