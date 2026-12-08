import assert from 'node:assert/strict'
import { test } from 'node:test'
import { cropRect } from './convert.js'
import { batchDuplicates, cleanName, conflictOf, emojiNameOf, indexExisting, nameProblem, networkErrorText, workspaceOf } from './core.js'

const NFD = (text) => text.normalize('NFD')

test('NFD 파일명인 경우 NFC 이름을 만든다', () => {
  const name = emojiNameOf(NFD('루나-기쁨.gif'))
  assert.equal(name, '루나-기쁨')
  assert.equal(name, name.normalize('NFC'))
})

test('파일명의 공백과 콜론과 대문자인 경우 Slack 이름 규칙으로 바꾼다', () => {
  assert.equal(emojiNameOf('Party Parrot:2.png'), 'party-parrot2')
})

test('입력한 이름에 콜론이 붙은 경우 콜론을 떼고 NFC로 바꾼다', () => {
  assert.equal(cleanName(NFD(':루나-화남:')), '루나-화남')
})

test('허용하지 않는 글자가 있는 경우 문제를 알린다', () => {
  assert.equal(nameProblem('루나-기쁨'), null)
  assert.equal(nameProblem('+1'), null)
  assert.notEqual(nameProblem('a.b'), null)
  assert.notEqual(nameProblem(''), null)
})

test('같은 이름이 등록된 경우 exact 충돌을 반환한다', () => {
  const index = indexExisting({ '루나-기쁨': 'https://e/1.gif' })
  const conflict = conflictOf('루나-기쁨', index)
  assert.equal(conflict.kind, 'exact')
  assert.equal(conflict.existing[0].url, 'https://e/1.gif')
})

test('기존 이름이 NFD인 경우 normalized 충돌을 반환한다', () => {
  const index = indexExisting({ [NFD('루나-기쁨')]: 'https://e/1.gif' })
  const conflict = conflictOf('루나-기쁨', index)
  assert.equal(conflict.kind, 'normalized')
  assert.equal(conflict.existing[0].normalized, false)
  assert.equal(conflict.existing[0].name, NFD('루나-기쁨'))
})

test('기존 이름이 별칭인 경우 원본 이미지 주소를 쓴다', () => {
  const index = indexExisting({ party: 'https://e/p.gif', 축하: 'alias:party' })
  const conflict = conflictOf('축하', index)
  assert.equal(conflict.existing[0].aliasOf, 'party')
  assert.equal(conflict.existing[0].url, 'https://e/p.gif')
})

test('등록되지 않은 이름인 경우 null을 반환한다', () => {
  assert.equal(conflictOf('루나-신남', indexExisting({ '루나맥스_최고야': 'x' })), null)
})

test('목록 안에서 NFC 기준으로 이름이 겹치는 경우 두 항목을 모두 표시한다', () => {
  assert.deepEqual([...batchDuplicates(['a', NFD('루나'), 'b', '루나'])].sort(), [1, 3])
})

test('워크스페이스 입력이 주소인 경우 하위 도메인만 꺼낸다', () => {
  assert.equal(workspaceOf('https://myteam.slack.com/customize/emoji'), 'myteam')
  assert.equal(workspaceOf('MyTeam'), 'myteam')
  assert.equal(workspaceOf('bad name'), null)
})

test('파일명에 허용하지 않는 글자가 있는 경우 하이픈으로 바꾼다', async () => {
  const { emojiNameOf } = await import('./core.js')
  assert.equal(emojiNameOf('cat.party (1).gif'), 'cat-party-1')
})

test('이미지 주소인 경우 마지막 경로를 디코드해 이름으로 쓴다', async () => {
  const { emojiNameFromUrl } = await import('./core.js')
  assert.equal(emojiNameFromUrl('https://cdn.example.com/e/%EB%A3%A8%EB%82%98-%EC%B6%95%ED%95%98.gif?v=2'), '루나-축하')
  assert.equal(emojiNameFromUrl('https://cdn.example.com/a/Blob%20Cat.PNG'), 'blob-cat')
})

test('이미지 주소에서 이름을 얻지 못하는 경우 emoji를 쓴다', async () => {
  const { emojiNameFromUrl } = await import('./core.js')
  assert.equal(emojiNameFromUrl('data:image/png;base64,AAAA'), 'emoji')
  assert.equal(emojiNameFromUrl('blob:https://x.com/1234'), 'emoji')
})

