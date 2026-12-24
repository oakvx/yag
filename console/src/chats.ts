import { useCallback, useEffect, useRef, useState } from 'react'
import { ApiError, call } from './api'

export type TextFile = { name: string; text: string }
export type Message = {
  role: 'user' | 'assistant'; content: string; reasoning?: string; files?: TextFile[]; images?: string[]
  error?: string; tokens?: number; seconds?: number
}
export type Chat = { id: string; title: string; model: string; instructions: string; temperature: number | null; updated: number; messages: Message[] }

const SAVE = 'yag_save_chats'
const database = () => new Promise<IDBDatabase>((resolve, reject) => {
  const request = indexedDB.open('yag', 1)
  request.onupgradeneeded = () => request.result.createObjectStore('chats', { keyPath: 'id' })
  request.onsuccess = () => resolve(request.result)
  request.onerror = () => reject(request.error)
})
async function store<T>(mode: IDBTransactionMode, action: (chats: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  const db = await database()
  try {
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction('chats', mode)
      const request = action(transaction.objectStore('chats'))
      transaction.oncomplete = () => resolve(request?.result)
      transaction.onerror = transaction.onabort = () => reject(transaction.error)
    })
  } finally { db.close() }
}
export const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8)
export const blankChat = (model = ''): Chat => ({ id: newId(), title: '', model, instructions: '', temperature: null, updated: Date.now(), messages: [] })

/** Text files travel inside the message, so every model can read them. */
function wire(message: Message) {
  const fence = (text: string) => { let marks = '```'; while (text.includes(marks)) marks += '`'; return marks }
  const text = [message.content, ...(message.files || []).map(file => `File: ${file.name}\n${fence(file.text)}\n${file.text}\n${fence(file.text)}`)].filter(Boolean).join('\n\n')
  if (!message.images?.length) return { role: message.role, content: text }
  return { role: message.role, content: [...(text ? [{ type: 'text', text }] : []), ...message.images.map(url => ({ type: 'image_url', image_url: { url } }))] }
}
type Delta = { text: string; thought: string; tokens?: number }
async function stream(key: string, chat: Chat, signal: AbortSignal, onDelta: (delta: Delta) => void) {
  const messages = chat.messages.filter(message => message.role === 'user' || message.content).map(wire)
  const response = await call(key, '/v1/chat/completions', {
    method: 'POST', signal, headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: chat.model, stream: true, stream_options: { include_usage: true },
      messages: chat.instructions ? [{ role: 'system', content: chat.instructions }, ...messages] : messages,
      ...(chat.temperature === null ? {} : { temperature: chat.temperature }),
    }),
  })
  if (!response.body) throw new Error('This browser cannot read a streamed answer.')
  const reader = response.body.getReader(), decoder = new TextDecoder()
  let buffer = '', finished = false
  const event = (raw: string) => {
    const data = raw.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n')
    if (!data) return
    if (data === '[DONE]') { finished = true; return }
    let chunk
    try { chunk = JSON.parse(data) } catch { throw new Error('The model server sent an unreadable answer.') }
    if (chunk.error) throw new Error(chunk.error.message || 'The model server stopped with an error.')
    const delta = chunk.choices?.[0]?.delta
    // Ollama calls this field "reasoning", llama.cpp and vLLM "reasoning_content".
    const thought = [delta?.reasoning_content, delta?.reasoning].find(part => typeof part === 'string') || ''
    onDelta({ text: typeof delta?.content === 'string' ? delta.content : '', thought, tokens: chunk.usage?.completion_tokens })
  }
  while (true) {
    const { done, value } = await reader.read()
    buffer += decoder.decode(value, { stream: !done })
    const events = buffer.split(/\r?\n\r?\n/)
    buffer = events.pop() || ''
    events.forEach(event)
    if (done) break
  }
  if (buffer.trim()) event(buffer)
  if (!finished) throw new Error('The connection closed before the answer was complete.')
}

