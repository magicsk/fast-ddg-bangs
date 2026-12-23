const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const vm = require('node:vm')

const source = fs.readFileSync(path.join(__dirname, 'background.js'), 'utf8')
const { permissions } = require('./manifest.json')

const youtube = 'https://www.youtube.com/results?search_query='
const wikipedia = 'https://en.wikipedia.org/wiki/Special:Search?search='
const bangs = [
  { t: 'yt', r: 9, u: `${youtube}{{{s}}}` },
  { t: 'w', r: 8, u: `${wikipedia}{{{s}}}` },
  { t: 'mw', r: 7, u: 'https://www.merriam-webster.com/dictionary/{{{s}}}' },
  { t: 'boost', r: 6, u: '/?q={{{s}}}+site:boost.org' },
  { t: 'twice', r: 5, u: 'https://example.com/{{{s}}}?q={{{s}}}' },
  { t: 'gm', r: 4, u: 'https://google.com/maps/place/{{{s}}}' },
  { t: 'averylongname', r: 3, u: 'https://example.com/?q={{{s}}}' },
]
const saved = Object.fromEntries(bangs.map(({ t, u }) => [`!${t}`, u]))

// `tab` is what Chromium reports about the tab while the redirect is prepared.
function load({
  firefox,
  refuseRules,
  stored = { bangs: saved },
  tab = { pendingUrl: 'x' },
}) {
  const events = { downloads: 0 }
  const event = (name) => ({
    addListener: (listener, filter, options) => {
      ;(events[name] ??= []).push({ listener, options })
    },
  })
  const api = {
    declarativeNetRequest: {
      isRegexSupported: async ({ regex }) => ({
        isSupported: !regex.includes('averylongname'),
      }),
      updateDynamicRules: async (update) => {
        if (refuseRules) throw new Error('Internal error')
        events.rules = update
      },
    },
    runtime: {
      getManifest: () => ({
        permissions: firefox
          ? [...permissions, 'webRequestBlocking']
          : permissions,
      }),
      onInstalled: event('onInstalled'),
      onStartup: event('onStartup'),
    },
    scripting: {
      executeScript: async (script) => {
        if (tab.isErrorPage) throw new Error('Frame is showing error page')
        events.script = script
      },
    },
    storage: {
      local: {
        get: async (key) => ({ [key]: stored[key] }),
        set: async (values) => Object.assign(stored, values),
      },
    },
    tabs: {
      get: async () => tab,
      update: (tabId, { url }) => (events.updated = [tabId, url]),
    },
    webRequest: {
      onBeforeRedirect: event('onBeforeRedirect'),
      onBeforeRequest: event('onBeforeRequest'),
      onBeforeSendHeaders: event('onBeforeSendHeaders'),
      onErrorOccurred: event('onErrorOccurred'),
    },
  }
  vm.runInNewContext(source, {
    [firefox ? 'browser' : 'chrome']: api,
    URL,
    console,
    fetch: async () => {
      events.downloads++
      return { ok: true, json: async () => bangs }
    },
  })
  const send = (name) => async (url, formData, extra) => {
    const method = formData ? 'POST' : 'GET'
    for (const { listener } of events[name]) {
      const request = { method, requestBody: { formData }, requestId: '1' }
      const result = await listener({ ...request, tabId: 1, url, ...extra })
      if (result) return result
    }
  }
  return { events, search: send('onBeforeRequest'), send, stored }
}

test('Firefox redirects a bang anywhere in the search', async () => {
  const { search, events } = load({ firefox: true, stored: {} })
  await events.onInstalled[0].listener({ reason: 'install' })
  const google = 'https://www.google.com/search?num=10&q='
  const redirects = {
    '%21yt+painting+3d+prints': `${youtube}painting%203d%20prints`,
    'painting+3d+prints+%21yt': `${youtube}painting%203d%20prints`,
    'painting+!yt+3d+prints': `${youtube}painting%203d%20prints`,
    'wow!+%21important+%21w+css': `${wikipedia}wow!%20!important%20css`,
    'constructor+%21yt': `${youtube}constructor`,
    '%21yt': youtube,
    '%21boost+asio': 'https://duckduckgo.com/?q=asio+site:boost.org',
    '%21twice+a+b': 'https://example.com/a%20b?q=a%20b',
  }
  for (const [query, redirectUrl] of Object.entries(redirects)) {
    assert.equal((await search(google + query))?.redirectUrl, redirectUrl)
  }
  for (const query of ['no+bang', 'wow%21', '%21', '%21important+css', '']) {
    assert.equal(await search(google + query), undefined)
  }
  assert.equal(
    await search('https://www.google.com/maps?q=%21yt+x'),
    undefined
  )
  assert.equal(events.rules, undefined)
})

