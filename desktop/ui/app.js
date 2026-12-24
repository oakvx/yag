'use strict'

// This page has no network, file or shell access. The native bridge makes every
// request, checks certificates and records nothing.
const { core, app } = window.__TAURI__
const Workspace = window.YagWorkspace
const Models = window.YagModels
const Contacts = window.YagContacts
const Markdown = window.YagMarkdown
const ADDRESS = 'yag.desktop.url'
const AUTO_UPDATES = 'yag.desktop.autoUpdateCheck.v1'

const el = id => document.getElementById(id)
const state = {
  view: 'connect', url: '', key: '', // The key is never written anywhere.
  models: [], model: '', chats: Workspace.load(), chatId: null, messages: [],
  requestId: null, thinking: false, tokens: 0,
  temperature: 0.7, maxTokens: 4096, instructions: '',
  relay: null, update: null, checking: false,
  allowed: new Set() // Models outside the network that you accepted, until you disconnect.
}
const running = () => state.requestId !== null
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
  button.replaceChildren(icon(worked ? 'check' : 'close'), ...(button.classList.contains('icon') ? [] : [worked ? 'Copied' : 'Not allowed']))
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
  const text = String(error?.message || error), host = Models.hostName(url)
  if (/^HTTP 401/.test(text)) return 'YAG does not know this key. Copy the whole value, without spaces.'
  if (/^HTTP 403/.test(text)) return 'This key is not allowed to do that. Ask for one that can chat and list models.'
  if (/^HTTP 429/.test(text)) return 'YAG is busy or this key reached its limit. Try again in a moment.'
  if (/^HTTP 50[234]/.test(text)) return 'YAG answers, but the model server behind it does not.'
  if (/^Cannot (reach YAG|start inference)/.test(text)) {
    return host === 'this computer' ? 'No answer from YAG on this computer. Check that it is running.'
      : `No answer from ${host}. Check that YAG is running there and that this computer trusts its certificate.`
  }
  if (/^(Conversation exceeds|HTTP 413)/.test(text)) return 'This chat is too long to send again. Start a new one.'
  return text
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
    notice('connectError', url ? 'Enter the key.' : 'Enter the address of your YAG.')
    return el(url ? 'key' : 'address').focus()
  }
  el('address').value = url
  notice('connectError')
  button.disabled = true
  button.textContent = 'Connecting…'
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
    button.textContent = 'Connect'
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
  Object.assign(state, { url: '', key: '', models: [], model: '', chatId: null, messages: [] })
  state.allowed.clear()
  show('connect')
}
async function findHosts() {
  const button = el('findHosts'), list = el('foundHosts')
  button.disabled = true
  list.textContent = 'Looking for YAG on your network…'
  try {
    const hosts = await native('discover_hosts')
    list.replaceChildren(...hosts.map(host => make('button', { class: 'small', click: () => {
      el('address').value = host.url
      list.replaceChildren()
      el('key').focus()
    } }, host.name.replace(/\._yag\._tcp\.local\.?$/, ''), make('small', {}, new URL(host.url).host))))
    if (!hosts.length) list.textContent = 'None found. YAG shows up here only if its owner announces it; you can type the address instead.'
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
const titleOf = messages => messages.length ? messages[0].content.trim().split('\n')[0].slice(0, 60) : ''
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
  if (chat.title === 'New chat') chat.title = titleOf(state.messages)
  state.chats.sort((a, b) => b.updated - a.updated)
  state.chats.length = Math.min(state.chats.length, Workspace.limits.chats)
  if (Workspace.enabled() && !Workspace.save(state.chats)) notice('problem', 'This computer could not save your chats. Free some space or delete old chats.')
}
function startChat() {
  if (running()) return
  Object.assign(state, { chatId: null, messages: [], tokens: 0 })
  notice('problem')
  show('chat')
}
function openChat(chat) {
  if (running()) return
  const known = state.models.some(model => model.id === chat.model)
  Object.assign(state, { chatId: chat.id, messages: chat.messages.map(message => ({ ...message })), tokens: 0 })
  state.model = known ? chat.model : firstModel(state.url)
  if (!known) state.allowed.delete(state.model) // These messages were written for another model.
  notice('problem', known ? '' : `${chat.model} is no longer on this YAG. Your next message goes to ${state.model || 'the model you choose'}.`, true)
  show('chat')
}
async function renameChat(chat) {
  const title = await ask({ title: 'Rename chat', action: 'Rename', value: chat.title })
  if (!title) return
  chat.title = title.slice(0, 100)
  Workspace.save(state.chats)
  renderChats()
}
async function deleteChat(chat) {
  if (!await ask({ title: 'Delete this chat?', body: `“${chat.title}” will be deleted from this computer.`, action: 'Delete', danger: true })) return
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
    notice('problem', 'The chats are deleted, but this computer may keep traces of them until it reuses the space.')
  }
  for (const [name, value] of Object.entries(kept)) if (localStorage.getItem(name) === null) localStorage.setItem(name, value)
}
async function setSaving(on) {
  if (!on && !await ask({ title: 'Stop saving chats?', body: 'The saved copies are deleted from this computer. Open chats stay until you close the app.', action: 'Stop and delete copies', danger: true })) return renderSaving()
  try {
    Workspace.setEnabled(on)
    if (on) { keepChat(); if (!Workspace.save(state.chats)) throw Error() }
  } catch {
    try { Workspace.setEnabled(false) } catch { /* Storage is unavailable, so nothing was saved. */ }
    notice('problem', 'This computer could not save your chats.')
  }
  renderSaving()
  if (!on) await eraseStorage()
}
async function eraseChats() {
  if (!await ask({ title: 'Delete all chats?', body: 'Every chat on this computer is deleted, with every YAG you used.', action: 'Delete all', danger: true })) return
  Object.assign(state, { chats: [], chatId: null, messages: [] })
  Workspace.save(state.chats)
  renderChats()
  await eraseStorage()
}
function renderSaving() {
  const on = Workspace.enabled()
  el('saveChats').checked = on
  el('keepText').textContent = on ? 'Chats are saved on this computer.' : 'Chats disappear when you close the app.'
  el('keepButton').textContent = on ? 'Stop' : 'Save them here'
}
function renderChats() {
  const query = el('chatSearch').value.trim().toLocaleLowerCase()
  const mine = state.chats.filter(chat => chat.host === state.url)
  const found = mine.filter(chat => !query || chat.title.toLocaleLowerCase().includes(query) ||
    chat.messages.some(message => message.content.toLocaleLowerCase().includes(query)))
  el('chatSearch').hidden = mine.length < 8 && !query
  el('chatList').replaceChildren(...found.map(chat => make('div', { class: 'chat-row' + (chat.id === state.chatId && state.view === 'chat' ? ' current' : '') },
    make('button', { class: 'open', title: chat.title, 'aria-current': chat.id === state.chatId ? 'true' : undefined, disabled: running(), click: () => openChat(chat) }, chat.title),
    make('button', { class: 'icon', title: 'Rename', 'aria-label': 'Rename ' + chat.title, disabled: running(), click: () => renameChat(chat) }, icon('rename')),
    make('button', { class: 'icon', title: 'Delete', 'aria-label': 'Delete ' + chat.title, disabled: running(), click: () => deleteChat(chat) }, icon('delete')))))
  if (!found.length) el('chatList').append(make('p', { class: 'none' }, query ? 'No chat contains this.' : 'Your chats appear here.'))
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
const placeText = (place, host) => ({
  stays: `Stays on ${host}`, internet: 'Leaves your network', unknown: 'May leave your network'
})[place]
function renderRoute() {
  const model = current(), place = model ? Models.place(model) : 'stays', host = Models.hostName(state.url), route = el('route')
  route.dataset.place = place
  route.classList.toggle('busy', running())
  el('hostName').textContent = host === 'this computer' ? 'YAG' : host
  el('hostTitle').textContent = 'Connected to ' + host
  el('hostAddress').textContent = `${state.url}. The key is only in memory.`
  el('modelName').textContent = state.model || 'No model'
  el('modelPlace').replaceWith(Object.assign(placeMark(place), { id: 'modelPlace' }))
  el('modelStop').disabled = running() || !state.models.length
  el('disconnectButton').disabled = running()
  el('placeLine').replaceChildren(...(model && state.messages.length ? [placeMark(place), placeText(place, host)] : []))
}
function renderModels() {
  const pinned = Models.favorites(state.url), host = Models.hostName(state.url)
  const found = Models.filter(state.models, el('modelSearch').value, pinned), list = el('modelList')
  list.replaceChildren()
  for (const place of ['stays', 'unknown', 'internet']) {
    const group = found.filter(model => Models.place(model) === place)
    if (!group.length) continue
    list.append(make('h3', {}, placeText(place, host)))
    for (const model of group) {
      const star = pinned.includes(model.id), chosen = model.id === state.model
      list.append(make('div', { class: 'model-row', 'data-model': model.id },
        make('button', { class: 'open', title: model.id, 'aria-current': chosen ? 'true' : undefined, click: () => selectModel(model) }, placeMark(place), make('span', {}, model.id), ...(chosen ? [icon('check')] : [])),
        make('button', { class: 'icon star', title: star ? 'Unpin' : 'Pin to the top', 'aria-label': (star ? 'Unpin ' : 'Pin ') + model.id, 'aria-pressed': String(star), click: () => {
          if (!Models.toggle(state.url, model.id)) notice('problem', 'You can pin up to 20 models.')
          renderModels()
        } }, icon('star'))))
    }
  }
  if (!found.length) list.append(make('p', { class: 'fine' }, 'No model has this name.'))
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
  if (moved) notice('problem', 'A new chat, so that the earlier messages stay where they were.', true)
}
function renderWelcome() {
  const model = current(), host = Models.hostName(state.url), box = el('welcome')
  box.hidden = state.messages.length > 0
  if (!model) {
    return box.replaceChildren(make('h1', {}, 'This YAG has no models yet.'), make('p', {}, `Add one in the YAG Console on ${host}, then look again.`),
      make('button', { class: 'small', click: refreshModels }, 'Look again'))
  }
  const place = Models.place(model)
  box.replaceChildren(make('h1', {}, ...(place === 'stays' ? ['What you write stays on ', make('span', { class: 'name' }, host + '.')]
    : place === 'internet' ? ['What you write goes over the internet to ', make('span', { class: 'name' }, model.id + '.')]
    : ['What you write may leave your network.'])))
}
function renderMessage(message, last) {
  if (message.role === 'user') {
    const failed = last && !running()
    return make('article', { class: 'user' }, make('div', { class: 'bubble' }, message.content),
      ...(failed ? [make('button', { class: 'quiet', click: tryAgain }, icon('retry'), 'Try again')] : []))
  }
  const text = make('div', { class: 'prose' })
  if (last && running() && !message.content) {
    text.className = 'waiting'
    text.textContent = state.thinking ? 'Thinking…' : `Waiting for ${state.model}…`
    return make('article', { class: 'answer' }, text)
  }
  Markdown.render(text, message.content)
  const node = make('article', { class: 'answer' }, text)
  if (last && running()) return node
  node.append(make('footer', {},
    make('button', { class: 'quiet', click: event => copy(message.content, event.currentTarget) }, icon('copy'), 'Copy'),
    ...(last ? [make('button', { class: 'quiet', click: tryAgain }, icon('retry'), 'Try again')] : []),
    make('span', {}, (message.model || '') + (last && state.tokens ? `, ${state.tokens} tokens` : ''))))
  return node
}
function renderMessages() {
  const last = state.messages.length - 1
  el('messages').replaceChildren(...state.messages.map((message, at) => renderMessage(message, at === last)))
  el('scroll').scrollTop = el('scroll').scrollHeight
}
let frame = 0
/** Redraws only the answer that is arriving, and follows it unless you scrolled up. */
function renderArriving() {
  frame ||= requestAnimationFrame(() => {
    frame = 0
    if (!running()) return
    const scroll = el('scroll'), follow = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 90
    el('messages').lastElementChild?.replaceWith(renderMessage(state.messages.at(-1), true))
    if (follow) scroll.scrollTop = scroll.scrollHeight
  })
}
function renderChat() {
  el('chatView').classList.toggle('empty', !state.messages.length)
  el('chatTitle').textContent = titleOf(state.messages)
  el('chatTitle').hidden = !state.messages.length
  el('prompt').disabled = !state.model
  el('prompt').placeholder = state.model ? `Write to ${state.model}` : ''
  el('sendButton').hidden = running()
  el('stopButton').hidden = !running()
  el('sendButton').disabled = !state.model || !el('prompt').value.trim()
  el('newChat').disabled = running()
  el('copyChat').hidden = !state.messages.length || running()
  renderRoute()
  renderWelcome()
  renderMessages()
  renderChats()
}
function resizePrompt() {
  const prompt = el('prompt')
  prompt.style.height = 'auto'
  prompt.style.height = prompt.scrollHeight + 'px'
  el('sendButton').disabled = !state.model || !prompt.value.trim()
}

/* Asking */
function send(event) {
  event?.preventDefault()
  const content = el('prompt').value.trim(), model = current()
  if (running() || !content || !model) return
  if (state.messages.length >= Workspace.limits.messages - 2) return notice('problem', 'This chat is full. Start a new one.')
  withConsent(() => {
    state.messages.push({ role: 'user', content })
    el('prompt').value = ''
    resizePrompt()
    answer()
  })
}
function tryAgain() {
  withConsent(() => {
    if (state.messages.at(-1).role === 'assistant') state.messages.pop()
    answer()
  })
}
let consented = null
/** Nothing goes to a model that may be outside the network until you say so. */
function withConsent(action) {
  const model = current(), place = Models.place(model), what = state.messages.length ? 'This whole chat' : 'Your message'
  if (!model) return
  if (place === 'stays' || state.allowed.has(model.id)) return action()
  el('consentText').textContent = place === 'internet'
    ? `${model.id} runs on the internet. ${what} will leave your network, and its provider may charge you.`
    : `YAG cannot tell where ${model.id} runs. ${what} may leave your network, and a provider may charge you.`
  consented = action
  el('consent').hidden = false
  el('consentCancel').focus()
}
async function answer() {
  if (running()) return
  const messages = state.messages.map(({ role, content }) => ({ role, content }))
  if (state.instructions.trim()) messages.unshift({ role: 'system', content: state.instructions.trim() })
  const reply = { role: 'assistant', content: '', model: state.model }, requestId = crypto.randomUUID(), channel = new core.Channel()
  state.messages.push(reply)
  Object.assign(state, { requestId, thinking: false, tokens: 0 })
  notice('problem')
  channel.onmessage = event => {
    if (state.requestId !== requestId) return
    if (event.kind === 'thinking') state.thinking = true
    else if (event.kind === 'delta' && typeof event.text === 'string') reply.content += event.text
    else if (event.kind === 'usage') state.tokens = event.completion_tokens
    renderArriving()
  }
  renderChat()
  let problem = ''
  try {
    await native('stream_chat', { url: state.url, apiKey: state.key, model: state.model, messages, requestId, onEvent: channel, temperature: state.temperature, maxTokens: state.maxTokens })
  } catch (error) {
    if (String(error) !== 'Generation stopped') problem = explain(error)
  }
  if (!reply.content) state.messages.pop()
  state.requestId = null
  if (!problem && !reply.content && state.thinking) problem = 'The model used its whole answer to think. Raise the longest answer in Preferences.'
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
    ? make('table', {}, make('tr', {}, ...['Address', 'For', 'Times'].map(name => make('th', { scope: 'col' }, name))),
      ...contacts.map(({ address, purpose, times }) => make('tr', {}, make('td', {}, address), make('td', {}, purpose), make('td', {}, String(times)))))
    : make('p', { class: 'fine' }, 'Nothing.'))
}
function renderPreferences() {
  renderSaving()
  renderChats()
  renderContacts()
  renderRelay()
  el('temperature').value = state.temperature
  el('temperatureValue').value = state.temperature.toFixed(1)
  el('maxTokens').value = state.maxTokens
  el('instructions').value = state.instructions
  el('preferencesView').scrollTop = 0
}
function renderRelay() {
  el('relayButton').textContent = state.relay ? 'Close local address' : 'Open local address'
  el('relayButton').disabled = !state.url
  el('relayExternal').disabled = !!state.relay
  el('relayDetails').hidden = !state.relay
  el('relayUrl').textContent = state.relay ? state.relay.url + '/v1' : ''
  el('relayKey').textContent = state.relay?.token || ''
}
async function toggleRelay() {
  const allowExternal = el('relayExternal').checked
  notice('relayProblem')
  if (!state.relay && allowExternal && !await ask({ title: 'Include models that may leave your network?', body: 'Any program that has the local key can then send messages to outside providers, and you may be charged.', action: 'Include them' })) {
    el('relayExternal').checked = false
    return
  }
  try {
    if (state.relay) { await native('stop_relay'); state.relay = null; el('relayExternal').checked = false }
    else state.relay = await native('start_relay', { url: state.url, apiKey: state.key, allowExternal })
  } catch (error) {
    notice('relayProblem', /^No relay-eligible/.test(String(error)) ? 'No model is certain to stay on your network. Turn on the option above to include the others.' : explain(error))
  }
  renderRelay()
}
async function checkUpdates() {
  if (state.checking) return
  state.checking = true
  el('checkUpdates').disabled = true
  el('updateStatus').textContent = 'Asking GitHub…'
  try {
    const update = state.update = await native('check_updates')
    const ready = update.update_available && update.download_supported
    el('updateStatus').textContent = !update.update_available ? `You have the latest version (${update.latest}).`
      : ready ? `${update.latest} is available.` : `${update.latest} is available, but not for this kind of computer.`
    el('downloadUpdate').hidden = !ready
    el('copyRelease').hidden = false
    el('updateNotice').hidden = !update.update_available
    el('updateNotice').querySelector('span').textContent = `${update.latest} is available`
  } catch (error) { el('updateStatus').textContent = explain(error) }
  state.checking = false
  el('checkUpdates').disabled = false
}
async function downloadUpdate() {
  el('downloadUpdate').disabled = true
  el('updateStatus').textContent = 'Downloading and checking the file…'
  try { el('updateStatus').textContent = `Saved to ${await native('download_update', { tag: state.update.latest })}. Close YAG, then open it to install.` }
  catch (error) { el('updateStatus').textContent = 'Not downloaded: ' + explain(error) }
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
  `## ${message.role === 'user' ? 'You' : message.model || state.model}\n\n${message.content}`).join('\n\n'), event.currentTarget))
