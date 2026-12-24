'use strict'

// This page has no network, file or shell access. The native bridge makes every
// request, checks certificates and records nothing.
const { core, app } = window.__TAURI__
const Workspace = window.YagWorkspace
const Models = window.YagModels
const Contacts = window.YagContacts
const Markdown = window.YagMarkdown
const Attachments = window.YagAttachments
const { t } = window.YagStrings
const ADDRESS = 'yag.desktop.url'
const AUTO_UPDATES = 'yag.desktop.autoUpdateCheck.v1'
const SETTINGS = 'yag.desktop.settings.v1'
const CHOICES = { language: ['system', 'en', 'it'], theme: ['system', 'light', 'dark'], size: ['small', 'normal', 'large'] }

const el = id => document.getElementById(id)
const state = {
  view: 'connect', url: '', key: '', // The key is never written anywhere.
  models: [], model: '', chats: Workspace.load(), chatId: null, messages: [],
  files: [], editing: -1, requestId: null,
  relay: null, update: null, checking: false,
  allowed: new Set() // Models outside the network that you accepted, until you disconnect.
}
const settings = { language: 'system', theme: 'system', size: 'normal', temperature: 0.7, maxTokens: 4096, instructions: '' }
const running = () => state.requestId !== null
const hostLabel = (url = state.url) => t(Models.hostName(url))
const number = (value, digits = 0) => value.toLocaleString(document.documentElement.lang, { minimumFractionDigits: digits, maximumFractionDigits: digits })
const current = () => state.models.find(model => model.id === state.model)

function native(command, args) {
  Contacts.record(command, args)
  if (state.view === 'preferences') queueMicrotask(renderContacts)
  return core.invoke(command, args)
}

/* Building blocks */
function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use')
  svg.setAttribute('class', 'i')
  svg.setAttribute('aria-hidden', 'true')
  use.setAttribute('href', '#i-' + name)
  svg.append(use)
  return svg
}
function make(tag, props = {}, ...children) {
  const node = document.createElement(tag)
  for (const [name, value] of Object.entries(props)) {
    if (value === undefined || value === false) continue
    if (name === 'click') node.addEventListener('click', value)
    else node.setAttribute(name, value === true ? '' : value)
  }
  if (tag === 'button' && !props.type) node.type = 'button'
  node.append(...children)
  return node
}
function placeMark(place) {
  const mark = make('span', { class: 'place', 'data-place': place })
  if (place !== 'stays') mark.append(icon(place === 'internet' ? 'globe' : 'unknown'))
  return mark
}
function notice(id, text, calm = false) {
  const node = el(id)
  node.classList.toggle('bad', !calm)
  ;(node.querySelector('span') || node).textContent = text || ''
  node.hidden = !text
}
async function copy(text, button) {
  const label = [...button.childNodes]
  let worked = true
  try { await navigator.clipboard.writeText(text) } catch { worked = false }
  button.replaceChildren(icon(worked ? 'check' : 'close'), ...(button.classList.contains('icon') ? [] : [t(worked ? 'Copied' : 'Not allowed')]))
  setTimeout(() => button.replaceChildren(...label), 1400)
}
/** Resolves to null when cancelled, otherwise to true or to the text typed. */
function ask({ title, body = '', action, danger = false, value }) {
  const dialog = el('ask'), input = el('askInput'), text = typeof value === 'string'
  el('askTitle').textContent = title
  el('askBody').textContent = body
  el('askBody').hidden = !body
  el('askAction').textContent = action
  el('askAction').classList.toggle('danger', danger)
  input.hidden = !text
  input.value = text ? value : ''
  dialog.returnValue = ''
  dialog.showModal()
  if (text) input.select()
  return new Promise(resolve => dialog.addEventListener('close', () =>
    resolve(dialog.returnValue === 'yes' ? (text ? input.value.trim() : true) : null), { once: true }))
}
/** Says what happened and what to do, instead of repeating the technical message. */
function explain(error, url = state.url) {
  const text = String(error?.message || error), pictures = state.view === 'chat' && state.messages.some(message => message.files?.some(file => file.url))
  if (/^HTTP 401/.test(text)) return t('YAG does not know this key. Copy the whole value, without spaces.')
  if (/^HTTP 403/.test(text)) return t('This key is not allowed to do that. Ask for one that can chat and list models.')
  if (/^(Conversation exceeds|HTTP 413)/.test(text)) return t('This chat is too long to send again. Remove a file or start a new chat.')
  if (/^HTTP 429/.test(text)) return t('YAG is busy or this key reached its limit. Try again in a moment.')
  if (pictures && /^HTTP [45]/.test(text)) return t('{0} may not be able to see pictures. Try another model.', state.model)
  if (/^HTTP 50[234]/.test(text)) return t('YAG answers, but the model server behind it does not.')
  if (/^Cannot (reach YAG|start inference)/.test(text)) {
    return Models.hostName(url) === 'this computer' ? t('No answer from YAG on this computer. Check that it is running.')
      : t('No answer from {0}. Check that YAG is running there and that this computer trusts its certificate.', hostLabel(url))
  }
  if (/^(Stream|Malformed streaming|In(valid|complete) UTF)/.test(text)) return t('The answer was interrupted. Try again.')
  if (/^Upstream model/.test(text)) return t('The model server reported an error. Try again or choose another model.')
  if (/^(Enter only|Invalid server)/.test(text)) return t('Write only the address, like https://192.168.1.50.')
  if (/^Use HTTPS/.test(text)) return t('Another computer needs an address that starts with https://.')
  if (/^Enter a valid YAG client/.test(text)) return t('This key is too short. Copy the whole value.')
  if (/multicast|browse for YAG|discovery task/.test(text)) return t('This computer cannot look for YAG on the network. Type the address instead.')
  if (/already exists in Downloads/.test(text)) return t('This version is already in your Downloads folder.')
  if (/^No compatible installer/.test(text)) return t('There is no installer for this kind of computer.')
  if (/checksum|SHA-256|installer size|Installer (size|exceeded)/.test(text)) return t('The file is not the one that was published, so it was not kept.')
  if (/GitHub|[Dd]ownload|release/.test(text)) return t('GitHub did not answer as expected. Try again later.')
  return text
}

