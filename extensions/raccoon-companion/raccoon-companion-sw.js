// Raccoon Companion MV3 Background Service Worker
// Zero content scripts, zero host permissions, zero network access.

const RACCOON_URL_PATTERN = /^chrome:\/\/raccoon(?:\/.*|\?.*|#.*)?$/i
const PAGE_PATH = 'raccoon-companion.html?mode=page'

function configureSidePanel() {
  if (!chrome.sidePanel?.setPanelBehavior) return
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {
    // SidePanel behavior registration is best-effort on startup.
  })
}

function redirectIfRaccoonUrl(tabId, candidateUrl) {
  if (typeof tabId !== 'number' || typeof candidateUrl !== 'string') return false
  const trimmed = candidateUrl.trim()
  if (!RACCOON_URL_PATTERN.test(trimmed)) return false
  const targetUrl = chrome.runtime.getURL(PAGE_PATH)
  chrome.tabs.update(tabId, { url: targetUrl }).catch(() => {
    // Tab may have closed before redirect completed.
  })
  return true
}

configureSidePanel()

chrome.runtime.onInstalled.addListener(() => {
  configureSidePanel()
})

chrome.runtime.onStartup.addListener(() => {
  configureSidePanel()
})

chrome.tabs.onCreated.addListener((tab) => {
  if (typeof tab.id !== 'number') return
  if (!redirectIfRaccoonUrl(tab.id, tab.pendingUrl)) {
    redirectIfRaccoonUrl(tab.id, tab.url)
  }
})

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (redirectIfRaccoonUrl(tabId, changeInfo.url)) return
  if (redirectIfRaccoonUrl(tabId, tab?.pendingUrl)) return
  if (changeInfo.status === 'loading') {
    redirectIfRaccoonUrl(tabId, tab?.url)
  }
})

// Optional host push hook when service worker is awake: persists latest snapshot
// into in-memory chrome.storage.session so newly opened views render in 0ms.
globalThis.__raccoonCompanionReceive = (envelope) => {
  if (!envelope || typeof envelope !== 'object') return
  if (envelope.kind === 'snapshot' && envelope.snapshot) {
    chrome.storage.session
      .set({
        raccoonSnapshot: envelope.snapshot,
        raccoonSyncedAt: Date.now(),
      })
      .catch(() => {})
  }
}
