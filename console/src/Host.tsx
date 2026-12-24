import React, { useCallback, useState } from 'react'
import { ApiError, bytes, call, duration, get, post, type LoadedModel, type Status } from './api'
import { CopyButton, Notice, Row, Section, Snippet, usePolling, type useDialog } from './ui'

type Ask = ReturnType<typeof useDialog>['ask']
type Provider = { kind: 'default' | 'route'; model: string | null; attempts: number; successes: number; failures: number; bypassed: number; fallbacks: number; total_latency_ms: number; prompt_tokens: number; completion_tokens: number; usage_samples: number; circuit: 'closed' | 'open' | 'half_open_ready'; retry_after_seconds: number }
type Gpu = { id: string; utilization_percent?: number; vram_used_bytes?: number; vram_total_bytes?: number; temperature_c?: number }
type Resources = { cpu?: { logical_cores_visible?: number; load_1?: number; utilization_percent?: number }; memory?: { used_bytes?: number; limit_bytes?: number; visible_host_total_bytes?: number; visible_host_available_bytes?: number }; gpu?: { devices?: Gpu[] } }
type Scheduler = { max_inference: number; effective_max_inference?: number; admission_mode?: string; gpu_sensor_available?: boolean; gpu_request_vram_mb?: number; gpu_margin_percent?: number; max_per_key: number; queue_wait_ms: number; active: number; waiting: number }
type Client = { id: number; name: string; scope: string; enabled: boolean; managed: boolean; accepted_requests: number; rate_limited_requests: number }
type Usage = { data: { id: string; scope: string; accepted_requests: number; rate_limited_requests: number }[]; rate_limit_per_minute: number }
type Server = { url: string; key_env?: string; models: string[]; exclusive_models: boolean; priority: number; enabled: boolean; max_inflight: number; max_requests_per_run: number; vram_budget_mb: number; vram_reservation_mb: number }
type Probe = { available: boolean; http_status: number; latency_ms: number; models: string[] }
type Pool = { dedicated_request_limit?: number; dedicated_requests_used?: number | null; resource_queue_wait_ms: number; resource_waiting: number; resource_rejections: number; data: { index: number; role: string; active_requests: number; successes: number; failures: number; cooldown_seconds: number; max_inflight: number; max_requests_per_run: number; requests_reserved?: number; vram_budget_mb: number; vram_reserved_mb?: number; capacity_skips?: number }[] }
type Metrics = Record<'chat_requests' | 'completions_requests' | 'embeddings_requests' | 'responses_requests' | 'anthropic_requests' | 'model_list_requests' | 'provider_check_requests', number>

const share = (used?: number, total?: number) => typeof used === 'number' && total ? Math.min(100, used / total * 100) : undefined
const reason = (error: unknown) => (error as Error).message
function Meter({ name, value, detail }: { name: string; value?: number; detail: string }) {
  return <div className="meter"><div><b>{name}</b><span>{value === undefined ? 'Not reported' : `${value.toFixed(0)}%`}</span></div>
    <div className="bar" role="meter" aria-label={name} aria-valuemin={0} aria-valuemax={100} aria-valuenow={value ?? 0} aria-valuetext={value === undefined ? 'Not reported' : undefined}><i style={{ width: `${value ?? 0}%` }}/></div><small>{detail}</small></div>
}