test('공개 http(s) 이미지 주소인 경우 그대로 허용한다', async () => {
  const { publicImageUrl } = await import('./core.js')
  assert.equal(publicImageUrl('https://cdn.example.com/a.gif'), 'https://cdn.example.com/a.gif')
  assert.equal(publicImageUrl('http://8.8.8.8/a.png'), 'http://8.8.8.8/a.png')
})

test('내 기기, 사설망, 사내 이름 주소인 경우 null을 반환한다', async () => {
  const { publicImageUrl } = await import('./core.js')
  for (const src of [
    'http://localhost:8080/a.png',
    'http://127.0.0.1/a.png',
    'http://2130706433/a.png',
    'http://10.1.2.3/a.png',
    'http://172.20.0.1/a.png',
    'http://192.168.0.10/a.png',
    'http://169.254.169.254/latest/meta-data',
    'http://[::1]/a.png',
    'http://[fd00::1]/a.png',
    'http://[::ffff:10.0.0.1]/a.png',
    'http://intranet/a.png',
    'http://wiki.corp/a.png',
    'http://printer.local/a.png',
  ]) {
    assert.equal(publicImageUrl(src), null, src)
  }
})

test('http(s)가 아니거나 계정이 붙은 주소인 경우 null을 반환한다', async () => {
  const { publicImageUrl } = await import('./core.js')
  assert.equal(publicImageUrl('file:///etc/passwd'), null)
  assert.equal(publicImageUrl('chrome://settings'), null)
  assert.equal(publicImageUrl('https://user:pw@example.com/a.png'), null)
  assert.equal(publicImageUrl('not a url'), null)
})

test('끝에 점을 붙인 내부 주소인 경우 null을 반환한다', async () => {
  const { publicImageUrl } = await import('./core.js')
  for (const src of ['http://localhost./a.png', 'http://printer.local./a.png', 'http://intranet./a.png']) assert.equal(publicImageUrl(src), null, src)
})

test('IPv4를 품거나 전역 대역이 아닌 IPv6 주소인 경우 null을 반환한다', async () => {
  const { publicImageUrl } = await import('./core.js')
  for (const src of [
    'http://[::a00:1]/a.png',
    'http://[::ffff:7f00:1]/a.png',
    'http://[64:ff9b::a00:1]/a.png',
    'http://[2002:a00:1::]/a.png',
    'http://[2001:0:4136:e378::1]/a.png',
    'http://[2001:db8::1]/a.png',
    'http://[fec0::1]/a.png',
    'http://[fe80::1]/a.png',
    'http://[ff02::1]/a.png',
  ]) {
    assert.equal(publicImageUrl(src), null, src)
  }
})

test('전역 IPv6 주소인 경우 허용한다', async () => {
  const { publicImageUrl } = await import('./core.js')
  assert.equal(publicImageUrl('http://[2606:4700:4700::1111]/a.png'), 'http://[2606:4700:4700::1111]/a.png')
})

test('오프라인인 경우 인터넷 연결이 끊겼다는 안내를 반환한다', () => {
  assert.match(networkErrorText(new TypeError('Failed to fetch'), false), /인터넷 연결이 끊겨/)
})

test('온라인에서 fetch가 실패한 경우 인터넷 연결을 확인하라는 안내를 반환한다', () => {
  assert.match(networkErrorText(new TypeError('Failed to fetch'), true), /인터넷 연결을 확인/)
})

test('요청 시간이 초과된 경우 요청을 중단했다는 안내를 반환한다', () => {
  assert.match(networkErrorText(new DOMException('aborted', 'AbortError'), true), /요청을 중단/)
})

test('네트워크와 무관한 오류인 경우 null을 반환한다', () => {
  assert.equal(networkErrorText(new TypeError('x is undefined'), true), null)
  assert.equal(networkErrorText(new Error('HTTP 500'), true), null)
})

test('가로로 긴 이미지를 정사각형으로 자르는 경우 가운데를 짧은 변 길이로 자른다', () => {
  assert.deepEqual(cropRect(720, 404, true), { x: 158, y: 0, width: 404, height: 404 })
})

test('세로로 긴 이미지를 정사각형으로 자르는 경우 가운데를 짧은 변 길이로 자른다', () => {
  assert.deepEqual(cropRect(100, 300, true), { x: 0, y: 100, width: 100, height: 100 })
})

test('자르기를 끈 경우 원본 전체 영역을 반환한다', () => {
  assert.deepEqual(cropRect(720, 404, false), { x: 0, y: 0, width: 720, height: 404 })
})
