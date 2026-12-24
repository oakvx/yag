/**
 * Drives a page in the installed Chrome or Chromium through its DevTools
 * protocol and Node's built-in WebSocket: no test framework is required.
 *
 * browserCheck() serves the page itself and fails if the page raises an error
 * or contacts any other address.
 */
import { spawn, spawnSync } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { extname, join, relative, sep } from 'node:path'

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.txt': 'text/plain; charset=utf-8' }
const text = value => JSON.stringify(value)
export const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
export const check = (condition, message) => { if (!condition) throw new Error(message) }

/** Reads a folder once, so that a request can only name a file inside it. */
export function folder(root, policy) {
  const files = new Map(readdirSync(root, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile()).map(entry => {
    const path = join(entry.parentPath, entry.name)
    return ['/' + relative(root, path).split(sep).join('/'), readFileSync(path)]
  }))
  return (path, response) => {
    const name = path === '/' ? '/index.html' : path, file = files.get(name)
    if (!file) return false
    response.writeHead(200, { 'Content-Type': TYPES[extname(name)] || 'application/octet-stream', 'Content-Security-Policy': policy, 'X-Content-Type-Options': 'nosniff' })
    response.end(file)
    return true
  }
}

/**
 * name: what is being checked. serve: request listener. before: script that runs
 * ahead of the page's own. ignore: browser messages that the check causes on purpose.
 */
export async function browserCheck({ name, serve, before, ignore = /$^/ }, steps) {
  const userData = mkdtempSync(join(tmpdir(), 'yag-browser-'))
  const server = createServer((request, response) => void serve(request, response))
  let chrome, socket

  async function retry(action, description, timeout = 20000) {
    const stop = Date.now() + timeout
    let last
    while (Date.now() < stop) {
      try {
        const result = await action()
        if (result) return result
      } catch (error) { last = error }
      if (chrome && chrome.exitCode !== null) throw new Error('Chromium exited before ' + description)
      await delay(100)
    }
    throw new Error('Timed out waiting for ' + description + (last ? ': ' + last.message : ''))
  }

  async function run() {
    const candidates = ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser']
    const executable = candidates.find(item => spawnSync('which', [item], { stdio: 'ignore' }).status === 0)
    if (!executable) throw new Error('A Chrome or Chromium browser is required for this check')
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    const origin = 'http://127.0.0.1:' + server.address().port

    chrome = spawn(executable, [
      '--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
      '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-component-update',
      '--remote-debugging-port=0', '--user-data-dir=' + userData, 'about:blank'
    ], { stdio: 'ignore' })
    const port = await retry(() => Number(readFileSync(join(userData, 'DevToolsActivePort'), 'utf8').split('\n')[0]), 'Chromium DevTools endpoint')
    const page = await retry(async () => {
      const response = await fetch('http://127.0.0.1:' + port + '/json/list')
      return response.ok && (await response.json()).find(tab => tab.type === 'page' && tab.webSocketDebuggerUrl)
    }, 'Chromium page target')

    socket = new WebSocket(page.webSocketDebuggerUrl)
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true })
      socket.addEventListener('error', () => reject(new Error('DevTools connection refused')), { once: true })
    })
    const pending = new Map(), problems = [], outside = new Set()
    let serial = 0
    socket.addEventListener('message', event => {
      const packet = JSON.parse(event.data)
      if (packet.method === 'Runtime.exceptionThrown')
        problems.push(packet.params.exceptionDetails.exception?.description || packet.params.exceptionDetails.text)
      if (packet.method === 'Log.entryAdded' && packet.params.entry.level === 'error' && !ignore.test(packet.params.entry.text))
        problems.push(packet.params.entry.text)
      if (packet.method === 'Network.requestWillBeSent') {
        const { url } = packet.params.request
        if (!url.startsWith(origin + '/') && !/^(data|blob):/.test(url)) outside.add(url)
      }
      const task = pending.get(packet.id)
      if (!task) return
      pending.delete(packet.id)
      if (packet.error) task.reject(new Error(packet.error.message))
      else task.resolve(packet.result)
    })
    const send = (method, params = {}) => new Promise((resolve, reject) => {
      const id = ++serial
      pending.set(id, { resolve, reject })
      socket.send(JSON.stringify({ id, method, params }))
    })
    const evaluate = async expression => {
      const response = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
      if (response.exceptionDetails) throw new Error('Browser JS evaluation failed: ' + response.exceptionDetails.text)
      return response.result.value
    }
    const see = (expected, where = 'body') => retry(() =>
      evaluate(`document.querySelector(${text(where)})?.textContent.includes(${text(expected)})`), text(expected) + ' in ' + where, 6000)
      .catch(async error => { throw new Error(error.message + '. The page shows: ' + (await evaluate('document.body.innerText')).slice(0, 600) + problems.join('; ')) })
    const click = (label, scope = 'body') => retry(() => evaluate(`(() => {
      const found = [...document.querySelectorAll(${text(scope)} + ' :is(a, button, summary)')]
        .find(item => !item.disabled && (item.getAttribute('aria-label') || item.textContent.trim()) === ${text(label)})
      found?.click()
      return !!found
    })()`), 'control ' + text(label), 6000)
    // React listens for the native event, so the value goes through the native setter.
    const fill = (selector, value) => retry(() => evaluate(`(() => {
      const field = document.querySelector(${text(selector)})
      if (!field) return false
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value').set.call(field, ${text(value)})
      field.dispatchEvent(new Event(field.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }))
      return true
    })()`), 'field ' + selector, 6000)

    for (const domain of ['Page', 'Runtime', 'Network', 'Log']) await send(domain + '.enable')
    if (before) await send('Page.addScriptToEvaluateOnNewDocument', { source: before })
    await send('Page.navigate', { url: origin })
    await steps({ send, evaluate, see, click, fill, retry })

    // The bundled fonts must load, or the policy or the build is wrong.
    check(await evaluate("document.fonts.ready.then(fonts => [...fonts].some(font => font.status === 'loaded'))"), 'The bundled font did not load')
    check(!problems.length, 'Errors in the browser: ' + problems.join('; '))
    check(!outside.size, name + ' contacted other addresses: ' + [...outside].join(', '))
  }

  try {
    await run()
    console.log(`PASS: ${name}; no request left the page`)
  } catch (error) {
    console.error(`${name} browser check FAILED:`, error.message)
    process.exitCode = 1
  } finally {
    socket?.close()
    chrome?.kill()
    server.closeAllConnections()
    server.close()
    // Wait for Chromium to stop writing its temporary profile, or removing it can fail.
    if (chrome && chrome.exitCode === null && chrome.signalCode === null)
      await Promise.race([new Promise(resolve => chrome.once('exit', resolve)), delay(5000)])
    try {
      rmSync(userData, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
    } catch (error) {
      // A helper process can recreate an entry after the browser exits. The page itself passed.
      if (!['ENOTEMPTY', 'EBUSY', 'EPERM'].includes(error.code)) throw error
      console.warn('Chromium profile cleanup deferred to temporary-directory GC')
    }
  }
}
