import React, { memo } from 'react'
import ReactMarkdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { CopyButton } from './ui'

const textOf = (node: React.ReactNode): string => typeof node === 'string' ? node : Array.isArray(node) ? node.map(textOf).join('')
  : React.isValidElement<{ children?: React.ReactNode }>(node) ? textOf(node.props.children) : ''
const base: Components = {
  pre: ({ children }) => <div className="snippet"><pre tabIndex={0}>{children}</pre><CopyButton text={textOf(children).replace(/\n$/, '')}/></div>,
  table: ({ children }) => <div className="table"><table>{children}</table></div>,
  // A model must not make this page load anything: remote pictures become links.
  img: ({ src, alt }) => <a href={String(src || '')} target="_blank" rel="noreferrer">{alt || 'Picture'} (opens the internet)</a>,
  a: ({ href, children }) => <a href={href} target="_blank" rel="noreferrer">{children}</a>,
}
export const Markdown = memo(function Markdown({ text, components }: { text: string; components?: Components }) {
  return <div className="markdown"><ReactMarkdown remarkPlugins={[remarkGfm]} components={{ ...base, ...components }}>{text}</ReactMarkdown></div>
})