function Now({ apiKey, status, loaded }: { apiKey: string; status: Status | null; loaded: LoadedModel[] }) {
  const [providers, setProviders] = useState<Provider[]>([]), [resources, setResources] = useState<Resources | null>(null), [scheduler, setScheduler] = useState<Scheduler | null>(null), [problem, setProblem] = useState('')
  const [samples, setSamples] = useState<{ tokens: number; at: number; rate: number }[]>([])
  usePolling(useCallback(async () => {
    try {
      const [usage, hardware, queue] = await Promise.all([get<{ data: Provider[] }>(apiKey, '/api/providers/status'), get<Resources>(apiKey, '/api/system/resources'), get<Scheduler>(apiKey, '/api/scheduler')])
      setProviders(usage.data); setResources(hardware); setScheduler(queue); setProblem('')
      const tokens = usage.data.reduce((sum, item) => sum + item.completion_tokens, 0), at = Date.now()
      setSamples(rows => { const last = rows[rows.length - 1]; return [...rows, { tokens, at, rate: last && tokens >= last.tokens ? (tokens - last.tokens) * 1000 / (at - last.at) : 0 }].slice(-48) })
    } catch (error) { setProblem(reason(error)) }
  }, [apiKey]), 5000)
  const total = (field: 'prompt_tokens' | 'completion_tokens' | 'successes' | 'failures') => providers.reduce((sum, item) => sum + item[field], 0)
  const cpu = resources?.cpu, memory = resources?.memory, free = memory?.visible_host_available_bytes, all = memory?.visible_host_total_bytes
  const peak = Math.max(1, ...samples.map(item => item.rate)), vram = loaded.reduce((sum, item) => sum + (item.size_vram || 0), 0)
  return <>{problem && <Notice bad>{problem}</Notice>}
    <Section title="Hardware" hint="Read from Linux on the YAG computer.">
      <div className="meters"><Meter name="Processor" value={cpu?.utilization_percent} detail={cpu?.logical_cores_visible ? `${cpu.logical_cores_visible} cores, load ${cpu.load_1?.toFixed(1) ?? 'not reported'}` : 'Not reported'}/>
        <Meter name="Memory" value={all && free !== undefined ? share(all - free, all) : undefined} detail={all ? `${bytes(free)} free of ${bytes(all)}` : 'Not reported'}/>
        {memory?.limit_bytes ? <Meter name="YAG container memory" value={share(memory.used_bytes, memory.limit_bytes)} detail={`${bytes(memory.used_bytes)} of ${bytes(memory.limit_bytes)}`}/> : null}
        {(resources?.gpu?.devices || []).map(gpu => <React.Fragment key={gpu.id}><Meter name={`${gpu.id} load`} value={gpu.utilization_percent} detail={gpu.temperature_c === undefined ? 'Temperature not reported' : `${gpu.temperature_c.toFixed(0)} °C`}/>
          <Meter name={`${gpu.id} memory`} value={share(gpu.vram_used_bytes, gpu.vram_total_bytes)} detail={`${bytes(gpu.vram_used_bytes)} of ${bytes(gpu.vram_total_bytes)}`}/></React.Fragment>)}</div>
      {resources && !resources.gpu?.devices?.length && <p className="fine">No GPU sensor is visible to YAG. This does not mean that your models run without a GPU.</p>}
    </Section>
    <Section title="Models in memory">{loaded.length ? loaded.map(item => <Row key={item.name || item.model} name={item.name || item.model} hint={item.context_length ? `Context of ${item.context_length.toLocaleString()} tokens` : undefined}>{item.size_vram ? `${bytes(item.size_vram)} on the GPU` : 'On the processor'}</Row>)
      : <p className="nothing">None reported. Ollama loads a model at the first message.</p>}{vram > 0 && loaded.length > 1 && <Row name="Total GPU memory">{bytes(vram)}</Row>}</Section>
    <Section title="Activity since YAG started" hint={status ? `Running for ${duration(status.uptime_seconds)}. YAG counts requests and tokens; it never stores their content.` : undefined}>
      <div className="figures"><div><b>{total('successes').toLocaleString()}</b><span>answered requests</span></div><div><b>{total('failures').toLocaleString()}</b><span>failed requests</span></div>
        <div><b>{total('prompt_tokens').toLocaleString()}</b><span>tokens read</span></div><div><b>{total('completion_tokens').toLocaleString()}</b><span>tokens written</span></div></div>
      <div className="activity" role="img" aria-label={`Tokens written per second in the last four minutes, highest ${peak.toFixed(1)}`}>{samples.map(item => <i key={item.at} title={`${new Date(item.at).toLocaleTimeString()}: ${item.rate.toFixed(1)} tokens per second`} style={{ height: `${Math.max(2, item.rate / peak * 100)}%` }}/>)}</div>
      <p className="fine">Tokens written per second, last four minutes. A long answer is counted when it ends.</p></Section>
    <Section title="Queue">
      <Row name="Running now">{scheduler?.active ?? 'Not reported'}</Row><Row name="Waiting">{scheduler?.waiting ?? 'Not reported'}</Row>
      <Row name="Requests at the same time" hint="YAG_MAX_INFERENCE, or the free GPU memory in adaptive mode">{scheduler ? (scheduler.effective_max_inference || scheduler.max_inference || 'No limit') : 'Not reported'}</Row>
      <Row name="At the same time for each key" hint="YAG_MAX_INFERENCE_PER_KEY">{scheduler ? scheduler.max_per_key || 'No limit' : 'Not reported'}</Row>
      <Row name="Longest wait" hint="YAG_INFERENCE_QUEUE_WAIT_MS">{scheduler ? (scheduler.queue_wait_ms ? `${scheduler.queue_wait_ms / 1000} s` : 'Does not wait') : 'Not reported'}</Row>
      {scheduler?.admission_mode === 'adaptive' && <Row name="Adaptive mode" hint={scheduler.gpu_sensor_available ? `Keeps ${scheduler.gpu_margin_percent}% of GPU memory free` : 'No GPU sensor: the fixed limit is used'}>{scheduler.gpu_request_vram_mb} MiB for each request</Row>}</Section></>
}

