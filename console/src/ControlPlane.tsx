import React, { useCallback, useEffect, useState } from 'react'
import { Activity, Box, CircleHelp, Cpu, Download, HardDrive, KeyRound, Layers3, RefreshCw, Server, ShieldCheck, Trash2, UserPlus } from 'lucide-react'
import './control.css'

type OllamaModel = { name: string; model?: string; size?: number; modified_at?: string }
type OllamaList = { models: OllamaModel[] }
type OllamaLoaded = { models: {name?: string; model?: string; size_vram?: number}[] }
type PullJob = { job_id: number; status: 'idle'|'running'|'completed'|'failed'; model: string; upstream_http_status: number }
type Client = { id: number; name: string; scope: string; enabled: boolean; managed: boolean; accepted_requests: number; rate_limited_requests: number }
type ClientList = {data: Client[]}
type ResourceMetrics = {
  scope: string;
  cpu: {available: boolean; logical_cores_visible?: number; load_1?: number;load_5?: number;load_15?: number;utilization_percent?: number}
  memory: {available: boolean;scope: string;used_bytes?: number;limit_bytes?: number;visible_host_total_bytes?: number;visible_host_available_bytes?: number;visible_host_scope?: string}
  gpu: {available: boolean;scope?: string;devices?: {id:string;utilization_percent?:number;vram_used_bytes?:number;vram_total_bytes?:number;temperature_c?:number}[]}
}
type Scheduler = {max_inference:number;effective_max_inference?:number;admission_mode?:'adaptive'|'static';gpu_sensor_available?:boolean;gpu_request_vram_mb?:number;gpu_margin_percent?:number;max_per_key:number;queue_wait_ms:number;active:number;waiting:number}
type Pool = {dedicated_request_limit?:number;dedicated_requests_used?:number|null;resource_queue_wait_ms:number;resource_waiting:number;resource_rejections:number;vram_source:string;data:{index:number;role:string;active_requests:number;attempts:number;successes:number;failures:number;cooldown_seconds:number;declared_models?:string[];model_allowlist_enabled?:boolean;max_inflight:number;max_requests_per_run:number;requests_reserved:number;vram_budget_mb:number;vram_reservation_mb:number;vram_reserved_mb:number;capacity_skips:number}[]}
type ClientCreated = {id:number;api_key:string;enabled:boolean}
const CLIENT_SCOPES = [
  {value:'inference+models',label:'Local/default inference + models'},
  {value:'inference+models+dedicated',label:'Inference + models + dedicated providers'},
  {value:'inference+dedicated',label:'Inference + dedicated providers'},
  {value:'inference',label:'Local/default inference only'},
  {value:'models',label:'Model discovery only'},
  {value:'monitor',label:'Monitoring only'},
]
type ProviderConfig = {index:number;url:string;key_env:string;models:string[];exclusive_models:boolean;priority:number;enabled:boolean;max_inflight:number;max_requests_per_run:number;vram_budget_mb:number;vram_reservation_mb:number}
type ProviderList = {editable:boolean;data:ProviderConfig[]}
type ProviderProbe = {available:boolean;http_status:number;latency_ms:number;checked_at:number;models:string[]}
type ProviderPayload = {url:string;models:string[];exclusive_models:boolean;enabled:boolean;priority:number;max_inflight:number;max_requests_per_run:number;vram_budget_mb:number;vram_reservation_mb:number;key_env?:string}
const CLOUD_PRESETS = [
  {name:'OpenAI',url:'https://api.openai.com/v1'},
  {name:'OpenRouter',url:'https://openrouter.ai/api/v1'},
  {name:'Gemini (OpenAI API)',url:'https://generativelanguage.googleapis.com/v1beta/openai'},
] as const

async function controlRequest<T>(key: string, path: string, method = 'GET', payload?: unknown): Promise<T> {
  if (!key) throw new Error('Enter the primary administrator API key in Settings')
  const res = await fetch(path, {method, headers:{
    'Authorization':'Bearer '+key,
    ...(payload === undefined ? {} : {'Content-Type':'application/json'}),
  }, body: payload === undefined ? undefined : JSON.stringify(payload)})
  if (!res.ok) {
    let reason='HTTP '+res.status
    try { const data=await res.json();reason=data.error?.message || reason } catch { /* no JSON error body */ }
    throw new Error(reason)
  }
  return await res.json() as T
}
function byteSize(value?: number) {
  if (typeof value!=='number' || !Number.isFinite(value)) return 'Not reported'
  return value >= 1024**3 ? (value/1024**3).toFixed(2)+' GiB'
    : value>=1024**2 ? (value/1024**2).toFixed(1)+' MiB'
    : value.toLocaleString()+' bytes'
}
function adminPost<T>(key:string,path:string,payload:unknown) {
  return controlRequest<T>(key,path,'POST',payload)
}

