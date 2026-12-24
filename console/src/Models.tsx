import React, { useCallback, useEffect, useState } from 'react'
import { Download, Trash2 } from 'lucide-react'
import { bytes, get, placeOf, post, type LoadedModel, type Model, type OllamaModel } from './api'
import { Notice, Row, Section, Snippet, Where, usePolling, type useDialog } from './ui'

type Job = { status: 'idle' | 'running' | 'completed' | 'failed'; model: string; upstream_http_status: number }
type Declared = { model: string; context_window: number | null; features: string[] }
type Reviewed = { model: string; gateway_commit: string; ollama_manifest_sha256: string; measured_at_unix: number }
const abilities: Record<string, string> = { tools: 'Tools', vision: 'Pictures', thinking: 'Reasoning', embedding: 'Embeddings' }

type Props = { apiKey: string; admin: boolean; models: Model[]; ollama: OllamaModel[]; loaded: LoadedModel[]; hasOllama: boolean; modelError: string; refresh: () => Promise<void>; use: (model: string) => void; ask: ReturnType<typeof useDialog>['ask'] }
export function ModelsPage({ apiKey, admin, models, ollama, loaded, hasOllama, modelError, refresh, use, ask }: Props) {
  const [name, setName] = useState(''), [job, setJob] = useState<Job | null>(null), [problem, setProblem] = useState(''), [way, setWay] = useState<'download' | 'file' | 'copy'>('download')
  const [declared, setDeclared] = useState<Declared[]>([]), [reviewed, setReviewed] = useState<Reviewed[]>([])
  const poll = useCallback(async () => {
    if (!hasOllama) return
    try {
      const next = await get<Job>(apiKey, '/api/admin/ollama/jobs')
      setJob(previous => { if (previous?.status === 'running' && next.status !== 'running') void refresh(); return next })
    } catch { /* the next poll tries again */ }
  }, [apiKey, hasOllama, refresh])
  usePolling(poll, 3000)
  useEffect(() => {
    if (admin) get<{ data?: Declared[]; reviewed_runs?: Reviewed[] }>(apiKey, '/api/models/capabilities')
      .then(reply => { setDeclared(reply.data || []); setReviewed(reply.reviewed_runs || []) }, () => {})
  }, [apiKey, admin])
  const download = async (event: React.FormEvent) => {
    event.preventDefault(); setProblem('')
    try { await post(apiKey, '/api/admin/ollama/pull', { name: name.trim() }); setName(''); await poll() } catch (error) { setProblem((error as Error).message) }
  }
  const remove = async (model: string) => {
    if (await ask({ title: `Delete ${model}?`, body: 'Its files are removed from this computer. To use it again you must download it or import it.', action: 'Delete model', danger: true }) === null) return
    try { await post(apiKey, '/api/admin/ollama/delete', { name: model }); setProblem(''); await refresh() } catch (error) { setProblem((error as Error).message) }
  }
  return <div className="page"><h1>Models</h1>
    <p className="lead">They work without internet, except those marked Internet.</p>
    {problem && <Notice bad>{problem}</Notice>}
    {modelError && <Notice bad action={<button onClick={() => void refresh()}>Check again</button>}>{modelError}</Notice>}
    <ul className="models">{models.map(model => {
      const file = ollama.find(item => item.name === model.id), running = loaded.find(item => (item.name || item.model) === model.id)
      const listed = declared.find(item => item.model === model.id)
      const can = (file?.capabilities || listed?.features || []).map(item => abilities[item] || (item === 'function_tools' ? 'Tools' : item === 'reasoning' ? 'Reasoning' : '')).filter(Boolean)
      const facts = file?.remote_host ? ['Forwarded by Ollama to its cloud service'] : [file?.details?.parameter_size ? `${file.details.parameter_size} parameters` : '', file?.size ? bytes(file.size) : '', running?.context_length ? `loaded with a context of ${running.context_length.toLocaleString()} tokens`
        : file?.details?.context_length ? `context up to ${file.details.context_length.toLocaleString()} tokens` : listed?.context_window ? `context of ${listed.context_window.toLocaleString()} tokens` : ''].filter(Boolean)
      return <li key={model.id}><div className="model-main"><b>{model.id}</b><small>{facts.join(', ') || 'Details not reported by the server'}</small></div>
        <div className="abilities">{can.map(item => <span key={item}>{item}</span>)}</div><Where place={placeOf(model)}/>
        <div className="buttons"><button onClick={() => use(model.id)}>Chat</button>
          {file && <button className="icon" title={`Delete ${model.id}`} aria-label={`Delete ${model.id}`} onClick={() => void remove(model.id)}><Trash2 size={17}/></button>}</div></li>
    })}</ul>
    {!models.length && !modelError && <p className="nothing">No models yet. Add one below.</p>}

    {hasOllama ? <Section title="Add a model">
      <div className="choice" role="group" aria-label="Way to add a model">
        <button aria-pressed={way === 'download'} onClick={() => setWay('download')}>Download</button><button aria-pressed={way === 'file'} onClick={() => setWay('file')}>From a GGUF file</button>
        <button aria-pressed={way === 'copy'} onClick={() => setWay('copy')}>From another computer</button></div>
      {way === 'download' && <><form className="inline" onSubmit={event => void download(event)}><label>Model name in the Ollama library<input value={name} onChange={event => setName(event.target.value)} placeholder="qwen3:8b" maxLength={254} required/></label>
        <button className="primary" disabled={job?.status === 'running'}><Download size={16}/> Download</button></form>
        {job && job.status !== 'idle' && <Notice bad={job.status === 'failed'}>{job.status === 'running' ? `Downloading ${job.model}. You can keep chatting meanwhile.` : job.status === 'completed' ? `${job.model} is ready.`
          : `${job.model} could not be downloaded. Check the name and the internet connection of the YAG computer, or import a file instead.`}</Notice>}
        <p className="fine">This is the only step that needs the internet.</p></>}
      {way === 'file' && <><p>Bring a <code>.gguf</code> file on a USB drive or from your network. In its folder on the YAG computer, run:</p>
        <Snippet text={"echo 'FROM ./my-model.gguf' > Modelfile\nollama create my-model -f Modelfile"}/><p className="fine">The model then appears in this list. Tools and pictures work only if the file includes a template for them.</p></>}
      {way === 'copy' && <><p>Download the model on a computer that has internet, then copy Ollama's models folder to the YAG computer. The folder is <code>~/.ollama/models</code> for a personal installation and <code>/usr/share/ollama/.ollama/models</code> for the Linux service.</p>
        <Snippet text={'# computer with internet\nollama pull qwen3:8b\ntar -C ~/.ollama -cf ollama-models.tar models\n\n# YAG computer, with Ollama stopped\ntar -C ~/.ollama -xf ollama-models.tar'}/></>}
    </Section> : admin && <Section title="Add a model"><p>YAG can download and delete models when Ollama runs your models and <code>YAG_OLLAMA_ADMIN_URL</code> is set. With another server, add the model there: it appears in this list by itself.</p></Section>}

    {(declared.length > 0 || reviewed.length > 0) && <Section title="Notes from the administrator" hint="Declared in the YAG configuration or imported from a reviewed test. YAG does not verify them.">
      {declared.map(item => <Row key={item.model} name={item.model} hint={item.features.join(', ') || 'No abilities declared'}>{item.context_window ? `${item.context_window.toLocaleString()} tokens` : ''}</Row>)}
      {reviewed.map(run => <details key={run.model + run.gateway_commit + run.ollama_manifest_sha256}><summary>{run.model}, tested on {new Date(run.measured_at_unix * 1000).toISOString().slice(0, 10)}</summary>
        <p>Streaming and tool replay passed for Chat Completions, Responses and Messages.</p><p className="fine">YAG commit <code>{run.gateway_commit}</code>, model manifest <code>{run.ollama_manifest_sha256}</code></p></details>)}
    </Section>}
  </div>
}