const scopes: [string, string][] = [['inference+models', 'Chat and list models'], ['inference+models+dedicated', 'Chat, list models, use dedicated servers'], ['inference+dedicated', 'Chat and dedicated servers'], ['inference', 'Chat only'], ['models', 'List models only'], ['monitor', 'Read statistics only']]
function Keys({ apiKey, ask }: { apiKey: string; ask: Ask }) {
  const [clients, setClients] = useState<Client[]>([]), [name, setName] = useState(''), [scope, setScope] = useState(scopes[0][0]), [fresh, setFresh] = useState(''), [problem, setProblem] = useState('')
  const load = useCallback(async () => { try { setClients((await get<{ data: Client[] }>(apiKey, '/api/admin/clients')).data) } catch (error) { setProblem(reason(error)) } }, [apiKey])
  usePolling(load, 15000)
  const act = async (path: string, body: unknown) => { setProblem(''); try { return await post<{ api_key?: string }>(apiKey, '/api/admin/clients' + path, body) } catch (error) { setProblem(reason(error)); return null } finally { await load() } }
  const create = async (event: React.FormEvent) => { event.preventDefault(); const reply = await act('', { name: name.trim(), scope }); if (reply?.api_key) { setFresh(reply.api_key); setName('') } }
  const rename = async (client: Client) => { const value = await ask({ title: `Rename ${client.name}`, action: 'Rename', value: client.name }); if (value) await act('/rename', { id: client.id, name: value }) }
  const revoke = async (client: Client) => { if (await ask({ title: `Revoke the key of ${client.name}?`, body: client.managed ? 'Apps that use it stop working at once. A revoked key cannot be restored.' : 'This key comes from the YAG configuration. It is disabled here, but stays in that file.', action: 'Revoke key', danger: true }) !== null) await act('/revoke', { id: client.id }) }
  const permit = async (client: Client, next: string) => {
    if (next.includes('dedicated') && !client.scope.includes('dedicated') && await ask({ title: `Let ${client.name} use dedicated servers?`, body: 'If one of them is an internet provider, messages leave your network and can cost money.', action: 'Allow' }) === null) return
    await act('/scope', { id: client.id, scope: next })
  }
  return <>{problem && <Notice bad>{problem}</Notice>}
    <Section title="New key" hint="Give each person, computer or app its own key.">
      <form className="inline" onSubmit={event => void create(event)}><label>Name<input value={name} maxLength={48} required placeholder="Studio computer" onChange={event => setName(event.target.value)}/></label>
        <label>Can do<select value={scope} onChange={event => setScope(event.target.value)}>{scopes.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label><button className="primary">Create key</button></form>
      {fresh && <Notice action={<CopyButton text={fresh} label="Copy key"/>}><code>{fresh}</code><br/>Copy it now: it is shown only once.</Notice>}</Section>
    <Section title="Keys">{clients.length ? clients.map(client => <Row key={client.id} name={client.name} hint={`${client.enabled ? '' : 'Disabled. '}${client.accepted_requests.toLocaleString()} requests${client.rate_limited_requests ? `, ${client.rate_limited_requests.toLocaleString()} over the limit` : ''}${client.managed ? '' : '. Set in the YAG configuration'}`}>
      {client.managed ? <select aria-label={`What ${client.name} can do`} value={client.scope} onChange={event => void permit(client, event.target.value)}>{scopes.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select> : <span>{scopes.find(([value]) => value === client.scope)?.[1] || client.scope}</span>}
      <button onClick={() => void rename(client)}>Rename</button><button onClick={() => void act(client.enabled ? '/disable' : '/enable', { id: client.id })}>{client.enabled ? 'Disable' : 'Enable'}</button><button className="danger" onClick={() => void revoke(client)}>Revoke</button></Row>)
      : <p className="nothing">No separate keys yet. Only the administrator key works.</p>}</Section></>
}

const newServer: Server = { url: '', models: [], exclusive_models: false, priority: 50, enabled: true, max_inflight: 0, max_requests_per_run: 0, vram_budget_mb: 0, vram_reservation_mb: 0 }
const providersOnInternet = [['OpenAI', 'https://api.openai.com/v1'], ['OpenRouter', 'https://openrouter.ai/api/v1'], ['Gemini', 'https://generativelanguage.googleapis.com/v1beta/openai']]
function Servers({ apiKey, ask, routes }: { apiKey: string; ask: Ask; routes: string[] }) {
  const [servers, setServers] = useState<Server[]>([]), [editable, setEditable] = useState(false), [pool, setPool] = useState<Pool | null>(null), [providers, setProviders] = useState<Provider[]>([]), [probes, setProbes] = useState<Record<string, string>>({})
  const [draft, setDraft] = useState<Server | null>(null), [slot, setSlot] = useState<number | null>(null), [names, setNames] = useState(''), [problem, setProblem] = useState(''), [busy, setBusy] = useState(false)
  const load = useCallback(async () => {
    try {
      const [list, state, usage] = await Promise.all([get<{ data: (Server & { index: number })[]; editable: boolean }>(apiKey, '/api/admin/providers'), get<Pool>(apiKey, '/api/providers/pool'), get<{ data: Provider[] }>(apiKey, '/api/providers/status')])
      setServers(list.data.map(({ index: _, key_env, ...item }) => ({ ...item, ...(key_env ? { key_env } : {}) }))); setEditable(list.editable); setPool(state); setProviders(usage.data)
    } catch (error) { setProblem(reason(error)) }
  }, [apiKey])
  usePolling(load, 10000)
  const probe = async (index: number) => {
    setProbes(current => ({ ...current, [index]: 'Checking…' }))
    let text: string
    try { const reply = await post<Probe>(apiKey, '/api/admin/providers/check', { index }); text = reply.available ? `Answers in ${reply.latency_ms} ms with ${reply.models.length} model${reply.models.length === 1 ? '' : 's'}` : reply.http_status ? `Answers with HTTP ${reply.http_status}` : 'Does not answer' } catch (error) { text = reason(error) }
    setProbes(current => ({ ...current, [index]: text }))
  }
  const probeRoute = async (model: string) => {
    let text: string
    try { const reply = await (await call(apiKey, '/api/provider/check', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model }) })).json(); text = reply.reachable ? 'Answers' : reply.upstream_status ? `Answers with HTTP ${reply.upstream_status}` : 'Does not answer' } catch (error) { text = reason(error) }
    setProbes(current => ({ ...current, [model]: text }))
  }
  const apply = async (next: Server[]) => {
    setBusy(true); setProblem('')
    try { await post(apiKey, '/api/admin/providers/apply', { replicas: next }); setDraft(null); setProbes({}); await load() } catch (error) {
      setProblem((error as ApiError).status === 400 ? 'YAG refused this server. The address must end in /v1 and differ from the other servers, the main one included. Without https it must be on your network. A chosen key must already be in the YAG configuration.' : reason(error))
    } finally { setBusy(false) }
  }
  const open = (server: Server, index: number | null) => { setDraft(server); setSlot(index); setNames(server.models.join(', ')); setProblem('') }
  const save = async (event: React.FormEvent) => {
    event.preventDefault()
    if (!draft) return
    const entry = { ...draft, url: draft.url.trim(), models: [...new Set(names.split(/[\s,]+/).filter(Boolean))] }
    if (entry.exclusive_models && !entry.models.length) return setProblem('Name at least one model that only this server handles.')
    if (!entry.vram_budget_mb !== !entry.vram_reservation_mb || entry.vram_reservation_mb > entry.vram_budget_mb) return setProblem('Set both GPU memory values, or neither. One request cannot need more than the total.')
    await apply(slot === null ? [...servers, entry] : servers.map((server, index) => index === slot ? entry : server))
  }
  const move = (index: number, by: number) => { const next = [...servers];[next[index], next[index + by]] = [next[index + by], next[index]]; void apply(next) }
  const remove = async (index: number) => { if (await ask({ title: 'Remove this server?', body: `YAG stops sending requests to ${servers[index].url}.`, action: 'Remove server', danger: true }) !== null) await apply(servers.filter((_, other) => other !== index)) }
  const number = (field: 'priority' | 'max_inflight' | 'max_requests_per_run' | 'vram_budget_mb' | 'vram_reservation_mb', label: string, max: number) => draft && <label>{label}<input type="number" min={0} max={max} value={draft[field]} onChange={event => setDraft({ ...draft, [field]: Number(event.target.value) })}/></label>
  return <>{problem && <Notice bad>{problem}</Notice>}
    <Section title="Model servers" hint="YAG sends each request to one of these. The main server is set in the YAG configuration." action={!draft && <button disabled={!editable || servers.length >= 8} onClick={() => open(newServer, null)}>Add a server</button>}>
      <Row name="Main server" hint={probes[0]}><button onClick={() => void probe(0)}>Check</button></Row>
      {servers.map((server, index) => <Row key={index} name={server.url} hint={<>{server.enabled ? '' : 'Off. '}{server.exclusive_models ? 'Only for ' : 'Shares requests for '}{server.models.join(', ') || 'the same models as the main server'}{server.key_env ? `. Key from ${server.key_env}` : ''}{probes[index + 1] ? `. ${probes[index + 1]}` : ''}</>}>
        <button onClick={() => void probe(index + 1)}>Check</button><button disabled={!editable || busy} onClick={() => open(server, index)}>Edit</button><button disabled={!editable || busy} onClick={() => void apply(servers.map((item, other) => other === index ? { ...item, enabled: !item.enabled } : item))}>{server.enabled ? 'Turn off' : 'Turn on'}</button>
        {index > 0 && <button disabled={!editable || busy} onClick={() => move(index, -1)}>Move up</button>}<button className="danger" disabled={!editable || busy} onClick={() => void remove(index)}>Remove</button></Row>)}
      {!editable && <p className="fine">To add servers here, set <code>YAG_PROVIDER_STORE</code> in the YAG configuration.</p>}
      {draft && <form className="server-form" onSubmit={event => void save(event)}><h3>{slot === null ? 'Add a server' : 'Edit server'}</h3>
        <label>Address<input value={draft.url} required maxLength={512} placeholder="http://192.168.1.60:11434/v1" onChange={event => setDraft({ ...draft, url: event.target.value })}/></label>
        <label>Models, separated by commas<input value={names} placeholder="Empty: the same models as the main server" onChange={event => setNames(event.target.value)}/></label>
        <label className="check"><input type="checkbox" checked={draft.exclusive_models} onChange={event => setDraft({ ...draft, exclusive_models: event.target.checked })}/>Only this server handles these models</label>
        <details><summary>Key and limits</summary><div className="options"><label>Key<select value={draft.key_env || ''} onChange={event => { const { key_env: _, ...rest } = draft; setDraft(event.target.value ? { ...rest, key_env: event.target.value } : rest) }}><option value="">None</option>{Array.from({ length: 8 }, (_, index) => `YAG_POOL_KEY_${index + 1}`).map(alias => <option key={alias}>{alias}</option>)}</select></label>
          {number('priority', 'Priority (0 is first)', 100)}{number('max_inflight', 'Requests at the same time (0: no limit)', 32)}{number('max_requests_per_run', 'Requests until YAG restarts (0: no limit)', 1000000)}{number('vram_budget_mb', 'GPU memory in MiB (0: ignore)', 262144)}{number('vram_reservation_mb', 'GPU memory for one request in MiB', 262144)}</div></details>
        <details><summary>Use an internet provider</summary><p>Messages, files and tool results leave your network and can cost money. The key must already be in the YAG configuration.</p><div className="buttons">{providersOnInternet.map(([name, url]) => <button type="button" key={name} onClick={() => setDraft({ ...draft, url, exclusive_models: true })}>{name}</button>)}</div></details>
        <div className="buttons"><button type="button" onClick={() => setDraft(null)}>Cancel</button><button className="primary" disabled={busy}>{slot === null ? 'Add server' : 'Save server'}</button></div></form>}</Section>
    {routes.length > 0 && <Section title="Fixed routes" hint="Set with YAG_MODEL_ROUTES in the YAG configuration.">{routes.map(model => <Row key={model} name={model} hint={probes[model]}><button onClick={() => void probeRoute(model)}>Check</button></Row>)}</Section>}
    <Section title="Traffic" hint="Since YAG started.">
      <div className="table"><table><thead><tr><th>Server</th><th>Running</th><th>Answered</th><th>Failed</th><th>Requests used</th><th>GPU memory reserved</th><th>Skipped: full</th><th>State</th></tr></thead><tbody>{pool?.data.map(item => <tr key={item.index}><td>{item.index ? `Server ${item.index}` : 'Main server'}</td><td>{item.active_requests}{item.max_inflight ? ` of ${item.max_inflight}` : ''}</td><td>{item.successes}</td><td>{item.failures}</td>
        <td>{item.max_requests_per_run ? `${item.requests_reserved || 0} of ${item.max_requests_per_run}` : 'No limit'}</td><td>{item.vram_budget_mb ? `${item.vram_reserved_mb || 0} of ${item.vram_budget_mb} MiB` : 'Not set'}</td><td>{item.capacity_skips || 0}</td><td>{item.cooldown_seconds ? `Paused for ${item.cooldown_seconds} s` : 'Ready'}</td></tr>)}</tbody></table></div>
      <div className="table"><table><thead><tr><th>Route</th><th>Average time</th><th>Tokens read</th><th>Tokens written</th><th>Bypassed</th><th>Sent to main server</th><th>Automatic pause</th></tr></thead><tbody>{providers.map((item, index) => <tr key={index}><td>{item.model || 'Main server'}</td><td>{item.attempts ? `${(item.total_latency_ms / item.attempts / 1000).toFixed(1)} s` : 'None yet'}</td><td>{item.usage_samples ? item.prompt_tokens.toLocaleString() : 'Not reported'}</td><td>{item.usage_samples ? item.completion_tokens.toLocaleString() : 'Not reported'}</td><td>{item.bypassed}</td><td>{item.fallbacks}</td><td>{item.circuit === 'open' ? `For ${item.retry_after_seconds} s` : item.circuit === 'half_open_ready' ? 'Trying again' : 'No'}</td></tr>)}</tbody></table></div>
      {pool && <p className="fine">{pool.resource_waiting} waiting for a free server, {pool.resource_rejections} refused because all were full. Longest wait: {pool.resource_queue_wait_ms} ms.{pool.dedicated_request_limit !== undefined ? ` Dedicated requests used: ${pool.dedicated_requests_used ?? 'not available'} of ${pool.dedicated_request_limit}.` : ''}</p>}</Section></>
}