export default function ControlPlane({apiKey,onUseModel}:{apiKey:string;onUseModel:(name:string)=>void}) {
  const [models,setModels]=useState<OllamaModel[]>([])
  const [loaded,setLoaded]=useState<OllamaLoaded['models']>([])
  const [job,setJob]=useState<PullJob|null>(null)
  const [clients,setClients]=useState<Client[]>([])
  const [resources,setResources]=useState<ResourceMetrics|null>(null)
  const [scheduler,setScheduler]=useState<Scheduler|null>(null)
  const [pool,setPool]=useState<Pool['data']>([])
  const [poolCapacity,setPoolCapacity]=useState<Pool|null>(null)
  const [providers,setProviders]=useState<ProviderConfig[]>([])
  const [providerEditable,setProviderEditable]=useState(false)
  const [providerChecks,setProviderChecks]=useState<Record<number,ProviderProbe>>({})
  const [providerUrl,setProviderUrl]=useState('')
  const [providerModels,setProviderModels]=useState('')
  const [providerExclusive,setProviderExclusive]=useState(false)
  const [providerKey,setProviderKey]=useState('')
  const [providerPriority,setProviderPriority]=useState(50)
  const [providerMaxInflight,setProviderMaxInflight]=useState(0)
  const [providerMaxRequests,setProviderMaxRequests]=useState(0)
  const [providerBudget,setProviderBudget]=useState(0)
  const [providerReservation,setProviderReservation]=useState(0)
  const [providerEditing,setProviderEditing]=useState<number|null>(null)
  const [modelInput,setModelInput]=useState('')
  const [clientName,setClientName]=useState('')
  const [clientScope,setClientScope]=useState('inference+models')
  const [newKey,setNewKey]=useState<ClientCreated|null>(null)
  const [busy,setBusy]=useState('')
  const [errors,setErrors]=useState<Record<string,string>>({})
  const [notice,setNotice]=useState('')

  const loadModels=useCallback(async()=>{
    if(!apiKey){setModels([]);setLoaded([]);setJob(null);return}
    try{
      const [installed,running,task]=await Promise.all([
        controlRequest<OllamaList>(apiKey,'/api/admin/ollama/models'),
        controlRequest<OllamaLoaded>(apiKey,'/api/admin/ollama/loaded'),
        controlRequest<PullJob>(apiKey,'/api/admin/ollama/jobs'),
      ])
      setModels(Array.isArray(installed.models)?installed.models:[])
      setLoaded(Array.isArray(running.models)?running.models:[])
      setJob(task);setErrors(prev=>({...prev,models:''}))
    }catch(e){setErrors(prev=>({...prev,models:(e as Error).message}))}
  },[apiKey])
  const loadClients=useCallback(async()=>{
    if(!apiKey){setClients([]);return}
    try{
      const reply=await controlRequest<ClientList>(apiKey,'/api/admin/clients')
      setClients(Array.isArray(reply.data)?reply.data:[])
      setErrors(prev=>({...prev,clients:''}))
    }catch(e){setErrors(prev=>({...prev,clients:(e as Error).message}))}
  },[apiKey])
  const loadInfra=useCallback(async()=>{
    if(!apiKey){setResources(null);setScheduler(null);setPool([]);setPoolCapacity(null);return}
    try{
      const [hardware,queue,backends]=await Promise.all([
        controlRequest<ResourceMetrics>(apiKey,'/api/system/resources'),
        controlRequest<Scheduler>(apiKey,'/api/scheduler'),
        controlRequest<Pool>(apiKey,'/api/providers/pool'),
      ])
      setResources(hardware);setScheduler(queue);setPool(backends.data || [])
      setPoolCapacity(backends)
      setErrors(prev=>({...prev,infra:''}))
    }catch(e){setPoolCapacity(null);setErrors(prev=>({...prev,infra:(e as Error).message}))}
  },[apiKey])
  const loadProviders=useCallback(async()=>{
    if(!apiKey){setProviders([]);setProviderEditable(false);return}
    try {
      const result=await controlRequest<ProviderList>(apiKey,'/api/admin/providers')
      setProviders(Array.isArray(result.data)?result.data:[])
      setProviderEditable(!!result.editable)
      setErrors(previous=>({...previous,providers:''}))
    }catch(e){setErrors(previous=>({...previous,providers:(e as Error).message}))}
  },[apiKey])
  const refresh=useCallback(async()=>{
    await Promise.all([loadModels(),loadClients(),loadInfra(),loadProviders()])
  },[loadModels,loadClients,loadInfra,loadProviders])
  useEffect(()=>{
    void refresh()
    const timer=setInterval(()=>void refresh(),10000)
    return ()=>clearInterval(timer)
  },[refresh])
  useEffect(()=>{
    if(!apiKey)return
    let alive=true
    const probe=async(index:number)=>{
      try {
        const info=await adminPost<ProviderProbe>(apiKey,'/api/admin/providers/check',{index})
        if(alive)setProviderChecks(previous=>({...previous,[index]:info}))
      }catch{/* A failed admin key or unavailable endpoint is surfaced by the manager. */}
    }
    const check=()=>{for(const index of [0,...providers.map(p=>p.index)])void probe(index)}
    check()
    const timer=setInterval(check,60000)
    return ()=>{alive=false;clearInterval(timer)}
  },[apiKey,providers.map(p=>p.index+':'+p.url).join('|')])
  function resetProviderForm(){
    setProviderUrl('');setProviderModels('');setProviderKey('');setProviderExclusive(false)
    setProviderPriority(50);setProviderMaxInflight(0);setProviderMaxRequests(0);setProviderBudget(0)
    setProviderReservation(0);setProviderEditing(null)
  }
  async function persistProviders(next:ProviderPayload[]){
    if(busy || !providerEditable)return
    setBusy('providers');setNotice('')
    try {
      await adminPost(apiKey,'/api/admin/providers/apply',{replicas:next})
      resetProviderForm();setProviderChecks({})
      setNotice('Provider configuration persisted and applied live.')
      await Promise.all([loadProviders(),loadInfra()])
    }catch(e){setErrors(previous=>({...previous,providers:(e as Error).message}))}
    finally{setBusy('')}
  }
  function payloads():ProviderPayload[]{
    return providers.map(({url,key_env,models,exclusive_models,enabled,priority,max_inflight,max_requests_per_run,vram_budget_mb,vram_reservation_mb})=>({
      url,models,exclusive_models:!!exclusive_models,enabled,priority,max_inflight,max_requests_per_run,vram_budget_mb,vram_reservation_mb,
      ...(key_env?{key_env}:{})
    }))
  }
  function editProvider(item:ProviderConfig){
    setProviderEditing(item.index);setProviderUrl(item.url)
    setProviderModels(item.models.join(', '));setProviderKey(item.key_env)
    setProviderExclusive(!!item.exclusive_models)
    setProviderPriority(item.priority)
    setProviderMaxInflight(item.max_inflight||0)
    setProviderMaxRequests(item.max_requests_per_run||0)
    setProviderBudget(item.vram_budget_mb||0)
    setProviderReservation(item.vram_reservation_mb||0)
  }
  async function saveProvider(event:React.FormEvent){
    event.preventDefault()
    const next=payloads()
    const selected=providerEditing===null?null:providers.find(p=>p.index===providerEditing)
    if((providerBudget===0)!==(providerReservation===0) ||
       providerReservation>providerBudget) {
      setErrors(previous=>({...previous,providers:
        'VRAM budget and reservation must both be zero, or reservation must fit within the budget.'}))
      return
    }
    const names=Array.from(new Set(providerModels.split(/[\s,]+/).filter(Boolean)))
    if(providerExclusive && !names.length) {
      setErrors(previous=>({...previous,providers:'Dedicated model routing requires at least one explicit model ID.'}))
      return
    }
    const entry:ProviderPayload={
      url:providerUrl.trim(),
      models:names,exclusive_models:providerExclusive,
      ...(providerKey?{key_env:providerKey}:{}),
      priority:providerPriority,max_inflight:providerMaxInflight,
      max_requests_per_run:providerMaxRequests,
      vram_budget_mb:providerBudget,vram_reservation_mb:providerReservation,
      enabled:selected?.enabled??true
    }
    if(selected)next[selected.index-1]=entry
    else next.push(entry)
    await persistProviders(next)
  }
  async function changeProvider(index:number,action:'remove'|'toggle'|'up'|'down'){
    if(!providerEditable || busy)return
    const next=payloads(),slot=index-1
    if(action==='remove'){
      if(!window.confirm('Remove this backend from live inference routing?'))return
      next.splice(slot,1)
    }else if(action==='toggle')next[slot].enabled=!next[slot].enabled
    else if(action==='up' && slot>0)[next[slot-1],next[slot]]=[next[slot],next[slot-1]]
    else if(action==='down' && slot<next.length-1)[next[slot],next[slot+1]]=[next[slot+1],next[slot]]
    await persistProviders(next)
  }
  async function checkProvider(index:number){
    try {
      const info=await adminPost<ProviderProbe>(apiKey,'/api/admin/providers/check',{index})
      setProviderChecks(previous=>({...previous,[index]:info}))
      setErrors(previous=>({...previous,providers:''}))
    }catch(e){setErrors(previous=>({...previous,providers:(e as Error).message}))}
  }
  async function pullModel() {
    const name=modelInput.trim()
    if(!name || busy)return
    setBusy('pull');setNotice('');setErrors(prev=>({...prev,models:''}))
    try{
      await adminPost(apiKey,'/api/admin/ollama/pull',{name})
      setModelInput('');setNotice('Model download/update queued. Check the job below.')
      await loadModels()
    }catch(e){setErrors(prev=>({...prev,models:(e as Error).message}))}
    finally{setBusy('')}
  }
  async function removeModel(name:string) {
    if(busy || !window.confirm('Delete the installed model '+name+' from Ollama?'))return
    setBusy('delete');setNotice('')
    try{
      await adminPost(apiKey,'/api/admin/ollama/delete',{name})
      setNotice('Model '+name+' deleted')
      await loadModels()
    }catch(e){setErrors(prev=>({...prev,models:(e as Error).message}))}
    finally{setBusy('')}
  }
  async function createClient(event:React.FormEvent) {
    event.preventDefault()
    if(busy || !clientName.trim())return
    setBusy('client');setNewKey(null)
    try{
      const result=await adminPost<ClientCreated>(apiKey,'/api/admin/clients',
        {name:clientName.trim(),scope:clientScope})
      setNewKey(result);setClientName('')
      await loadClients()
    }catch(e){setErrors(prev=>({...prev,clients:(e as Error).message}))}
    finally{setBusy('')}
  }
  async function changeClientScope(client:Client,scope:string) {
    if(busy || !client.managed || scope===client.scope)return
    if(scope.includes('dedicated') && !client.scope.includes('dedicated') &&
       !window.confirm('Grant this PC access to dedicated providers? Cloud prompts and tool arguments can leave your LAN and incur charges.'))return
    setBusy('client-scope')
    try{
      await adminPost(apiKey,'/api/admin/clients/scope',{id:client.id,scope})
      await loadClients()
      setNotice('Client permission updated without changing its API key.')
    }catch(e){setErrors(prev=>({...prev,clients:(e as Error).message}))}
    finally{setBusy('')}
  }
  async function clientAction(client:Client,action:'enable'|'disable'|'revoke'|'rename') {
    if(busy)return
    let name=client.name
    if(action==='rename') {
      const renamed=window.prompt('New name for '+client.name,client.name)
      if(renamed===null || !renamed.trim())return
      name=renamed.trim()
    }
    if(action==='revoke' && !window.confirm(
        'Revoke '+client.name+'? Managed keys are deleted permanently. Static keys are disabled.'))return
    setBusy('client-action')
    try{
      await adminPost(apiKey,'/api/admin/clients/'+action,
        action==='rename'?{id:client.id,name}:{id:client.id})
      await loadClients()
      setNotice('Client '+action+' completed')
    }catch(e){setErrors(prev=>({...prev,clients:(e as Error).message}))}
    finally{setBusy('')}
  }
  const activeVram=loaded.reduce((sum,m)=>sum+(m.size_vram||0),0)
  return <div className="control-plane">
    <div className="page-heading"><div><div className="eyebrow"><span/> AI CONTROL PLANE</div>
      <h1>Central AI server</h1>
      <p>Manage Ollama, LAN client keys, inference admission and the configured replica pool.</p></div>
      <button className="outline-button" onClick={()=>void refresh()}><RefreshCw size={14}/> Refresh</button>
    </div>
    <div className="info-block"><ShieldCheck size={16}/><span>
      Administration requires the primary server key. These actions are available from
      the central machine's localhost Console; the LAN TLS proxy blocks administrative URLs.
    </span></div>
    {notice && <div className="control-notice">{notice}</div>}
    <div className="control-grid">
      <section className="panel control-wide">
        <div className="panel-head"><div><h2><Box size={16}/> Ollama model manager</h2>
          <p>Install, update, delete and select installed models. Pulls run in the background.</p></div>
          <span className="tag">{models.length} INSTALLED</span></div>
        <form className="control-form" onSubmit={e=>{e.preventDefault();void pullModel()}}>
          <input aria-label="Ollama model to install or update" value={modelInput}
            onChange={e=>setModelInput(e.target.value)}
            placeholder="Model ID, e.g. llama3.2:latest" maxLength={254}/>
          <button className="primary-button" disabled={!apiKey || !!busy || !modelInput.trim()}>
            <Download size={14}/> Pull / update
          </button>
        </form>
        {job && job.status!=='idle' && <div className="control-job">
          <Activity size={15}/> {job.model}: {job.status}
          {job.status==='failed' && <span> · Backend HTTP {job.upstream_http_status||'unavailable'}</span>}
        </div>}
        {errors.models && <div className="control-error">{errors.models}</div>}
        <div className="control-table">
          {models.map(m=><div className="control-model" key={m.name}>
            <div><b>{m.name}</b><small>{byteSize(m.size)}
              {loaded.some(x=>(x.name||x.model)===m.name)?' · Loaded in Ollama':''}</small></div>
            <div className="control-actions">
              <button className="outline-button small" onClick={()=>onUseModel(m.name)}>Use in Playground</button>
              <button className="outline-button small danger" disabled={!!busy}
                onClick={()=>void removeModel(m.name)}><Trash2 size={13}/> Delete</button>
            </div>
          </div>)}
          {!models.length && !errors.models && <div className="control-empty">No installed models reported. Pull a compatible Ollama model first.</div>}
        </div>
      </section>
      <section className="panel control-wide">
        <div className="panel-head"><div><h2><KeyRound size={16}/> LAN client keys</h2>
          <p>Issue separate keys, rename clients and disable or revoke access without restarting YAG.</p></div>
          <span className="tag">{clients.length} CLIENTS</span></div>
        <form className="control-form" onSubmit={e=>void createClient(e)}>
          <input aria-label="New client name" value={clientName} maxLength={48}
            onChange={e=>setClientName(e.target.value)} placeholder="Client name (e.g. Studio PC)"/>
          <select aria-label="Client scope" value={clientScope} onChange={e=>setClientScope(e.target.value)}>
            {CLIENT_SCOPES.map(scope=><option key={scope.value} value={scope.value}>{scope.label}</option>)}
          </select>
          <button className="primary-button" disabled={!apiKey || !!busy || !clientName.trim()}>
            <UserPlus size={14}/> Add client
          </button>
        </form>
        <div className="control-footnote">
          Dedicated model access must be granted explicitly per client key. Such models may
          send prompts and tool arguments to cloud providers and incur charges. Existing
          primary and legacy all-scope administrator credentials are privileged.
          Managed client permissions can be changed below without regenerating the key.
          Static environment-issued keys keep their bootstrap scopes.
        </div>
        {newKey && <div className="control-key">
          <b>New API key for client #{newKey.id} — displayed only once</b>
          <code>{newKey.api_key}</code>
          <button className="outline-button small" onClick={()=>void navigator.clipboard.writeText(newKey.api_key)}>Copy key</button>
          <button className="outline-button small" onClick={()=>setNewKey(null)}>Dismiss</button>
        </div>}
        {errors.clients && <div className="control-error">{errors.clients}</div>}
        <div className="control-table">
          {clients.map(c=><div className="control-model" key={c.id}>
            <div><b>{c.name}</b><small>Client #{c.id} · {c.scope}
              {' · '}{c.enabled?'Active':'Disabled'}
              {' · '}{c.accepted_requests} accepted</small></div>
            <div className="control-actions">
              {c.managed && <select aria-label={'Permissions for '+c.name}
                value={c.scope} disabled={!!busy}
                onChange={e=>void changeClientScope(c,e.target.value)}>
                {CLIENT_SCOPES.map(scope=><option key={scope.value} value={scope.value}>{scope.label}</option>)}
              </select>}
              <button className="outline-button small" disabled={!!busy}
                onClick={()=>void clientAction(c,'rename')}>Rename</button>
              <button className="outline-button small" disabled={!!busy}
                onClick={()=>void clientAction(c,c.enabled?'disable':'enable')}>
                {c.enabled?'Disable':'Enable'}</button>
              <button className="outline-button small danger" disabled={!!busy}
                onClick={()=>void clientAction(c,'revoke')}>Revoke</button>
            </div>
          </div>)}
          {!clients.length && !errors.clients && <div className="control-empty">No client keys configured.</div>}
        </div>
        <div className="control-footnote">Static keys can be disabled live, but their secrets remain in the bootstrap configuration.
          Managed keys can be permanently revoked. Previously started inferences may complete.</div>
      </section>
      <section className="panel">
        <div className="panel-head"><div><h2><Cpu size={16}/> System telemetry</h2>
          <p>Gateway cgroup metrics, visible Linux kernel values and driver-dependent GPU sensors are identified separately.</p></div></div>
        {errors.infra && <div className="control-error">{errors.infra}</div>}
        <div className="setting-row"><div><b>Visible CPU cores</b><small>Gateway runtime</small></div>
          <b>{resources?.cpu.logical_cores_visible ?? 'Unavailable'}</b></div>
        <div className="setting-row"><div><b>Load average (1 min)</b><small>Linux reported load</small></div>
          <b>{resources?.cpu.load_1?.toFixed(2) ?? 'Unavailable'}</b></div>
        <div className="setting-row"><div><b>CPU utilization</b><small>/proc/stat · sampled between refreshes</small></div>
          <b>{resources?.cpu.utilization_percent === undefined?'Sampling…':resources.cpu.utilization_percent.toFixed(1)+'%'}</b></div>
        <div className="setting-row"><div><b>Memory usage</b><small>cgroup v2 · gateway container</small></div>
          <b>{byteSize(resources?.memory.used_bytes)}</b></div>
        <div className="setting-row"><div><b>Memory limit</b><small>Container cgroup limit</small></div>
          <b>{byteSize(resources?.memory.limit_bytes)}</b></div>
        <div className="setting-row"><div><b>Linux-visible RAM</b><small>/proc/meminfo · may describe host even inside container</small></div>
          <b>{byteSize(resources?.memory.visible_host_total_bytes)}</b></div>
        <div className="setting-row"><div><b>Linux-visible available RAM</b><small>/proc/meminfo · separate from cgroup limit</small></div>
          <b>{byteSize(resources?.memory.visible_host_available_bytes)}</b></div>
        <div className="setting-row"><div><b>Loaded model VRAM</b><small>Sum reported by Ollama /api/ps</small></div>
          <b>{loaded.length?byteSize(activeVram):'Not reported'}</b></div>
        {(resources?.gpu.devices||[]).map(g=><React.Fragment key={g.id}>
          <div className="setting-row"><div><b>{g.id} · GPU usage</b><small>Visible Linux DRM sysfs (driver dependent)</small></div>
            <b>{g.utilization_percent===undefined?'Not reported':g.utilization_percent+'%'}</b></div>
          <div className="setting-row"><div><b>{g.id} · VRAM</b><small>Used / total reported by driver</small></div>
            <b>{byteSize(g.vram_used_bytes)} / {byteSize(g.vram_total_bytes)}</b></div>
          <div className="setting-row"><div><b>{g.id} · Temperature</b><small>GPU hwmon sensor</small></div>
            <b>{g.temperature_c===undefined?'Not reported':g.temperature_c.toFixed(1)+' °C'}</b></div>
        </React.Fragment>)}
        <div className="control-footnote">GPU sensor availability depends on Linux sysfs access and the driver. NVIDIA and other devices without DRM counters require an external exporter; unavailable values are never estimated.</div>
      </section>
      <section className="panel">
        <div className="panel-head"><div><h2><Activity size={16}/> Inference scheduler</h2>
          <p>Bounded FIFO queue with per-client and global concurrency limits.</p></div></div>
        <div className="setting-row"><div><b>Running requests</b></div><b>{scheduler?.active ?? '—'}</b></div>
        <div className="setting-row"><div><b>Waiting in queue</b></div><b>{scheduler?.waiting ?? '—'}</b></div>
        <div className="setting-row"><div><b>Configured concurrency ceiling</b></div><b>{scheduler?.max_inference || 'Unlimited'}</b></div>
        <div className="setting-row"><div><b>Effective concurrency</b><small>Live admission ceiling, calculated from GPU headroom where available</small></div><b>{scheduler?.effective_max_inference ?? '—'}</b></div>
        <div className="setting-row"><div><b>Admission strategy</b><small>{scheduler?.admission_mode==='adaptive'?(scheduler.gpu_sensor_available?'GPU telemetry active':'Sensor unavailable: static fallback'):'Static policy'}</small></div><b>{scheduler?.admission_mode || '—'}</b></div>
        {scheduler?.admission_mode==='adaptive' && <div className="setting-row"><div><b>VRAM reservation per new request</b><small>{scheduler.gpu_margin_percent}% GPU-wide margin retained</small></div><b>{scheduler.gpu_request_vram_mb} MiB</b></div>}
        <div className="setting-row"><div><b>Per-key concurrency</b></div><b>{scheduler?.max_per_key || 'Unlimited'}</b></div>
        <div className="setting-row"><div><b>Maximum queue wait</b></div>
          <b>{scheduler?.queue_wait_ms === undefined?'—':scheduler.queue_wait_ms+' ms'}</b></div>
      </section>
      <section className="panel control-wide">
        <div className="panel-head"><div><h2><Server size={16}/> Provider manager</h2>
          <p>Manage OpenAI-compatible replicas, model allowlists, routing priority and connection health.</p></div>
          <span className="tag">{providers.length} REPLICAS</span></div>
        {errors.providers && <div className="control-error">{errors.providers}</div>}
        {!providerEditable && <div className="control-footnote">
          Editing is disabled. Set <code>YAG_PROVIDER_STORE</code> to a private path on the server.
          You can still inspect configured backends and test their model inventories.
        </div>}
        <div className="control-provider-primary">
          <div><b>Primary backend · always enabled</b>
            <small>Default upstream remains the model discovery authority.</small></div>
          <div className="control-actions">
            <span className="control-probe">{providerChecks[0]
              ? (providerChecks[0].available?'Healthy':'Unavailable')+
                ' · '+providerChecks[0].http_status+' · '+providerChecks[0].latency_ms+' ms'
              : 'Not checked'}</span>
            <button className="outline-button small" onClick={()=>void checkProvider(0)}>Check</button>
          </div>
          {providerChecks[0]?.models.length ? <small className="control-discovered">
            Reported models: {providerChecks[0].models.join(', ')}</small> : null}
        </div>
        <div className="control-table">
          {providers.map(p=><div className="control-provider" key={p.index}>
            <div className="control-provider-info">
              <b>Replica #{p.index} · {p.enabled?'Enabled':'Disabled'} · priority {p.priority}</b>
              <code>{p.url}</code>
              <small>Routing: {p.exclusive_models?'Dedicated model IDs (no primary fallback)':'Shared replica'} · Credentials: {p.key_env || 'none'} · Declared models: {
                p.models.length?p.models.join(', '):'unrestricted (operator assumes equivalent models)'}</small>
              <small>Admission: {p.max_inflight? p.max_inflight+' active max':'unbounded'} ·
                Per-run request ceiling: {p.max_requests_per_run||'unlimited'} ·
                VRAM estimate: {p.vram_budget_mb
                ? p.vram_reservation_mb+' / '+p.vram_budget_mb+' MiB per request / budget'
                : 'not configured'}</small>
              <small>Probe: {providerChecks[p.index]
                ? (providerChecks[p.index].available?'Healthy':'Unavailable')+
                  ' · HTTP '+providerChecks[p.index].http_status+
                  ' · '+providerChecks[p.index].latency_ms+' ms'
                : 'Not checked'}</small>
              {providerChecks[p.index]?.models.length ? <small className="control-discovered">
                Backend-reported models (unverified): {providerChecks[p.index].models.join(', ')}
              </small> : null}
            </div>
            <div className="control-actions">
              <button className="outline-button small" onClick={()=>void checkProvider(p.index)}>Check</button>
              <button className="outline-button small" disabled={!providerEditable||!!busy}
                onClick={()=>editProvider(p)}>Edit</button>
              <button className="outline-button small" disabled={!providerEditable||!!busy}
                onClick={()=>void changeProvider(p.index,'toggle')}>{p.enabled?'Disable':'Enable'}</button>
              <button className="outline-button small" disabled={!providerEditable||!!busy||p.index===1}
                onClick={()=>void changeProvider(p.index,'up')}>↑</button>
              <button className="outline-button small" disabled={!providerEditable||!!busy||p.index===providers.length}
                onClick={()=>void changeProvider(p.index,'down')}>↓</button>
              <button className="outline-button small danger" disabled={!providerEditable||!!busy}
                onClick={()=>void changeProvider(p.index,'remove')}>Remove</button>
            </div>
          </div>)}
          {!providers.length && <div className="control-empty">No additional backends configured.</div>}
        </div>
        <form className="control-provider-form" onSubmit={e=>void saveProvider(e)}>
          <div className="control-form-title"><b>{providerEditing===null?'Add replica':'Edit replica #'+providerEditing}</b>
            <small>Apply updates atomically. Busy pools respond with HTTP 409, without interrupting inference.</small></div>
          <div className="control-provider-fields">
            <div className="control-footnote">Cloud presets: {CLOUD_PRESETS.map(preset=><button type="button" key={preset.name}
              className="outline-button small" disabled={!providerEditable||!!busy}
              onClick={()=>{setProviderUrl(preset.url);setProviderExclusive(true)}}>{preset.name}</button>)}
              Selecting a cloud provider sets dedicated routing. Prompts and tool arguments leave your LAN.
              Keys must already exist in the private Host environment.</div>
            <label>API base URL
              <input value={providerUrl} onChange={e=>setProviderUrl(e.target.value)}
                placeholder="http://192.168.1.60:11434/v1" maxLength={512}
                required disabled={!providerEditable||!!busy}/></label>
            <label>Model IDs (optional, comma-separated)
              <input value={providerModels} onChange={e=>setProviderModels(e.target.value)}
                placeholder="llama3.2, qwen2.5" disabled={!providerEditable||!!busy}/></label>
            <label className="control-exclusive"><input type="checkbox" checked={providerExclusive}
              onChange={e=>setProviderExclusive(e.target.checked)} disabled={!providerEditable||!!busy}/>
              Dedicated model IDs: always route to this provider group, never fall back to the primary backend.
              Requires at least one model ID.</label>
            <label>Credential alias
              <select value={providerKey} onChange={e=>setProviderKey(e.target.value)}
                disabled={!providerEditable||!!busy}>
                <option value="">None</option>
                {Array.from({length:8},(_,i)=>'YAG_POOL_KEY_'+(i+1)).map(alias=>
                  <option key={alias} value={alias}>{alias}</option>)}
              </select></label>
            <label>Priority (0 highest · 100 lowest)
              <input type="number" min="0" max="100" value={providerPriority}
                onChange={e=>setProviderPriority(Number(e.target.value))}
                disabled={!providerEditable||!!busy}/></label>
            <label>Maximum concurrent inferences (0 = unlimited)
              <input type="number" min="0" max="32" value={providerMaxInflight}
                onChange={e=>setProviderMaxInflight(Number(e.target.value))}
                disabled={!providerEditable||!!busy}/></label>
            <label>Maximum requests per server run (0 = unlimited, max 1,000,000)
              <input type="number" min="0" max="1000000" value={providerMaxRequests}
                onChange={e=>setProviderMaxRequests(Number(e.target.value))}
                disabled={!providerEditable||!!busy}/></label>
            <label>VRAM budget in MiB (operator estimate, 0 = off)
              <input type="number" min="0" max="262144" value={providerBudget}
                onChange={e=>setProviderBudget(Number(e.target.value))}
                disabled={!providerEditable||!!busy}/></label>
            <label>VRAM reservation per inference in MiB (0 = off)
              <input type="number" min="0" max="262144" value={providerReservation}
                onChange={e=>setProviderReservation(Number(e.target.value))}
                disabled={!providerEditable||!!busy}/></label>
          </div>
          <div className="control-actions">
            {providerEditing!==null && <button type="button" className="outline-button small"
              onClick={resetProviderForm}>Cancel edit</button>}
            <button className="primary-button" type="submit"
              disabled={!providerEditable||!!busy||!providerUrl.trim()||
                        (providerEditing===null&&providers.length>=8)}>
              {providerEditing===null?'Add and apply':'Save and apply'}
            </button>
          </div>
        </form>
        <div className="control-footnote">
          Inference admission respects each backend's concurrency limit and reserved VRAM
          budget before selecting by least concurrent requests, then numeric priority.
          VRAM values are operator-estimated reservations, not live physical GPU measurements.
          A per-run request ceiling rejects additional admissions once exhausted, but resets
          on gateway restart or live provider reconfiguration. It is NOT a currency or token budget.
          Probes query each configured backend's <code>/models</code> endpoint on a 60-second cycle
          while the Console is open; reported IDs are not proof of model capabilities.
          Dedicated model IDs are exposed in /v1/models but not verified against the remote provider.
          Secrets remain in server-side environment variables and are never included in API responses.
          Private LAN connections and endpoint validation remain required.
        </div>
        {poolCapacity && <div className="control-footnote">
          Resource pool waiting: {poolCapacity.resource_waiting} · Rejected after capacity limits:
          {' '}{poolCapacity.resource_rejections} · Maximum admission wait: {poolCapacity.resource_queue_wait_ms} ms
          {poolCapacity.dedicated_request_limit !== undefined && <div>
            Dedicated requests reserved: {poolCapacity.dedicated_requests_used ?? 'unavailable'} / {poolCapacity.dedicated_request_limit}
          </div>}
        </div>}
        <div className="provider-table-wrap"><table className="provider-table">
          <thead><tr><th>BACKEND</th><th>ACTIVE / LIMIT</th><th>REQUESTS / RUN CEILING</th><th>VRAM RESERVED / BUDGET</th>
            <th>CAPACITY SKIPS</th><th>SUCCESS</th><th>FAILURES</th><th>COOLDOWN</th></tr></thead>
          <tbody>{pool.map(p=><tr key={p.index}><td><b>{p.role} #{p.index}</b></td>
            <td>{p.active_requests} / {p.max_inflight||'∞'}</td>
            <td>{p.requests_reserved||0} / {p.max_requests_per_run||'∞'}</td>
            <td>{p.vram_budget_mb ? p.vram_reserved_mb+' / '+p.vram_budget_mb+' MiB':'Not configured'}</td>
            <td>{p.capacity_skips||0}</td><td>{p.successes}</td><td>{p.failures}</td>
            <td>{p.cooldown_seconds ? p.cooldown_seconds+' s':'Ready'}</td></tr>)}</tbody>
        </table></div>
      </section>
      <section className="panel control-wide">
        <div className="panel-head"><div><h2><HardDrive size={16}/> Maintenance and backups</h2>
          <p>Run these privileged Docker operations on the central machine, not inside the gateway.</p></div></div>
        <div className="setting-row"><div><b>Encrypted configuration backup</b>
          <small>Includes keys, runtime registry and available Caddy CA materials; excludes model weights</small></div>
          <code>python scripts/lan.py backup --recipient AGE_PUBLIC_RECIPIENT</code></div>
        <div className="setting-row"><div><b>Controlled update</b>
          <small>Pull service images and rebuild gateway while preserving named volumes</small></div>
          <code>python scripts/lan.py update</code></div>
        <div className="control-footnote"><CircleHelp size={14}/> Backups require the age CLI and
          an external age identity for recovery. Schedule the command with cron or Task Scheduler.
          No Docker socket is mounted in YAG.</div>
      </section>
    </div>
  </div>
}