/* Settings that are remembered. None of them is sent anywhere except with your messages. */
const darkSystem = matchMedia('(prefers-color-scheme: dark)')
darkSystem.addEventListener('change', applyLook)
function loadSettings() {
  let saved
  try { saved = JSON.parse(localStorage.getItem(SETTINGS)) } catch { /* Not readable: keep the defaults. */ }
  if (!saved || typeof saved !== 'object') return
  for (const [name, values] of Object.entries(CHOICES)) if (values.includes(saved[name])) settings[name] = saved[name]
  if (saved.temperature >= 0 && saved.temperature <= 2) settings.temperature = saved.temperature
  if (saved.maxTokens >= 64 && saved.maxTokens <= 8192) settings.maxTokens = Math.round(saved.maxTokens)
  if (typeof saved.instructions === 'string') settings.instructions = saved.instructions.slice(0, 4000)
}
function keepSettings() {
  try { localStorage.setItem(SETTINGS, JSON.stringify(settings)) } catch { /* They last until the app closes. */ }
}
function applyLook() {
  const root = document.documentElement
  root.dataset.size = settings.size
  root.dataset.theme = settings.theme === 'system' ? (darkSystem.matches ? 'dark' : 'light') : settings.theme
  window.YagStrings.use(settings.language)
}
/** The title bar belongs to the system, so it has to be asked. */
function tellSystem() {
  window.__TAURI__.window?.getCurrentWindow().setTheme(settings.theme === 'system' ? null : settings.theme).catch(() => {})
}

/* Views */
function show(view) {
  state.view = view
  closeMenus()
  el('consent').hidden = true // It names the model and the chat you were looking at.
  el('sidebar').hidden = !state.url
  for (const name of ['connect', 'chat', 'preferences']) el(name + 'View').hidden = name !== view
  if (view === 'preferences') renderPreferences()
  if (view === 'chat') { renderChat(); el('prompt').focus() }
  if (view === 'connect') el(el('address').value ? 'key' : 'address').focus()
}
const leavePreferences = () => show(state.url ? 'chat' : 'connect')

/* Connection */
async function connect(event) {
  event.preventDefault()
  const url = Models.address(el('address').value), key = el('key').value.trim(), button = el('connectButton')
  if (!url || !key) {
    notice('connectError', t(url ? 'Enter the key.' : 'Enter the address of your YAG.'))
    return el(url ? 'key' : 'address').focus()
  }
  el('address').value = url
  notice('connectError')
  button.disabled = true
  button.textContent = t('Connecting…')
  el('connectEnvelope').classList.add('closed')
  try {
    state.models = await native('list_models', { url, apiKey: key })
    Object.assign(state, { url, key, model: firstModel(url) })
    localStorage.setItem(ADDRESS, url) // Not secret. The key is not saved.
    el('key').value = ''
    startChat()
  } catch (error) {
    notice('connectError', explain(error, url))
  } finally {
    button.disabled = false
    button.textContent = t('Connect')
    el('connectEnvelope').classList.remove('closed')
  }
}
/** Prefers a pinned model, then one that stays with the Host. */
function firstModel(url) {
  const pinned = Models.favorites(url), list = Models.filter(state.models, '', pinned)
  const staying = list.filter(model => Models.place(model) === 'stays')
  return (list.find(model => pinned.includes(model.id)) || staying[0] || list[0])?.id || ''
}
async function disconnect() {
  if (running()) return
  if (state.relay) await toggleRelay()
  keepChat()
  Object.assign(state, { url: '', key: '', models: [], model: '', chatId: null, messages: [], files: [], editing: -1 })
  state.allowed.clear()
  show('connect')
}
async function findHosts() {
  const button = el('findHosts'), list = el('foundHosts')
  button.disabled = true
  list.textContent = t('Looking for YAG on your network…')
  try {
    const hosts = await native('discover_hosts')
    list.replaceChildren(...hosts.map(host => make('button', { class: 'small', click: () => {
      el('address').value = host.url
      list.replaceChildren()
      el('key').focus()
    } }, host.name.replace(/\._yag\._tcp\.local\.?$/, ''), make('small', {}, new URL(host.url).host))))
    if (!hosts.length) list.textContent = t('None found. YAG shows up here only if its owner announces it. You can type the address instead.')
  } catch (error) { list.textContent = explain(error) }
  button.disabled = false
}
async function refreshModels() {
  try {
    state.models = await native('list_models', { url: state.url, apiKey: state.key })
    if (!current()) { state.model = firstModel(state.url); if (state.messages.length) startChat() }
    notice('problem')
  } catch (error) { closeMenus(); notice('problem', explain(error)) }
  renderChat()
}

