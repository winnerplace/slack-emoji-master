import assert from 'node:assert/strict'
import { test } from 'node:test'
import { batchDuplicates, cleanName, conflictOf, emojiNameOf, indexExisting, nameProblem, workspaceOf } from './core.js'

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
