import React, { useCallback, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { BookOpen, Box, LogOut, Menu, MessageSquare, Plug, Server, SquarePen, Trash2 } from 'lucide-react'
import '@fontsource-variable/atkinson-hyperlegible-next/wght.css'
import '@fontsource-variable/atkinson-hyperlegible-mono/wght.css'
import './styles.css'
import { ApiError, get, placeOf, type LoadedModel, type Model, type OllamaModel, type Status } from './api'
import { AppsPage } from './Apps'
import { ChatPage } from './Chat'
import { blankChat, download, readBackup, useChats, type Chat } from './chats'
import { HostPage } from './Host'
import { ManualPage } from './Manual'
import { ModelsPage } from './Models'
import { Notice, Snippet, useDialog, usePolling } from './ui'

const pages = [['models', 'Models', Box], ['apps', 'Connect an app', Plug], ['host', 'Host', Server], ['manual', 'Manual', BookOpen]] as const
const readRoute = () => { const [page = 'chat', detail = ''] = window.location.hash.replace(/^#\/?/, '').split('/'); return { page: page || 'chat', detail } }
const open = (path: string) => { window.location.hash = '#/' + path }

function SignIn({ onKey }: { onKey: (key: string) => void }) {
  const [draft, setDraft] = useState(''), [problem, setProblem] = useState(''), [busy, setBusy] = useState(false)
  const submit = async (event: React.FormEvent) => {
    event.preventDefault(); setBusy(true); setProblem('')
    // A key without administration rights can still list models, so that is the test.
    try { await get(draft.trim(), '/v1/models'); onKey(draft.trim()) } catch (error) {
      const { status, message } = error as ApiError
      if (status === 401) setProblem('YAG does not know this key. Copy the whole value, without spaces.')
      else if (status === 0) setProblem(message)
      else onKey(draft.trim())
    } finally { setBusy(false) }
  }
  return <main className="sign-in"><h1>YAG</h1><p className="lead">Your models, on your own computers.</p>
    <form onSubmit={event => void submit(event)}><label htmlFor="key">Key</label><input id="key" type="password" autoComplete="off" autoFocus required value={draft} onChange={event => setDraft(event.target.value)}/>
      {problem && <Notice bad>{problem}</Notice>}<button className="primary" disabled={busy}>Sign in</button></form>
    <details><summary>Where is my key?</summary><p>On the computer that runs YAG, open a terminal. If you used the installer:</p><Snippet text="grep ^YAG_API_KEY= ~/.config/yag/yag.env"/><p>With Docker or a service, it is the value of <code>YAG_API_KEY</code>. On another computer, use the key that the administrator gave you.</p></details>
    <p className="fine">The key stays in this tab and is sent only to this YAG.</p></main>
}

function App() {
  const [key, setKey] = useState(() => sessionStorage.getItem('yag_key') || ''), [route, setRoute] = useState(readRoute), [menu, setMenu] = useState(false)
  const [admin, setAdmin] = useState(false), [status, setStatus] = useState<Status | null>(null), [problem, setProblem] = useState(''), [ready, setReady] = useState(false)
  const [models, setModels] = useState<Model[]>([]), [modelError, setModelError] = useState(''), [ollama, setOllama] = useState<OllamaModel[]>([]), [loaded, setLoaded] = useState<LoadedModel[]>([]), [hasOllama, setHasOllama] = useState(false), [routes, setRoutes] = useState<string[]>([])
  const chats = useChats(key), [current, setCurrent] = useState<Chat>(() => blankChat()), { ask, dialog } = useDialog(), approved = useRef(new Set<string>()), importer = useRef<HTMLInputElement>(null)
  useEffect(() => { const change = () => { setRoute(readRoute()); setMenu(false) }; window.addEventListener('hashchange', change); return () => window.removeEventListener('hashchange', change) }, [])
  const signOut = useCallback(() => { sessionStorage.removeItem('yag_key'); approved.current.clear(); setKey(''); setAdmin(false); setStatus(null); setModels([]); setOllama([]); setLoaded([]); setRoutes([]); setHasOllama(false); setProblem(''); setReady(false); setCurrent(blankChat()); open('chat') }, [])
  const refresh = useCallback(async () => {
    if (!key) return
    const [state, list, files, memory, fixed] = await Promise.allSettled([get<Status>(key, '/api/status'), get<{ data: Model[] }>(key, '/v1/models'), get<{ models: OllamaModel[] }>(key, '/api/admin/ollama/models'), get<{ models: LoadedModel[] }>(key, '/api/admin/ollama/loaded'), get<{ data: { model: string }[] }>(key, '/api/routes')])
    const failure = state.status === 'rejected' ? state.reason as ApiError : null
    setStatus(state.status === 'fulfilled' ? state.value : null); setAdmin(state.status === 'fulfilled')
    setProblem(failure?.status === 0 ? 'YAG stopped answering. Start it again on its computer: this page reconnects by itself.' : failure?.status === 401 ? 'YAG no longer accepts this key. Sign out, then sign in with a valid key.' : '')
    if (failure?.status !== 0) {
      // Ollama names the server of a cloud model, even when the model has a private alias.
      const cloud = files.status === 'fulfilled' ? (files.value.models || []).filter(item => item.remote_host).map(item => item.name) : []
      if (list.status === 'fulfilled') { setModels((list.value.data || []).map(item => cloud.includes(item.id) ? { ...item, yag_loopback_only: false, yag_remote_https: true } : item)); setModelError('') } else { setModels([]); setModelError((list.reason as Error).message) }
      setHasOllama(files.status === 'fulfilled'); setOllama(files.status === 'fulfilled' ? files.value.models || [] : []); setLoaded(memory.status === 'fulfilled' ? memory.value.models || [] : []); setRoutes(fixed.status === 'fulfilled' ? fixed.value.data.map(item => item.model) : [])
    }
    setReady(true)
  }, [key])
  usePolling(refresh, 15000)

  const chat = chats.chats.find(item => item.id === (route.page === 'chat' && route.detail || current.id)) || current
  const preferred = localStorage.getItem('yag_model') || '', usable = models.filter(model => !ollama.find(item => item.name === model.id)?.capabilities?.every(item => item === 'embedding'))
  const chosen = chat.model || (usable.some(model => model.id === preferred) ? preferred : (usable.find(model => placeOf(model) !== 'internet') || usable[0])?.id || '')
  const start = (model = '') => { const next = blankChat(model); setCurrent(next); open('chat') }
  // An unsent chat is not listed yet, but its settings must survive a page change.
  const session = { ...chats, add: (added: Chat[]) => { if (added[0].model) localStorage.setItem('yag_model', added[0].model); if (added[0].messages.length || chats.chats.some(item => item.id === added[0].id)) chats.add(added); else setCurrent(added[0]) },
    send: (next: Chat) => { setCurrent(next); if (next.model) localStorage.setItem('yag_model', next.model); return chats.send(next) } }
  const approve = async (model: Model) => {
    if (placeOf(model) !== 'internet' || approved.current.has(model.id)) return true
    if (await ask({ title: `Send this chat to the internet?`, body: `${model.id} runs on an internet provider. Your messages and files leave your network and can cost money.`, action: 'Send to the internet' }) === null) return false
    approved.current.add(model.id); return true
  }
  const toggleSaving = async () => { if (!chats.saving || await ask({ title: 'Erase saved chats?', body: 'They are deleted from this browser. The chats of this tab stay until you close it.', action: 'Erase saved chats', danger: true }) !== null) chats.setSaving(!chats.saving) }
  const removeChat = async (item: Chat) => { if (await ask({ title: 'Delete this chat?', body: item.title, action: 'Delete chat', danger: true }) === null) return; chats.remove(item.id); if (chat.id === item.id) start() }
  const restore = async (file?: File) => { if (!file) return; try { chats.add(readBackup(await file.text())) } catch (error) { setProblem(`The backup could not be read. ${(error as Error).message}`) } }

  if (!key) return <SignIn onKey={value => { sessionStorage.setItem('yag_key', value); setKey(value) }}/>
  const listed = [...chats.chats].filter(item => item.messages.length).sort((a, b) => b.updated - a.updated)
  return <div className="shell">
    <aside className={menu ? 'open' : ''}><div className="brand"><b>YAG</b><button onClick={() => start()}><SquarePen size={16}/> New chat</button></div>
      <nav aria-label="Pages"><a href={`#/chat${listed.some(item => item.id === chat.id) ? '/' + chat.id : ''}`} aria-current={route.page === 'chat' ? 'page' : undefined}><MessageSquare size={17}/> Chat</a>
        {pages.filter(([id]) => admin || id !== 'host').map(([id, name, Icon]) => <a key={id} href={`#/${id}`} aria-current={route.page === id ? 'page' : undefined}><Icon size={17}/> {name}</a>)}</nav>
      <div className="history">{listed.length > 0 && <><h2>Chats</h2><ul>{listed.map(item => <li key={item.id} className={route.page === 'chat' && item.id === chat.id ? 'current' : ''}><a href={`#/chat/${item.id}`}>{item.title}{chats.running.includes(item.id) && <span className="hidden"> (answering)</span>}</a><button className="icon" title="Delete chat" aria-label={`Delete ${item.title}`} onClick={() => void removeChat(item)}><Trash2 size={15}/></button></li>)}</ul></>}
        <div className="history-tools">{listed.length > 0 && <button className="link" onClick={() => download('yag-chats.json', JSON.stringify({ chats: chats.chats }, null, 1), 'application/json')}>Back up chats</button>}<button className="link" onClick={() => importer.current?.click()}>Restore chats</button><input ref={importer} type="file" accept="application/json" hidden onChange={event => { void restore(event.target.files?.[0]); event.target.value = '' }}/></div></div>
      <footer><span>{status ? `YAG ${status.version || ''}` : admin || !ready ? 'YAG' : 'Limited key'}</span><button className="quiet" onClick={signOut}><LogOut size={15}/> Sign out</button></footer></aside>
    {menu && <button className="scrim" aria-label="Close menu" onClick={() => setMenu(false)}/>}
    <main><button className="icon menu" aria-label="Open menu" onClick={() => setMenu(true)}><Menu size={20}/></button>
      {problem && <Notice bad action={<button onClick={() => { setProblem(''); void refresh() }}>Check now</button>}>{problem}</Notice>}
      {!ready ? <p className="page" role="status">Connecting to YAG…</p>
        : route.page === 'models' ? <ModelsPage apiKey={key} admin={admin} models={models} ollama={ollama} loaded={loaded} hasOllama={hasOllama} modelError={modelError} refresh={refresh} use={start} ask={ask}/>
          : route.page === 'apps' ? <AppsPage apiKey={key} admin={admin} models={models} loaded={loaded} model={chosen} openManual={id => open('manual/' + id)}/>
            : route.page === 'host' && admin ? <HostPage tab={route.detail} apiKey={key} status={status} loaded={loaded} routes={routes} ask={ask}/>
              : route.page === 'manual' ? <ManualPage id={route.detail}/>
                : <ChatPage chat={{ ...chat, model: chosen }} chats={session} models={usable} ollama={ollama} modelError={modelError} approve={approve} refresh={() => void refresh()} openModels={() => open('models')} toggleSaving={() => void toggleSaving()}/>}</main>
    {dialog}</div>
}
createRoot(document.getElementById('root')!).render(<React.StrictMode><App/></React.StrictMode>)
