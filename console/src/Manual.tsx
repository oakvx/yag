import { lazy, Suspense } from 'react'
import { Markdown } from './markdown'

/** The guides are part of the Console, so they can be read without internet. */
export const guides = [
  { id: 'offline', title: 'Working without internet', path: 'docs/operations/offline.md', load: () => import('../../docs/operations/offline.md?raw') },
  { id: 'claude-code', title: 'Claude Code', path: 'docs/integrations/claude-code.md', load: () => import('../../docs/integrations/claude-code.md?raw') },
  { id: 'codex', title: 'Codex', path: 'docs/integrations/codex.md', load: () => import('../../docs/integrations/codex.md?raw') },
  { id: 'ollama', title: 'Ollama and other devices', path: 'docs/integrations/ollama-colibri.md', load: () => import('../../docs/integrations/ollama-colibri.md?raw') },
  { id: 'lan', title: 'Sharing on your network', path: 'docs/deployment/lan-hub.md', load: () => import('../../docs/deployment/lan-hub.md?raw') },
  { id: 'control', title: 'Keys, servers and limits', path: 'docs/operations/control-plane.md', load: () => import('../../docs/operations/control-plane.md?raw') },
  { id: 'cloud', title: 'Internet providers', path: 'docs/operations/cloud-providers.md', load: () => import('../../docs/operations/cloud-providers.md?raw') },
  { id: 'status', title: 'What is supported and tested', path: 'docs/architecture/STATUS.md', load: () => import('../../docs/architecture/STATUS.md?raw') },
]
const pages = Object.fromEntries(guides.map(guide => [guide.id, lazy(async () => {
  const text = (await guide.load()).default
  const resolve = (href: string) => new URL(href.split('#')[0], 'https://yag.invalid/' + guide.path).pathname.slice(1)
  return { default: () => <Markdown text={text} components={{
    a: ({ href = '', children }) => {
      if (/^https?:/.test(href)) return <a href={href} target="_blank" rel="noreferrer">{children}</a>
      const target = guides.find(other => other.path === resolve(href))
      return target ? <a href={`#/manual/${target.id}`}>{children}</a> : <span title={`${resolve(href)} in the YAG documentation`}>{children}</span>
    },
  }}/> }
})]))
export function ManualPage({ id }: { id: string }) {
  const guide = guides.find(item => item.id === id) || guides[0], Page = pages[guide.id]
  return <div className="page manual"><nav aria-label="Guides">{guides.map(item => <a key={item.id} href={`#/manual/${item.id}`} aria-current={item === guide ? 'page' : undefined}>{item.title}</a>)}</nav>
    <Suspense fallback={<p>Opening the guide…</p>}><Page/></Suspense></div>
}
