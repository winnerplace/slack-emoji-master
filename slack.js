import { nfc } from './core.js'

export class SlackLoginError extends Error {
  constructor(workspace) {
    super(`${workspace}.slack.com에 로그인되어 있지 않습니다`)
    this.name = 'SlackLoginError'
  }
}

export class SlackApiError extends Error {
  constructor(method, code, retryAfter = 0) {
    super(`${method}: ${code}`)
    this.name = 'SlackApiError'
    this.code = code
    this.retryAfter = retryAfter
  }
}

const REQUEST_TIMEOUT_MS = 30_000

async function timed(url, init) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
  try {
    return await fetch(url, { credentials: 'include', ...init, signal: controller.signal })
  } finally {
    clearTimeout(timer)
  }
}

export async function openSession(workspace) {
  const page = `https://${workspace}.slack.com/customize/emoji`
  const res = await timed(page, {})
  if (res.url.replace(/\/$/, '') !== page) throw new SlackLoginError(workspace)
  const html = await res.text()
  const token = html.match(/"api_token":"(xox[a-z]-[^"]+)"/)?.[1]
  if (!token) throw new SlackLoginError(workspace)
  const versionUid = html.match(/"version_uid":"([^"]+)"/)?.[1] ?? ''
  const session = new SlackSession(workspace, token, versionUid)
  const me = await session.call('auth.test')
  session.userId = me.user_id ?? ''
  session.userName = me.user ?? ''
  session.teamName = me.team ?? workspace
  return session
}

export class SlackSession {
  constructor(workspace, token, versionUid) {
    this.workspace = workspace
    this.token = token
    this.versionUid = versionUid
    this.userId = ''
    this.userName = ''
    this.teamName = workspace
  }

  endpoint(method) {
    const xid = this.versionUid ? `?_x_id=${this.versionUid.slice(0, 8)}-${Date.now() / 1000}` : ''
    const host = method === 'emoji.add' ? 'emoji-api.slack.com' : `${this.workspace}.slack.com`
    return `https://${host}/api/${method}${xid}`
  }

  async call(method, fields = {}) {
    const form = new FormData()
    form.append('token', this.token)
    for (const [key, value] of Object.entries(fields)) {
      if (value === undefined) continue
      if (value instanceof Blob) form.append(key, value, value.name ?? 'emoji')
      else form.append(key, String(value))
    }
    const res = await timed(this.endpoint(method), { method: 'POST', body: form })
    if (res.status === 429) throw new SlackApiError(method, 'ratelimited', Number(res.headers.get('retry-after') ?? 5))
    let body
    try {
      body = await res.json()
    } catch {
      throw new SlackApiError(method, `http_${res.status}`)
    }
    if (!body.ok) {
      if (body.error === 'not_authed' || body.error === 'invalid_auth') throw new SlackLoginError(this.workspace)
      throw new SlackApiError(method, body.error ?? 'unknown_error', Number(res.headers.get('retry-after') ?? 0))
    }
    return body
  }

  async listEmoji() {
    const body = await this.call('emoji.list')
    return body.emoji ?? {}
  }

  async describe(name) {
    try {
      const body = await this.call('emoji.adminList', {
        page: 1,
        count: 100,
        queries: JSON.stringify([name]),
        sort_by: 'name',
        sort_dir: 'asc',
      })
      const found = (body.emoji ?? []).find((entry) => entry.name === name)
      if (!found) return { known: false }
      const canDelete = typeof found.can_delete === 'boolean' ? found.can_delete : found.user_id === this.userId ? true : null
      return {
        known: true,
        canDelete,
        author: found.user_display_name || found.user_id || '',
        createdAt: found.created ? new Date(found.created * 1000) : null,
        url: found.url ?? null,
      }
    } catch (error) {
      if (error instanceof SlackLoginError) throw error
      return { known: false }
    }
  }

  async add(name, file) {
    await this.call('emoji.add', { mode: 'data', name: nfc(name), image: file })
  }

  async remove(name) {
    await this.call('emoji.remove', { name })
  }
}
