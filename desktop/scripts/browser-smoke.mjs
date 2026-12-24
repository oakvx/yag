#!/usr/bin/env node
/**
 * Real-browser regression check for the Desktop page, with the security policy
 * of the app and a small stand-in for the native commands. It checks what the
 * page promises: nothing is saved, and nothing leaves the network, unasked.
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { browserCheck, check, folder } from '../../scripts/browser-check.mjs'

const policy = JSON.parse(readFileSync(new URL('../src-tauri/tauri.conf.json', import.meta.url), 'utf8')).app.security.csp
const serveFile = folder(fileURLToPath(new URL('../ui', import.meta.url)), policy)
const HOST = 'my-server.lan', KEY = 'a-long-enough-key'

/* Runs in the page, in place of the native bridge. */
function bridge() {
  Object.defineProperty(navigator, 'language', { value: 'en-US' })
  const model = (id, here, https, dedicated = false) => ({ id, yag_loopback_only: here, yag_remote_https: https, yag_dedicated: dedicated })
  const calls = window.calls = []
  let cancel
  const commands = {
    list_models({ apiKey }) {
      if (apiKey.startsWith('wrong')) throw 'HTTP 401: Invalid API key'
      return [model('cloud-model', false, true), model('home-model', true, false), model('second-model', true, false), model('unknown-model', false, false)]
    },
    stream_chat({ messages, onEvent }) {
      const send = (kind, extra) => onEvent.onmessage({ kind, ...extra })
      if (messages.at(-1).content === 'keep going') {
        send('delta', { text: 'One moment' })
        return new Promise((_, reject) => { cancel = () => reject('Generation stopped') })
      }
      if (messages.at(-1).content === 'fail') throw 'HTTP 503: Inference backend unavailable or saturated'
      send('thinking', { text: 'A table is clearer.' })
      send('delta', { text: '| Command | Use |\n| --- | --- |\n| ls | list |\n\n<img src=x onerror=alert(1)>' })
      send('usage', { prompt_tokens: 9, completion_tokens: 12 })
    },
    cancel_chat: () => cancel(),
    discover_hosts: () => [{ name: 'Office', url: 'https://192.168.1.50' }],
    start_relay: () => ({ url: 'http://127.0.0.1:49152', token: 'yag-relay-token' }),
    stop_relay() {},
    // Like the real one, it forgets everything the page stored.
    erase_storage: () => localStorage.clear(),
    check_updates: () => ({ current: '0.1.0', latest: 'v0.2.0', url: 'https://github.com/oakvx/yag/releases/tag/v0.2.0', update_available: true, download_supported: true })
  }
  window.__TAURI__ = {
    app: { getVersion: async () => '0.1.0' },
    core: { Channel: class { onmessage() {} }, invoke: async (command, args = {}) => { calls.push({ command, ...args }); return commands[command](args) } }
  }
}

