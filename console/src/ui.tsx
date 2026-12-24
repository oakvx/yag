import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Check, Copy } from 'lucide-react'
import { placeName, type Place } from './api'

export function CopyButton({ text, label = 'Copy' }: { text: string; label?: string }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle')
  const copy = async () => {
    try { await navigator.clipboard.writeText(text); setState('copied') } catch { setState('failed') }
    setTimeout(() => setState('idle'), 2000)
  }
  return <button type="button" className="quiet" onClick={() => void copy()}>
    {state === 'copied' ? <Check size={15}/> : <Copy size={15}/>}
    {state === 'copied' ? 'Copied' : state === 'failed' ? 'Select and copy it yourself' : label}</button>
}
export function Snippet({ text, label }: { text: string; label?: string }) {
  return <div className="snippet"><pre tabIndex={0}>{text}</pre><CopyButton text={text} label={label}/></div>
}
export function Where({ place }: { place: Place }) {
  return <span className={`where ${place}`}><i aria-hidden="true"/>{placeName[place]}</span>
}
export function Notice({ children, bad, action }: { children: React.ReactNode; bad?: boolean; action?: React.ReactNode }) {
  return <div className={`notice ${bad ? 'bad' : ''}`} role={bad ? 'alert' : 'status'}><div>{children}</div>{action}</div>
}
export function Row({ name, hint, children }: { name: React.ReactNode; hint?: React.ReactNode; children?: React.ReactNode }) {
  return <div className="row"><div><b>{name}</b>{hint && <small>{hint}</small>}</div><div className="row-end">{children}</div></div>
}
export function Section({ title, hint, action, children }: { title: string; hint?: React.ReactNode; action?: React.ReactNode; children: React.ReactNode }) {
  return <section className="section"><header><div><h2>{title}</h2>{hint && <p>{hint}</p>}</div>{action}</header>{children}</section>
}

type Question = { title: string; body?: string; action: string; danger?: boolean; value?: string }
/** One dialog for confirmations and for short text answers. Resolves to null when dismissed. */
export function useDialog() {
  const [question, setQuestion] = useState<Question | null>(null)
  const [value, setValue] = useState('')
  const answer = useRef<(value: string | null) => void>(() => {})
  const element = useRef<HTMLDialogElement>(null)
  useEffect(() => { if (question) element.current?.showModal() }, [question])
  const ask = useCallback((next: Question) => new Promise<string | null>(resolve => {
    answer.current(null); answer.current = resolve; setValue(next.value || ''); setQuestion(next)
  }), [])
  const close = (result: string | null) => { answer.current(result); answer.current = () => {}; element.current?.close(); setQuestion(null) }
  const dialog = question && <dialog ref={element} aria-labelledby="dialog-title" onCancel={event => { event.preventDefault(); close(null) }}>
    <form onSubmit={event => { event.preventDefault(); close(value.trim()) }}>
      <h2 id="dialog-title">{question.title}</h2>
      {question.body && <p>{question.body}</p>}
      {question.value !== undefined && <input aria-labelledby="dialog-title" autoFocus required maxLength={48} value={value} onChange={event => setValue(event.target.value)}/>}
      <div className="buttons"><button type="button" onClick={() => close(null)}>Cancel</button>
        <button className={question.danger ? 'danger solid' : 'primary'}>{question.action}</button></div>
    </form></dialog>
  return { ask, dialog }
}
/** Runs a request now and then every few seconds while the page is visible. */
export function usePolling(task: () => Promise<void>, milliseconds: number) {
  useEffect(() => {
    let busy = false
    const run = async () => { if (busy || document.hidden) return; busy = true; try { await task() } finally { busy = false } }
    void run()
    const timer = setInterval(() => void run(), milliseconds)
    document.addEventListener('visibilitychange', run)
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', run) }
  }, [task, milliseconds])
}