on('composer', 'submit', send)
on('stopButton', 'click', stop)
on('prompt', 'input', () => { el('consent').hidden = true; resizePrompt() })
on('prompt', 'keydown', event => { if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) send(event) })
on('consentSend', 'click', () => { state.allowed.add(state.model); el('consent').hidden = true; consented() })
on('consentCancel', 'click', () => { el('consent').hidden = true; el('prompt').focus() })
el('problem').querySelector('button').addEventListener('click', () => notice('problem'))
on('temperature', 'input', () => { state.temperature = Number(el('temperature').value); el('temperatureValue').value = state.temperature.toFixed(1) })
on('maxTokens', 'change', () => {
  const tokens = Math.round(Number(el('maxTokens').value))
  el('maxTokens').value = state.maxTokens = tokens ? Math.min(8192, Math.max(64, tokens)) : 4096
})
on('instructions', 'input', () => { state.instructions = el('instructions').value })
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
    el('consent').hidden = true
  }
  if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey || !state.url) return
  const action = { k: () => { if (state.view !== 'chat') show('chat'); if (state.models.length && !running()) toggleMenu('model') }, n: startChat, ',': () => show('preferences') }[event.key.toLowerCase()]
  if (action) { event.preventDefault(); action() }
})

el('address').value = localStorage.getItem(ADDRESS) || ''
el('autoUpdates').checked = localStorage.getItem(AUTO_UPDATES) === 'true'
localStorage.removeItem('yag.desktop.setupComplete.v1') // Left by versions with a setup assistant.
app.getVersion().then(version => { el('version').textContent = 'YAG Desktop ' + version }, () => {})
renderSaving()
show('connect')
if (el('autoUpdates').checked) checkUpdates()
