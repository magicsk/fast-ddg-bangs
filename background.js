// Both namespaces return promises: `browser` in Firefox, `chrome` in Chromium.
const api = globalThis.browser ?? chrome
const WEEK = 7 * 24 * 60 * 60 * 1000
// Only granted hosts send events, so this doesn't need to list Google's domains.
const BUILT_IN =
  /^https?:\/\/([\w-]+\.)*(duckduckgo\.com\/|google\.[a-z.]+\/search|ecosia\.org\/search|startpage\.com\/(do\/d|sp\/)search)/
// Only Firefox lets an extension hold a request while it looks up the bang.
const canBlock = api.runtime
  .getManifest()
  .permissions.includes('webRequestBlocking')

// Kept while this script stays loaded: always in Firefox, briefly in Chromium.
let bangs

async function getBangs() {
  bangs ??= (await api.storage.local.get('bangs')).bangs
  // Nothing saved yet. Download it for the next search, but don't hold this one.
  if (!bangs) updateBangs()
  return bangs ?? {}
}

async function updateBangs() {
  const response = await fetch('https://duckduckgo.com/bang.js', {
    cache: 'no-cache',
  })
  if (!response.ok) throw new Error(`bang.js: HTTP ${response.status}`)
  const list = await response.json()
  const targets = {}
  for (const { t, u } of list) {
    targets[`!${t}`] = u.startsWith('/') ? `https://duckduckgo.com${u}` : u
  }
  // The date comes last, so that a failed update is repeated at the next start.
  await api.storage.local.set({ bangs: targets, updatedAt: 0 })
  bangs = targets
  if (!canBlock) await updateRules(list, targets)
  await api.storage.local.set({ updatedAt: Date.now() })
}

async function updateOldBangs() {
  const { updatedAt = 0 } = await api.storage.local.get('updatedAt')
  if (Date.now() - updatedAt > WEEK) await updateBangs()
}