/* Chats */
const titleOf = ([first]) => first ? (first.content.trim().split('\n')[0] || first.files?.[0]?.name || '').slice(0, 60) : ''
function keepChat() {
  if (!state.messages.length) return
  let chat = state.chats.find(item => item.id === state.chatId)
  if (!chat) {
    chat = Workspace.makeChat(state.url, state.model)
    state.chatId = chat.id
    state.chats.unshift(chat)
  }
  chat.messages = state.messages.map(message => ({ ...message }))
  chat.model = state.model
  chat.updated = Date.now()
  if (!chat.named) chat.title = titleOf(state.messages) || chat.title
  state.chats.sort((a, b) => b.updated - a.updated)
  state.chats.length = Math.min(state.chats.length, Workspace.limits.chats)
  if (Workspace.enabled() && !Workspace.save(state.chats)) notice('problem', t('There is no room to save every chat. Delete some old ones.'))
}
function startChat() {
  if (running()) return
  Object.assign(state, { chatId: null, messages: [], editing: -1 })
  notice('problem')
  show('chat')
}
function openChat(chat) {
  if (running()) return
  const known = state.models.some(model => model.id === chat.model)
  Object.assign(state, { chatId: chat.id, messages: chat.messages.map(message => ({ ...message })), files: [], editing: -1 })
  state.model = known ? chat.model : firstModel(state.url)
  if (!known) state.allowed.delete(state.model) // These messages were written for another model.
  notice('problem', known ? '' : t('{0} is no longer on this YAG. Your next message goes to {1}.', chat.model, state.model || t('the model you choose')), true)
  show('chat')
}
async function renameChat(chat) {
  const title = await ask({ title: t('Rename chat'), action: t('Rename'), value: chat.title })
  if (!title) return
  Object.assign(chat, { title: title.slice(0, 100), named: true })
  Workspace.save(state.chats)
  renderChats()
}
async function deleteChat(chat) {
  if (!await ask({ title: t('Delete this chat?'), body: t('“{0}” will be deleted from this computer.', chat.title), action: t('Delete'), danger: true })) return
  state.chats = state.chats.filter(item => item.id !== chat.id)
  Workspace.save(state.chats)
  if (state.chatId === chat.id) startChat()
  else renderChats()
}
/** Deletes the stored files too: a deleted value can stay readable inside them. */
async function eraseStorage() {
  const kept = { ...localStorage }
  try {
    await native('erase_storage')
    await new Promise(resolve => setTimeout(resolve, 500)) // The system erases in the background.
  } catch {
    notice('problem', t('The chats are deleted, but this computer may keep traces of them until it reuses the space.'))
  }
  for (const [name, value] of Object.entries(kept)) if (localStorage.getItem(name) === null) localStorage.setItem(name, value)
}
async function setSaving(on) {
  if (!on && !await ask({ title: t('Stop saving chats?'), body: t('The saved copies are deleted from this computer. Open chats stay until you close the app.'), action: t('Stop and delete copies'), danger: true })) return renderSaving()
  try {
    Workspace.setEnabled(on)
    if (on) { keepChat(); if (!Workspace.save(state.chats)) throw Error() }
  } catch {
    try { Workspace.setEnabled(false) } catch { /* Storage is unavailable, so nothing was saved. */ }
    notice('problem', t('This computer could not save your chats.'))
  }
  renderSaving()
  if (!on) await eraseStorage()
}
async function eraseChats() {
  if (!await ask({ title: t('Delete all chats?'), body: t('Every chat on this computer is deleted, with every YAG you used.'), action: t('Delete all'), danger: true })) return
  Object.assign(state, { chats: [], chatId: null, messages: [] })
  Workspace.save(state.chats)
  renderChats()
  await eraseStorage()
}
function renderSaving() {
  const on = Workspace.enabled()
  el('saveChats').checked = on
  el('keepText').textContent = t(on ? 'Chats are saved on this computer.' : 'Chats disappear when you close the app.')
  el('keepButton').textContent = t(on ? 'Stop saving' : 'Save them here')
}
function dayOf(time) {
  const midnight = new Date().setHours(0, 0, 0, 0)
  return t(time >= midnight ? 'Today' : time >= midnight - 864e5 ? 'Yesterday' : time >= midnight - 6 * 864e5 ? 'This week' : 'Earlier')
}
function renderChats() {
  const query = el('chatSearch').value.trim().toLocaleLowerCase()
  const mine = state.chats.filter(chat => chat.host === state.url), list = el('chatList')
  const found = mine.filter(chat => !query || chat.title.toLocaleLowerCase().includes(query) ||
    chat.messages.some(message => message.content.toLocaleLowerCase().includes(query)))
  el('chatSearch').hidden = mine.length < 6 && !query
  list.replaceChildren()
  let day = ''
  for (const chat of found) {
    if (day !== dayOf(chat.updated)) list.append(make('h2', {}, day = dayOf(chat.updated)))
    const current = chat.id === state.chatId
    list.append(make('div', { class: 'chat-row' + (current && state.view === 'chat' ? ' current' : '') },
      make('button', { class: 'open', title: chat.title, 'aria-current': current ? 'true' : undefined, disabled: running(), click: () => openChat(chat) }, chat.title),
      make('button', { class: 'icon', title: t('Rename'), 'aria-label': t('Rename {0}', chat.title), disabled: running(), click: () => renameChat(chat) }, icon('rename')),
      make('button', { class: 'icon', title: t('Delete'), 'aria-label': t('Delete {0}', chat.title), disabled: running(), click: () => deleteChat(chat) }, icon('delete'))))
  }
  if (!found.length) list.append(make('p', { class: 'none' }, t(query ? 'No chat contains this.' : 'Your chats appear here.')))
  renderSaving()
}

