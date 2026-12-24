'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const path = require('node:path')

const source = fs.readFileSync(path.resolve(__dirname, '../ui/workspace.js'), 'utf8')
function setup() {
  const records = new Map()
  const store = {
    getItem: k => records.get(k) ?? null,
    setItem: (k, v) => records.set(k, String(v)),
    removeItem: k => records.delete(k)
  }
  const window = {}
  vm.runInNewContext(source, {
    window, localStorage: store, crypto: {randomUUID: () => '11111111-1111-4111-8111-111111111111'},
    Date, JSON, Number, Array, String, Set, Object
  })
  return { workspace: window.YagWorkspace, store, records }
}
test('history is opt-in and disabling it deletes persisted conversations', () => {
  const { workspace, store, records } = setup()
  const chat = workspace.makeChat('https://192.168.1.50', 'model', [{ role: 'user', content: 'hello' }])
  assert.equal(workspace.save([chat], store), false)
  assert.equal(records.has('yag.desktop.history.v1'), false)
  workspace.setEnabled(true, store)
  assert.equal(workspace.save([chat], store), true)
  assert.equal(workspace.load(store).length, 1)
  workspace.setEnabled(false, store)
  assert.equal(records.has('yag.desktop.history.v1'), false)
  assert.equal(workspace.load(store).length, 0)
})
test('rejects malformed payloads and never stores unrecognized fields such as API keys', () => {
  const { workspace, store } = setup()
  workspace.setEnabled(true, store)
  const chat = workspace.makeChat('https://host.example', 'model', [{role:'assistant', content:'ok'}])
  chat.apiKey = 'super-secret'
  chat.messages[0].apiKey = 'not-safe'
  workspace.save([chat], store)
  const raw = store.getItem('yag.desktop.history.v1')
  assert.equal(raw.includes('super-secret'), false)
  assert.equal(raw.includes('not-safe'), false)
  assert.equal(workspace.load(store)[0].messages[0].content, 'ok')
})
test('bounds memory consumption, duplicate ids and corrupted records', () => {
  const { workspace, store } = setup()
  workspace.setEnabled(true, store)
  const chat = workspace.makeChat('https://example.com', 'model')
  assert.equal(workspace.validateCollection([chat, chat]).length, 1)
  chat.messages = [{role:'user', content:'a'.repeat(131_073)}]
  assert.equal(workspace.validateCollection([chat]).length, 0)
  store.setItem('yag.desktop.history.v1', '{ bad JSON')
  assert.equal(workspace.load(store).length, 0)
})

test('keeps chats with long answers and the name of the model that wrote them', () => {
  const {workspace} = setup()
  const chat = workspace.makeChat('https://192.168.1.50', 'qwen', [
    {role: 'user', content: 'Hi', model: 'not kept'},
    {role: 'assistant', content: 'x'.repeat(60_000), model: 'qwen'}
  ])
  const [kept] = workspace.validateCollection([chat])
  assert.equal(kept.messages[1].content.length, 60_000)
  assert.equal(kept.messages[1].model, 'qwen')
  assert.equal('model' in kept.messages[0], false)
})

test('saves the text of attached files but only the name of a picture', () => {
  const { workspace, store } = setup()
  workspace.setEnabled(true, store)
  const chat = workspace.makeChat('https://192.168.1.50', 'qwen', [
    { role: 'user', content: '', place: 'stays', files: [{ name: 'notes.txt', text: 'one' }, { name: 'me.jpg', url: 'data:image/jpeg;base64,SECRET' }] },
    { role: 'assistant', content: 'ok', reasoning: 'two', tokens: 12, seconds: 0.5 }
  ])
  assert.equal(workspace.save([chat], store), true)
  assert.equal(store.getItem('yag.desktop.history.v1').includes('SECRET'), false)
  assert.deepEqual(JSON.parse(JSON.stringify(workspace.load(store)[0].messages)), [
    { role: 'user', content: '', place: 'stays', files: [{ name: 'notes.txt', text: 'one' }, { name: 'me.jpg' }] },
    { role: 'assistant', content: 'ok', reasoning: 'two', tokens: 12, seconds: 0.5 }
  ])
})

test('says so when there is no room for every chat', () => {
  const { workspace, store } = setup()
  workspace.setEnabled(true, store)
  let id = 0
  const chats = Array.from({ length: 12 }, () => ({
    ...workspace.makeChat('https://192.168.1.50', 'qwen', Array.from({ length: 2 }, () => ({ role: 'assistant', content: 'x'.repeat(120_000) }))),
    id: `11111111-1111-4111-8111-${String(id++).padStart(12, '0')}`
  }))
  assert.equal(workspace.save(chats, store), false)
  assert.equal(workspace.load(store).length, 8)
})
