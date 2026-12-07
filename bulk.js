import {
  IMAGE_TYPES,
  MAX_IMAGE_BYTES,
  batchDuplicates,
  cleanName,
  conflictOf,
  deniedError,
  emojiNameOf,
  indexExisting,
  nameProblem,
  slackErrorText,
  workspaceOf,
} from './core.js'
import { SlackApiError, SlackLoginError, openSession } from './slack.js'

const STEP_GAP_MS = 1200
const MAX_RETRY = 3

const state = {
  session: null,
  emoji: {},
  index: new Map(),
  items: [],
  running: false,
  nextId: 1,
}

const $ = (id) => document.getElementById(id)

function h(tag, attrs = {}, ...children) {
  const node = document.createElement(tag)
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === null || value === false) continue
    if (key.startsWith('on')) node.addEventListener(key.slice(2), value)
    else if (key === 'className') node.className = value
    else node.setAttribute(key, value === true ? '' : String(value))
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue
    node.append(child instanceof Node ? child : document.createTextNode(String(child)))
  }
  return node
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function loadWorkspace() {
  try {
    const saved = await chrome.storage.local.get('workspace')
    if (saved.workspace) $('workspace').value = saved.workspace
  } catch {
    return
  }
}

async function saveWorkspace(name) {
  try {
    await chrome.storage.local.set({ workspace: name })
  } catch {
    return
  }
}

function setConnection(text, tone = '') {
  const node = $('connection')
  node.textContent = text
  node.dataset.tone = tone
}

async function connect() {
  const workspace = workspaceOf($('workspace').value)
  if (!workspace) {
    setConnection('워크스페이스 주소를 확인하십시오. 예: myteam 또는 myteam.slack.com', 'error')
    return
  }
  $('connect').disabled = true
  setConnection('연결 중', 'busy')
  try {
    const session = await openSession(workspace)
    state.session = session
    await refreshEmoji()
    await saveWorkspace(workspace)
    $('workspace').value = workspace
    setConnection(`${session.teamName} 연결됨 (${session.userName}), 사용자 지정 이모지 ${Object.keys(state.emoji).length}개`, 'ok')
    $('login').hidden = true
  } catch (error) {
    state.session = null
    if (error instanceof SlackLoginError) {
      setConnection(`${workspace}.slack.com에 로그인되어 있지 않습니다. 로그인한 뒤 다시 연결하십시오.`, 'error')
      $('login').hidden = false
      $('login').dataset.url = `https://${workspace}.slack.com/`
    } else {
      setConnection(`연결하지 못했습니다: ${error.message}`, 'error')
    }
  } finally {
    $('connect').disabled = false
    evaluateAll()
  }
}

async function refreshEmoji() {
  state.emoji = await state.session.listEmoji()
  state.index = indexExisting(state.emoji)
}

function addFiles(fileList) {
  const files = [...fileList]
  const images = files.filter((file) => IMAGE_TYPES.includes(file.type))
  for (const file of images) {
    state.items.push({
      id: state.nextId++,
      file,
      preview: URL.createObjectURL(file),
      name: emojiNameOf(file.name),
      decision: null,
      conflict: null,
      info: null,
      status: 'pending',
      message: '',
      problem: null,
      deleteDenied: false,
    })
  }
  const skipped = files.length - images.length
  $('notice').textContent = skipped > 0 ? `이미지가 아닌 파일 ${skipped}개는 제외했습니다(PNG, GIF, JPG, WEBP만 받습니다)` : ''
  evaluateAll()
}

function evaluateAll() {
  const open = state.items.filter((item) => !['done', 'skipped'].includes(item.status))
  const duplicated = batchDuplicates(open.map((item) => item.name))
  open.forEach((item, i) => {
    if (item.status === 'uploading') return
    item.problem = nameProblem(item.name)
    if (item.problem) {
      item.status = 'invalid'
      return
    }
    if (duplicated.has(i)) {
      item.status = 'duplicate'
      return
    }
    const conflict = state.session ? conflictOf(item.name, state.index) : null
    const sameTarget = item.conflict && conflict && item.conflict.existing[0].name === conflict.existing[0].name
    if (!sameTarget) {
      item.info = null
      item.decision = null
      item.deleteDenied = false
    }
    item.conflict = conflict
    if (conflict) {
      if (!item.info) void describe(item)
      item.status = item.decision === 'replace' ? 'ready' : 'conflict'
      return
    }
    item.status = state.session ? 'ready' : 'pending'
  })
  render()
}

