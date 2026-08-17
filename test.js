const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

let redirect
let updatedURL
let requestPatterns
const browser = {
  webRequest: {
    onBeforeRequest: {
      addListener(listener, filter, extraInfoSpec) {
        redirect = listener
        requestPatterns = filter.urls
        assert.equal(extraInfoSpec.join(','), 'blocking,requestBody')
      },
    },
  },
}
const chrome = {
  tabs: {
    update(tabId, { url }) {
      assert.equal(tabId, 1)
      updatedURL = url
    },
  },
  webRequest: {
    onHeadersReceived: { addListener() {} },
  },
}

vm.runInNewContext(
  fs.readFileSync(path.join(__dirname, 'background.js'), 'utf8'),
  {
    URL,
    URLSearchParams,
    browser,
    chrome,
    console,
    encodeURIComponent,
    fetch: async () => ({
      json: async () => [
        {
          t: 'gmaps',
          u: 'https://www.google.com/maps?q={{{s}}}',
        },
        {
          t: 'w',
          u: 'https://en.wikipedia.org/wiki/Special:Search?search={{{s}}}',
        },
      ],
    }),
  }
)

setImmediate(() => {
  assert.ok(requestPatterns.includes('*://*.startpage.com/do/dsearch*'))
  assert.equal(
    redirect({
      method: 'GET',
      url: 'https://www.startpage.com/do/dsearch?q=!gmaps&cat=web&language=english',
    }).redirectUrl,
    'https://www.google.com/maps?q='
  )
  assert.equal(
    redirect({
      method: 'POST',
      requestBody: { formData: { query: ['!w red panda'] } },
      tabId: 1,
      url: 'https://www.startpage.com/sp/search',
    }).cancel,
    true
  )
  assert.equal(
    updatedURL,
    'https://en.wikipedia.org/wiki/Special:Search?search=red%20panda'
  )
  assert.equal(
    redirect({ url: 'https://www.google.com/search?q=no%20bang' }).cancel,
    false
  )
  console.log('ok')
})
