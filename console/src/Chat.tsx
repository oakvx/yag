import React, { useEffect, useRef, useState } from 'react'
import { ArrowUp, Download, FileText, Paperclip, Pencil, RotateCcw, SlidersHorizontal, Square, X } from 'lucide-react'
import { placeName, placeOf, type Model, type OllamaModel, type Place } from './api'
import { asMarkdown, download, type Chat, type Chats, type Message, type TextFile } from './chats'
import { Markdown } from './markdown'
import { CopyButton, Notice, Where } from './ui'

const MAX_TEXT = 256 * 1024, MAX_SIDE = 1568
async function readPicture(file: File) {
  const picture = await createImageBitmap(file), scale = Math.min(1, MAX_SIDE / Math.max(picture.width, picture.height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(picture.width * scale); canvas.height = Math.round(picture.height * scale)
  const context = canvas.getContext('2d')!
  context.fillStyle = '#fff'; context.fillRect(0, 0, canvas.width, canvas.height)
  context.drawImage(picture, 0, 0, canvas.width, canvas.height)
  return canvas.toDataURL('image/jpeg', 0.85)
}
async function readText(file: File): Promise<TextFile> {
  if (file.size > MAX_TEXT) throw new Error(`${file.name} is larger than 256 KiB.`)
  const text = await file.text()
  if (text.includes('\u0000') || text.includes('\uFFFD')) throw new Error(`${file.name} is not a text file or a picture.`)
  return { name: file.name, text }
}

/** Shows where a message travels. It is the only place where the interface uses color. */
function Path({ place, model, busy, large }: { place: Place; model: string; busy: boolean; large?: boolean }) {
  const promise = place === 'here' ? 'Your messages go to a model server on ' + (placeName.here === 'This computer' ? 'this computer.' : 'the YAG computer.')
    : place === 'network' ? 'Your messages go to a model server on your network.' : 'Your messages leave your network and go to an internet provider.'
  return <div className={`path ${place} ${busy ? 'busy' : ''} ${large ? 'large' : ''}`}>
    <ol aria-label="Path of your messages"><li><b>You</b><small>This browser</small></li><li><b>YAG</b><small>{window.location.host}</small></li>
      <li><b>{model}</b><small>{placeName[place]}</small></li></ol>
    <p>{promise}</p></div>
}

function Bubble({ message, last, busy, onEdit, onRetry }: { message: Message; last: boolean; busy: boolean; onEdit?: () => void; onRetry?: () => void }) {
  if (message.role === 'user') return <article className="said">
    {!!message.images?.length && <div className="attached">{message.images.map((image, index) => <img key={index} src={image} alt={`Attached picture ${index + 1}`}/>)}</div>}
    {message.files?.map(file => <details key={file.name} className="attached-file"><summary><FileText size={15}/> {file.name}</summary><pre tabIndex={0}>{file.text}</pre></details>)}
    {message.content && <p>{message.content}</p>}
    <div className="tools">{message.content && <CopyButton text={message.content}/>}{!busy && <button type="button" className="quiet" onClick={onEdit}><Pencil size={15}/> Edit</button>}</div>
  </article>
  const working = busy && last
  return <article className="answer">
    {message.reasoning && <details className="reasoning" open={working && !message.content}><summary>{working && !message.content ? 'Thinking…' : 'How it got there'}</summary><p>{message.reasoning}</p></details>}
    {message.content ? <Markdown text={message.content}/> : working && !message.reasoning && <p className="waiting">Waiting for the model. The first answer takes longer while it loads.</p>}
    {message.error && <Notice bad={message.error !== 'You stopped this answer.'}>{message.error}</Notice>}
    {!working && <div className="tools">{message.content && <CopyButton text={message.content}/>}
      {last && <button type="button" className="quiet" onClick={onRetry}><RotateCcw size={15}/> Try again</button>}
      {!!message.tokens && <small title="Reported by the model server">{message.tokens.toLocaleString()} tokens{message.seconds && message.seconds > 0.2 ? `, ${(message.tokens / message.seconds).toFixed(1)} per second` : ''}</small>}</div>}
  </article>
}

type Props = { chat: Chat; chats: Chats; models: Model[]; ollama: OllamaModel[]; modelError: string; approve: (model: Model) => Promise<boolean>; refresh: () => void; openModels: () => void; toggleSaving: () => void }
export function ChatPage({ chat, chats, models, ollama, modelError, approve, refresh, openModels, toggleSaving }: Props) {
  const [text, setText] = useState(''), [files, setFiles] = useState<TextFile[]>([]), [images, setImages] = useState<string[]>([])
  const [problem, setProblem] = useState(''), [settings, setSettings] = useState(false)
  const picker = useRef<HTMLInputElement>(null), field = useRef<HTMLTextAreaElement>(null), scroller = useRef<HTMLDivElement>(null), pinned = useRef(true)
  const model = models.find(item => item.id === chat.model), known = ollama.find(item => item.name === chat.model)
  const busy = chats.running.includes(chat.id), empty = !chat.messages.length, place = placeOf(model)
  const blind = images.length > 0 && !!known?.capabilities && !known.capabilities.includes('vision')
  useEffect(() => { setText(''); setFiles([]); setImages([]); setProblem(''); pinned.current = true; field.current?.focus() }, [chat.id])
  useEffect(() => { const box = scroller.current; if (box && pinned.current) box.scrollTop = box.scrollHeight }, [chat.messages])
  useEffect(() => { const box = field.current; if (box) { box.style.height = 'auto'; box.style.height = Math.min(box.scrollHeight, 260) + 'px' } }, [text])

  const attach = async (list: Iterable<File>) => {
    setProblem('')
    for (const file of list) try {
      if (file.type.startsWith('image/') && file.type !== 'image/svg+xml') { const image = await readPicture(file); setImages(current => [...current, image]) }
      else { const item = await readText(file); setFiles(current => [...current.filter(known => known.name !== item.name), item]) }
    } catch (error) { setProblem((error as Error).message || `${file.name} could not be read.`) }
  }
  const submit = async (messages: Message[], title = chat.title) => {
    if (!model || !(await approve(model))) return false
    pinned.current = true
    void chats.send({ ...chat, title, messages })
    return true
  }
  const send = async () => {
    const content = text.trim()
    if (busy || (!content && !files.length && !images.length)) return
    const title = chat.title || (content || files[0]?.name || 'Picture').split('\n')[0].slice(0, 60)
    if (await submit([...chat.messages, { role: 'user', content, files, images }], title)) { setText(''); setFiles([]); setImages([]); setProblem('') }
  }
  const change = (patch: Partial<Chat>) => chats.add([{ ...chat, ...patch }])
  const edit = (index: number) => {
    const message = chat.messages[index]
    setText(message.content); setFiles(message.files || []); setImages(message.images || [])
    change({ messages: chat.messages.slice(0, index) }); field.current?.focus()
  }

  if (!models.length) return <div className="page narrow"><h1>{modelError ? 'The model server is not answering' : 'Add a model to start'}</h1>
    {modelError ? <><p className="lead">YAG is running, but it cannot reach the server that runs your models. Start that server, for example with <code>ollama serve</code>, then check again. Nothing here needs the internet.</p>
      <Notice bad action={<button onClick={refresh}>Check again</button>}>{modelError}</Notice></>
      : <><p className="lead">Your model server is running, but it has no models yet. You can download one or bring it from a file.</p><button className="primary" onClick={openModels}>Add a model</button></>}</div>

  return <div className={`chat ${empty ? 'empty' : ''}`} onDragOver={event => event.preventDefault()} onDrop={event => { event.preventDefault(); void attach(event.dataTransfer.files) }}>
    <header className="chat-bar">
      {!empty && <h1 className="hidden">{chat.title || 'Chat'}</h1>}
      <div className="model-choice"><select aria-label="Model" value={chat.model} disabled={busy} onChange={event => change({ model: event.target.value })}>
        {!model && <option value={chat.model}>{chat.model ? `${chat.model} (not available)` : 'Choose a model'}</option>}
        {models.map(item => <option key={item.id} value={item.id}>{item.id}</option>)}</select></div>
      {model && !empty && <Path place={place} model={chat.model} busy={busy}/>}
      <div className="buttons">{!empty && <button type="button" className="icon" title="Download this chat" aria-label="Download this chat" onClick={() => download(`${chat.title || 'chat'}.md`, asMarkdown(chat), 'text/markdown')}><Download size={18}/></button>}
        <button type="button" className="icon" aria-expanded={settings} title="Chat settings" aria-label="Chat settings" onClick={() => setSettings(open => !open)}><SlidersHorizontal size={18}/></button></div>
    </header>
    {settings && <div className="chat-settings"><label>Instructions for the model<textarea rows={3} value={chat.instructions} placeholder="For example: answer in Italian, in short sentences." onChange={event => change({ instructions: event.target.value })}/></label>
      <label>Creativity {chat.temperature === null ? '(model default)' : chat.temperature.toFixed(1)}<input type="range" min="0" max="1.5" step="0.1" value={chat.temperature ?? 0.7} onChange={event => change({ temperature: Number(event.target.value) })}/></label>
      {chat.temperature !== null && <button type="button" className="quiet" onClick={() => change({ temperature: null })}>Use the model default</button>}</div>}
    <div className="transcript" ref={scroller} onScroll={event => { const box = event.currentTarget; pinned.current = box.scrollHeight - box.scrollTop - box.clientHeight < 60 }}>
      <div className="column">{empty ? <div className="opening"><h1>What do you want to work on?</h1>{model && <Path large place={place} model={chat.model} busy={false}/>}</div>
        : chat.messages.map((message, index) => <Bubble key={index} message={message} last={index === chat.messages.length - 1} busy={busy}
          onEdit={() => edit(index)} onRetry={() => void submit(chat.messages.slice(0, index))}/>)}</div></div>
    <form className="composer" onSubmit={event => { event.preventDefault(); void send() }}>
      {problem && <Notice bad>{problem}</Notice>}
      {blind && <Notice bad>{chat.model} cannot see pictures. Choose a model marked “Pictures” in Models.</Notice>}
      {chats.storageError && <Notice bad>{chats.storageError}</Notice>}
      <div className="field">
        {(files.length > 0 || images.length > 0) && <ul className="chips">
          {images.map((image, index) => <li key={index}><img src={image} alt=""/> Picture {index + 1}<button type="button" className="icon" aria-label={`Remove picture ${index + 1}`} onClick={() => setImages(current => current.filter((_, other) => other !== index))}><X size={14}/></button></li>)}
          {files.map(file => <li key={file.name}><FileText size={15}/> {file.name}<button type="button" className="icon" aria-label={`Remove ${file.name}`} onClick={() => setFiles(current => current.filter(other => other !== file))}><X size={14}/></button></li>)}</ul>}
        <textarea ref={field} rows={1} aria-label="Message" value={text} placeholder={model ? `Message ${chat.model}` : 'Choose a model first'} onChange={event => setText(event.target.value)}
          onPaste={event => { if (event.clipboardData.files.length) { event.preventDefault(); void attach(event.clipboardData.files) } }}
          onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void send() } if (event.key === 'Escape' && busy) chats.stop(chat.id) }}/>
        <div className="field-end"><button type="button" className="icon" title="Attach text files or pictures" aria-label="Attach text files or pictures" onClick={() => picker.current?.click()}><Paperclip size={18}/></button>
          <input ref={picker} type="file" multiple hidden onChange={event => { void attach(Array.from(event.target.files || [])); event.target.value = '' }}/>
          {busy ? <button type="button" className="send" aria-label="Stop the answer" onClick={() => chats.stop(chat.id)}><Square size={15} fill="currentColor"/></button>
            : <button className="send" aria-label="Send message" disabled={!model || (!text.trim() && !files.length && !images.length)}><ArrowUp size={19}/></button>}</div>
      </div>
      <p className="save-line">{chats.saving ? (chats.storageError ? 'The last changes are not saved.' : chats.unsaved ? 'Saving…' : 'Chats are saved in this browser, without encryption.') : 'This chat disappears when you close the tab.'} <button type="button" className="link" onClick={toggleSaving}>{chats.saving ? 'Stop saving and erase saved chats' : 'Save chats in this browser'}</button></p>
    </form>
  </div>
}
