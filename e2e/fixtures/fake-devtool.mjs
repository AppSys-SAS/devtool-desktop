import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import os from 'node:os'
import path from 'node:path'
import { parseArgs } from 'node:util'

const { values } = parseArgs({
  options: {
    'port': { type: 'string' },
    'server-port': { type: 'string' },
    'name': { type: 'string', default: 'fake-devtool' },
    'display-name': { type: 'string' },
    'version': { type: 'string', default: '1.0.0' },
    'slow-start-if': { type: 'string' },
    'ui-url': { type: 'string' },
    'local-url': { type: 'string' },
    'ui-port': { type: 'string' },
    'ui-later': { type: 'string' },
    'ui-page-status': { type: 'string' },
    'tls-cert': { type: 'string' },
    'tls-key': { type: 'string' },
    'theme-color': { type: 'string' },
    'next-theme-color': { type: 'string' }
  },
  allowPositionals: true,
  strict: false
})

const port = Number(values.port ?? values['server-port'])
const name = String(values.name)
const displayName = String(values['display-name'] ?? name)
const stateHome = process.env.XDG_STATE_HOME && path.isAbsolute(process.env.XDG_STATE_HOME) ? process.env.XDG_STATE_HOME : path.join(os.homedir(), '.local', 'state')
const folder = path.join(stateHome, 'appsys', 'devtool', 'instances')
const file = path.join(folder, `${process.pid}.json`)
const startedAt = new Date().toISOString()
let uiUrl = values['ui-url'] ?? `http://127.0.0.1:${port}`
const localUrl = values['local-url'] ?? `http://127.0.0.1:${port}`
const icon = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16" rx="3" fill="#2563eb"/></svg>'

/**
 * Gives the page of the fake devtool. Its script declares the theme color, when given, the way the devtool does: a
 * meta tag it adds and updates, here to the next color on a click of `#change-theme`, along with the color of its
 * sidebar.
 * @returns The HTML.
 */
function page () {
  const themeColors = JSON.stringify([values['theme-color'] ?? null, values['next-theme-color'] ?? null])
  return `<!doctype html><html><head><meta charset="utf-8"><title>${displayName}</title>
<style>body{font-family:system-ui;margin:24px 24px 24px 224px;background:#fff;color:#111}@media (prefers-color-scheme:dark){body{background:#111;color:#eee}}
aside{position:fixed;inset:0 auto 0 0;width:200px;background:var(--sidebar,transparent)}</style>
<script>
const themeColors = ${themeColors}
function setThemeColor (color) {
  let meta = document.head.querySelector('meta[name="theme-color"]')
  if (!meta) {
    meta = document.createElement('meta')
    meta.name = 'theme-color'
    document.head.append(meta)
  }
  meta.content = color
  document.documentElement.style.setProperty('--sidebar', color)
}
if (themeColors[0]) {
  setThemeColor(themeColors[0])
}
</script></head>
<body><aside></aside><h1 id="name">${displayName}</h1><p>pid <span id="pid">${process.pid}</span></p>
<button id="change-theme" onclick="setThemeColor(themeColors[1])">change theme</button>
<a id="external" href="https://example.com/external" target="_blank">external link</a>
<a id="navigate" href="https://example.org/navigate">same tab</a>
<button id="login" onclick="const w = window.open('', '_blank'); setTimeout(() => { w.location.href = 'https://example.net/login' }, 100)">login</button>
<a id="redirect" href="/redirect">redirect</a>
<a id="empty" href="/empty">no content</a>
<button id="local" onclick="location.href = '/other'">local page</button>
<button id="blanks" onclick="window.open('', '_blank'); window.open('', '_blank'); window.open('', '_blank')">blank windows</button>
<a id="app-link" href="devtool-probe://open?item=1">application link</a>
<a id="other-app-link" href="other-probe://open">other application link</a>
<a id="file-link" href="file:///etc/hosts">file link</a>
<script>setTimeout(() => { history.pushState({}, '', location.pathname); const frame = document.createElement('iframe'); frame.src = '/frame'; document.body.append(frame) }, 300)</script>
</body></html>`
}