test('a POST search is canceled and opens the target', async () => {
  const { search, events } = load({ firefox: true })
  const result = await search('https://www.startpage.com/sp/search', {
    query: ['!w red panda'],
  })
  assert.equal(result.cancel, true)
  assert.deepEqual(events.updated, [1, `${wikipedia}red%20panda`])
})

test('a POST search uses the submitted text, not the address', async () => {
  const stored = {
    bangs: saved,
    searchUrls: ['https://search.example.com/find?q=%s'],
  }
  const { search, events } = load({ firefox: true, stored })
  const page = 'https://search.example.com/find?q='
  await search(`${page}red`, { q: ['blue !yt'] })
  assert.deepEqual(events.updated, [1, `${youtube}blue`])
  assert.equal(await search(`${page}red+%21yt`, { q: ['blue'] }), undefined)
})

test('custom search engines match by address and parameter', async () => {
  const { search } = load({
    firefox: true,
    stored: {
      bangs: saved,
      searchUrls: [
        'https://search.example.com/find?lang=en&text=%s',
        'https://www.google.com/search?tbm=isch&as_q=%s',
      ],
    },
  })
  const site = 'https://search.example.com'
  const target = `${wikipedia}red%20panda`
  assert.equal(
    (await search(`${site}/find?text=red+panda+%21w`)).redirectUrl,
    target
  )
  assert.equal(
    (await search(`${site}/find`, { text: ['!w red panda'] })).cancel,
    true
  )
  assert.equal(
    (await search('https://www.google.com/search?as_q=red+panda+%21w'))
      .redirectUrl,
    target
  )
  for (const url of [
    `${site}/find?q=%21w+red+panda`,
    `${site}/other?text=%21w+red+panda`,
    'http://search.example.com/find?text=%21w+red+panda',
  ]) {
    assert.equal(await search(url), undefined)
  }
})

test('Chromium uses rules where it can and the listener elsewhere', async () => {
  const { events, send } = load({ firefox: false })
  await events.onInstalled[0].listener({ reason: 'install' })

  const { addRules, removeRuleIds } = events.rules
  assert.equal(removeRuleIds.length, 1000)
  assert.equal(addRules.length, bangs.length - 1)
  const redirect = (url) => {
    const matches = addRules.filter(({ condition }) =>
      new RegExp(condition.regexFilter).test(url)
    )
    assert.ok(matches.length < 2)
    if (!matches.length) return
    const [{ action, condition }] = matches
    return url.replace(
      new RegExp(condition.regexFilter),
      action.redirect.regexSubstitution.replaceAll(/\\(\d)/g, '$$$1')
    )
  }
  const google = 'https://www.google.sk/search'
  const dictionary = 'https://www.merriam-webster.com/dictionary/'
  for (const [url, target] of [
    [`${google}?q=%21yt+3d+prints&num=10&oq=%21yt+3d`, `${youtube}3d+prints`],
    [`${google}?hl=en&q=3d+prints+!yt#ip=1`, `${youtube}3d+prints`],
    [`${google}?q=100%25+%22a%22+%21yt`, `${youtube}100%25+%22a%22`],
    ['https://search.example.com/search?q=cats+%21yt', `${youtube}cats`],
    ['https://duckduckgo.com/?t=h_&q=cats+%21yt&ia=web', `${youtube}cats`],
    [`${google}?q=%21boost+asio`, 'https://duckduckgo.com/?q=asio+site:boost.org'],
    [`${google}?q=%21gm+red+panda`, 'https://google.com/maps/place/red+panda'],
    [`${google}?q=%21gm+red%C2%A0panda`, undefined],
    // Other paths need spaces encoded, and none at the ends.
    [`${google}?q=%21mw+panda`, `${dictionary}panda`],
    [`${google}?q=%21mw+red+panda`, undefined],
    [`${google}?q=%21mw%20%20panda`, undefined],
    [`${google}?q=panda%C2%A0+%21mw`, undefined],
    // A link can leave these as they are, but in a path they need encoding.
    [`${google}?q=!mw%20and/or`, undefined],
    [`${google}?q=!mw%20who?`, undefined],
    [`${google}?q=!mw%20docs\\dir`, undefined],
    // The first bang wins.
    [`${google}?q=%21yt+cats+%21mw`, `${youtube}cats+%21mw`],
    [`${google}?q=cats+%21w+dogs+%21yt`, undefined],
    [`${google}?q=!mw+cats+%21yt`, undefined],
    [`${google}?q=%21ytx+cats`, undefined],
    [`${google}?q=cats&oq=%21yt+cats`, undefined],
    ['https://www.google.com/maps?q=%21yt+cats', undefined],
    ['https://drive.google.com/drive/search?q=%21yt+cats', undefined],
  ]) {
    assert.equal(redirect(url), target)
  }

  // Requests that a rule redirects also reach onBeforeRequest.
  await send('onBeforeRequest')(`${google}?q=%21mw+red+panda`)
  assert.equal(events.updated, undefined)
  await send('onBeforeSendHeaders')(`${google}?q=%21mw+red+panda`)
  assert.deepEqual(events.updated, [1, `${dictionary}red%20panda`])
})

