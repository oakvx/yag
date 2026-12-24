'use strict'

// Text files travel inside the message, so every model can read them. Pictures are
// drawn again before they are sent: smaller, and without the place and the camera
// that a photo can carry.
;(function () {
  const MAX_TEXT = 256 * 1024, MAX_SIDE = 1568, MAX_FILES = 10

  async function read(file) {
    if (file.type.startsWith('image/') && file.type !== 'image/svg+xml') {
      let picture
      try { picture = await createImageBitmap(file) } catch { throw { text: '{0} is not a picture this app can read.', name: file.name } }
      const scale = Math.min(1, MAX_SIDE / Math.max(picture.width, picture.height)), canvas = document.createElement('canvas')
      canvas.width = Math.max(1, Math.round(picture.width * scale))
      canvas.height = Math.max(1, Math.round(picture.height * scale))
      const context = canvas.getContext('2d')
      context.fillStyle = '#fff'
      context.fillRect(0, 0, canvas.width, canvas.height)
      context.drawImage(picture, 0, 0, canvas.width, canvas.height)
      return { name: file.name, url: canvas.toDataURL('image/jpeg', 0.85) }
    }
    if (file.size > MAX_TEXT) throw { text: '{0} is larger than 256 KiB.', name: file.name }
    const text = await file.text()
    if (/[\u0000\uFFFD]/.test(text)) throw { text: '{0} is not a text file or a picture.', name: file.name }
    return { name: file.name, text }
  }

  /** Quotes the file with a fence that its own text cannot close. */
  function quote({ name, text }) {
    if (typeof text !== 'string') return `[Picture: ${name}]` // From a saved chat, which keeps no pictures.
    let fence = '```'
    while (text.includes(fence)) fence += '`'
    return `File: ${name}\n${fence}\n${text}\n${fence}`
  }

  /** The message as the API expects it. */
  function wire({ role, content, files = [] }) {
    const text = [content, ...files.filter(file => !file.url).map(quote)].filter(Boolean).join('\n\n')
    const pictures = files.filter(file => file.url)
    if (!pictures.length) return { role, content: text }
    return { role, content: [...(text ? [{ type: 'text', text }] : []), ...pictures.map(({ url }) => ({ type: 'image_url', image_url: { url } }))] }
  }

  window.YagAttachments = Object.freeze({ read, wire, limit: MAX_FILES })
})()