/**
 * Answers a request to the server or to the interface.
 * @param {http.IncomingMessage} request The request.
 * @param {http.ServerResponse} response The response.
 */
function handle (request, response) {
  const url = request.url ?? '/'
  if (url === '/devtool.json') {
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ format: 1, pid: process.pid, name, displayName, version: values.version, startedAt, uiUrl, localUrl }))
  } else if (url === '/redirect') {
    response.writeHead(302, { location: 'https://example.org/redirected' })
    response.end()
  } else if (url === '/empty') {
    response.writeHead(204)
    response.end()
  } else if (url === '/missing') {
    response.writeHead(404, { 'content-type': 'text/html' })
    response.end('<!doctype html><p>missing</p>')
  } else if (url === '/client-redirect') {
    response.writeHead(200, { 'content-type': 'text/html' })
    response.end('<!doctype html><script>location.replace("/")</script>')
  } else if (url === '/frame' || url.startsWith('/frame?')) {
    response.writeHead(200, { 'content-type': 'text/html' })
    response.end('<!doctype html><p>frame</p><a id="frame-app-link" href="other-probe://from-frame">application link</a><a id="frame-next" href="/frame?next">next frame page</a>')
  } else if (url === '/app-icon') {
    response.writeHead(200, { 'content-type': 'image/svg+xml' })
    response.end(icon)
  } else {
    response.writeHead(200, { 'content-type': 'text/html' })
    response.end(page())
  }
}

/**
 * Answers a request to the interface: as the server does, its pages with the status of `--ui-page-status` when given.
 * @param {http.IncomingMessage} request The request.
 * @param {http.ServerResponse} response The response.
 */
function handleInterface (request, response) {
  if (values['ui-page-status'] && request.url !== '/devtool.json') {
    response.writeHead(Number(values['ui-page-status']), { 'content-type': 'text/html' })
    response.end('<!doctype html><title>Gateway</title><p>gateway error</p>')
    return
  }
  handle(request, response)
}

const server = http.createServer(handle)
const ui = values['tls-cert'] ? https.createServer({ cert: readFileSync(String(values['tls-cert'])), key: readFileSync(String(values['tls-key'])) }, handleInterface) : null

/**
 * Removes the instance file and exits.
 */
function stop () {
  rmSync(file, { force: true })
  console.log(`\u001b[33m${displayName} stopping\u001b[0m`)
  process.exit(0)
}

/**
 * Listens, on the interface port too when there is one, then lists the instance file; the interface port listens only
 * after `--ui-later` milliseconds when given.
 */
async function listen () {
  if (ui && values['ui-later']) {
    setTimeout(() => ui.listen(Number(values['ui-port']), '127.0.0.1'), Number(values['ui-later']))
  } else if (ui) {
    await new Promise(resolve => {
      ui.listen(Number(values['ui-port']), '127.0.0.1', resolve)
    })
  }
  server.listen(port, '127.0.0.1', () => {
    mkdirSync(folder, { recursive: true })
    const instance = { format: 1, pid: process.pid, name, displayName, version: values.version, startedAt, uiUrl, localUrl, serverPort: port }
    writeFileSync(`${file}.tmp`, `${JSON.stringify(instance)}\n`)
    renameSync(`${file}.tmp`, file)
    console.log(`\u001b[32m${displayName} listening\u001b[0m on port ${port}, pid ${process.pid}, cwd ${process.cwd()}, FOO=${process.env.FOO ?? ''}`)
  })
}

setTimeout(() => void listen(), values['slow-start-if'] && existsSync(String(values['slow-start-if'])) ? 15_000 : 0)
process.on('SIGINT', stop)
process.on('SIGTERM', stop)
process.on('SIGUSR2', () => {
  uiUrl = localUrl
})