/** Lives above the pages, so an answer keeps arriving while another page is open. */
export function useChats(key: string) {
  const [chats, setChats] = useState<Chat[]>([])
  const [saving, setSaving] = useState(() => localStorage.getItem(SAVE) === '1')
  const [running, setRunning] = useState<string[]>([])
  const [storageError, setStorageError] = useState('')
  const controllers = useRef(new Map<string, AbortController>())
  const written = useRef(new Map<string, Chat>())
  const lastWrite = useRef(0)
  const [, setWrites] = useState(0)
  const failed = (error: unknown) => setStorageError(`This browser could not save your chats: ${(error as Error)?.message || 'storage is unavailable'}`)

  useEffect(() => {
    if (!key) { controllers.current.forEach(controller => controller.abort()); setChats([]); written.current.clear(); return }
    if (localStorage.getItem(SAVE) !== '1') return
    store<Chat[]>('readonly', chats => chats.getAll()).then(saved => {
      for (const chat of saved || []) written.current.set(chat.id, chat)
      setChats(current => [...current, ...(saved || []).filter(chat => !current.some(known => known.id === chat.id))])
    }, failed)
  }, [key])
  useEffect(() => {
    if (!saving || !key) return
    const changed = chats.filter(chat => chat.messages.length && written.current.get(chat.id) !== chat)
    if (!changed.length) return
    // Save at once, because the tab can close at any time. While an answer arrives, once a second is enough.
    const timer = setTimeout(() => {
      lastWrite.current = Date.now()
      store('readwrite', target => { changed.forEach(chat => target.put(chat)) }).then(() => {
        changed.forEach(chat => written.current.set(chat.id, chat)); setStorageError(''); setWrites(count => count + 1)
      }, failed)
    }, running.length ? Math.max(0, lastWrite.current + 1000 - Date.now()) : 0)
    return () => clearTimeout(timer)
  }, [chats, saving, key, running])
  const unsaved = saving && chats.some(chat => chat.messages.length && written.current.get(chat.id) !== chat)

  const update = useCallback((id: string, change: (chat: Chat) => Chat) => setChats(current => current.map(chat => chat.id === id ? change(chat) : chat)), [])
  const setSavingChats = useCallback((on: boolean) => {
    if (on) localStorage.setItem(SAVE, '1')
    else { localStorage.removeItem(SAVE); written.current.clear(); store('readwrite', target => { target.clear() }).catch(failed) }
    setSaving(on)
  }, [])
  const remove = useCallback((id: string) => {
    controllers.current.get(id)?.abort(); written.current.delete(id)
    setChats(current => current.filter(chat => chat.id !== id))
    if (localStorage.getItem(SAVE) === '1') store('readwrite', target => { target.delete(id) }).catch(failed)
  }, [])
  const add = useCallback((added: Chat[]) => setChats(current => [...current.filter(chat => !added.some(item => item.id === chat.id)), ...added]), [])
  const stop = useCallback((id: string) => controllers.current.get(id)?.abort(), [])
  /** Sends the chat as it is; its last message must come from the user. */
  const send = useCallback(async (chat: Chat) => {
    const controller = new AbortController(), started = performance.now()
    let first = 0
    controllers.current.set(chat.id, controller)
    setRunning(current => [...current, chat.id])
    const answer = (change: (message: Message) => Message) => update(chat.id, current => {
      const last = current.messages.length - 1
      return current.messages[last]?.role !== 'assistant' ? current : { ...current, messages: [...current.messages.slice(0, last), change(current.messages[last])] }
    })
    add([{ ...chat, updated: Date.now(), messages: [...chat.messages, { role: 'assistant', content: '' }] }])
    try {
      await stream(key, chat, controller.signal, ({ text, thought, tokens }) => {
        if (!first && (text || thought)) first = performance.now()
        if (text || thought || tokens) answer(message => ({
          ...message, content: message.content + text, reasoning: (message.reasoning || '') + thought,
          ...(tokens ? { tokens, seconds: (performance.now() - (first || started)) / 1000 } : {}),
        }))
      })
    } catch (error) {
      const failure = error as ApiError
      answer(message => ({ ...message, error: failure.name === 'AbortError' ? 'You stopped this answer.'
        : failure.status === 413 ? 'This chat is larger than YAG accepts. Remove a file, start a new chat, or raise YAG_MAX_BODY_BYTES.' : failure.message }))
    } finally {
      controllers.current.delete(chat.id)
      setRunning(current => current.filter(id => id !== chat.id))
    }
  }, [key, add, update])
  return { chats, saving, unsaved, setSaving: setSavingChats, running, storageError, update, remove, add, stop, send }
}
export type Chats = ReturnType<typeof useChats>

export const asMarkdown = (chat: Chat) => [`# ${chat.title || 'Chat'}`, `Model: ${chat.model}`,
  ...(chat.instructions ? [`Instructions: ${chat.instructions}`] : []),
  ...chat.messages.map(message => `## ${message.role === 'user' ? 'You' : chat.model}\n\n${wire({ ...message, images: undefined }).content}${message.images?.length ? `\n\n(${message.images.length} picture${message.images.length > 1 ? 's' : ''} not included)` : ''}`)].join('\n\n') + '\n'
export function download(name: string, text: string, type: string) {
  const link = document.createElement('a')
  link.href = URL.createObjectURL(new Blob([text], { type }))
  link.download = name.replace(/[^\p{L}\p{N}._ -]+/gu, '').trim().slice(0, 80) || 'chat'
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 1000)
}
/** Accepts only the fields YAG writes; anything else in the file is dropped. */
export function readBackup(text: string): Chat[] {
  const list = JSON.parse(text)?.chats
  if (!Array.isArray(list)) throw new Error('This is not a YAG chat backup.')
  const string = (value: unknown) => typeof value === 'string' ? value : ''
  return list.filter(item => item && Array.isArray(item.messages)).map(item => ({
    id: string(item.id) || newId(), title: string(item.title), model: string(item.model), instructions: string(item.instructions),
    temperature: typeof item.temperature === 'number' ? item.temperature : null, updated: Number(item.updated) || Date.now(),
    messages: item.messages.filter((message: Message) => message?.role === 'user' || message?.role === 'assistant').map((message: Message) => ({
      role: message.role, content: string(message.content), reasoning: string(message.reasoning),
      images: Array.isArray(message.images) ? message.images.filter(image => /^data:image\//.test(image)) : [],
      files: Array.isArray(message.files) ? message.files.map(file => ({ name: string(file?.name), text: string(file?.text) })) : [],
    })),
  }))
}