test('Chromium opens the target when a page blocks the redirect', async () => {
  const { events, send } = load({ firefox: false })
  // A rule also matches here, where the listener finds no search engine.
  const url = 'https://search.example.com/?q=cats+%21yt'
  const redirectUrl = `${youtube}cats`
  // Any other failed search, such as one the user stopped.
  await send('onErrorOccurred')(url)
  // A redirect by the search engine.
  await send('onBeforeRedirect')(url, undefined, {
    ip: '192.0.2.1',
    redirectUrl,
  })
  await send('onErrorOccurred')(url)
  // A redirect by the browser that wasn't blocked.
  await send('onBeforeRedirect')(url, undefined, { redirectUrl })
  await send('onBeforeSendHeaders')(url)
  await send('onErrorOccurred')(url)
  assert.equal(events.updated, undefined)

  await send('onBeforeRedirect')(url, undefined, { redirectUrl })
  await send('onErrorOccurred')(url)
  assert.deepEqual(events.updated, [1, redirectUrl])
})

test('Chromium replaces a search page that already opened', async () => {
  const url = 'https://duckduckgo.com/?q=cats+%21yt'
  const run = async (tab) => {
    const { events, send } = load({ firefox: false, tab })
    await send('onBeforeSendHeaders')(url)
    return events
  }
  const opened = await run({ url })
  assert.equal(opened.updated, undefined)
  assert.deepEqual([...opened.script.args], [`${youtube}cats`])

  for (const tab of [
    { pendingUrl: url, url },
    // The search engine moved to another address.
    { url: 'https://duckduckgo.com/results/1345' },
    // It couldn't be reached. Its error page may not have an address.
    {},
    { url, isErrorPage: true },
  ]) {
    const { script, updated } = await run(tab)
    assert.equal(script, undefined)
    assert.deepEqual(updated, [1, `${youtube}cats`])
  }
})

test('a search never waits for the list to download', async () => {
  const url = 'https://www.google.com/search?q=%21yt+cats'
  const { events, search } = load({ firefox: true, stored: {} })
  assert.equal(await search(url), undefined)
  assert.equal(events.downloads, 1)
  await new Promise(setImmediate)
  assert.equal((await search(url)).redirectUrl, `${youtube}cats`)
})

test('the list is refreshed weekly at browser start', async () => {
  const day = 24 * 60 * 60 * 1000
  const searchUrls = ['https://search.example.com/search?q=%s']
  for (const [age, downloads] of [
    [6 * day, 0],
    [8 * day, 1],
  ]) {
    const stored = {
      bangs: { '!gone': 'x' },
      searchUrls,
      updatedAt: Date.now() - age,
    }
    const { events } = load({ firefox: true, stored })
    await events.onStartup[0].listener()
    assert.equal(events.downloads, downloads)
    assert.equal('!gone' in stored.bangs, downloads === 0)
    assert.equal(stored.searchUrls, searchUrls)
  }
})

test('a failed rule update keeps the list and is repeated', async () => {
  const stored = { bangs: {}, updatedAt: Date.now() }
  const { events } = load({ firefox: false, refuseRules: true, stored })
  await assert.rejects(events.onInstalled[0].listener({ reason: 'update' }))
  assert.ok('!yt' in stored.bangs)
  await assert.rejects(events.onStartup[0].listener())
  assert.equal(events.downloads, 2)
})
