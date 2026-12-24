import React, { useState } from 'react'
import { KeyRound } from 'lucide-react'
import { post, type LoadedModel, type Model } from './api'
import { CopyButton, Notice, Row, Section, Snippet } from './ui'

const shell = (text: string) => "'" + text.replace(/'/g, "'\\''") + "'"
const apps = { claude: 'Claude Code', codex: 'Codex', other: 'Another app', python: 'Python', curl: 'curl' } as const
type App = keyof typeof apps
const requests = {
  chat: { title: 'Chat Completions', path: '/v1/chat/completions', body: (model: string) => ({ model, messages: [{ role: 'user', content: 'Hello' }] }) },
  responses: { title: 'Responses', path: '/v1/responses', body: (model: string) => ({ model, input: 'Hello', store: false }) },
  messages: { title: 'Anthropic Messages', path: '/v1/messages', body: (model: string) => ({ model, max_tokens: 128, messages: [{ role: 'user', content: 'Hello' }] }) },
  completions: { title: 'Text Completions', path: '/v1/completions', body: (model: string) => ({ model, prompt: 'Hello' }) },
  embeddings: { title: 'Embeddings', path: '/v1/embeddings', body: (model: string) => ({ model, input: 'Hello' }) },
}

type Props = { apiKey: string; admin: boolean; models: Model[]; loaded: LoadedModel[]; model: string; openManual: (page: string) => void }
export function AppsPage({ apiKey, admin, models, loaded, model: current, openManual }: Props) {
  const [app, setApp] = useState<App>('claude'), [picked, setPicked] = useState(current), [request, setRequest] = useState<keyof typeof requests>('chat')
  const [typed, setTyped] = useState<number | null>(null), [appKey, setAppKey] = useState(''), [problem, setProblem] = useState('')
  const base = window.location.origin, model = picked || current || models[0]?.id || 'YOUR_MODEL', key = appKey || 'your-yag-api-key'
  const measured = loaded.find(item => (item.name || item.model) === model)?.context_length, context = typed ?? measured ?? 65536
  const createKey = async () => {
    setProblem('')
    try {
      const scope = models.find(item => item.id === model)?.yag_dedicated ? 'inference+models+dedicated' : 'inference+models'
      setAppKey((await post<{ api_key: string }>(apiKey, '/api/admin/clients', { name: app === 'other' ? 'App' : apps[app], scope })).api_key)
    } catch (error) { setProblem((error as Error).message) }
  }
  const text: Record<Exclude<App, 'other'>, string> = {
    claude: [`export ANTHROPIC_BASE_URL=${shell(base)}`, `export ANTHROPIC_AUTH_TOKEN=${shell(key)}`, ...['ANTHROPIC_MODEL', 'ANTHROPIC_DEFAULT_OPUS_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL', 'ANTHROPIC_DEFAULT_HAIKU_MODEL'].map(name => `export ${name}=${shell(model)}`),
      `export CLAUDE_CODE_MAX_CONTEXT_TOKENS=${context}`, '# No updates, error reports or statistics: works without internet.', 'export CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1', 'claude'].join('\n'),
    codex: [`model = ${JSON.stringify(model)}`, 'model_provider = "yag"', `model_context_window = ${context}`, 'web_search = "disabled"', '# Works without internet.', 'check_for_update_on_startup = false', '', '[model_providers.yag]', 'name = "YAG"', `base_url = ${JSON.stringify(base + '/v1')}`, 'wire_api = "responses"', 'env_key = "YAG_API_KEY"'].join('\n'),
    python: ['from openai import OpenAI', '', `client = OpenAI(base_url=${JSON.stringify(base + '/v1')}, api_key=${JSON.stringify(key)})`, 'answer = client.chat.completions.create(', `    model=${JSON.stringify(model)},`, '    messages=[{"role": "user", "content": "Hello"}],', ')', 'print(answer.choices[0].message.content)'].join('\n'),
    curl: [`curl ${shell(base + requests[request].path)} \\`, `  -H ${shell('Authorization: Bearer ' + key)} \\`, "  -H 'Content-Type: application/json' \\", ...(request === 'messages' ? ["  -H 'anthropic-version: 2023-06-01' \\"] : []), `  -d ${shell(JSON.stringify(requests[request].body(model)))}`].join('\n'),
  }
  const agent = app === 'claude' || app === 'codex'
  return <div className="page"><h1>Connect an app</h1>
    <p className="lead">Your apps talk to YAG instead of an internet service.</p>
    <div className="choice" role="group" aria-label="App">{(Object.keys(apps) as App[]).map(name => <button key={name} aria-pressed={app === name} onClick={() => { setApp(name); setAppKey(''); setProblem('') }}>{apps[name]}</button>)}</div>
    <div className="options"><label>Model<select value={model} onChange={event => setPicked(event.target.value)}>{models.length ? models.map(item => <option key={item.id}>{item.id}</option>) : <option>{model}</option>}</select></label>
      {agent && <label>Context of your model server, in tokens<input type="number" min="4096" step="1024" value={context} onChange={event => setTyped(Number(event.target.value) || null)}/></label>}
      {app === 'curl' && <label>Request<select value={request} onChange={event => setRequest(event.target.value as keyof typeof requests)}>{Object.entries(requests).map(([id, item]) => <option key={id} value={id}>{item.title}</option>)}</select></label>}</div>
    {agent && context < 32768 && <Notice bad>{apps[app]} sends up to 20,000 tokens before your first word. Give the model a context of at least 32,768 tokens: with Ollama, start the server with <code>OLLAMA_CONTEXT_LENGTH=65536</code>.</Notice>}

    <Section title="Settings" hint={app === 'claude' ? 'Paste them in the terminal where you start Claude Code.' : app === 'codex' ? 'Save them in ~/.codex/config.toml.' : app === 'python' ? 'Uses the openai package.' : app === 'other' ? 'For any app that accepts an OpenAI-compatible server, such as an editor or a chat program.' : 'Run it in a terminal.'}>
      {app === 'other' ? <>{[['Address (base URL)', base + '/v1'], ['Key', key], ['Model', model]].map(([name, value]) => <Row key={name} name={name} hint={<code>{value}</code>}><CopyButton text={value}/></Row>)}</> : <Snippet text={text[app]}/>}
      {app === 'codex' && <><p>Then start Codex with your key:</p><Snippet text={`export YAG_API_KEY=${shell(key)}\ncodex`}/></>}
      {agent && <p className="fine">Choose a model with tool support. <button className="link" onClick={() => openManual(app === 'claude' ? 'claude-code' : 'codex')}>Read the {apps[app]} guide</button></p>}
    </Section>
    <Section title="Key" hint="Give each app its own key, so you can revoke one without touching the others.">
      {problem && <Notice bad>{problem}</Notice>}
      {appKey ? <Notice action={<CopyButton text={appKey} label="Copy key"/>}>The new key is now in the settings above. Copy it before you leave: it is shown only once.</Notice>
        : admin ? <button onClick={() => void createKey()}><KeyRound size={16}/> Create a key for {app === 'other' ? 'this app' : apps[app]}</button>
          : <p>Replace <code>your-yag-api-key</code> with the key you signed in with, or ask the administrator for a separate one.</p>}
    </Section>
  </div>
}
