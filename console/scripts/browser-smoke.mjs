#!/usr/bin/env node
/**
 * Real-browser regression check for the production-built YAG Console.
 *
 * Uses Chromium's DevTools protocol and Node's built-in WebSocket; no test
 * framework is required. A small stand-in for the Host serves the built files
 * with the real security policy, and the check fails if the page contacts any
 * other address: the Console must work without internet.
 */
import { spawn, spawnSync } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { extname, join, relative, resolve, dirname, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const policy = readFileSync(join(root, '../host/src/http/server.c'), 'utf8').match(/Content-Security-Policy: ([^\\]+)/)[1]
const userData = mkdtempSync(join(tmpdir(), 'yag-console-browser-'))
let chrome
let socket

/* The stand-in Host */
// Read once, so a request can only name a file of the build.
const files = new Map(readdirSync(join(root, 'dist'), { recursive: true, withFileTypes: true }).filter(entry => entry.isFile()).map(entry => {
  const path = join(entry.parentPath, entry.name)
  return ['/' + relative(join(root, 'dist'), path).split(sep).join('/'), readFileSync(path)]
}))
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' }
const model = (id, here, https) => ({ id, object: 'model', yag_loopback_only: here, yag_remote_https: https, yag_dedicated: false })
const replies = {
  '/v1/models': { data: [model('cloud-model', false, true), model('home-model', true, false), model('lan-model', false, false)] },
  '/api/status': { status: 'ok', version: '9.9.9', uptime_seconds: 90, active_connections: 1 },
  '/api/routes': { data: [{ model: 'lan-model' }] },
  '/api/admin/ollama/models': { models: [{ name: 'home-model', size: 5e8, capabilities: ['completion', 'tools'], details: { parameter_size: '1B' } }] },
  '/api/admin/ollama/loaded': { models: [{ name: 'home-model', size_vram: 0, context_length: 65536 }] },
  '/api/admin/ollama/jobs': { status: 'idle', model: '', upstream_http_status: 0 },
  '/api/models/capabilities': { data: [], reviewed_runs: [] },
  '/api/providers/status': { data: [{ kind: 'default', model: null, attempts: 3, successes: 2, failures: 1, bypassed: 0, fallbacks: 0, total_latency_ms: 900, prompt_tokens: 10, completion_tokens: 20, usage_samples: 2, circuit: 'closed', retry_after_seconds: 0 }] },
  '/api/providers/pool': { resource_queue_wait_ms: 0, resource_waiting: 0, resource_rejections: 0, data: [{ index: 0, active_requests: 0, successes: 2, failures: 1, cooldown_seconds: 0, max_inflight: 0, max_requests_per_run: 0, vram_budget_mb: 0 }] },
  '/api/system/resources': { cpu: { logical_cores_visible: 8, load_1: 0.5, utilization_percent: 25 }, memory: { visible_host_total_bytes: 16e9, visible_host_available_bytes: 8e9 }, gpu: { devices: [] } },
  '/api/scheduler': { max_inference: 2, max_per_key: 0, queue_wait_ms: 0, active: 0, waiting: 0 },
  '/api/admin/clients': { data: [{ id: 7, name: 'Studio', scope: 'inference+models', enabled: true, managed: true, accepted_requests: 4, rate_limited_requests: 0 }] },
  '/api/admin/providers': { data: [], editable: true },
  '/api/metrics': { chat_requests: 1, completions_requests: 0, embeddings_requests: 0, responses_requests: 0, anthropic_requests: 0, model_list_requests: 5, provider_check_requests: 0 },
  '/api/clients': { data: [{ id: 'primary', scope: 'all', accepted_requests: 9, rate_limited_requests: 0 }], rate_limit_per_minute: 0 },
}
const chats = []
let stopped = 0
async function hostRequest(request, response) {
  const path = request.url.split('?')[0]
  const json = (status, value) => { response.writeHead(status, { 'Content-Type': 'application/json' }); response.end(JSON.stringify(value)) }
  if (!/^\/(api|v1)\//.test(path)) {
    const file = path === '/' ? '/index.html' : path, body = files.get(file)
    if (body) {
      response.writeHead(200, { 'Content-Type': types[extname(file)] || 'application/octet-stream', 'Content-Security-Policy': policy, 'X-Content-Type-Options': 'nosniff' })
      return response.end(body)
    }
    response.writeHead(404)
    return response.end()
  }
  const key = (request.headers.authorization || '').slice(7)
  if (!['admin-key', 'limited-key'].includes(key)) return json(401, { error: { message: 'Unauthorized' } })
  if (key === 'limited-key' && path.startsWith('/api/')) return json(403, { error: { message: 'Not permitted' } })
  let body = ''
  for await (const part of request) body += part
  if (path === '/v1/chat/completions') {
    const chat = JSON.parse(body), last = chat.messages.at(-1).content
    chats.push(chat)
    response.writeHead(200, { 'Content-Type': 'text/event-stream' })
    const send = (delta, extra = {}) => response.write('data: ' + JSON.stringify({ choices: [{ delta }], ...extra }) + '\n\n')
    if (last.includes('keep going')) { send({ content: 'One moment' }); request.socket.on('close', () => stopped++); return }
    send({ reasoning: 'Two columns are enough.' })
    send({ content: '| Command | Use |\n| --- | --- |\n| ls | list |\n\n![tracker](https://example.com/pixel.png)' })
    response.write('data: ' + JSON.stringify({ choices: [], usage: { completion_tokens: 12 } }) + '\n\n')
    return response.end('data: [DONE]\n\n')
  }
  if (path === '/api/admin/clients' && request.method === 'POST') return json(201, { id: 8, api_key: 'new-app-key' })
  return replies[path] ? json(200, replies[path]) : json(404, { error: { message: 'Not found' } })
}
const server = createServer((request, response) => void hostRequest(request, response))

const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
async function retry(action, description, timeout = 20000) {
  const stop = Date.now() + timeout
  let last
  while (Date.now() < stop) {
    try {
      const result = await action()
      if (result) return result
    } catch (error) {
      last = error
    }
    if (chrome && chrome.exitCode !== null)
      throw new Error('Chromium exited before ' + description)
    await delay(100)
  }
  throw new Error('Timed out waiting for ' + description + (last ? ': ' + last.message : ''))
}

async function main() {
  const candidates = ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser']
  const executable = candidates.find(name => spawnSync('which', [name], {stdio:'ignore'}).status === 0)
  if (!executable) throw new Error('A Chrome/Chromium browser is required for the UI smoke test')

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const origin = 'http://127.0.0.1:' + server.address().port

  chrome = spawn(executable, [
    '--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
    '--no-first-run', '--no-default-browser-check',
    '--remote-debugging-port=0', '--user-data-dir=' + userData, 'about:blank'
  ], {stdio:'ignore'})

  const port = await retry(() => {
    try {
      const value = readFileSync(join(userData, 'DevToolsActivePort'), 'utf8')
      const first = Number(value.split('\n')[0])
      return Number.isInteger(first) && first > 0 ? first : false
    } catch { return false }
  }, 'Chromium DevTools endpoint')
  const pages = await retry(async () => {
    const response = await fetch('http://127.0.0.1:' + port + '/json/list')
    if (!response.ok) return false
    const all = await response.json()
    return all.find(tab => tab.type === 'page' && tab.webSocketDebuggerUrl) || false
  }, 'Chromium page target')

  socket = new WebSocket(pages.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, {once:true})
    socket.addEventListener('error', () => reject(new Error('DevTools connection refused')), {once:true})
  })
  const pending = new Map()
  const problems = []
  const outside = new Set()
  let serial = 0
  socket.addEventListener('message', event => {
    const packet = JSON.parse(event.data)
    if (packet.method === 'Runtime.exceptionThrown')
      problems.push(packet.params.exceptionDetails.exception?.description || packet.params.exceptionDetails.text)
    // Refused keys are part of this check; a blocked file or script is not.
    if (packet.method === 'Log.entryAdded' && packet.params.entry.level === 'error' && !/status of 40[13]/.test(packet.params.entry.text))
      problems.push(packet.params.entry.text)
    if (packet.method === 'Network.requestWillBeSent') {
      const { url } = packet.params.request
      if (!url.startsWith(origin + '/') && !/^(data|blob):/.test(url)) outside.add(url)
    }
    const task = pending.get(packet.id)
    if (task) {
      pending.delete(packet.id)
      if (packet.error) task.reject(new Error(packet.error.message))
      else task.resolve(packet.result)
    }
  })
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++serial
    pending.set(id, {resolve, reject})
    socket.send(JSON.stringify({id, method, params}))
  })
  const evaluate = async expression => {
    const response = await send('Runtime.evaluate', {
      expression, returnByValue:true, awaitPromise:true
    })
    if (response.exceptionDetails)
      throw new Error('Browser JS evaluation failed: ' + response.exceptionDetails.text)
    return response.result.value
  }
  const text = value => JSON.stringify(value)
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
  const check = (condition, message) => { if (!condition) throw new Error(message) }
  const say = async message => { await fill('.composer textarea', message); await click('Send message') }

  for (const domain of ['Page', 'Runtime', 'Network', 'Log']) await send(domain + '.enable')
  await send('Page.navigate', { url: origin })

  // Sign in
  await see('Where is my key?')
  check(await evaluate("document.querySelector('input#key').type === 'password'"), 'The key field must hide its value')
  await fill('#key', 'wrong'); await click('Sign in')
  await see('YAG does not know this key')
  await fill('#key', 'admin-key'); await click('Sign in')

  // Chat. The first model is on the internet, so it must not be the default.
  await see('What do you want to work on?')
  await see('Your messages go to a model server on this computer.')
  await say('Compare two commands')
  await see('list', '.answer table')
  await see('Two columns are enough.', '.answer .reasoning')
  await see('12 tokens', '.answer .tools')
  check(chats.length === 1 && chats[0].model === 'home-model', 'The chat must use the model on this computer')
  await see('(opens the internet)', '.answer')
  check(await evaluate("!document.querySelector('.answer img')"), 'An answer must not load a remote picture')

  // Nothing is saved until the person asks for it.
  await send('Page.reload')
  await see('What do you want to work on?')
  await click('Save chats in this browser')
  await say('Compare again')
  await see('12 tokens', '.answer .tools')
  // The page says so only when it is true, so this wait does not depend on the speed of the disk.
  await see('Chats are saved in this browser', '.save-line')
  await send('Page.reload')
  await click('Compare again', '.history')
  await see('list', '.answer table')

  // An answer can be stopped, and what already arrived stays.
  await say('keep going')
  await see('One moment')
  await click('Stop the answer')
  await see('You stopped this answer.')
  await retry(() => stopped === 1, 'the closed request', 6000)
  await click('Stop saving and erase saved chats'); await click('Erase saved chats', 'dialog')
  await see('This chat disappears when you close the tab.')

  // A model on the internet needs a yes, and a no sends nothing.
  await click('New chat')
  await fill('.model-choice select', 'cloud-model')
  await see('Your messages leave your network')
  const before = chats.length
  await say('Private question')
  await see('Send this chat to the internet?', 'dialog'); await click('Cancel', 'dialog')
  await delay(200)
  check(chats.length === before, 'A refused message was sent')
  await click('Send message'); await click('Send to the internet', 'dialog')
  await see('12 tokens', '.answer .tools')
  check(chats.at(-1).model === 'cloud-model', 'The approved message did not reach the chosen model')

  // The other pages
  const open = async (label, heading) => { await click(label, 'aside nav'); await see(heading, 'main h1') }
  await open('Models', 'Models')
  await see('home-model', '.models'); await see('Internet', '.models .where.internet')
  await click('From a GGUF file'); await see('ollama create my-model')
  await open('Connect an app', 'Connect an app')
  await see('CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1')
  await click('Create a key for Claude Code'); await see("ANTHROPIC_AUTH_TOKEN='new-app-key'")
  await click('Codex'); await see('wire_api = "responses"')
  await open('Host', 'Host')
  await see('8 cores'); await click('Keys', 'main'); await see('Studio'); await click('Servers', 'main'); await see('Main server')
  await click('Requests', 'main'); await see('Administrator key'); await click('Backup', 'main'); await see('yag-backup.tar.gz')
  await open('Manual', 'Working without internet')
  await click('Codex', 'main nav'); await see('Codex', 'main h1')

  // A key without administration rights can chat, and is not offered the Host.
  await click('Sign out'); await fill('#key', 'limited-key'); await click('Sign in')
  await see('What do you want to work on?')
  await see('Limited key', 'aside')
  check(await evaluate("![...document.querySelectorAll('aside nav a')].some(link => link.textContent.trim() === 'Host')"), 'A limited key must not see the Host page')

  // The bundled fonts must load, or the policy or the build is wrong.
  check(await evaluate("document.fonts.ready.then(fonts => [...fonts].some(font => font.status === 'loaded'))"), 'The bundled font did not load')
  check(!problems.length, 'Errors in the browser: ' + problems.join('; '))
  check(!outside.size, 'The Console contacted other addresses: ' + [...outside].join(', '))
  console.log('PASS: sign-in, chat, saved chats, stop, internet consent, models, apps, host, manual and limited key; no request left the Host')
}

main().catch(error => {
  console.error('Console browser regression FAILED:', error.message)
  process.exitCode = 1
}).finally(async () => {
  socket?.close()
  chrome?.kill()
  server.closeAllConnections()
  server.close()
  // Wait for Chromium to stop writing its temporary profile. Without this
  // synchronization a passing smoke test can randomly fail with ENOTEMPTY.
  if (chrome && chrome.exitCode === null && chrome.signalCode === null) {
    await Promise.race([
      new Promise(resolve => chrome.once('exit', resolve)),
      new Promise(resolve => setTimeout(resolve, 5000))
    ])
  }
  try {
    rmSync(userData, {recursive:true, force:true, maxRetries:10, retryDelay:200})
  } catch (error) {
    // A reparented Chrome helper can briefly recreate a profile entry even
    // after the browser process exits. Do not fail a successful UI assertion
    // due to an OS temporary-directory race on the ephemeral CI runner.
    if (!['ENOTEMPTY', 'EBUSY', 'EPERM'].includes(error.code)) throw error
    console.warn('Chromium profile cleanup deferred to temporary-directory GC')
  }
})