/* Route, models and messages */
function closeMenus(focus) {
  for (const name of ['host', 'model']) {
    if (focus && !el(name + 'Menu').hidden) el(name + 'Stop').focus()
    el(name + 'Menu').hidden = true
    el(name + 'Stop').setAttribute('aria-expanded', 'false')
  }
}
function toggleMenu(name) {
  const open = el(name + 'Menu').hidden
  closeMenus()
  if (!open) return
  el(name + 'Menu').hidden = false
  el(name + 'Stop').setAttribute('aria-expanded', 'true')
  if (name === 'model') { el('modelSearch').value = ''; renderModels(); el('modelSearch').focus() }
}
const placeText = place => place === 'stays' ? t('Stays on {0}', hostLabel())
  : t(place === 'internet' ? 'Leaves your network' : 'May leave your network')
function renderRoute() {
  const model = current(), place = model ? Models.place(model) : 'stays', host = Models.hostName(state.url)
  el('chatView').dataset.place = place
  el('route').classList.toggle('busy', running())
  el('hostName').textContent = host === 'this computer' ? 'YAG' : host
  el('hostTitle').textContent = t('Connected to {0}', hostLabel())
  el('hostAddress').textContent = t('{0}. The key is only in memory.', state.url)
  el('modelName').textContent = state.model || t('No model')
  el('modelPlace').replaceWith(Object.assign(placeMark(place), { id: 'modelPlace' }))
  el('modelStop').disabled = running() || !state.models.length
  el('disconnectButton').disabled = running()
  el('placeLine').replaceChildren(...(model && state.messages.length ? [placeMark(place), placeText(place)] : []))
}
function renderModels() {
  const pinned = Models.favorites(state.url)
  const found = Models.filter(state.models, el('modelSearch').value, pinned), list = el('modelList')
  list.replaceChildren()
  for (const place of ['stays', 'unknown', 'internet']) {
    const group = found.filter(model => Models.place(model) === place)
    if (!group.length) continue
    list.append(make('h3', {}, placeText(place)))
    for (const model of group) {
      const star = pinned.includes(model.id), chosen = model.id === state.model
      list.append(make('div', { class: 'model-row', 'data-model': model.id },
        make('button', { class: 'open', title: model.id, 'aria-current': chosen ? 'true' : undefined, click: () => selectModel(model) }, placeMark(place), make('span', {}, model.id), ...(chosen ? [icon('check')] : [])),
        make('button', { class: 'icon star', title: t(star ? 'Unpin' : 'Pin to the top'), 'aria-label': t(star ? 'Unpin {0}' : 'Pin {0}', model.id), 'aria-pressed': String(star), click: () => {
          if (!Models.toggle(state.url, model.id)) notice('problem', t('You can pin up to 20 models.'))
          renderModels()
        } }, icon('star'))))
    }
  }
  if (!found.length) list.append(make('p', { class: 'fine' }, t('No model has this name.')))
  markModel(0)
}
function markModel(index) {
  const rows = [...el('modelList').querySelectorAll('.model-row')]
  rows.forEach((row, at) => row.classList.toggle('active', at === index))
  rows[index]?.scrollIntoView({ block: 'nearest' })
}
/** Earlier messages never follow you to a model outside the network. */
function selectModel(model) {
  if (running()) return
  const moved = state.messages.length > 0 && model.id !== state.model && Models.place(model) !== 'stays'
  state.model = model.id
  if (moved) startChat()
  else show('chat')
  if (moved) notice('problem', t('This is a new chat, so the earlier messages stay where they were.'), true)
}
/** Puts nodes in the places of {0}, {1}… so that a translation can move them. */
const rich = (text, ...nodes) => t(text).split(/\{(\d)\}/).map((part, at) => at % 2 ? nodes[part] : part)
const STARTERS = [
  ['Summarise a text', 'Summarise this text in a few points:\n\n'],
  ['Write an email', 'Write a short and polite email to say that '],
  ['Translate', 'Translate into English:\n\n'],
  ['Explain some code', 'Explain what this code does, step by step:\n\n']
]
function renderWelcome() {
  const model = current(), empty = !state.messages.length, name = text => make('span', { class: 'name' }, text)
  el('welcome').hidden = !empty
  el('welcomeText').hidden = el('lookAgain').hidden = !!model
  el('composer').hidden = !model
  el('starters').hidden = !empty || !model
  if (!empty) return
  if (!model) {
    el('welcomeTitle').textContent = t('This YAG has no models yet.')
    el('welcomeText').textContent = t('Add one in the YAG Console on {0}, then look again.', hostLabel())
    return
  }
  const place = Models.place(model)
  el('welcomeTitle').replaceChildren(...(place === 'stays' ? rich('What you write stays on {0}', name(hostLabel() + '.'))
    : place === 'internet' ? rich('What you write goes over the internet to {0}', name(model.id + '.'))
      : [t('What you write may leave your network.')]))
  el('starters').replaceChildren(...STARTERS.map(([label, text]) => make('button', { class: 'small', click: () => {
    el('prompt').value = t(text)
    el('prompt').focus()
    resizePrompt()
  } }, t(label))))
}
function fileChip(file, remove) {
  const picture = file.url && make('img', { src: file.url, alt: '' })
  return make('li', {}, picture || icon('file'), make('span', {}, file.name),
    ...(remove ? [make('button', { class: 'icon', 'aria-label': t('Remove {0}', file.name), click: remove }, icon('close'))] : []))
}
function renderFiles() {
  el('attached').hidden = !state.files.length
  el('attached').replaceChildren(...state.files.map(file => fileChip(file, () => {
    state.files = state.files.filter(other => other !== file)
    renderFiles()
    el('prompt').focus()
  })))
  resizePrompt()
}
async function attach(list) {
  for (const file of [...list]) {
    if (state.files.length >= Attachments.limit) { notice('problem', t('You can attach up to 10 files.')); break }
    try {
      const item = await Attachments.read(file)
      state.files = [...state.files.filter(other => other.name !== item.name), item]
    } catch (error) { notice('problem', error.text ? t(error.text, error.name) : explain(error)) }
  }
  renderFiles()
  el('prompt').focus()
}
function edit(at) {
  if (running()) return
  const message = state.messages[at]
  state.editing = at
  state.files = (message.files || []).filter(file => file.url || typeof file.text === 'string')
  el('prompt').value = message.content
  el('editing').hidden = false
  renderFiles()
  el('prompt').focus()
}
function stopEditing() {
  state.editing = -1
  state.files = []
  el('prompt').value = ''
  el('editing').hidden = true
  renderFiles()
}
function renderQuestion(message, at, last) {
  const files = message.files || [], pictures = files.filter(file => file.url), others = files.filter(file => !file.url)
  return make('article', { class: 'user', 'data-place': message.place },
    ...(pictures.length ? [make('div', { class: 'pictures' }, ...pictures.map(file => make('img', { src: file.url, alt: file.name })))] : []),
    ...(others.length ? [make('ul', { class: 'chips' }, ...others.map(file => fileChip(file)))] : []),
    make('div', { class: 'said' },
      ...(running() ? [] : [make('button', { class: 'icon', title: t('Edit'), 'aria-label': t('Edit'), click: () => edit(at) }, icon('rename'))]),
      ...(message.content ? [make('div', { class: 'bubble' }, message.content)] : [])),
    ...(last && !running() ? [make('button', { class: 'quiet', click: tryAgain }, icon('retry'), t('Try again'))] : []))
}
/** The model's own notes, open only while there is nothing else to read. */
function renderReasoning(message, open) {
  return make('details', { class: 'reasoning', open }, make('summary', {}, make('span', {}, t(open ? 'Thinking…' : 'How it got there'))), make('p', {}, message.reasoning))
}
function renderAnswer(message, last) {
  const text = make('div', { class: 'prose' }), speed = message.tokens && message.seconds > 0.2
  Markdown.render(text, message.content)
  return make('article', { class: 'answer' }, ...(message.reasoning ? [renderReasoning(message, false)] : []), text, make('footer', {},
    make('button', { class: 'quiet', click: event => copy(message.content, event.currentTarget) }, icon('copy'), t('Copy')),
    ...(last ? [make('button', { class: 'quiet', click: tryAgain }, icon('retry'), t('Try again'))] : []),
    make('span', {}, [message.model, message.tokens && t('{0} tokens', number(message.tokens)), speed && t('{0} per second', number(message.tokens / message.seconds, 1))].filter(Boolean).join(', '))))
}
let live = null
/** The answer on its way: updated in place, so that nothing blinks. */
function startArriving(message) {
  const envelope = el('hostStop').querySelector('.mark').cloneNode(true)
  live = {
    message, text: make('div', { class: 'prose' }), reasoning: null,
    waiting: make('p', { class: 'waiting', role: 'status' }, envelope, t('Waiting for {0}…', state.model))
  }
  live.node = make('article', { class: 'answer busy' }, live.waiting, live.text)
  return live.node
}
let frame = 0
function renderArriving() {
  frame ||= requestAnimationFrame(() => {
    frame = 0
    if (!running() || !live) return
    const { message, node } = live, scroll = el('scroll')
    const follow = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 90 // Unless you scrolled up.
    if (message.reasoning || message.content) live.waiting.remove()
    if (message.reasoning) {
      if (!live.reasoning) node.prepend(live.reasoning = renderReasoning(message, true))
      live.reasoning.lastChild.textContent = message.reasoning
    }
    if (message.content) {
      if (live.reasoning && !live.text.hasChildNodes()) {
        live.reasoning.open = false
        live.reasoning.querySelector('span').textContent = t('How it got there')
      }
      Markdown.render(live.text, message.content)
    }
    if (follow) scroll.scrollTop = scroll.scrollHeight
  })
}
function renderMessages() {
  const last = state.messages.length - 1
  el('messages').replaceChildren(...state.messages.map((message, at) => message.role === 'user' ? renderQuestion(message, at, at === last)
    : at === last && running() ? startArriving(message) : renderAnswer(message, at === last)))
  if (!running()) live = null
  el('scroll').scrollTop = el('scroll').scrollHeight
}
function renderChat() {
  el('chatView').classList.toggle('empty', !state.messages.length)
  el('chatTitle').textContent = titleOf(state.messages)
  el('chatTitle').hidden = !state.messages.length
  el('prompt').placeholder = state.model ? t('Write to {0}', state.model) : ''
  el('sendButton').hidden = running()
  el('stopButton').hidden = !running()
  el('newChat').disabled = running()
  el('copyChat').hidden = !state.messages.length || running()
  el('editing').hidden = state.editing < 0
  renderRoute()
  renderWelcome()
  renderMessages()
  renderFiles()
  renderChats()
}
function resizePrompt() {
  const prompt = el('prompt'), text = prompt.value.trim()
  prompt.style.height = 'auto'
  prompt.style.height = prompt.scrollHeight + 'px'
  el('sendButton').disabled = !state.model || (!text && !state.files.length)
  el('starters').classList.toggle('away', prompt.value !== '') // They would replace what you wrote.
  // The letter in the envelope fills up as you write.
  el('envelope').querySelectorAll('.letter path + path').forEach((line, at) => {
    line.style.strokeDashoffset = 1.2 - 1.2 * Math.max(0, Math.min(1, prompt.value.length / 28 - at))
  })
}