const kinds: [keyof Metrics, string, string][] = [['chat_requests', 'Chat Completions', 'Chat and most apps'], ['anthropic_requests', 'Anthropic Messages', 'Claude Code'], ['responses_requests', 'Responses', 'Codex'], ['completions_requests', 'Text Completions', 'Older apps'], ['embeddings_requests', 'Embeddings', 'Document search'], ['model_list_requests', 'Model lists', 'Also requested by this Console'], ['provider_check_requests', 'Server checks', 'From the Servers page']]
function Requests({ apiKey }: { apiKey: string }) {
  const [metrics, setMetrics] = useState<Metrics | null>(null), [usage, setUsage] = useState<Usage | null>(null), [problem, setProblem] = useState('')
  usePolling(useCallback(async () => { try { const [counts, keys] = await Promise.all([get<Metrics>(apiKey, '/api/metrics'), get<Usage>(apiKey, '/api/clients')]); setMetrics(counts); setUsage(keys); setProblem('') } catch (error) { setProblem(reason(error)) } }, [apiKey]), 10000)
  return <>{problem && <Notice bad>{problem}</Notice>}<Section title="By type" hint="Requests received since YAG started, including those that failed. Their content is never stored.">{kinds.map(([field, name, hint]) => <Row key={field} name={name} hint={hint}>{metrics ? metrics[field].toLocaleString() : 'Not reported'}</Row>)}</Section>
    <Section title="By key" hint={usage ? (usage.rate_limit_per_minute ? `Each key can send ${usage.rate_limit_per_minute} requests a minute.` : 'No limit per minute. Set one with YAG_RATE_LIMIT_PER_MINUTE.') : undefined}>{usage?.data.map(item => <Row key={item.id} name={item.id === 'primary' ? 'Administrator key' : item.id} hint={item.rate_limited_requests ? `${item.rate_limited_requests.toLocaleString()} over the limit` : undefined}>{item.accepted_requests.toLocaleString()}</Row>)}</Section></>
}
function Backup() {
  return <><Section title="Installed with install.sh" hint="The configuration, the keys and the list of servers are in one folder. Models and chats are not in it."><Snippet text={'umask 077\ntar -C ~/.config -czf yag-backup.tar.gz yag'}/><p>The file contains your keys. Keep it as safe as a password. To restore it, stop YAG and extract it in <code>~/.config</code>.</p></Section>
    <Section title="Installed with Docker" hint="Run these in the YAG folder on the YAG computer. The backup is encrypted with age."><Snippet text="python3 scripts/lan.py backup --recipient AGE_PUBLIC_RECIPIENT"/><p>To update the containers while keeping their data (needs internet):</p><Snippet text="python3 scripts/lan.py update"/></Section></>
}

export const hostTabs = { now: 'Now', keys: 'Keys', servers: 'Servers', requests: 'Requests', backup: 'Backup' }
export function HostPage({ tab, apiKey, status, loaded, routes, ask }: { tab: string; apiKey: string; status: Status | null; loaded: LoadedModel[]; routes: string[]; ask: Ask }) {
  const current = tab in hostTabs ? tab : 'now'
  return <div className="page"><h1>Host</h1><nav className="choice" aria-label="Host">{Object.entries(hostTabs).map(([id, name]) => <a key={id} href={`#/host/${id}`} aria-current={id === current ? 'page' : undefined}>{name}</a>)}</nav>
    {current === 'now' && <Now apiKey={apiKey} status={status} loaded={loaded}/>}{current === 'keys' && <Keys apiKey={apiKey} ask={ask}/>}{current === 'servers' && <Servers apiKey={apiKey} ask={ask} routes={routes}/>}{current === 'requests' && <Requests apiKey={apiKey}/>}{current === 'backup' && <Backup/>}</div>
}
