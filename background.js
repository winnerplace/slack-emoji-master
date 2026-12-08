const MENU_ID = 'add-slack-emoji'
const PAGE = 'bulk.html'

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: MENU_ID, title: 'Slack 이모지로 추가', contexts: ['image'] })
  })
})

chrome.action.onClicked.addListener(() => {
  void chrome.tabs.create({ url: chrome.runtime.getURL(PAGE) })
})

async function readInPage(tab, info) {
  if (!tab?.id) return null
  try {
    const [result] = await chrome.scripting.executeScript({
      target: { tabId: tab.id, ...(info.frameId ? { frameIds: [info.frameId] } : {}) },
      args: [info.srcUrl],
      func: async (src) => {
        const blob = await (await fetch(src)).blob()
        return await new Promise((resolve, reject) => {
          const reader = new FileReader()
          reader.onload = () => resolve(reader.result)
          reader.onerror = () => reject(reader.error)
          reader.readAsDataURL(blob)
        })
      },
    })
    return typeof result?.result === 'string' ? result.result : null
  } catch {
    return null
  }
}

function openPanel(tab) {
  if (!chrome.sidePanel?.open || !tab?.windowId) return Promise.resolve(false)
  return chrome.sidePanel.open({ windowId: tab.windowId }).then(
    () => true,
    () => false,
  )
}

async function handOff(id, panel) {
  try {
    const reply = await chrome.runtime.sendMessage({ type: 'pending', id, panel })
    return reply?.ok === true
  } catch {
    return false
  }
}

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId !== MENU_ID || !info.srcUrl) return
  const opening = openPanel(tab)
  const dataUrl = await readInPage(tab, info)
  const id = crypto.randomUUID()
  await chrome.storage.session.set({ [`pending:${id}`]: { src: info.srcUrl, dataUrl, pageUrl: info.pageUrl ?? '' } })
  const panel = await opening
  if (await handOff(id, panel)) return
  if (panel) return
  await chrome.tabs.create({ url: chrome.runtime.getURL(`${PAGE}?pending=${id}`) })
})
