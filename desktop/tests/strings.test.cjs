'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const vm = require('node:vm')
const fs = require('node:fs')
const path = require('node:path')
const read = file => fs.readFileSync(path.resolve(__dirname, '../ui', file), 'utf8')

const window = {}
vm.runInNewContext(read('strings.js'), { window })
const { it } = window.YagStrings.languages

// Names, keys and values that read the same in every language.
const SAME = new Set(['YAG', 'English', 'Italiano', 'YAG_API_KEY', 'http://127.0.0.1:8080', 'https://', 'https://192.168.1.50', '~/.config/yag/yag.env'])

test('every text of the page has an Italian translation', () => {
  const body = read('index.html').replace(/^[\s\S]*<body>/, '').replace(/<svg[\s\S]*?<\/svg>/g, '')
  const texts = [
    ...[...body.matchAll(/ (?:title|placeholder|aria-label)="([^"]+)"/g)].map(match => match[1]),
    ...body.replace(/<kbd>.*?<\/kbd>/g, '').split(/<[^>]+>/).map(text => text.trim()).filter(Boolean)
  ]
  assert.ok(texts.length > 100)
  assert.deepEqual(texts.filter(text => !SAME.has(text) && !Object.hasOwn(it, text)), [])
})

test('every sentence written by the scripts has an Italian translation', () => {
  // Names of keys and elements, and messages that are never shown.
  const other = /^(ArrowDown|ArrowUp|Enter|Escape|Ctrl|Cmd|View|Menu|Stop|YAG Desktop |Generation stopped|Unsafe scheme)$/
  for (const file of ['app.js', 'attachments.js', 'contacts.js', 'markdown.js']) {
    const code = read(file).replace(/^\s*\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '')
    const texts = [...code.matchAll(/'((?:[A-Z“]|\{0\})(?:[^'\\\n]|\\.)*)'/g)].map(match => match[1].replace(/\\n/g, '\n'))
    assert.deepEqual(texts.filter(text => !SAME.has(text) && !other.test(text) && !Object.hasOwn(it, text)), [], file)
  }
})

test('a translation keeps every place for a value', () => {
  const places = text => (text.match(/\{\d\}/g) || []).sort().join()
  for (const [english, italian] of Object.entries(it)) assert.equal(places(italian), places(english), english)
})

test('a value is never read as a pattern', () => {
  assert.equal(window.YagStrings.t('Delete {0}', '$& {0}'), 'Delete $& {0}')
})