/* Asking */
function send(event) {
  event?.preventDefault()
  const content = el('prompt').value.trim(), files = state.files, model = current()
  if (running() || !model || (!content && !files.length)) return
  const kept = state.editing < 0 ? state.messages.length : state.editing
  if (kept >= Workspace.limits.messages - 2) return notice('problem', t('This chat is full. Start a new one.'))
  withConsent(() => {
    state.messages = [...state.messages.slice(0, kept), { role: 'user', content, files }]
    stopEditing()
    answer()
  })
}
function tryAgain() {
  withConsent(() => {
    if (state.messages.at(-1).role === 'assistant') state.messages.pop()
    if (state.editing >= 0) stopEditing()
    answer()
  })
}
let consented = null
/** Nothing goes to a model that may be outside the network until you say so. */
function withConsent(action) {
  const model = current(), place = Models.place(model), whole = state.messages.length > 0
  if (!model) return
  if (place === 'stays' || state.allowed.has(model.id)) return action()
  el('consentText').textContent = place === 'internet'
    ? t(whole ? '{0} runs on the internet. This whole chat will leave your network, and its provider may charge you.' : '{0} runs on the internet. Your message will leave your network, and its provider may charge you.', model.id)
    : t(whole ? 'YAG cannot tell where {0} runs. This whole chat may leave your network, and a provider may charge you.' : 'YAG cannot tell where {0} runs. Your message may leave your network, and a provider may charge you.', model.id)
  consented = action
  notice('problem')
  el('consent').hidden = false
  el('consentCancel').focus()
}
async function answer() {
  if (running()) return
  const messages = state.messages.map(Attachments.wire).filter(message => message.content.length)
  if (settings.instructions.trim()) messages.unshift({ role: 'system', content: settings.instructions.trim() })
  const reply = { role: 'assistant', content: '', reasoning: '', model: state.model }, requestId = crypto.randomUUID(), channel = new core.Channel()
  state.messages.at(-1).place = Models.place(current()) // The colour of a message says where it went.
  state.messages.push(reply)
  state.requestId = requestId
  notice('problem')
  let first = 0
  channel.onmessage = event => {
    if (state.requestId !== requestId) return
    if (event.kind === 'thinking') reply.reasoning += event.text || ''
    else if (event.kind === 'delta' && typeof event.text === 'string') reply.content += event.text
    else if (event.kind === 'usage') Object.assign(reply, { tokens: event.completion_tokens, seconds: (performance.now() - first) / 1000 })
    first ||= performance.now()
    renderArriving()
  }
  renderChat()
  let problem = '', stopped = false
  try {
    await native('stream_chat', { url: state.url, apiKey: state.key, model: state.model, messages, requestId, onEvent: channel, temperature: settings.temperature, maxTokens: settings.maxTokens })
  } catch (error) {
    stopped = String(error) === 'Generation stopped'
    if (!stopped) problem = explain(error)
  }
  if (!reply.content) state.messages.pop()
  state.requestId = null
  if (!problem && !stopped && !reply.content) problem = t(reply.reasoning ? 'The model used its whole answer to think. Raise the longest answer in Preferences.' : 'The model sent an empty answer. Try again.')
  notice('problem', problem)
  keepChat()
  if (state.view === 'chat') { renderChat(); el('prompt').focus() } else renderChats()
}
async function stop() {
  if (!running()) return
  try { await native('cancel_chat', { requestId: state.requestId }) } catch (error) { notice('problem', explain(error)) }
}