// Browsers ask for favicon.ico on their own; the app window does not show it.
await browserCheck({
  name: 'Desktop',
  serve: (request, response) => serveFile(request.url, response) ||
    response.writeHead(request.url === '/favicon.ico' ? 204 : 404).end(),
  before: `(${bridge})()`
}, async ({ send, evaluate, see, click, fill, retry }) => {
  const say = async message => { await fill('#prompt', message); await click('Send', '#composer') }
  const chats = () => evaluate("calls.filter(call => call.command === 'stream_chat').map(({ model, messages }) => ({ model, messages }))")
  const stored = () => evaluate('JSON.stringify(localStorage)')
  const key = (name, modifiers = 0) => send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: name, windowsVirtualKeyCode: name.length === 1 ? name.toUpperCase().charCodeAt(0) : { Enter: 13, Escape: 27 }[name], modifiers })

  // Nothing is contacted before you ask.
  await see('Connect to your YAG')
  check(await evaluate('calls.length === 0'), 'The app contacted something when it opened')
  check(await evaluate("document.querySelector('#key').type === 'password'"), 'The key field must hide its value')

  // Connect
  await click('Find on my network'); await click('Office192.168.1.50')
  check(await evaluate("document.querySelector('#address').value === 'https://192.168.1.50'"), 'A found YAG must fill the address')
  await fill('#address', HOST); await fill('#key', 'wrong-key-000000000'); await click('Connect')
  await see('YAG does not know this key', '#connectError')
  await fill('#key', KEY); await click('Connect')

  // The first model is on the internet, so it must not be the default.
  await see(`What you write stays on ${HOST}.`, '#welcome')
  await say('Compare two commands')
  await see('list', '.answer table'); await see('home-model, 12 tokens', '.answer footer')
  await see('Stays on ' + HOST, '#placeLine')
  check((await chats())[0].model === 'home-model', 'The chat must use a model that stays with the Host')
  check(await evaluate("!document.querySelector('.answer img')"), 'An answer must not become HTML')

  await click('How it got there'); await see('A table is clearer.', '.answer .reasoning')

  // Files travel inside the message, and pictures are drawn again.
  await evaluate(`(async () => {
    const canvas = Object.assign(document.createElement('canvas'), { width: 3000, height: 1500 })
    canvas.getContext('2d').fillRect(0, 0, 3000, 1500)
    const picture = await new Promise(done => canvas.toBlob(done, 'image/png')), chosen = new DataTransfer(), dropped = new DataTransfer()
    chosen.items.add(new File([picture], 'photo.png', { type: 'image/png' }))
    dropped.items.add(new File(['first line'], 'notes.txt', { type: 'text/plain' }))
    chosen.items.add(new File([new Uint8Array([0, 1, 2])], 'program.bin'))
    document.querySelector('#attachInput').files = chosen.files
    document.querySelector('#attachInput').dispatchEvent(new Event('change'))
    document.querySelector('#messages').dispatchEvent(new DragEvent('drop', { dataTransfer: dropped, bubbles: true, cancelable: true }))
  })()`)
  await see('photo.png', '#attached'); await see('notes.txt', '#attached'); await see('program.bin is not a text file or a picture.', '#problem')
  await say('Look at these'); await see('notes.txt', '.user .chips')
  await retry(async () => (await chats()).length === 2, 'the files to be sent', 3000)
  const [words, picture] = (await chats())[1].messages.at(-1).content
  check(words.text.includes('File: notes.txt\n```\nfirst line\n```'), 'The text file did not travel in the message')
  check(await evaluate(`(async () => { const image = new Image(); image.src = ${JSON.stringify(picture.image_url.url)}; await image.decode(); return image.width === 1568 && image.height === 784 })()`), 'The picture was not made smaller')

  // Changing an earlier message replaces what follows it.
  await click('Edit', '.user:first-child')
  await see('What follows it will be replaced', '#editing')
  await say('Compare two commands again'); await see('list', '.answer table')
  await retry(async () => (await chats()).length === 3, 'the changed message to be sent', 3000)
  check((await chats())[2].messages.length === 1, 'The replaced messages were sent')

  // Nothing is saved until you ask, and the key never is.
  check(!/Compare two commands/.test(await stored()), 'A chat was saved without asking')
  await click('Save them here'); await see('Chats are saved on this computer.', '#keepLine')
  check(/Compare two commands/.test(await stored()), 'The chat was not saved')
  check(!(await stored()).includes(KEY), 'The key was saved')

  // An answer can be stopped, and a failed one can be repeated.
  await say('keep going'); await see('One moment', '.answer:last-child'); await click('Stop the answer')
  await see('Try again', '.answer:last-child footer')
  await say('fail'); await see('the model server behind it does not', '#problem')
  await see('Try again', '.user:last-child')

  // Another model on the internet starts a new chat, and sends nothing without a yes.
  await key('k', 2); await fill('#modelSearch', 'cloud'); await key('Enter')
  await see('goes over the internet to cloud-model', '#welcome')
  const before = (await chats()).length
  await say('Private question'); await see('will leave your network', '#consent'); await click('Cancel', '#consent')
  check((await chats()).length === before, 'A refused message was sent')
  await click('Send', '#composer'); await click('Send', '#consent')
  await see('cloud-model, 12 tokens', '.answer footer')
  const sent = (await chats()).at(-1)
  check(sent.model === 'cloud-model' && sent.messages.length === 1, 'Earlier messages followed to another model')

  // The answer is remembered only until you disconnect, for repeated answers too.
  await click('Disconnect', '#hostMenu'); await see('Connect to your YAG')
  await fill('#key', KEY); await click('Connect'); await click('Private question', '#chatList')
  await see('list', '.answer table'); await click('Try again', '.answer')
  await see('This whole chat will leave your network', '#consent')
  await click('New chat')
  check(await evaluate("document.querySelector('#consent').hidden"), 'The question outlived its chat')

  // Preferences
  await click('Preferences', 'aside'); await see('YAG Desktop 0.1.0', '#version')
  await see(HOST, '#contacts'); await see('Your local network', '#contacts')
  await evaluate("document.querySelector('[name=language][value=it]').click()"); await see('Che cosa ha contattato questa app', '#privacy')
  await see('La tua rete locale', '#contacts')
  check(await evaluate("document.querySelector('#newChat').title === 'Nuova chat (Ctrl+N)'"), 'A label was not translated')
  await evaluate("document.querySelector('[name=theme][value=dark]').click()")
  check(await evaluate("getComputedStyle(document.body).backgroundColor === 'rgb(29, 34, 38)'"), 'The dark colours were not used')
  check(await evaluate("JSON.parse(localStorage['yag.desktop.settings.v1']).theme === 'dark'"), 'The look was not remembered')
  await evaluate("document.querySelector('[name=language][value=en]').click()"); await see('What this app has contacted', '#privacy')
  check(await evaluate("!calls.some(call => call.command === 'check_updates')"), 'GitHub was contacted without asking')
  await click('Open local address'); await see('http://127.0.0.1:49152/v1', '#relayDetails')
  await click('Check now'); await see('v0.2.0 is available', '#updateNotice'); await see('github.com', '#contacts')
  await click('Delete all chats'); await click('Delete all', '#ask')
  await see('Your chats appear here.', '#chatList')
  check(!/Private question|Compare/.test(await stored()), 'Deleted chats are still saved')
  await retry(async () => (await evaluate("calls.some(call => call.command === 'erase_storage')")) && (await stored()).includes(HOST), 'the stored files to be erased and the address kept', 3000)
  await key('Escape'); await see('What you write', '#welcome')
  await retry(() => evaluate("document.activeElement.id === 'prompt'"), 'the message box to be ready', 3000)
})
