#!/usr/bin/env node
// Draws every application icon and installer image from the SVG files in
// ../brand, so there are no binary copies to keep in step and no graphics
// program to install.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { deflateSync } from 'node:zlib'

const dir = fileURLToPath(new URL('../src-tauri/icons/', import.meta.url))
const brand = fileURLToPath(new URL('../../brand/', import.meta.url))
const SAMPLES = 4 // Samples per pixel, in each direction.
mkdirSync(dir, { recursive: true })

/* Reading: the brand files use only absolute M L H V Q C Z and one group transform. */
function outline(d, scale, dx, dy) {
  const edges = []
  let x = 0, y = 0, startX = 0, startY = 0
  const line = (toX, toY) => {
    edges.push([x * scale + dx, y * scale + dy, toX * scale + dx, toY * scale + dy])
    x = toX
    y = toY
  }
  const curve = (...points) => {
    const fromX = x, fromY = y, steps = 24
    for (let step = 1; step <= steps; step++) {
      const t = step / steps, u = 1 - t
      const at = points.length === 6
        ? axis => u ** 3 * [fromX, fromY][axis] + 3 * u * u * t * points[axis] + 3 * u * t * t * points[2 + axis] + t ** 3 * points[4 + axis]
        : axis => u * u * [fromX, fromY][axis] + 2 * u * t * points[axis] + t * t * points[2 + axis]
      line(at(0), at(1))
    }
  }
  const sizes = { M: 2, L: 2, H: 1, V: 1, Q: 4, C: 6, Z: 0 }
  for (const [, command, rest] of d.matchAll(/([a-z])([^a-z]*)/gi)) {
    if (!(command in sizes)) throw Error(`Path command ${command} is not supported`)
    const numbers = (rest.match(/-?\d*\.?\d+/g) || []).map(Number), size = sizes[command]
    if (command === 'Z') { line(startX, startY); continue }
    for (let at = 0; at < numbers.length; at += size) {
      const values = numbers.slice(at, at + size)
      if (command === 'M' && at === 0) { [x, y] = values; startX = x; startY = y }
      else if (command === 'H') line(values[0], y)
      else if (command === 'V') line(x, values[0])
      else if (size === 2) line(...values)
      else curve(...values)
    }
  }
  return edges
}
function readSvg(name) {
  const text = readFileSync(join(brand, name), 'utf8')
  const [, , width, height] = /viewBox="([^"]+)"/.exec(text)[1].split(' ').map(Number)
  const shapes = []
  let moveX = 0, moveY = 0, scale = 1
  for (const [tag] of text.matchAll(/<\/?(?:g|path)\b[^>]*>/g)) {
    if (tag.startsWith('<g')) {
      const numbers = tag.match(/-?\d*\.?\d+/g).map(Number)
      ;[moveX, moveY, scale] = numbers
    } else if (tag === '</g>') { moveX = moveY = 0; scale = 1 } else {
      const fill = /fill="#(\w{6})"/.exec(tag)[1]
      shapes.push({ d: /\bd="([^"]+)"/.exec(tag)[1], rgb: [0, 2, 4].map(at => parseInt(fill.slice(at, at + 2), 16)), moveX, moveY, scale })
    }
  }
  return { width, height, shapes }
}

/* Drawing: straight RGBA, with the coverage of each pixel as its opacity. */
const canvas = (width, height, background) => {
  const pixels = new Float64Array(width * height * 4)
  if (background) for (let at = 0; at < pixels.length; at++) pixels[at] = at % 4 === 3 ? 1 : background[at % 4]
  return { width, height, pixels }
}
function draw(target, svg, left, top, width) {
  const zoom = width / svg.width
  for (const shape of svg.shapes) {
    const edges = outline(shape.d, shape.scale * zoom, left + shape.moveX * zoom, top + shape.moveY * zoom)
    const cover = new Uint16Array(target.width * target.height)
    for (let row = 0; row < target.height * SAMPLES; row++) {
      const y = (row + 0.5) / SAMPLES, crossings = []
      for (const [x1, y1, x2, y2] of edges) {
        if ((y1 <= y) !== (y2 <= y)) crossings.push([x1 + (y - y1) / (y2 - y1) * (x2 - x1), y2 > y1 ? 1 : -1])
      }
      crossings.sort((a, b) => a[0] - b[0])
      let winding = 0
      for (let at = 0; at < crossings.length - 1; at++) {
        winding += crossings[at][1]
        if (!winding) continue
        const from = Math.max(0, Math.ceil(crossings[at][0] * SAMPLES - 0.5))
        const to = Math.min(target.width * SAMPLES, Math.ceil(crossings[at + 1][0] * SAMPLES - 0.5))
        const line = Math.floor(row / SAMPLES) * target.width
        for (let sample = from; sample < to; sample++) cover[line + Math.floor(sample / SAMPLES)]++
      }
    }
    for (let at = 0; at < cover.length; at++) {
      if (!cover[at]) continue
      const alpha = Math.min(1, cover[at] / SAMPLES ** 2), below = target.pixels[at * 4 + 3], total = alpha + below * (1 - alpha)
      for (let part = 0; part < 3; part++) {
        const index = at * 4 + part
        target.pixels[index] = (shape.rgb[part] * alpha + target.pixels[index] * below * (1 - alpha)) / total
      }
      target.pixels[at * 4 + 3] = total
    }
  }
  return target
}
const byte = (image, x, y, part) => Math.round(image.pixels[(y * image.width + x) * 4 + part] * (part === 3 ? 255 : 1))

