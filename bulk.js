import {
  batchDuplicates,
  cleanName,
  conflictOf,
  deniedError,
  emojiNameFromUrl,
  emojiNameOf,
  indexExisting,
  isImageFile,
  nameProblem,
  networkErrorText,
  publicImageUrl,
  slackErrorText,
  workspaceOf,
} from './core.js'
import { ConvertError, describeImage, fitToSpec } from './convert.js'
import { SlackApiError, SlackLoginError, openSession } from './slack.js'

const STEP_GAP_MS = 1200
const MAX_RETRY = 3

const state = {
  session: null,
  workspace: '',
  emoji: {},
  index: new Map(),
  items: [],
  running: false,
  nextId: 1,
  filter: 'all',
  showSetup: false,
  connectionTone: '',
  progress: null,
  lastRun: null,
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

function fill(node, ...children) {
  node.replaceChildren(...children.flat().filter((child) => child !== null && child !== undefined && child !== false))
}

const SVG_NS ='http://www.w3.org/2000/svg'
const ICON_SHAPES = {
  check: [['path', { d: 'M5 12l5 5 9-10' }]],
  lock: [
    ['rect', { x: 5, y: 11, width: 14, height: 10, rx: 2 }],
    ['path', { d: 'M8 11V7a4 4 0 0 1 8 0v4' }],
  ],
  retry: [['path', { d: 'M20 12a8 8 0 1 1-2.3-5.7M20 4v5h-5' }]],
  arrow: [['path', { d: 'M5 12h14M13 6l6 6-6 6' }]],
  clock: [
    ['circle', { cx: 12, cy: 12, r: 9 }],
    ['path', { d: 'M12 7v5l3 2' }],
  ],
  info: [
    ['circle', { cx: 12, cy: 12, r: 9 }],
    ['path', { d: 'M12 8v5M12 16h.01' }],
  ],
  spinner: [['path', { d: 'M12 3a9 9 0 1 1-9 9' }]],
}

function icon(name, { label, className = '' } = {}) {
  const svg = document.createElementNS(SVG_NS, 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '2.4')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('class', `icon ${className}`.trim())
  for (const [tag, attrs] of ICON_SHAPES[name]) {
    const shape = document.createElementNS(SVG_NS, tag)
    for (const [key, value] of Object.entries(attrs)) shape.setAttribute(key, String(value))
    svg.append(shape)
  }
  if (label) {
    svg.setAttribute('role', 'img')
    svg.setAttribute('aria-label', label)
  } else {
    svg.setAttribute('aria-hidden', 'true')
  }
  return svg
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
  $('connection-text').textContent = text
  $('connection').dataset.tone = tone
  state.connectionTone = tone
  renderChrome()
}

async function connect() {
  const workspace = workspaceOf($('workspace').value)
  if (!workspace) {
    setConnection('워크스페이스 주소를 확인하십시오. 예: myteam 또는 myteam.slack.com', 'error')
    return
  }
  $('connect').disabled = true
  $('login').hidden = true
  setConnection('연결 중', 'busy')
  try {
    const session = await openSession(workspace)
    state.session = session
    state.workspace = workspace
    await refreshEmoji()
    await saveWorkspace(workspace)
    $('workspace').value = workspace
    state.showSetup = false
    setConnection('', '')
  } catch (error) {
    state.session = null
    if (error instanceof SlackLoginError) {
      setConnection(`${workspace}.slack.com에 로그인되어 있지 않습니다. 로그인한 뒤 다시 연결하십시오.`, 'error')
      $('login').hidden = false
      $('login').dataset.url = `https://${workspace}.slack.com/`
    } else {
      setConnection(networkErrorText(error, navigator.onLine) ?? `연결하지 못했습니다: ${error.message}`, 'error')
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

async function addFiles(fileList, options = {}) {
  const files = [...fileList]
  const images = options.force ? files : files.filter(isImageFile)
  const added = images.map((file) => {
    const item = {
      id: state.nextId++,
      file,
      original: file,
      shape: null,
      square: false,
      fileName: options.source ? '' : file.name,
      preview: URL.createObjectURL(file),
      name: options.name ?? emojiNameOf(file.name),
      source: options.source ?? '',
      spec: '',
      conversion: null,
      unusable: false,
      decision: null,
      conflict: null,
      info: null,
      status: 'converting',
      step: null,
      message: '',
      problem: null,
      deleteDenied: false,
    }
    state.items.push(item)
    return item
  })
  const skipped = files.length - images.length
  $('notice').textContent = skipped > 0 ? `이미지가 아닌 파일 ${skipped}개는 제외했습니다` : ''
  if (added.length > 0) state.filter = 'all'
  render()
  for (const item of added) await prepare(item)
  evaluateAll()
  return added
}

async function prepare(item) {
  try {
    const result = await fitToSpec(item.original, item.name || 'emoji', { square: item.square })
    item.shape = { width: result.before.width, height: result.before.height }
    item.spec = describeImage(result.after)
    URL.revokeObjectURL(item.preview)
    item.file = result.file
    item.preview = URL.createObjectURL(result.file)
    item.conversion = result.changed ? { before: describeImage(result.before), after: item.spec, reasons: result.reasons } : null
    item.unusable = false
    item.message = ''
    item.status = 'pending'
  } catch (error) {
    item.status = 'failed'
    item.unusable = true
    item.message = error instanceof ConvertError ? error.message : '이미지를 읽지 못했습니다'
  }
  render()
}

function evaluateAll() {
  const open = state.items.filter((item) => !['done', 'skipped', 'failed'].includes(item.status) && !item.unusable)
  const duplicated = batchDuplicates(open.map((item) => item.name))
  open.forEach((item, i) => {
    if (item.status === 'uploading' || item.status === 'converting') return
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
  converting: '변환 중',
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

const ATTENTION = ['conflict', 'invalid', 'duplicate']

const GROUPS = [
  { key: 'attention', label: '처리 필요' },
  { key: 'failed', label: '실패' },
  { key: 'ready', label: '등록 대기' },
  { key: 'skipped', label: '건너뜀' },
  { key: 'done', label: '등록 완료' },
]

function groupOf(item) {
  if (ATTENTION.includes(item.status)) return 'attention'
  if (item.status === 'failed' || item.status === 'skipped' || item.status === 'done') return item.status
  return 'ready'
}

function countsOf() {
  const counts = { all: state.items.length, attention: 0, failed: 0, ready: 0, skipped: 0, done: 0 }
  for (const item of state.items) counts[groupOf(item)] += 1
  return counts
}

function statusBadge(item) {
  if (item.status === 'ready' && item.decision === 'replace') return h('span', { className: 'badge badge-replace' }, '삭제 후 등록 대기')
  return h('span', { className: `badge badge-${item.status}` }, STATUS_LABEL[item.status])
}

function focusName(item) {
  const input = document.querySelector(`[data-name-input="${item.id}"]`)
  input?.focus()
  input?.select()
}

function imageOrBlank(src) {
  return src ? h('img', { src, alt: '' }) : h('div', { className: 'noimg', 'aria-hidden': 'true' }, '?')
}

function conflictPanel(item) {
  if (item.status !== 'conflict' && !(item.status === 'ready' && item.decision === 'replace')) return null
  const { conflict, info } = item
  const head =
    conflict.kind === 'exact'
      ? '이미 등록된 이름입니다'
      : '자모가 분리된 형태(NFD)로 같은 이름이 등록되어 있습니다. 화면에는 같아 보이지만 입력으로는 검색되지 않습니다'
  const cards = conflict.existing.map((entry) =>
    h(
      'div',
      { className: 'existing' },
      imageOrBlank(entry.url ?? info?.url),
      h(
        'div',
        { className: 'existing-meta' },
        h('span', { className: 'label' }, '기존 이모지'),
        h('strong', {}, `:${entry.name}:`),
        entry.aliasOf ? h('span', {}, `:${entry.aliasOf}:의 별칭`) : null,
        entry.normalized ? null : h('span', { className: 'nfd' }, 'NFD 이름'),
        info?.loading ? h('span', {}, '등록 정보 확인 중') : null,
        info?.author ? h('span', {}, `등록: ${info.author}${info.createdAt ? `, ${info.createdAt.toLocaleDateString('ko-KR')}` : ''}`) : null,
      ),
    ),
  )
  const versus = h(
    'div',
    { className: 'versus' },
    h(
      'div',
      { className: 'existing new' },
      h('img', { src: item.preview, alt: '' }),
      h('div', { className: 'existing-meta' }, h('span', { className: 'label' }, '새 이미지'), h('strong', {}, item.fileName || `:${item.name}:`)),
    ),
    h('span', { className: 'vs' }, 'vs'),
    cards,
  )
  const guideId = `guide-${item.id}`
  const guideText = item.deleteDenied
    ? '기존 이모지를 삭제할 권한이 없습니다. 이름을 변경해 등록만 할 수 있습니다.'
    : info && info.canDelete === null
      ? '삭제 권한을 확인하지 못했습니다. 삭제 후 등록이 거절되면 이름을 변경해 등록하십시오.'
      : ''
  const replacing = item.decision === 'replace'
  const replaceButton = canReplace(item)
    ? h(
        'button',
        {
          type: 'button',
          className: 'replace',
          'data-focus': `replace-${item.id}`,
          'aria-pressed': String(replacing),
          disabled: state.running,
          onclick: () => {
            item.decision = replacing ? null : 'replace'
            evaluateAll()
          },
        },
        replacing ? icon('check') : null,
        '삭제 후 등록',
      )
    : h('button', { type: 'button', className: 'locked', disabled: true, 'aria-describedby': guideId }, icon('lock'), '삭제 후 등록')
  const choice = h(
    'div',
    { className: 'choice' },
    h('span', { className: 'choice-label', id: `choice-${item.id}` }, '처리 방법'),
    h(
      'div',
      { className: 'row', role: 'group', 'aria-labelledby': `choice-${item.id}` },
      h('button', { type: 'button', disabled: state.running, onclick: () => focusName(item) }, '이름 변경'),
      replaceButton,
      h(
        'button',
        {
          type: 'button',
          disabled: state.running,
          onclick: () => {
            item.status = 'skipped'
            item.decision = null
            item.message = '기존 이모지를 그대로 두었습니다'
            render()
          },
        },
        '건너뛰기',
      ),
    ),
    guideText ? h('p', { className: 'guide', id: guideId }, guideText) : null,
  )
  return h('div', { className: 'conflict' }, h('p', { className: 'conflict-head' }, head), versus, choice)
}

function metaLine(item, errorId) {
  if (item.problem) return h('span', { className: 'meta error', id: errorId }, item.problem)
  if (item.status === 'duplicate') return h('span', { className: 'meta error', id: errorId }, '같은 이름의 파일이 목록에 또 있습니다. 하나의 이름을 변경하십시오.')
  const parts = item.source ? [`가져온 곳: ${item.source}`, item.spec] : [item.fileName, item.spec]
  const text = parts.filter(Boolean).join(', ')
  return text ? h('span', { className: 'meta', title: text }, text) : null
}

async function toggleSquare(item) {
  if (state.running || item.status === 'converting') return
  item.square = !item.square
  item.status = 'converting'
  render()
  await prepare(item)
  evaluateAll()
}

function squareToggle(item) {
  const { shape } = item
  if (!shape || shape.width === shape.height) return null
  return h(
    'button',
    {
      type: 'button',
      className: 'crop',
      'data-focus': `square-${item.id}`,
      'aria-pressed': String(item.square),
      disabled: state.running,
      onclick: () => void toggleSquare(item),
    },
    item.square ? icon('check') : null,
    '정사각형으로 자르기',
  )
}

function conversionLine(item) {
  if (item.status === 'done' || item.status === 'uploading') return null
  const toggle = squareToggle(item)
  if (!item.conversion && !toggle) return null
  const summary = item.conversion
    ? [
        h('span', { className: 'tag' }, '자동 변환'),
        h('span', {}, item.conversion.before),
        icon('arrow'),
        h('strong', {}, item.conversion.after),
        h('span', {}, item.conversion.reasons.join(', ')),
      ]
    : []
  return h('div', { className: 'convert' }, ...summary, toggle)
}

function stepLine(item) {
  if (item.status !== 'uploading' || item.decision !== 'replace') return null
  const removing = item.step === 'remove'
  const stepItem = (label, done, active) =>
    h('li', { className: done ? 'done' : active ? 'active' : '' }, done ? icon('check') : active ? icon('spinner', { className: 'spin' }) : null, label)
  return h(
    'ol',
    { className: 'steps', 'aria-label': '진행 단계' },
    stepItem(`기존 :${item.conflict.existing[0].name}: 삭제`, !removing, removing),
    stepItem('새 이미지 등록', false, !removing),
  )
}

function rowActions(item) {
  if (item.status === 'failed' && !item.unusable) {
    return h('button', { type: 'button', disabled: state.running || !state.session, onclick: () => void retry([item]) }, icon('retry'), '다시 시도')
  }
  if (item.status === 'skipped') {
    return h('button', { type: 'button', disabled: state.running, onclick: () => restore(item) }, '되돌리기')
  }
  return null
}

function row(item) {
  const locked = item.status === 'uploading' || item.status === 'done' || item.status === 'converting' || item.unusable
  const errorId = `err-${item.id}`
  const flagged = Boolean(item.problem) || item.status === 'duplicate'
  const input = h('input', {
    type: 'text',
    value: item.name,
    disabled: locked || state.running,
    'data-name-input': item.id,
    'aria-label': '이모지 이름',
    'aria-invalid': flagged ? 'true' : null,
    'aria-describedby': flagged ? errorId : null,
    spellcheck: 'false',
    oninput: (event) => {
      item.name = event.target.value
    },
    onchange: (event) => {
      item.name = cleanName(event.target.value)
      if ((item.status === 'skipped' || item.status === 'failed') && !item.unusable) {
        item.status = 'pending'
        item.message = ''
      }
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
      h('div', { className: 'name-block' }, h('div', { className: 'name' }, h('span', { className: 'colon' }, ':'), input, h('span', { className: 'colon' }, ':')), metaLine(item, errorId)),
      statusBadge(item),
      rowActions(item),
      item.status === 'uploading'
        ? null
        : h(
            'button',
            {
              type: 'button',
              className: 'ghost',
              disabled: state.running,
              'aria-label': `:${item.name}: 목록에서 제외`,
              onclick: () => {
                URL.revokeObjectURL(item.preview)
                state.items = state.items.filter((other) => other !== item)
                evaluateAll()
              },
            },
            '제외',
          ),
    ),
    item.message ? h('p', { className: item.status === 'failed' ? 'detail error' : 'detail' }, item.message) : null,
    conversionLine(item),
    stepLine(item),
    conflictPanel(item),
  )
}

function doneCard(item) {
  return h(
    'li',
    { className: 'item item-done done-card' },
    h('img', { className: 'thumb', src: item.preview, alt: '' }),
    h('div', { className: 'done-name' }, h('span', {}, `:${item.name}:`), item.message ? h('span', { className: 'sub small' }, item.message) : null),
    icon('check', { label: '등록 완료' }),
  )
}

function renderFilters(counts) {
  if (counts[state.filter] === 0) state.filter = 'all'
  const chips = [{ key: 'all', label: '전체' }, ...GROUPS].filter((chip) => chip.key === 'all' || counts[chip.key] > 0)
  $('filters').replaceChildren(
    ...chips.map((chip) =>
      h(
        'button',
        {
          type: 'button',
          className: chip.key === 'attention' ? 'attention' : '',
          'data-focus': `filter-${chip.key}`,
          'aria-pressed': String(state.filter === chip.key),
          onclick: () => {
            state.filter = chip.key
            render()
          },
        },
        `${chip.label} ${counts[chip.key]}`,
      ),
    ),
  )
}

function renderGroups() {
  const groups = GROUPS.map((group) => ({ ...group, items: state.items.filter((item) => groupOf(item) === group.key) })).filter((group) => group.items.length > 0)
  const visible = state.filter === 'all' ? groups : groups.filter((group) => group.key === state.filter)
  $('groups').replaceChildren(
    ...visible.map((group) => {
      if (group.key === 'attention' && state.running) {
        return h('div', { className: 'excluded' }, icon('info'), h('span', {}, `처리 필요 ${group.items.length}개는 이번 등록에서 제외했습니다. 등록이 끝나면 다시 표시합니다.`))
      }
      const done = group.key === 'done'
      return h(
        'section',
        { className: `group group-${group.key}`, 'aria-label': group.label },
        h('h2', { className: 'group-title' }, group.label, h('span', {}, String(group.items.length))),
        h('ul', { className: done ? 'items compact' : 'items' }, group.items.map(done ? doneCard : row)),
      )
    }),
  )
}

function remainingSeconds(wait) {
  return Math.max(0, Math.ceil((wait.until - Date.now()) / 1000))
}

function renderProgress() {
  const panel = $('progress')
  const progress = state.progress
  panel.hidden = !progress
  if (!progress) return
  const { total, finished, current, wait } = progress
  const percent = total === 0 ? 0 : Math.round((finished / total) * 100)
  const detail = wait
    ? h('div', { className: 'wait' }, icon('clock'), h('span', {}, h('strong', {}, `:${wait.name}: `), `요청이 많아 잠시 뒤 다시 시도합니다. ${remainingSeconds(wait)}초 남음 (재시도 ${wait.attempt}/${MAX_RETRY})`))
    : current
      ? h('p', { className: 'sub small' }, `:${current.name}: ${current.step === 'remove' ? '기존 이모지 삭제 중' : '등록 중'}`)
      : null
  fill(
    panel,
    h('div', { className: 'panel-head' }, h('h2', {}, '등록 중 ', h('em', {}, `${finished} / ${total}`)), h('span', { className: 'sub small' }, '이 탭을 닫으면 남은 항목은 등록되지 않습니다')),
    h('div', { className: 'meter', role: 'progressbar', 'aria-label': '등록 진행률', 'aria-valuemin': 0, 'aria-valuemax': total, 'aria-valuenow': finished }, h('div', { style: `width: ${percent}%` })),
    detail,
  )
}

function renderResult(counts) {
  const panel = $('result')
  const run = state.lastRun
  panel.hidden = !run || state.running || state.items.length === 0
  if (panel.hidden) return
  const heading =
    run.done === 0 && run.failed === 0
      ? '등록한 항목이 없습니다.'
      : run.failed > 0
        ? `${run.done}개를 등록했습니다. ${run.failed}개는 실패했습니다.`
        : `${run.done}개를 등록했습니다.`
  const tile = (key, label) => h('div', { className: `tile tile-${key}` }, h('span', {}, label), h('strong', {}, String(counts[key])))
  fill(
    panel,
    h(
      'div',
      { className: 'panel-head' },
      h('h2', {}, heading),
      h(
        'button',
        {
          type: 'button',
          className: 'ghost',
          onclick: () => {
            state.lastRun = null
            render()
          },
        },
        '닫기',
      ),
    ),
    run.interrupted ? h('p', { className: 'guide' }, 'Slack 로그인이 풀려 남은 항목은 등록하지 않았습니다. 다시 연결한 뒤 등록하십시오.') : null,
    h('div', { className: 'tiles' }, tile('done', '등록 완료'), tile('failed', '실패'), tile('skipped', '건너뜀'), tile('attention', '처리 필요')),
    counts.attention > 0
      ? h(
          'div',
          { className: 'leftover' },
          h('span', {}, h('strong', {}, `처리 필요 ${counts.attention}개`), '가 목록에 남아 있습니다'),
          h(
            'button',
            {
              type: 'button',
              onclick: () => {
                state.filter = 'attention'
                render()
              },
            },
            '처리 필요 항목 보기',
          ),
        )
      : null,
  )
}

function renderBar(counts) {
  const ready = state.items.filter((item) => item.status === 'ready').length
  const replace = state.items.filter((item) => item.status === 'ready' && item.decision === 'replace').length
  const converting = state.items.filter((item) => item.status === 'converting').length
  $('bar').hidden = state.items.length === 0
  const summary = $('summary')
  if (state.running) {
    summary.replaceChildren(`등록 중 ${state.progress?.finished ?? 0} / ${state.progress?.total ?? 0}`)
  } else if (ready > 0) {
    fill(summary, `${ready}개 등록 준비됨`, replace > 0 ? h('span', {}, ` (삭제 후 등록 ${replace}개)`) : null)
  } else {
    summary.replaceChildren('등록할 항목이 없습니다')
  }
  $('hint').textContent = state.running
    ? `완료 ${counts.done}개, 남은 항목 ${(state.progress?.total ?? 0) - (state.progress?.finished ?? 0)}개`
    : !state.session
      ? '워크스페이스를 연결해야 등록할 수 있습니다'
      : converting > 0
        ? `변환 중인 ${converting}개는 변환이 끝난 뒤 등록할 수 있습니다`
        : counts.attention > 0
          ? `처리 필요 ${counts.attention}개는 등록하지 않습니다. 이름 중복은 처리 방법을 고르고, 나머지는 이름을 고치십시오.`
          : ''
  $('start').disabled = state.running || !state.session || ready === 0
  $('start').textContent = state.running ? '등록 중' : ready > 0 ? `${ready}개 등록` : '등록'
  $('clear').disabled = state.running || state.items.length === 0
  $('sweep').hidden = state.running || counts.done === 0
  const retryable = retryableItems().length
  $('retry-failed').hidden = state.running || retryable === 0
  $('retry-failed').disabled = !state.session
  $('retry-failed').textContent = `실패 ${retryable}개 다시 시도`
}

function renderChrome() {
  const connected = Boolean(state.session)
  const hasItems = state.items.length > 0
  document.body.toggleAttribute('data-connected', connected)
  document.body.toggleAttribute('data-compact', hasItems)
  $('status').hidden = !connected
  if (connected) {
    $('status-host').textContent = `${state.workspace}.slack.com`
    $('status-meta').textContent = `${state.session.userName}, 사용자 지정 이모지 ${Object.keys(state.emoji).length.toLocaleString('ko-KR')}개`
  }
  $('change').disabled = state.running
  $('setup').hidden = connected && !state.showSetup && state.connectionTone !== 'error'
  $('step3').hidden = hasItems
  $('lead').hidden = hasItems
  $('list').hidden = !hasItems
  $('drop').querySelector('.drop-copy strong').textContent = hasItems ? '이미지를 더 추가하려면 여기에 놓으십시오' : '이미지 파일이나 폴더를 여기에 놓으십시오'
}

function render() {
  const focused = document.activeElement?.dataset?.nameInput
  const focusKey = document.activeElement?.dataset?.focus
  const caret = focused ? [document.activeElement.selectionStart, document.activeElement.selectionEnd] : null
  const counts = countsOf()
  renderChrome()
  renderFilters(counts)
  renderGroups()
  renderProgress()
  renderResult(counts)
  renderBar(counts)
  if (focused) {
    const input = document.querySelector(`[data-name-input="${focused}"]`)
    if (input && !input.disabled) {
      input.focus()
      input.setSelectionRange(caret[0], caret[1])
    }
  } else if (focusKey) {
    document.querySelector(`[data-focus="${focusKey}"]:not(:disabled)`)?.focus()
  }
}

async function waitRetry(item, seconds, attempt) {
  if (state.progress) state.progress.wait = { name: item.name, until: Date.now() + seconds * 1000, attempt }
  renderProgress()
  const timer = setInterval(renderProgress, 1000)
  try {
    await sleep(seconds * 1000)
  } finally {
    clearInterval(timer)
    if (state.progress) state.progress.wait = null
    renderProgress()
  }
}

async function withRetry(item, work) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await work()
    } catch (error) {
      if (error instanceof SlackApiError && error.code === 'ratelimited' && attempt < MAX_RETRY) {
        await waitRetry(item, Math.max(1, error.retryAfter), attempt + 1)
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
  item.step = item.decision === 'replace' ? 'remove' : 'add'
  render()
  if (item.decision === 'replace') {
    for (const entry of item.conflict.existing) {
      try {
        await withRetry(item, () => session.remove(entry.name))
      } catch (error) {
        if (error instanceof SlackApiError && deniedError(error.code)) {
          item.deleteDenied = true
          item.decision = null
          item.step = null
          item.status = 'conflict'
          return
        }
        throw error
      }
      delete state.emoji[entry.name]
      await sleep(STEP_GAP_MS)
    }
    item.step = 'add'
    render()
  }
  await withRetry(item, () => session.add(item.name, item.file))
  state.emoji[item.name] = item.preview
  item.status = 'done'
  item.step = null
  item.decision = null
  item.message = item.conflict ? '기존 이모지를 삭제하고 등록했습니다' : ''
}

function confirmReplace(replacing, total) {
  const dialog = $('confirm')
  const entries = replacing.flatMap((item) => item.conflict.existing.map((entry) => ({ item, entry })))
  $('confirm-title').textContent = `기존 이모지 ${entries.length}개를 삭제하고 등록합니다`
  $('confirm-list').replaceChildren(
    ...entries.map(({ item, entry }) =>
      h(
        'li',
        {},
        h(
          'div',
          { className: 'pair' },
          imageOrBlank(entry.url ?? item.info?.url),
          h(
            'div',
            { className: 'existing-meta' },
            h('s', {}, `:${entry.name}:`),
            entry.normalized ? null : h('span', { className: 'nfd' }, 'NFD 이름'),
            item.info?.author ? h('span', {}, `등록: ${item.info.author}`) : null,
          ),
        ),
        icon('arrow'),
        h('div', { className: 'pair' }, h('img', { src: item.preview, alt: '' }), h('div', { className: 'existing-meta' }, h('strong', {}, `:${item.name}:`), h('span', {}, '새 이미지'))),
      ),
    ),
  )
  $('confirm-total').textContent = `이번 등록은 ${total}개입니다. 새로 등록 ${total - replacing.length}개, 삭제 후 등록 ${replacing.length}개.`
  $('confirm-ok').textContent = `삭제하고 ${total}개 등록`
  dialog.returnValue = ''
  dialog.showModal()
  return new Promise((resolve) => dialog.addEventListener('close', () => resolve(dialog.returnValue === 'ok'), { once: true }))
}

async function start(only) {
  if (state.running || !state.session) return
  const queue = (only ?? state.items).filter((item) => item.status === 'ready')
  if (queue.length === 0) return
  const replacing = queue.filter((item) => item.decision === 'replace')
  if (replacing.length > 0 && !(await confirmReplace(replacing, queue.length))) return
  state.running = true
  state.lastRun = null
  state.progress = { total: queue.length, finished: 0, current: null, wait: null }
  const outcome = { done: 0, failed: 0, interrupted: false }
  render()
  try {
    for (const [index, item] of queue.entries()) {
      if (item.status !== 'ready') {
        state.progress.finished += 1
        continue
      }
      state.progress.current = item
      try {
        await registerOne(item)
        if (item.status === 'done') outcome.done += 1
      } catch (error) {
        item.status = 'failed'
        item.step = null
        outcome.failed += 1
        if (error instanceof SlackLoginError) {
          item.message = 'Slack 로그인이 풀렸습니다. 다시 연결한 뒤 시도하십시오.'
          outcome.interrupted = true
          setConnection(error.message, 'error')
          break
        }
        item.message =
          error instanceof SlackApiError
            ? slackErrorText(error.code)
            : networkErrorText(error, navigator.onLine) ?? `등록하지 못했습니다: ${error.message}`
      }
      state.progress.finished += 1
      state.progress.current = null
      render()
      if (index < queue.length - 1) await sleep(STEP_GAP_MS)
    }
  } finally {
    state.running = false
    state.progress = null
    state.lastRun = outcome
    try {
      await refreshEmoji()
    } catch {
      state.index = indexExisting(state.emoji)
    }
    evaluateAll()
  }
}

function retryableItems() {
  return state.items.filter((item) => item.status === 'failed' && !item.unusable)
}

async function retry(items) {
  for (const item of items) {
    item.status = 'pending'
    item.message = ''
  }
  evaluateAll()
  await start(items)
}

function restore(item) {
  item.status = 'pending'
  item.message = ''
  evaluateAll()
}

function bindDrop() {
  const zone = $('drop')
  let depth = 0
  const carriesFiles = (event) => [...(event.dataTransfer?.types ?? [])].includes('Files')
  document.addEventListener('dragenter', (event) => {
    if (!carriesFiles(event)) return
    depth += 1
    zone.classList.add('over')
  })
  document.addEventListener('dragleave', (event) => {
    if (!carriesFiles(event)) return
    depth = Math.max(0, depth - 1)
    if (depth === 0) zone.classList.remove('over')
  })
  document.addEventListener('dragover', (event) => {
    if (carriesFiles(event)) event.preventDefault()
  })
  document.addEventListener('drop', async (event) => {
    if (!carriesFiles(event)) return
    event.preventDefault()
    depth = 0
    zone.classList.remove('over')
    addFiles(await droppedFiles(event.dataTransfer))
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

function hostOf(url) {
  try {
    return new URL(url).host
  } catch {
    return ''
  }
}

async function fetchImage(src) {
  const url = publicImageUrl(src)
  if (!url) throw new Error('내 기기, 사내망, http(s)가 아닌 주소의 이미지는 가져오지 않습니다')
  const res = await fetch(url, { credentials: 'omit', redirect: 'error' })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return res.blob()
}

async function blobOf(payload) {
  if (typeof payload.dataUrl === 'string' && payload.dataUrl.startsWith('data:')) return (await fetch(payload.dataUrl)).blob()
  return fetchImage(payload.src)
}

const IN_PANEL = new URLSearchParams(location.search).has('panel')
const taking = new Set()
let connecting = null

function ensureConnected() {
  if (state.session || !workspaceOf($('workspace').value)) return Promise.resolve()
  connecting ??= connect().finally(() => {
    connecting = null
  })
  return connecting
}

function focusSelf() {
  if (IN_PANEL) return
  try {
    chrome.tabs.getCurrent((tab) => {
      if (!tab?.id) return
      void chrome.tabs.update(tab.id, { active: true })
      if (tab.windowId) void chrome.windows.update(tab.windowId, { focused: true })
    })
  } catch {
    return
  }
}

async function takePending(id) {
  if (taking.has(id)) return
  taking.add(id)
  const key = `pending:${id}`
  let payload
  try {
    payload = (await chrome.storage.session.get(key))[key]
    await chrome.storage.session.remove(key)
  } catch {
    return
  }
  if (!payload) return
  focusSelf()
  await ensureConnected()
  const name = emojiNameFromUrl(payload.src)
  let blob
  try {
    blob = await blobOf(payload)
  } catch (error) {
    const reason = navigator.onLine === false ? '인터넷 연결이 끊겼습니다' : error.message
    $('notice').textContent = `이미지를 가져오지 못했습니다(${reason}): ${payload.src.slice(0, 120)}`
    return
  }
  const [item] = await addFiles([new File([blob], name, { type: blob.type })], {
    name,
    source: hostOf(payload.pageUrl) || hostOf(payload.src),
    force: true,
  })
  const input = item && document.querySelector(`[data-name-input="${item.id}"]`)
  if (input && !input.disabled) {
    input.scrollIntoView({ block: 'center' })
    input.focus()
    input.select()
  }
}

async function takeAllPending() {
  let stored
  try {
    stored = await chrome.storage.session.get(null)
  } catch {
    return
  }
  for (const key of Object.keys(stored)) {
    if (key.startsWith('pending:')) await takePending(key.slice('pending:'.length))
  }
}

function listenPending() {
  try {
    chrome.runtime.onMessage.addListener((message, _sender, reply) => {
      if (message?.type !== 'pending' || Boolean(message.panel) !== IN_PANEL) return false
      void takePending(message.id)
      reply({ ok: true })
      return false
    })
  } catch {
    return
  }
}

async function init() {
  await loadWorkspace()
  listenPending()
  $('connect').addEventListener('click', () => void connect())
  $('workspace').addEventListener('keydown', (event) => {
    if (event.key === 'Enter') void connect()
  })
  $('login').addEventListener('click', () => window.open($('login').dataset.url, '_blank'))
  $('change').addEventListener('click', () => {
    state.showSetup = !state.showSetup
    render()
    if (state.showSetup) {
      $('workspace').focus()
      $('workspace').select()
    }
  })
  $('pick-files').addEventListener('click', () => $('files').click())
  $('pick-folder').addEventListener('click', () => $('folder').click())
  $('retry-failed').addEventListener('click', () => void retry(retryableItems()))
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
    state.lastRun = null
    evaluateAll()
  })
  $('sweep').addEventListener('click', () => {
    for (const item of state.items) if (item.status === 'done') URL.revokeObjectURL(item.preview)
    state.items = state.items.filter((item) => item.status !== 'done')
    evaluateAll()
  })
  window.addEventListener('beforeunload', (event) => {
    if (state.running) event.preventDefault()
  })
  bindDrop()
  render()
  const pending = new URLSearchParams(location.search).get('pending')
  if (pending) {
    history.replaceState(null, '', location.pathname)
    await takePending(pending)
    return
  }
  await ensureConnected()
  if (IN_PANEL) await takeAllPending()
}

void init()
