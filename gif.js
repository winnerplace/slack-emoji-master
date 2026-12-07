const ALPHA_CUT = 128
const MAX_SAMPLES = 120_000

function sampleColors(frames) {
  let total = 0
  for (const frame of frames) total += frame.rgba.length / 4
  const step = Math.max(1, Math.floor(total / MAX_SAMPLES))
  const samples = []
  let hasAlpha = false
  let seen = 0
  for (const frame of frames) {
    const data = frame.rgba
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] < ALPHA_CUT) {
        hasAlpha = true
        continue
      }
      if (seen++ % step === 0) samples.push((data[i] << 16) | (data[i + 1] << 8) | data[i + 2])
    }
  }
  return { samples, hasAlpha }
}

function channelRange(colors, shift) {
  let low = 255
  let high = 0
  for (const color of colors) {
    const value = (color >> shift) & 0xff
    if (value < low) low = value
    if (value > high) high = value
  }
  return high - low
}

function average(colors) {
  let r = 0
  let g = 0
  let b = 0
  for (const color of colors) {
    r += (color >> 16) & 0xff
    g += (color >> 8) & 0xff
    b += color & 0xff
  }
  const n = colors.length
  return [Math.round(r / n), Math.round(g / n), Math.round(b / n)]
}

export function medianCut(samples, count) {
  if (samples.length === 0) return [[0, 0, 0]]
  const unique = [...new Set(samples)]
  if (unique.length <= count) return unique.map((color) => [(color >> 16) & 0xff, (color >> 8) & 0xff, color & 0xff])
  let boxes = [samples]
  while (boxes.length < count) {
    let pick = -1
    let widest = -1
    let shift = 16
    boxes.forEach((box, i) => {
      if (box.length < 2) return
      for (const s of [16, 8, 0]) {
        const range = channelRange(box, s) * Math.log2(box.length + 1)
        if (range > widest) {
          widest = range
          pick = i
          shift = s
        }
      }
    })
    if (pick < 0 || widest <= 0) break
    const box = boxes[pick].slice().sort((a, b) => ((a >> shift) & 0xff) - ((b >> shift) & 0xff))
    const middle = box.length >> 1
    boxes = [...boxes.slice(0, pick), box.slice(0, middle), box.slice(middle), ...boxes.slice(pick + 1)]
  }
  return boxes.filter((box) => box.length > 0).map(average)
}

function nearestMapper(palette) {
  const cache = new Map()
  return (r, g, b) => {
    const key = ((r >> 2) << 12) | ((g >> 2) << 6) | (b >> 2)
    const hit = cache.get(key)
    if (hit !== undefined) return hit
    let best = 0
    let bestDistance = Infinity
    for (let i = 0; i < palette.length; i += 1) {
      const [pr, pg, pb] = palette[i]
      const distance = (pr - r) * (pr - r) * 2 + (pg - g) * (pg - g) * 4 + (pb - b) * (pb - b) * 3
      if (distance < bestDistance) {
        bestDistance = distance
        best = i
      }
    }
    cache.set(key, best)
    return best
  }
}

class ByteWriter {
  constructor() {
    this.bytes = []
  }

  byte(value) {
    this.bytes.push(value & 0xff)
  }

  word(value) {
    this.byte(value)
    this.byte(value >> 8)
  }

  text(value) {
    for (const char of value) this.byte(char.charCodeAt(0))
  }

  array(values) {
    for (const value of values) this.byte(value)
  }

  toUint8Array() {
    return Uint8Array.from(this.bytes)
  }
}

export function lzw(indices, minCodeSize) {
  const out = []
  let block = []
  let current = 0
  let shift = 0
  const clearCode = 1 << minCodeSize
  const endCode = clearCode + 1
  let codeSize = minCodeSize + 1
  let nextCode = endCode + 1
  let table = new Map()

  const flushByte = (value) => {
    block.push(value)
    if (block.length === 255) {
      out.push(255, ...block)
      block = []
    }
  }
  const emit = (code) => {
    current |= code << shift
    shift += codeSize
    while (shift >= 8) {
      flushByte(current & 0xff)
      current >>>= 8
      shift -= 8
    }
  }

  emit(clearCode)
  let prefix = indices[0] ?? 0
  for (let i = 1; i < indices.length; i += 1) {
    const k = indices[i]
    const key = (prefix << 8) | k
    const found = table.get(key)
    if (found !== undefined) {
      prefix = found
      continue
    }
    emit(prefix)
    if (nextCode === 4096) {
      emit(clearCode)
      nextCode = endCode + 1
      codeSize = minCodeSize + 1
      table = new Map()
    } else {
      if (nextCode >= 1 << codeSize) codeSize += 1
      table.set(key, nextCode)
      nextCode += 1
    }
    prefix = k
  }
  emit(prefix)
  emit(endCode)
  if (shift > 0) flushByte(current & 0xff)
  if (block.length > 0) out.push(block.length, ...block)
  out.push(0)
  return out
}

export function encodeGif({ width, height, frames, colors = 255, loop = 0 }) {
  const { samples, hasAlpha } = sampleColors(frames)
  const palette = medianCut(samples, Math.max(2, Math.min(hasAlpha ? 255 : 256, colors)))
  const transparent = hasAlpha ? palette.length : -1
  const used = palette.length + (hasAlpha ? 1 : 0)
  let bits = 1
  while (1 << bits < used) bits += 1
  const tableSize = 1 << bits
  const map = nearestMapper(palette)

  const out = new ByteWriter()
  out.text('GIF89a')
  out.word(width)
  out.word(height)
  out.byte(0x80 | ((bits - 1) << 4) | (bits - 1))
  out.byte(0)
  out.byte(0)
  for (let i = 0; i < tableSize; i += 1) {
    const color = palette[i] ?? [0, 0, 0]
    out.array(color)
  }
  if (frames.length > 1) {
    out.array([0x21, 0xff, 0x0b])
    out.text('NETSCAPE2.0')
    out.array([0x03, 0x01])
    out.word(loop)
    out.byte(0)
  }

  const minCodeSize = Math.max(2, bits)
  for (const frame of frames) {
    out.array([0x21, 0xf9, 0x04])
    out.byte((hasAlpha ? 2 << 2 : 1 << 2) | (hasAlpha ? 1 : 0))
    out.word(Math.max(2, Math.round((frame.delay ?? 100) / 10)))
    out.byte(hasAlpha ? transparent : 0)
    out.byte(0)

    out.byte(0x2c)
    out.word(0)
    out.word(0)
    out.word(width)
    out.word(height)
    out.byte(0)

    const data = frame.rgba
    const indices = new Uint8Array(width * height)
    for (let p = 0, i = 0; p < indices.length; p += 1, i += 4) {
      indices[p] = data[i + 3] < ALPHA_CUT ? transparent : map(data[i], data[i + 1], data[i + 2])
    }
    out.byte(minCodeSize)
    out.array(lzw(indices, minCodeSize))
  }
  out.byte(0x3b)
  return out.toUint8Array()
}