async function describe(item) {
  const target = item.conflict?.existing[0]
  if (!target || !state.session) return
  item.info = { loading: true }
  try {
    item.info = await state.session.describe(target.name)
  } catch (error) {
    item.info = { known: false }
    if (error instanceof SlackLoginError) setConnection(error.message, 'error')
  }
  if (item.info.canDelete === false) item.deleteDenied = true
  render()
}

function canReplace(item) {
  return !item.deleteDenied && item.info?.canDelete !== false
}

const STATUS_LABEL = {
  pending: '연결 대기',
  ready: '등록 대기',
  conflict: '이름 중복',
  duplicate: '목록 안에서 중복',
  invalid: '이름 확인 필요',
  uploading: '등록 중',
  done: '등록 완료',
  failed: '실패',
  skipped: '건너뜀',
}

function statusBadge(item) {
  const label = item.status === 'ready' && item.decision === 'replace' ? '삭제 후 등록 대기' : STATUS_LABEL[item.status]
  return h('span', { className: `badge badge-${item.status}` }, label)
}

function conflictPanel(item) {
  if (item.status !== 'conflict' && !(item.status === 'ready' && item.decision === 'replace')) return null
  const { conflict, info } = item
  const existing = conflict.existing
  const head =
    conflict.kind === 'exact'
      ? '이미 등록된 이름입니다'
      : '자모가 분리된 형태(NFD)로 같은 이름이 등록되어 있습니다. 화면에는 같아 보이지만 입력으로는 검색되지 않습니다'
  const cards = existing.map((entry) =>
    h(
      'div',
      { className: 'existing' },
      entry.url || info?.url ? h('img', { src: entry.url ?? info.url, alt: '' }) : h('div', { className: 'noimg' }, '?'),
      h(
        'div',
        { className: 'existing-meta' },
        h('strong', {}, `:${entry.name}:`),
        entry.aliasOf ? h('span', {}, `:${entry.aliasOf}:의 별칭`) : null,
        entry.normalized ? null : h('span', { className: 'warn' }, 'NFD 이름'),
        info?.loading ? h('span', {}, '등록 정보 확인 중') : null,
        info?.author ? h('span', {}, `등록: ${info.author}${info.createdAt ? `, ${info.createdAt.toLocaleDateString('ko-KR')}` : ''}`) : null,
      ),
    ),
  )
  const versus = h(
    'div',
    { className: 'versus' },
    h('div', { className: 'existing new' }, h('img', { src: item.preview, alt: '' }), h('div', { className: 'existing-meta' }, h('strong', {}, '새 이미지'), h('span', {}, item.file.name))),
    h('span', { className: 'arrow' }, 'vs'),
    cards,
  )
  const actions = h('div', { className: 'actions' })
  actions.append(
    h(
      'button',
      {
        type: 'button',
        onclick: () => {
          const input = document.querySelector(`[data-name-input="${item.id}"]`)
          input?.focus()
          input?.select()
        },
      },
      '이름 변경',
    ),
  )
  if (canReplace(item)) {
    actions.append(
      h(
        'button',
        {
          type: 'button',
          className: item.decision === 'replace' ? 'danger on' : 'danger',
          onclick: () => {
            item.decision = item.decision === 'replace' ? null : 'replace'
            evaluateAll()
          },
        },
        item.decision === 'replace' ? '삭제 후 등록 취소' : '삭제 후 등록',
      ),
    )
  }
  actions.append(
    h(
      'button',
      {
        type: 'button',
        onclick: () => {
          item.status = 'skipped'
          render()
        },
      },
      '건너뛰기',
    ),
  )
  const guide = item.deleteDenied
    ? h('p', { className: 'guide' }, '기존 이모지를 삭제할 권한이 없습니다. 이름을 변경해 등록만 할 수 있습니다.')
    : info && info.canDelete === null
      ? h('p', { className: 'guide' }, '삭제 권한을 확인하지 못했습니다. 삭제 후 등록이 거절되면 이름을 변경해 등록하십시오.')
      : null
  return h('div', { className: 'conflict' }, h('p', { className: 'conflict-head' }, head), versus, guide, actions)
}

