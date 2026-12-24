'use strict'

// Safe Markdown subset: create DOM nodes from text; never assign model output
// to innerHTML. Supports fenced code, headings, lists, inline code and emphasis.
;(function () {
  const t = text => window.YagStrings?.t(text) ?? text

  function inline(target, input) {
    const pattern = /(\*\*([^*\n]+)\*\*|`([^`\n]+)`|\*([^*\n]+)\*|\[([^\]\n]+)\]\((https:\/\/[^)\s]+)\))/g
    let last = 0
    for (const match of input.matchAll(pattern)) {
      const start = match.index
      if (start > last) target.append(document.createTextNode(input.slice(last, start)))
      let node
      if (match[2]) {
        node = document.createElement('strong')
        node.textContent = match[2]
      } else if (match[3]) {
        node = document.createElement('code')
        node.textContent = match[3]
      } else if (match[4]) {
        node = document.createElement('em')
        node.textContent = match[4]
      } else {
        try {
          const url = new URL(match[6])
          if (url.protocol !== 'https:') throw Error('Unsafe scheme')
          node = document.createElement('a')
          node.textContent = match[5]
          node.href = url.href
          node.target = '_blank'
          node.rel = 'noopener noreferrer'
        } catch {
          node = document.createTextNode(match[0])
        }
      }
      target.append(node)
      last = start + match[0].length
    }
    if (last < input.length) target.append(document.createTextNode(input.slice(last)))
  }

  const cells = line => line.trim().replace(/^\||\|$/g, '').split('|').map(cell => cell.trim())
  const startsTable = (lines, index) => /\|/.test(lines[index]) &&
    /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/.test(lines[index + 1] || '') && /\|/.test(lines[index + 1])

  function render(target, text) {
    target.replaceChildren()
    const lines = String(text).split(/\r?\n/)
    let index = 0
    while (index < lines.length) {
      const line = lines[index]
      const fence = /^```([\w+-]{0,25})\s*$/.exec(line)
      if (fence) {
        index++
        const code = []
        while (index < lines.length && !/^```\s*$/.test(lines[index])) code.push(lines[index++])
        if (index < lines.length) index++
        const container = document.createElement('div')
        container.className = 'code-block'
        const header = document.createElement('div')
        header.className = 'code-header'
        const label = document.createElement('span')
        label.textContent = fence[1]
        const copy = document.createElement('button')
        copy.type = 'button'
        copy.textContent = t('Copy')
        copy.className = 'code-copy'
        copy.addEventListener('click', () => {
          navigator.clipboard.writeText(code.join('\n')).then(
            () => { copy.textContent = t('Copied') },
            () => { copy.textContent = t('Not allowed') }
          )
        })
        header.append(label, copy)
        const pre = document.createElement('pre')
        const source = document.createElement('code')
        source.textContent = code.join('\n')
        pre.append(source)
        container.append(header, pre)
        target.append(container)
        continue
      }
      if (!line.trim()) { index++; continue }
      const heading = /^(#{1,6})\s+(.+)$/.exec(line)
      if (heading) {
        const h = document.createElement('h' + Math.min(heading[1].length + 2, 6))
        inline(h, heading[2])
        target.append(h)
        index++
        continue
      }
      if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { target.append(document.createElement('hr')); index++; continue }
      if (/^>/.test(line)) {
        const quote = document.createElement('blockquote')
        const quoted = []
        while (index < lines.length && /^>/.test(lines[index])) quoted.push(lines[index++].replace(/^>\s?/, ''))
        inline(quote, quoted.join('\n'))
        target.append(quote)
        continue
      }
      if (startsTable(lines, index)) {
        const box = document.createElement('div')
        box.className = 'table'
        const table = document.createElement('table')
        const columns = cells(line).length
        for (let row = 0; index < lines.length && /\|/.test(lines[index]); index++, row++) {
          if (row === 1) continue
          const tr = document.createElement('tr')
          const values = cells(lines[index])
          for (let column = 0; column < columns; column++) {
            const cell = document.createElement(row ? 'td' : 'th')
            inline(cell, values[column] || '')
            tr.append(cell)
          }
          table.append(tr)
        }
        box.append(table)
        target.append(box)
        continue
      }
      const list = /^(\s*[-*]|\s*\d+\.)\s+(.+)$/.exec(line)
      if (list) {
        const ordered = /^\s*\d+\./.test(line)
        const root = document.createElement(ordered ? 'ol' : 'ul')
        while (index < lines.length) {
          const item = /^(\s*[-*]|\s*\d+\.)\s+(.+)$/.exec(lines[index])
          if (!item || /^\s*\d+\./.test(lines[index]) !== ordered) break
          const li = document.createElement('li')
          inline(li, item[2])
          root.append(li)
          index++
        }
        target.append(root)
        continue
      }
      const p = document.createElement('p')
      const paragraph = []
      while (index < lines.length && lines[index].trim() &&
          !/^```/.test(lines[index]) && !/^#{1,6}\s+/.test(lines[index]) &&
          !/^>/.test(lines[index]) && !startsTable(lines, index) &&
          !/^(\s*[-*]|\s*\d+\.)\s+/.test(lines[index])) {
        paragraph.push(lines[index++])
      }
      if (!paragraph.length) { index++; continue }
      inline(p, paragraph.join('\n'))
      target.append(p)
    }
  }

  window.YagMarkdown = Object.freeze({ render })
})()