/* Preferences */
function renderContacts() {
  const contacts = Contacts.list()
  el('contacts').replaceChildren(contacts.length
    ? make('table', {}, make('tr', {}, ...['Address', 'For', 'Times'].map(name => make('th', { scope: 'col' }, t(name)))),
      ...contacts.map(({ address, purpose, times }) => make('tr', {}, make('td', {}, t(address)), make('td', {}, t(purpose)), make('td', {}, String(times)))))
    : make('p', { class: 'fine' }, t('Nothing.')))
}
function renderPreferences(fromTop = true) {
  renderSaving()
  renderChats()
  renderContacts()
  renderRelay()
  el('temperature').value = settings.temperature
  el('temperatureValue').value = number(settings.temperature, 1)
  el('maxTokens').value = settings.maxTokens
  el('instructions').value = settings.instructions
  for (const name of Object.keys(CHOICES)) for (const input of document.getElementsByName(name)) input.checked = input.value === settings[name]
  if (fromTop) el('preferencesView').scrollTop = 0
}
function renderRelay() {
  el('relayButton').textContent = t(state.relay ? 'Close local address' : 'Open local address')
  el('relayButton').disabled = !state.url
  el('relayExternal').disabled = !!state.relay
  el('relayDetails').hidden = !state.relay
  el('relayUrl').textContent = state.relay ? state.relay.url + '/v1' : ''
  el('relayKey').textContent = state.relay?.token || ''
}
async function toggleRelay() {
  const allowExternal = el('relayExternal').checked
  notice('relayProblem')
  if (!state.relay && allowExternal && !await ask({ title: t('Include models that may leave your network?'), body: t('Any program that has the local key can then send messages to outside providers, and you may be charged.'), action: t('Include them') })) {
    el('relayExternal').checked = false
    return
  }
  try {
    if (state.relay) { await native('stop_relay'); state.relay = null; el('relayExternal').checked = false }
    else state.relay = await native('start_relay', { url: state.url, apiKey: state.key, allowExternal })
  } catch (error) {
    notice('relayProblem', /^No relay-eligible/.test(String(error)) ? t('No model is certain to stay on your network. Turn on the option above to include the others.') : explain(error))
  }
  renderRelay()
}
async function checkUpdates() {
  if (state.checking) return
  state.checking = true
  el('checkUpdates').disabled = true
  el('updateStatus').textContent = t('Asking GitHub…')
  try {
    const update = state.update = await native('check_updates')
    const ready = update.update_available && update.download_supported
    el('updateStatus').textContent = t(!update.update_available ? 'You have the latest version ({0}).'
      : ready ? '{0} is available.' : '{0} is available, but not for this kind of computer.', update.latest)
    el('downloadUpdate').hidden = !ready
    el('copyRelease').hidden = false
    el('updateNotice').hidden = !update.update_available
    el('updateNotice').querySelector('span').textContent = t('{0} is available', update.latest)
  } catch (error) { el('updateStatus').textContent = explain(error) }
  state.checking = false
  el('checkUpdates').disabled = false
}
async function downloadUpdate() {
  el('downloadUpdate').disabled = true
  el('updateStatus').textContent = t('Downloading and checking the file…')
  try { el('updateStatus').textContent = t('Saved to {0}. Close YAG, then open it to install.', await native('download_update', { tag: state.update.latest })) }
  catch (error) { el('updateStatus').textContent = t('Not downloaded: {0}', explain(error)) }
  el('downloadUpdate').disabled = false
}