// In Chromium the listener below can only start a second navigation. A redirect
// rule changes the first one, without waiting for this worker. The 1,000 rules
// Chromium allows cover 95% of all bang uses and, for single words, another 4%. They
// work on every granted site with an address like "/search?q=" or "/?q=". The
// listener handles whatever no rule matches.
async function updateRules(list, targets) {
  const search = '^https?://[^/]+/(?:search)?\\?(?:.*&)?q='
  const space = '(?:\\+|%20)'
  // Matches to the end, because the rest of the address would be kept.
  const rest = '(?:[&#].*)?$'
  const rules = list
    .map(({ t, r }) => ({ bang: t, uses: r, target: targets[`!${t}`] }))
    .filter(({ bang }) => /^[\w-]+$/.test(bang))
    .filter(({ target }) =>
      /^https?:\/\/[^/?#{\\]+[/?#][^\\]*\{\{\{s\}\}\}[^\\]*$/.test(target)
    )
    .sort((a, b) => b.uses - a.uses)
    .slice(0, 1000)
    .map(({ bang, target }, index) => {
      // The first bang wins, as in findTarget, so no "!" before this one.
      let before = '((?:[^&#!%]|%[^2]|%2[^1])+)'
      let after = '([^&#]+)'
      if (!/^[^?#{]*\?[^#{]*\{\{\{s\}\}\}[^#]*$/.test(target)) {
        // Outside a query string, take only characters that are never encoded. The
        // listener encodes the others. "+" is a space there only on Google Maps.
        const isMaps = target.includes('/maps/place/{{{s}}}')
        before = after = isMaps ? '([\\w.~+-]+)' : '([\\w.~-]+)'
      }
      const name = `(?:!|%21)${bang}`
      return {
        id: index + 1,
        condition: {
          regexFilter: `${search}(?:${before}${space}${name}|${name}${space}${after})${rest}`,
          isUrlFilterCaseSensitive: true,
          resourceTypes: ['main_frame'],
        },
        action: {
          type: 'redirect',
          redirect: {
            regexSubstitution: target.replaceAll('{{{s}}}', '\\1\\2'),
          },
        },
      }
    })
  // Chromium refuses every rule if one pattern is too big, as with a long name.
  const checks = await Promise.all(
    rules.map(({ condition }) =>
      api.declarativeNetRequest.isRegexSupported({
        regex: condition.regexFilter,
        requireCapturing: true,
      })
    )
  )
  await api.declarativeNetRequest.updateDynamicRules({
    // Every number a rule can have, so two updates at once don't clash.
    removeRuleIds: Array.from({ length: 1000 }, (_, index) => index + 1),
    addRules: rules.filter((_, index) => checks[index].isSupported),
  })
}

async function getQuery({ method, requestBody, url }) {
  const { origin, pathname, searchParams } = new URL(url)
  const read = (name) =>
    method === 'POST'
      ? requestBody?.formData?.[name]?.[0]
      : searchParams.get(name)
  const query = BUILT_IN.test(url) && (read('q') || read('query'))
  if (query) return query

  const { searchUrls = [] } = await api.storage.local.get('searchUrls')
  for (const searchUrl of searchUrls) {
    const site = new URL(searchUrl)
    if (site.origin !== origin || site.pathname !== pathname) continue
    for (const [name, value] of site.searchParams) {
      if (value === '%s' && read(name)) return read(name)
    }
  }
}

async function findTarget(query) {
  const words = query.split(/\s+/).filter(Boolean)
  const isBang = (word) => word[0] === '!'
  if (!words.some(isBang)) return

  const targets = await getBangs()
  const index = words.findIndex((word) => isBang(word) && word in targets)
  if (index === -1) return
  const target = targets[words[index]]
  words.splice(index, 1)
  return target.replaceAll('{{{s}}}', encodeURIComponent(words.join(' ')))
}

async function redirect(details) {
  const { method, tabId, url } = details
  const query = await getQuery(details)
  const target = query && (await findTarget(query))
  if (!target) return
  if (canBlock) {
    if (method === 'GET') return { redirectUrl: target }
    api.tabs.update(tabId, { url: target })
    return { cancel: true }
  }

  const openTarget = () => api.tabs.update(tabId, { url: target })
  const tab = await api.tabs.get(tabId)
  if (tab.pendingUrl || tab.url !== url) {
    await openTarget()
  } else {
    // A fast search engine has already opened its page. Replace it, or Back would
    // return to it and redirect again. An error page doesn't run scripts.
    await api.scripting
      .executeScript({
        target: { tabId },
        func: (target) => location.replace(target),
        args: [target],
        injectImmediately: true,
      })
      .catch(openTarget)
  }
}

// Searches without a bang continue without waiting for a lookup.
const onGet = (details) => {
  if (details.method === 'GET' && /!|%21/.test(details.url)) {
    return redirect(details)
  }
}
const onPost = (details) => {
  if (details.method === 'POST') return redirect(details)
}

const { webRequest } = api
const filter = { urls: ['<all_urls>'], types: ['main_frame'] }
const blocking = canBlock ? ['blocking'] : []
webRequest.onBeforeRequest.addListener(onPost, filter, [
  ...blocking,
  'requestBody',
])
if (canBlock) {
  webRequest.onBeforeRequest.addListener(onGet, filter, blocking)
} else {
  // A page can limit where its search form leads, which blocks a rule's redirect.
  // The search then fails before any headers are sent. Only a redirect by the
  // browser itself has no IP address.
  const redirects = new Map()
  webRequest.onBeforeRedirect.addListener(({ ip, redirectUrl, requestId }) => {
    if (!ip) redirects.set(requestId, redirectUrl)
  }, filter)
  webRequest.onErrorOccurred.addListener(({ requestId, tabId }) => {
    const url = redirects.get(requestId)
    if (redirects.delete(requestId)) api.tabs.update(tabId, { url })
  }, filter)

  // onBeforeRequest also reports requests that a rule redirects, which would load
  // the target twice. Those never get as far as sending headers.
  webRequest.onBeforeSendHeaders.addListener((details) => {
    redirects.delete(details.requestId)
    return onGet(details)
  }, filter)
}

api.runtime.onInstalled.addListener(updateBangs)
api.runtime.onStartup.addListener(updateOldBangs)