function row(item) {
  const sizeNote = item.file.size > MAX_IMAGE_BYTES ? h('span', { className: 'warn' }, `${Math.round(item.file.size / 1024)}KB, 128KB를 넘어 Slack이 크기를 줄입니다`) : null
  const locked = item.status === 'uploading' || item.status === 'done'
  const input = h('input', {
    type: 'text',
    value: item.name,
    disabled: locked || state.running,
    'data-name-input': item.id,
    spellcheck: 'false',
    oninput: (event) => {
      item.name = event.target.value
    },
    onchange: (event) => {
      item.name = cleanName(event.target.value)
      if (item.status === 'skipped' || item.status === 'failed') item.status = 'pending'
      evaluateAll()
    },
    onkeydown: (event) => {
      if (event.key === 'Enter') event.target.blur()
    },
  })
  return h(
    'li',
    { className: `item item-${item.status}` },
    h(
      'div',
      { className: 'item-main' },
      h('img', { className: 'thumb', src: item.preview, alt: '' }),
      h('div', { className: 'name' }, h('span', { className: 'colon' }, ':'), input, h('span', { className: 'colon' }, ':')),
      statusBadge(item),
      h(
        'button',
        {
          type: 'button',
          className: 'ghost',
          disabled: item.status === 'uploading' || state.running,
          onclick: () => {
            URL.revokeObjectURL(item.preview)
            state.items = state.items.filter((other) => other !== item)
            evaluateAll()
          },
        },
        '제외',
      ),
    ),
    item.problem ? h('p', { className: 'error' }, item.problem) : null,
    item.status === 'duplicate' ? h('p', { className: 'error' }, '같은 이름의 파일이 목록에 또 있습니다. 하나의 이름을 변경하십시오.') : null,
    item.message ? h('p', { className: item.status === 'failed' ? 'error' : 'note' }, item.message) : null,
    sizeNote,
    conflictPanel(item),
  )
}

function render() {
  const list = $('items')
  const focused = document.activeElement?.dataset?.nameInput
  const caret = focused ? [document.activeElement.selectionStart, document.activeElement.selectionEnd] : null
  list.replaceChildren(...state.items.map(row))
  if (focused) {
    const input = document.querySelector(`[data-name-input="${focused}"]`)
    if (input && !input.disabled) {
      input.focus()
      input.setSelectionRange(caret[0], caret[1])
    }
  }
  const count = (status) => state.items.filter((item) => item.status === status).length
  const ready = count('ready')
  const replace = state.items.filter((item) => item.status === 'ready' && item.decision === 'replace').length
  $('summary').textContent =
    state.items.length === 0
      ? ''
      : `전체 ${state.items.length}개: 등록 대기 ${ready}개(삭제 후 등록 ${replace}개), 중복 ${count('conflict')}개, 확인 필요 ${count('invalid') + count('duplicate')}개, 완료 ${count('done')}개, 실패 ${count('failed')}개`
  $('start').disabled = state.running || !state.session || ready === 0
  $('start').textContent = state.running ? '등록 중' : ready > 0 ? `${ready}개 등록` : '등록'
  $('clear').disabled = state.running || state.items.length === 0
}

async function withRetry(work) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await work()
    } catch (error) {
      if (error instanceof SlackApiError && error.code === 'ratelimited' && attempt < MAX_RETRY) {
        await sleep(Math.max(1, error.retryAfter) * 1000)
        continue
      }
      throw error
    }
  }
}