/* Wiring */
const on = (id, event, action) => el(id).addEventListener(event, action)
on('connectForm', 'submit', connect)
on('useThisComputer', 'click', () => { el('address').value = 'http://127.0.0.1:8080'; el('key').focus() })
on('findHosts', 'click', findHosts)
on('connectPreferences', 'click', () => show('preferences'))
on('preferencesButton', 'click', () => show('preferences'))
on('updateNotice', 'click', () => { show('preferences'); el('checkUpdates').scrollIntoView({ block: 'center' }) })
on('closePreferences', 'click', leavePreferences)
on('newChat', 'click', startChat)
on('chatSearch', 'input', renderChats)
on('keepButton', 'click', () => setSaving(!Workspace.enabled()))
on('saveChats', 'change', () => setSaving(el('saveChats').checked))
on('eraseChats', 'click', eraseChats)
on('hostStop', 'click', () => toggleMenu('host'))
on('modelStop', 'click', () => toggleMenu('model'))
on('disconnectButton', 'click', disconnect)
on('refreshModels', 'click', refreshModels)
on('modelSearch', 'input', renderModels)
on('modelSearch', 'keydown', event => {
  const rows = [...el('modelList').querySelectorAll('.model-row')], at = rows.findIndex(row => row.classList.contains('active'))
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault()
    markModel(Math.max(0, Math.min(rows.length - 1, at + (event.key === 'ArrowDown' ? 1 : -1))))
  } else if (event.key === 'Enter' && rows[at]) {
    event.preventDefault()
    selectModel(state.models.find(model => model.id === rows[at].dataset.model))
  }
})
on('copyChat', 'click', event => copy(state.messages.map(message =>
  `## ${message.role === 'user' ? t('You') : message.model || state.model}\n\n${Attachments.wire({ ...message, files: message.files?.map(({ name, text }) => ({ name, text })) }).content}`).join('\n\n'), event.currentTarget))
