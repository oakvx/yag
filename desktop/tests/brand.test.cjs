'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const read = file => fs.readFileSync(path.resolve(__dirname, '../..', file), 'utf8')
const paths = text => [...text.matchAll(/\bd="([^"]+)"/g)].map(match => match[1])

test('every copy of the logo has the shape of brand/mark.svg', () => {
  const [envelope, flap] = paths(read('brand/mark.svg'))
  assert.equal(paths(read('brand/mark-mono.svg'))[0], flap + envelope)
  for (const file of ['brand/mark-dark.svg', 'brand/logo.svg', 'brand/logo-dark.svg', 'brand/app-icon.svg', 'brand/app-icon-small.svg',
    'desktop/ui/index.html', 'console/src/main.tsx', 'src/workspace/Brand.tsx']) {
    const text = read(file)
    assert.ok(text.includes(envelope) && text.includes(flap), file)
  }
  assert.equal(read('console/public/favicon.svg'), read('brand/app-icon-small.svg'))
})