async function registerOne(item) {
  const session = state.session
  item.status = 'uploading'
  item.message = ''
  render()
  if (item.decision === 'replace') {
    for (const entry of item.conflict.existing) {
      try {
        await withRetry(() => session.remove(entry.name))
      } catch (error) {
        if (error instanceof SlackApiError && deniedError(error.code)) {
          item.deleteDenied = true
          item.decision = null
          item.status = 'conflict'
          return
        }
        throw error
      }
      delete state.emoji[entry.name]
      await sleep(STEP_GAP_MS)
    }
  }
  await withRetry(() => session.add(item.name, item.file))
  state.emoji[item.name] = item.preview
  item.status = 'done'
  item.decision = null
  item.message = item.conflict ? '기존 이모지를 삭제하고 등록했습니다' : ''
}

async function start() {
  const queue = state.items.filter((item) => item.status === 'ready')
  if (queue.length === 0 || !state.session) return
  const replacing = queue.filter((item) => item.decision === 'replace')
  if (replacing.length > 0) {
    const names = replacing.flatMap((item) => item.conflict.existing.map((entry) => `:${entry.name}:`)).join(', ')
    const ok = window.confirm(`기존 이모지 ${names}을(를) 삭제하고 새 이미지로 등록합니다. 삭제한 이모지는 되돌릴 수 없습니다. 진행하시겠습니까?`)
    if (!ok) return
  }
  state.running = true
  render()
  try {
    for (const item of queue) {
      if (item.status !== 'ready') continue
      try {
        await registerOne(item)
      } catch (error) {
        if (error instanceof SlackLoginError) {
          item.status = 'failed'
          item.message = 'Slack 로그인이 풀렸습니다. 다시 연결한 뒤 시도하십시오.'
          setConnection(error.message, 'error')
          break
        }
        item.status = 'failed'
        item.message = error instanceof SlackApiError ? slackErrorText(error.code) : `등록하지 못했습니다: ${error.message}`
      }
      render()
      await sleep(STEP_GAP_MS)
    }
  } finally {
    state.running = false
    try {
      await refreshEmoji()
    } catch {
      state.index = indexExisting(state.emoji)
    }
    evaluateAll()
  }
}

function bindDrop() {
  const zone = $('drop')
  zone.addEventListener('dragover', (event) => {
    event.preventDefault()
    zone.classList.add('over')
  })
  zone.addEventListener('dragleave', () => zone.classList.remove('over'))
  zone.addEventListener('drop', async (event) => {
    event.preventDefault()
    zone.classList.remove('over')
    const files = await droppedFiles(event.dataTransfer)
    addFiles(files)
  })
}

async function droppedFiles(transfer) {
  const entries = [...transfer.items].map((item) => item.webkitGetAsEntry?.()).filter(Boolean)
  if (entries.length === 0) return [...transfer.files]
  const files = []
  const walk = async (entry) => {
    if (entry.isFile) {
      files.push(await new Promise((resolve, reject) => entry.file(resolve, reject)))
      return
    }
    const reader = entry.createReader()
    for (;;) {
      const batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject))
      if (batch.length === 0) break
      for (const child of batch) await walk(child)
    }
  }
  for (const entry of entries) await walk(entry)
  return files
}

function init() {
  void loadWorkspace()
  $('connect').addEventListener('click', () => void connect())
  $('workspace').addEventListener('keydown', (event) => {
    if (event.key === 'Enter') void connect()
  })
  $('login').addEventListener('click', () => window.open($('login').dataset.url, '_blank'))
  $('files').addEventListener('change', (event) => {
    addFiles(event.target.files)
    event.target.value = ''
  })
  $('folder').addEventListener('change', (event) => {
    addFiles(event.target.files)
    event.target.value = ''
  })
  $('start').addEventListener('click', () => void start())
  $('clear').addEventListener('click', () => {
    for (const item of state.items) URL.revokeObjectURL(item.preview)
    state.items = []
    evaluateAll()
  })
  bindDrop()
  render()
}

init()
