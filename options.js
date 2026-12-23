const api = globalThis.browser ?? chrome
const form = document.querySelector('form')
const input = document.querySelector('input')
const error = document.querySelector('#error')
const list = document.querySelector('ul')

// Host permissions ignore the path, and Firefox rejects a port.
const permissionFor = (searchUrl) => ({
  origins: [`*://${new URL(searchUrl).hostname}/*`],
})

async function getSearchUrls() {
  const { searchUrls = [] } = await api.storage.local.get('searchUrls')
  return searchUrls
}

function parseSearchUrl(text) {
  if (!URL.canParse(text) || !/^https?:$/.test(new URL(text).protocol)) {
    throw new Error('Enter a full address that starts with https:// or http://')
  }
  const url = new URL(text)
  if (![...url.searchParams.values()].includes('%s')) {
    throw new Error('Put %s in place of the search text, as in ?q=%s')
  }
  return url.href
}

async function render() {
  const searchUrls = await getSearchUrls()
  list.replaceChildren(
    ...searchUrls.map((searchUrl) => {
      const item = document.createElement('li')
      const address = document.createElement('code')
      const button = document.createElement('button')
      address.textContent = searchUrl
      button.textContent = 'Remove'
      button.setAttribute('aria-label', `Remove ${searchUrl}`)
      button.addEventListener('click', () => remove(searchUrl))
      item.append(address, button)
      return item
    })
  )
}

async function add() {
  const searchUrl = parseSearchUrl(input.value.trim())
  // The browser only shows this prompt if nothing is awaited after the click.
  if (!(await api.permissions.request(permissionFor(searchUrl)))) {
    throw new Error('!bangs need access to this site to work there')
  }
  const searchUrls = new Set(await getSearchUrls()).add(searchUrl)
  await api.storage.local.set({ searchUrls: [...searchUrls] })
  form.reset()
  await render()
}

async function remove(searchUrl) {
  const searchUrls = (await getSearchUrls()).filter((url) => url !== searchUrl)
  await api.storage.local.set({ searchUrls })
  await render()
  input.focus()
  const { hostname } = new URL(searchUrl)
  if (!searchUrls.some((url) => new URL(url).hostname === hostname)) {
    await api.permissions.remove(permissionFor(searchUrl))
  }
}

form.addEventListener('submit', (event) => {
  event.preventDefault()
  error.textContent = ''
  add().catch(({ message }) => {
    error.textContent = message
  })
})

render()
