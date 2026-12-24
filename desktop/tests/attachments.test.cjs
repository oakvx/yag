'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const vm = require('node:vm')
const fs = require('node:fs')
const path = require('node:path')
const window = {}
vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, '../ui/attachments.js'), 'utf8'), { window })
const { read, wire } = window.YagAttachments
const plain = value => JSON.parse(JSON.stringify(value))
const file = (name, text, extra) => ({ name, type: '', size: text.length, text: async () => text, ...extra })

test('a text file travels inside the message, in a fence it cannot close', () => {
  assert.equal(wire({ role: 'user', content: 'Read this', files: [{ name: 'a.md', text: 'x\n```\ny' }] }).content,
    'Read this\n\nFile: a.md\n````\nx\n```\ny\n````')
  assert.deepEqual(plain(wire({ role: 'assistant', content: 'Hi' })), { role: 'assistant', content: 'Hi' })
})

test('a picture is a separate part, and a lost one leaves its name', () => {
  const url = 'data:image/jpeg;base64,AAAA'
  assert.deepEqual(plain(wire({ role: 'user', content: '', files: [{ name: 'a.jpg', url }] }).content), [{ type: 'image_url', image_url: { url } }])
  assert.equal(wire({ role: 'user', content: '', files: [{ name: 'a.jpg' }] }).content, '[Picture: a.jpg]')
})

test('files that are too large or not text are refused by name', async () => {
  assert.deepEqual(plain(await read(file('a.txt', 'hello'))), { name: 'a.txt', text: 'hello' })
  await assert.rejects(read(file('b.txt', '', { size: 256 * 1024 + 1 })), { name: 'b.txt' })
  await assert.rejects(read(file('c.bin', 'a\u0000b')), { name: 'c.bin' })
})