on('composer', 'submit', send)
on('stopButton', 'click', stop)
on('prompt', 'input', () => { el('consent').hidden = true; resizePrompt() })
on('prompt', 'keydown', event => { if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) send(event) })
on('consentSend', 'click', () => { state.allowed.add(state.model); el('consent').hidden = true; consented() })
on('consentCancel', 'click', () => { el('consent').hidden = true; el('prompt').focus() })
el('problem').querySelector('button').addEventListener('click', () => notice('problem'))
on('attachButton', 'click', () => el('attachInput').click())
on('attachInput', 'change', async () => { await attach(el('attachInput').files); el('attachInput').value = '' })
on('prompt', 'paste', event => { if (event.clipboardData.files.length) { event.preventDefault(); attach(event.clipboardData.files) } })
on('chatView', 'dragover', event => { event.preventDefault(); el('composer').classList.add('drop') })
on('chatView', 'dragleave', () => el('composer').classList.remove('drop'))
on('chatView', 'drop', event => { event.preventDefault(); el('composer').classList.remove('drop'); if (!running()) attach(event.dataTransfer.files) })
on('stopEditing', 'click', () => { stopEditing(); el('prompt').focus() })
on('lookAgain', 'click', refreshModels)
on('jump', 'click', event => { if (event.target.dataset.to) el(event.target.dataset.to).scrollIntoView() })
for (const name of Object.keys(CHOICES)) for (const input of document.getElementsByName(name)) input.addEventListener('change', () => {
  settings[name] = input.value
  keepSettings()
  if (name === 'theme') tellSystem()
  applyLook()
  renderPreferences(false)
})
on('temperature', 'input', () => { settings.temperature = Number(el('temperature').value); el('temperatureValue').value = number(settings.temperature, 1); keepSettings() })
on('maxTokens', 'change', () => {
  const tokens = Math.round(Number(el('maxTokens').value))
  el('maxTokens').value = settings.maxTokens = tokens ? Math.min(8192, Math.max(64, tokens)) : 4096
  keepSettings()
})
on('instructions', 'input', () => { settings.instructions = el('instructions').value; keepSettings() })
on('relayButton', 'click', toggleRelay)
on('autoUpdates', 'change', () => {
  if (!el('autoUpdates').checked) return localStorage.removeItem(AUTO_UPDATES)
  localStorage.setItem(AUTO_UPDATES, 'true')
  checkUpdates()
})
on('checkUpdates', 'click', checkUpdates)
on('downloadUpdate', 'click', downloadUpdate)
on('copyRelease', 'click', event => copy(state.update.url, event.currentTarget))
on('askCancel', 'click', () => el('ask').close(''))
for (const button of document.querySelectorAll('[data-copy]')) button.addEventListener('click', () => copy(el(button.dataset.copy).textContent, button))
document.addEventListener('pointerdown', event => { if (!event.target.closest('.menu, #hostStop, #modelStop')) closeMenus() })
document.addEventListener('keydown', event => {
  if (el('ask').open) return
  if (event.key === 'Escape') {
    if (!el('hostMenu').hidden || !el('modelMenu').hidden) return closeMenus(true)
    if (state.view === 'preferences') return leavePreferences()
    if (!el('consent').hidden) { el('consent').hidden = true; return el('prompt').focus() }
    if (running()) return stop()
    if (state.editing >= 0) stopEditing()
  }
  if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey || !state.url) return
  const action = { k: () => { if (state.view !== 'chat') show('chat'); if (state.models.length && !running()) toggleMenu('model') }, n: startChat, ',': () => show('preferences') }[event.key.toLowerCase()]
  if (action) { event.preventDefault(); action() }
})

if (/mac/i.test(navigator.platform)) for (const key of document.querySelectorAll('kbd')) key.textContent = key.textContent.replace('Ctrl', 'Cmd')
loadSettings()
applyLook()
if (settings.theme !== 'system') tellSystem()
el('address').value = localStorage.getItem(ADDRESS) || ''
el('autoUpdates').checked = localStorage.getItem(AUTO_UPDATES) === 'true'
localStorage.removeItem('yag.desktop.setupComplete.v1') // Left by versions with a setup assistant.
app.getVersion().then(version => { el('version').textContent = 'YAG Desktop ' + version }, () => {})
renderSaving()
show('connect')
requestAnimationFrame(() => requestAnimationFrame(() => el('connectEnvelope').classList.remove('closed')))
if (el('autoUpdates').checked) checkUpdates()