/* Writing */
const crcTable = Array.from({ length: 256 }, (_, index) => {
  let value = index
  for (let bit = 0; bit < 8; bit++) {
    value = (value & 1) ? (0xedb88320 ^ (value >>> 1)) : (value >>> 1)
  }
  return value >>> 0
})
function crc32(bytes) {
  let value = 0xffffffff
  for (const byte of bytes) value = crcTable[(value ^ byte) & 255] ^ (value >>> 8)
  return (value ^ 0xffffffff) >>> 0
}
function chunk(type, data) {
  const tag = Buffer.from(type, 'ascii')
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length)
  const checksum = Buffer.alloc(4)
  checksum.writeUInt32BE(crc32(Buffer.concat([tag, data])))
  return Buffer.concat([length, tag, data, checksum])
}
function png(image) {
  const rows = Buffer.alloc(image.height * (1 + image.width * 4))
  let at = 0
  for (let y = 0; y < image.height; y++) {
    at++ // Filter type 0
    for (let x = 0; x < image.width; x++) for (let part = 0; part < 4; part++) rows[at++] = byte(image, x, y, part)
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(image.width, 0)
  header.writeUInt32BE(image.height, 4)
  header[8] = 8
  header[9] = 6
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(rows, { level: 9 })),
    chunk('IEND', Buffer.alloc(0))
  ])
}
/** A bitmap header with its pixels, from the last row to the first. */
function bitmap(image, bits, inIcon) {
  const { width, height } = image, stride = Math.ceil(width * bits / 32) * 4, mask = inIcon ? Math.ceil(width / 32) * 4 * height : 0
  const data = Buffer.alloc(40 + stride * height + mask) // The mask stays empty: opacity is in the pixels.
  data.writeUInt32LE(40, 0)
  data.writeInt32LE(width, 4)
  data.writeInt32LE(inIcon ? height * 2 : height, 8)
  data.writeUInt16LE(1, 12)
  data.writeUInt16LE(bits, 14)
  data.writeUInt32LE(stride * height, 20)
  for (let y = 0; y < height; y++) {
    let at = 40 + (height - 1 - y) * stride
    for (let x = 0; x < width; x++) for (const part of bits === 32 ? [2, 1, 0, 3] : [2, 1, 0]) data[at++] = byte(image, x, y, part)
  }
  return data
}
function bmp(image) {
  const data = bitmap(image, 24, false), header = Buffer.alloc(14)
  header.write('BM', 0, 'ascii')
  header.writeUInt32LE(14 + data.length, 2)
  header.writeUInt32LE(54, 10)
  return Buffer.concat([header, data])
}
function ico(images) {
  const files = images.map(image => image.width > 128 ? png(image) : bitmap(image, 32, true))
  const header = Buffer.alloc(6 + 16 * images.length)
  header.writeUInt16LE(1, 2)
  header.writeUInt16LE(images.length, 4)
  let offset = header.length
  images.forEach((image, index) => {
    const at = 6 + 16 * index
    header[at] = header[at + 1] = image.width % 256
    header.writeUInt16LE(1, at + 4)
    header.writeUInt16LE(32, at + 6)
    header.writeUInt32LE(files[index].length, at + 8)
    header.writeUInt32LE(offset, at + 12)
    offset += files[index].length
  })
  return Buffer.concat([header, ...files])
}
function icns(entries) {
  const block = (type, data) => {
    const header = Buffer.alloc(8)
    header.write(type, 0, 4, 'ascii')
    header.writeUInt32BE(data.length + 8, 4)
    return Buffer.concat([header, data])
  }
  return block('icns', Buffer.concat(entries.map(([type, image]) => block(type, png(image)))))
}

const large = readSvg('app-icon.svg'), small = readSvg('app-icon-small.svg'), logo = readSvg('logo.svg')
const icons = new Map([16, 24, 32, 48, 64, 128, 256, 512, 1024].map(size => [size, draw(canvas(size, size), size < 64 ? small : large, 0, 0, size)]))
const icon = size => icons.get(size)
const write = (name, data) => writeFileSync(join(dir, name), data)

write('32x32.png', png(icon(32)))
write('128x128.png', png(icon(128)))
write('128x128@2x.png', png(icon(256)))
// The window icon is the first one in the file.
write('icon.ico', ico([32, 16, 24, 48, 64, 256].map(icon)))
write('icon.icns', icns([['ic11', icon(32)], ['ic12', icon(64)], ['ic07', icon(128)], ['ic08', icon(256)], ['ic09', icon(512)], ['ic10', icon(1024)]]))
// Windows installer: the side of the first and last page, and the corner of the others.
write('sidebar.bmp', bmp(draw(canvas(164, 314, [238, 241, 243]), logo, 22, 24, 120)))
write('header.bmp', bmp(draw(canvas(150, 57, [255, 255, 255]), logo, 34, 11, 98)))
