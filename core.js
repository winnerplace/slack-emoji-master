export const MAX_IMAGE_BYTES = 128 * 1024
export const MAX_IMAGE_SIDE = 128
export const SLACK_TYPES = ['image/png', 'image/gif', 'image/jpeg']

const ALLOWED = /^[\p{L}\p{M}\p{N}_\-+']+$/u
const DISALLOWED = /[^\p{L}\p{M}\p{N}_\-+']+/gu

export function nfc(text) {
  return String(text ?? '').normalize('NFC')
}

const LOCAL_SUFFIXES = ['.localhost', '.local', '.internal', '.lan', '.intranet', '.corp', '.home.arpa']

function privateIpv4(host) {
  const parts = host.split('.').map(Number)
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return null
  const [a, b] = parts
  return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224
}

function privateIpv6(host) {
  const bare = host.replace(/^\[|\]$/g, '').toLowerCase()
  if (!bare.includes(':')) return null
  if (bare === '::' || bare === '::1') return true
  const mapped = bare.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/)
  if (mapped) return privateIpv4(mapped[1]) !== false
  if (/^::ffff:/.test(bare)) return true
  return /^f[cd]/.test(bare) || /^fe[89ab]/.test(bare)
}

export function publicImageUrl(src) {
  let url
  try {
    url = new URL(src)
  } catch {
    return null
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
  if (url.username || url.password) return null
  const host = url.hostname.toLowerCase()
  if (host === 'localhost' || LOCAL_SUFFIXES.some((suffix) => host.endsWith(suffix))) return null
  const v4 = privateIpv4(host)
  if (v4 !== null) return v4 ? null : url.href
  const v6 = privateIpv6(host)
  if (v6 !== null) return v6 ? null : url.href
  if (!host.includes('.')) return null
  return url.href
}

export function isImageFile(file) {
  return file.type.startsWith('image/') || /\.(png|gif|jpe?g|webp|avif|bmp|svg)$/i.test(file.name)
}

function slug(text) {
  return nfc(text)
    .trim()
    .toLowerCase()
    .replace(/:/g, '')
    .replace(/\s+/g, '-')
    .replace(DISALLOWED, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '')
}

export function emojiNameOf(fileName) {
  return slug(nfc(fileName).replace(/\.[^.]+$/, ''))
}

export function emojiNameFromUrl(src) {
  let last = ''
  try {
    const url = new URL(src)
    if (url.protocol === 'http:' || url.protocol === 'https:') last = url.pathname.split('/').filter(Boolean).pop() ?? ''
  } catch {
    last = ''
  }
  let decoded = last
  try {
    decoded = decodeURIComponent(last)
  } catch {
    decoded = last
  }
  const name = emojiNameOf(decoded).slice(0, 40).replace(/-+$/, '')
  return name || 'emoji'
}

export function cleanName(input) {
  return nfc(input).trim().toLowerCase().replace(/^:+|:+$/g, '')
}

export function nameProblem(name) {
  if (name.length === 0) return '이름이 비어 있습니다'
  if (name.length > 100) return '이름은 100자까지 쓸 수 있습니다'
  if (!ALLOWED.test(name)) return '글자, 숫자, 하이픈(-), 밑줄(_)만 쓸 수 있습니다'
  return null
}

export function indexExisting(emojiMap) {
  const byKey = new Map()
  for (const [name, value] of Object.entries(emojiMap)) {
    const alias = typeof value === 'string' && value.startsWith('alias:') ? value.slice('alias:'.length) : null
    const target = alias ? emojiMap[alias] : value
    const url = typeof target === 'string' && !target.startsWith('alias:') ? target : null
    const key = nfc(name)
    const list = byKey.get(key) ?? []
    list.push({ name, url, aliasOf: alias, normalized: name === key })
    byKey.set(key, list)
  }
  return byKey
}

export function conflictOf(name, index) {
  const found = index.get(nfc(name))
  if (!found || found.length === 0) return null
  const exact = found.find((entry) => entry.name === name)
  return { kind: exact ? 'exact' : 'normalized', existing: exact ? [exact, ...found.filter((e) => e !== exact)] : found }
}

export function batchDuplicates(names) {
  const seen = new Map()
  const duplicated = new Set()
  names.forEach((name, i) => {
    const key = nfc(name)
    if (seen.has(key)) {
      duplicated.add(seen.get(key))
      duplicated.add(i)
    } else {
      seen.set(key, i)
    }
  })
  return duplicated
}

export function workspaceOf(input) {
  const text = String(input ?? '').trim().toLowerCase()
  const fromUrl = text.match(/^(?:https?:\/\/)?([a-z0-9-]+)\.slack\.com/)
  const name = fromUrl ? fromUrl[1] : text
  return /^[a-z0-9][a-z0-9-]*$/.test(name) ? name : null
}

const SLACK_ERRORS = {
  error_name_taken: '이미 쓰는 이름입니다',
  error_name_taken_i18n: '이미 쓰는 이름입니다',
  error_bad_name_i18n: 'Slack이 받지 않는 이름 형식입니다',
  error_invalid_name: 'Slack이 받지 않는 이름 형식입니다',
  error_bad_format: '이미지 형식을 읽지 못했습니다',
  error_too_big: '이미지가 너무 큽니다',
  too_large: '이미지가 너무 큽니다',
  resized_but_still_too_large: '크기를 줄여도 너무 큽니다',
  no_image_uploaded: '이미지가 전송되지 않았습니다',
  not_authed: 'Slack 로그인이 필요합니다',
  invalid_auth: 'Slack 로그인이 필요합니다',
  not_authorized: '권한이 없습니다',
  no_permission: '권한이 없습니다',
  permission_denied: '권한이 없습니다',
  emoji_not_found: '삭제할 이모지를 찾지 못했습니다',
  ratelimited: '요청이 많아 잠시 뒤 다시 시도합니다',
}

export function slackErrorText(code) {
  return SLACK_ERRORS[code] ?? `Slack 오류: ${code}`
}

export function deniedError(code) {
  return code === 'not_authorized' || code === 'no_permission' || code === 'permission_denied'
}
