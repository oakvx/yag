'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const vm = require('node:vm')
const fs = require('node:fs')
const path = require('node:path')
const source = fs.readFileSync(path.resolve(__dirname, '../ui/contacts.js'), 'utf8')

function setup() {
  const window = {}
  vm.runInNewContext(source, { window, URL, Map, Object })
  return window.YagContacts
}
const plain = value => JSON.parse(JSON.stringify(value))

test('counts each address and purpose without keeping the key or the message', () => {
  const contacts = setup()
  contacts.record('list_models', { url: 'https://my-server.lan', apiKey: 'secret-key-0123456789' })
  contacts.record('stream_chat', { url: 'https://my-server.lan', apiKey: 'secret-key-0123456789', messages: [{ content: 'private words' }] })
  contacts.record('stream_chat', { url: 'https://my-server.lan' })
  contacts.record('discover_hosts')
  contacts.record('check_updates')
  assert.deepEqual(plain(contacts.list()), [
    { address: 'my-server.lan', purpose: 'List of models', times: 1 },
    { address: 'my-server.lan', purpose: 'Chat', times: 2 },
    { address: 'Your local network', purpose: 'Looking for YAG', times: 1 },
    { address: 'github.com', purpose: 'Looking for updates', times: 1 }
  ])
  assert.doesNotMatch(JSON.stringify(contacts.list()), /secret|private/)
})

test('ignores commands that contact nothing and addresses that are not valid', () => {
  const contacts = setup()
  contacts.record('cancel_chat', { requestId: 'x' })
  contacts.record('stop_relay')
  contacts.record('list_models', { url: 'not an address' })
  assert.equal(contacts.list().length, 0)
})

test('knows every native command that uses the network', () => {
  // A new command must be classified here before it can ship.
  const native = fs.readFileSync(path.resolve(__dirname, '../src-tauri/src/lib.rs'), 'utf8')
  const commands = /generate_handler!\[([^\]]+)\]/.exec(native)[1].split(',').map(name => name.trim().split('::').pop()).filter(Boolean)
  const quiet = ['cancel_chat', 'stop_relay', 'erase_storage']
  for (const command of commands) {
    const contacts = setup()
    contacts.record(command, { url: 'https://my-server.lan' })
    assert.equal(contacts.list().length, quiet.includes(command) ? 0 : 1, command)
  }
})
