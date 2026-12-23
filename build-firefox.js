// Chromium loads this folder as it is. Firefox still supports Manifest V2, whose
// background page stays loaded and can hold a request while it looks up a bang.
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')
const {
  host_permissions,
  optional_host_permissions,
  ...manifest
} = require('./manifest.json')

const dir = path.join(__dirname, 'build', 'firefox')
const zip = path.join(
  __dirname,
  `duckduckgo-bangs-${manifest.version}-firefox.zip`
)

fs.rmSync(dir, { recursive: true, force: true })
fs.rmSync(zip, { force: true })
fs.mkdirSync(dir, { recursive: true })
for (const file of [
  'LICENSE',
  'background.js',
  'icons',
  'options.html',
  'options.js',
]) {
  fs.cpSync(path.join(__dirname, file), path.join(dir, file), {
    recursive: true,
  })
}
fs.writeFileSync(
  path.join(dir, 'manifest.json'),
  JSON.stringify(
    {
      ...manifest,
      manifest_version: 2,
      permissions: [
        'storage',
        'webRequest',
        'webRequestBlocking',
        ...host_permissions,
      ],
      optional_permissions: optional_host_permissions,
      background: { scripts: ['background.js'] },
      browser_specific_settings: {
        gecko: {
          id: 'duckduckgo-bangs-but-faster-and-for-google@magic-sk.local',
          data_collection_permissions: { required: ['none'] },
        },
      },
    },
    null,
    2
  )
)
execFileSync('zip', ['-qrX', zip, '.'], { cwd: dir })
console.log(zip)
