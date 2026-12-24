# Architecture and implementation status

## What has been tested

| Combination | Result |
| --- | --- |
| Chat, Responses and Messages: text and tool replay, Qwen3 0.6B on llama.cpp (CPU) | Passed |
| Chat and Responses: text and streaming, Qwen3 0.6B on Ollama 0.40 (CPU) | Passed |
| Messages: thinking on and off, model without reasoning (SmolLM2 135M), Ollama | Passed |
| Claude Code 2.1.358: Read-tool cycle, Qwen3 0.6B on llama.cpp | Passed |
| Codex 0.180.0: shell-tool cycle, Qwen3 0.6B on Ollama | Passed with explicit tool arguments in the prompt; a free-form prompt failed because the model sent invalid arguments |
| Codex 0.180.0 and Claude Code 2.1.358: text and tool cycles, mock server | Passed, repeated in CI |
| Host archive: install, update, run, uninstall on Debian 12, Ubuntu 22.04 and 24.04, Fedora 45 | Passed |
| systemd user service: start, update, restart after a crash, removal on Ubuntu 22.04 | Passed, repeated for every release |
| Larger models, GPU inference, vLLM, LM Studio, the Colibri machine | Not tested |
| Independent security review, signed Desktop installers | Not done |

These runs show that protocols and tools work end to end. They do not measure the quality of
a model's answers. To test your own model, see [live-model checks](../integrations/live-model.md).

## Implemented path

```
Client → bounded HTTP/1.x listener → bearer authentication → route validation
       → OpenAI-compatible upstream adapter (libcurl) → inference server
       ← streamed bytes / upstream status and content type ←
```

Each accepted connection has one detached worker, subject to a 32-connection limit. Receive/send timeouts and a total upstream timeout bound work. The request buffer belongs to the worker and is freed when the connection closes. libcurl owns its transfer state until the adapter returns; response data is sent directly to the socket. Configuration is immutable after startup except counters guarded by a mutex. The backend URL and credentials are host-side configuration. Logs contain startup information only, not prompt bodies.

Model-specific upstream routes can be provided as a bounded JSON environment variable; route selection is exact model ID matching, with the original single upstream as the default. Route credentials are read from dedicated host environment variables; routing has on-demand HTTP `/models` probes, passive per-provider counters, an opt-in circuit breaker with a single half-open probe, and opt-in fallback restricted to pre-response connection/DNS failures or pre-request admission bypass. It does not select models by capabilities or continuously poll route health. The Chat Completions adapter remains a **transparent proxy**, not a canonical representation. The JSON parser checks only a top-level model string and messages array; all other parameters, tools, messages and upstream response data are passed unchanged. This preserves supported fields but does not check or translate backend capabilities. In particular, compatibility depends on the actual upstream. Model discovery merges the default upstream model list with statically configured model route identifiers. `GET /v1/models/{id}` resolves exact model IDs from that merged inventory and returns 404 for unknown IDs; it requires the `models` scope. Route entries identify configuration, not backend availability or capability.

The listener rejects noncanonical request-line whitespace, invalid control
bytes in header values, duplicate/empty Host headers, and mixed bearer/native
credential headers to minimize ambiguous HTTP/1.x interpretations. The raw
malformed-input test matrix exercises these decisions byte-for-byte.

The custom POSIX socket server is a small foundation and has not undergone a security audit or production hardening. Console assets now use `openat` with per-component symlink rejection; request-body memory is allocated after header authentication. It supports authenticated `Expect: 100-continue`, and SIGTERM/SIGINT drain active workers before libcurl cleanup. It is not portable ISO C alone: it relies on POSIX sockets and pthreads. It uses one request per connection, does not accept chunked request bodies, and has no keep-alive. Upstream redirects are disabled. SIGTERM/SIGINT close the listener and drain active workers before global curl cleanup. Headers and bodies have independent absolute monotonic receive deadlines. A bounded deterministic malformed-header corpus and concurrent localhost smoke suite run under CTest. Chat Completions and Responses check for client EOF in libcurl's progress callback and the transport's 100 ms multi-poll loop, including when an upstream is silent, so cancelled requests release the transfer promptly. This requires clients to keep their write side open while awaiting a response. A Chat Completions upstream can send an arbitrarily long stream until the timeout. No request payload is persisted by YAG.

## Responses API subset

`POST /v1/responses` parses and validates request JSON, translates supported input to a Chat Completions request, and consumes the upstream response into an internal bounded text/function-call item representation. The request adapter, upstream HTTP transport and Responses event serializer are separate; this is not yet the general canonical data model required for all protocols. The unchanged Chat proxy shares the libcurl transport. The gateway never executes tools.

Supported: text, structured messages, images (`input_image` as a data URL or HTTPS URL), instructions, function definitions, selection and multiple calls, complete `function_call`/`function_call_output` replay using `call_id` (output may be text or an array with text and images), generation settings (`max_output_tokens` maps to upstream `max_tokens`), `parallel_tool_calls`, `text.format` text/JSON object/JSON schema, `text.verbosity`, `reasoning.effort`, and `prompt_cache_key` mapped to Chat fields. Replayed `reasoning` items are accepted and not sent upstream. Metadata is returned in the Responses object, not sent upstream. Upstream/model support for forwarded options is not guaranteed. `store: false` is supported; omitted `store` is also treated as false, unlike APIs that default to persistence. Opaque `client_metadata` objects are accepted as optional client annotations but are not forwarded or stored. `include: []` and the optional `reasoning.encrypted_content` projection are accepted; encrypted content is always null because the gateway stores nothing.

Non-streaming emits basic Response objects. Streaming consumes Chat SSE incrementally and emits named Responses events with per-stream sequence numbers, text and function-argument deltas, completed items, and completed/incomplete terminal events. A malformed or prematurely closed stream emits `error` once streaming has started; earlier upstream HTTP errors retain their status and body. Reasoning returned as `reasoning` (Ollama) or `reasoning_content` (llama.cpp, vLLM) becomes a `reasoning` output item with its own delta events. Usage is reported when the upstream provides complete counts, including cached input tokens if reported. The adapter rejects upstream refusal, legacy function-call and audio output instead of silently dropping them.

Limits: 4 MiB total upstream data per Responses request, 64 output items, 256 tools, and the configured request size (1 MiB by default, 8 MiB at most). Calls are accepted as function tools only. Audio/file inputs, built-in server tools, reasoning summaries, encrypted reasoning, stateful conversations, `previous_response_id`, `store: true`, and unrecognized fields are explicitly rejected. Namespace function tool declarations and replay are flattened into Chat function names and restored in compatible Responses outputs. Optional reasoning summary selectors are validated, but no summary is invented. Function call ID/name fragments must be available before the first argument delta; a later change after the item is announced is rejected. Some backends reject translated fields or do not support tool calls; YAG does not have a model capability registry. A completed response does not guarantee that a particular model is suitable for an agent.

Client setup and limits: [Codex](../integrations/codex.md).

## Anthropic Messages

The `POST /v1/messages` adapter accepts messages with optional SSE streaming, optional string or text-block-array system prompt (cache hints validated but not applied), `max_tokens`, temperature, `top_p`, stop sequences and `output_config` (effort and JSON schema). Images are accepted as PNG, JPEG, GIF or WebP data or as an HTTPS URL. Non-streaming requests require upstream token counts; streaming messages translate Chat SSE into Anthropic `message_start`, content-block, delta, stop and `message_stop` events. Tool input JSON is reconstructed from accumulated Chat function-argument fragments before emitting a `tool_use` block. It accepts tool declarations and maps their JSON input schemas to Chat function tools. Upstream Chat function calls are mapped into Anthropic `tool_use` content blocks (including parsed JSON object arguments), but assistant `tool_use` blocks can be replayed as Chat function calls. Result-only user messages with string `tool_result` content are mapped to Chat tool messages, completing the basic non-streaming tool call/result replay cycle. User tool results can include string or text-block-array content, optional `is_error` (marked in the Chat tool content), images, and trailing text blocks after results. It accepts validated `thinking.enabled` and `thinking.adaptive` as best-effort Chat `reasoning_effort` mapping (high/medium), without exact budget enforcement; `disabled` sends `none`. Upstream reasoning is returned as `thinking` blocks with an empty signature when the client asks to see it, and `ping` events keep the connection alive during silent work. If the upstream answers that the model does not support reasoning, the request is repeated once without that field. Upstream errors are mapped to Anthropic error types, including context overflow. `context_management` is accepted only for `clear_thinking_20251015` with validated `keep` because replayed thinking blocks are not supported in YAG; clearing past tool results is explicitly rejected. It does **not** support `count_tokens`, audio, tool search or built-in server tools. See [Claude Code](../integrations/claude-code.md). Clients can authenticate to YAG using bearer or `x-api-key` headers; upstream keys stay private.

## Central AI control plane (LAN profile)

The LAN stack now has a local-only operator Console with six new bounded
features. The runtime key registry persists managed clients and allows the
primary administrator to issue, rename, disable and permanently revoke
managed credentials without restarting. Native Ollama model inventory,
loaded models, asynchronous pull/update and deletion are available only
through explicitly configured trusted native Ollama admin URLs.
The Caddy LAN reverse proxy blocks `/api/admin/*`; host-loopback
administration still requires the primary key.

The FIFO inference admission queue enforces optional global/per-key
concurrency and a finite waiting deadline; it does **not** reserve or
schedule GPU VRAM. The default pool can balance across up to eight
additional OpenAI-compatible replicas by least in-flight requests and
suppresses repeatedly failing replicas for 30 seconds. Optional explicit model allowlists restrict which replicas may serve a given
model ID; an unrestricted replica retains the legacy equivalent-inventory
assumption. Model semantics and inventories remain operator-asserted, never
verified automatically, and active requests are not migrated.

Resource telemetry distinguishes **gateway container scope** (cgroup memory)
from Linux kernel-visible /proc CPU deltas, load averages and host RAM.
Linux DRM sysfs exposes optional per-GPU utilization, VRAM and temperature
where drivers and container mounts provide those sensors. Missing data is
not inferred. NVIDIA NVML, Apple/Windows GPU telemetry and comprehensive
hardware inventory remain unsupported. Ollama-reported loaded-model VRAM
is separate from physical GPU VRAM utilization.

The operator CLI can change the replica configuration (including model
allowlists), pull model images,
perform controlled image updates and write encrypted `age` configuration
backups (credentials and available Caddy CA materials). Backups do not
contain Ollama model weights and do not constitute a tested disaster-recovery
solution. See [Control Plane operations](../operations/control-plane.md).

An experimental image-generation OpenAI-compatible endpoint and binary
text-to-speech passthrough are available for backends that implement them.
The gateway does not generate images/audio itself, does not implement
multipart audio transcription, and does not imply Ollama provides these
endpoints. The inbound JSON body limit remains bounded (default 1 MiB
standalone, 4 MiB in the LAN profile, maximum 8 MiB).

## Operations, configuration, packaging

- `GET /api/providers/status` exposes per-provider attempts, successes/failures, circuit states, bypass counts, fallback count and reported token/latency aggregates. It does not include prompts, upstream addresses, provider keys, request histories or inferred token estimates. All counters reset on restart.
- `GET /api/models/capabilities` lists operator-declared features and optional context windows; all entries have `verified:false`. Real runtime/model validation is opt-in through `tests/live_model.py`.
- `YAG_CIRCUIT_THRESHOLD` defaults to 0 (disabled). Circuit opens only on transport/setup failures or HTTP 5xx, never on client cancellation. A half-open probe is admitted after cooldown. No automatic retry occurs for HTTP 5xx or ambiguous timeouts.
- Incoming HTTP header/body deadlines use the monotonic clock, and a deterministic malformed-header corpus plus bounded concurrency test run in CI. API keys can be scoped per extra key via `YAG_EXTRA_KEY_SCOPES`.
- Docker, Compose and version-tagged Linux packaging exist, but this remains an experimental service without TLS and an external security audit. See [deployment](../deployment/docker.md) and [operations](../operations/README.md).

## Not implemented

- Operators can now configure `max_requests_per_run` (0 disables,
  maximum 1,000,000) per managed backend. The admission counter is
  process-local and reserves each request before upstream dispatch; it resets
  after restart or live provider replacement. Exhaustion fails with HTTP 503
  without waiting. It does **not** measure money or provide billing guarantees.
- Managed providers can now reserve model IDs with `exclusive_models: true`.
  Those IDs are exposed through model discovery while the provider is enabled,
  and requests cannot fall back to the generic primary or non-dedicated
  replicas. This is operator-declared routing, not model capability verification.
- A comprehensive cross-protocol canonical representation, automatic *verified* model-capability discovery, runtime editing of static exact-model routes, unattended health polling, automatic capability discovery and general-purpose failover. Operators can declare capabilities with `YAG_MODEL_CAPABILITIES`; responses explicitly label them unverified. Optional `YAG_ENFORCE_MODEL_CAPABILITIES=1` refuses requested features that a declared model has not listed (HTTP 422), across Chat, Responses and Anthropic; unknown models bypass this fail-fast policy and are judged by the upstream. Default is disabled. A passive circuit breaker, per-provider statistics, static routing and manual reachability probes exist, but are not autonomous model selection.
- Full Responses/Codex compatibility, stateful response storage and unsupported features described above. Anthropic token counting, audio, native prompt caching, tool search and built-in tools. Both adapters reject unsupported content explicitly.
- A security-audited identity system, external-auth integration, network-level abuse protection, configured CORS, native TLS, encrypted-at-rest **live** secret storage and comprehensive structured request logs. An optional private admin-response JSONL audit trail exists, but it is not tamper-evident or a replacement for external security auditing. The primary key can issue and revoke up to 16 managed client keys at runtime when a private store is enabled; static bootstrap secrets still require rotation in private environment configuration. The per-key fixed-window quota does not protect unauthenticated connection admission.
- Persistent request history, verified model capabilities, accurate financial spend accounting, CPU/RAM/GPU monitoring on all drivers, full backend settings and editing of static model routes in the Console. LAN replica CRUD, declared-model restrictions, priority tie-breaking and bounded model-list probes are available through the local Provider Manager when enabled. Per-provider request outcomes, observed upstream token usage, total latency and circuit state are now tracked in memory and shown in the Console, but may omit provider usage not reported in bounded responses. Request attempts are not necessarily successful generations.
- The Console chat accepts text files and images, keeps chats in memory and saves them in the browser only after the user turns saving on. It reports malformed/incomplete streams and errors; it does not execute or render tool calls.

## Increment: model-aware pool and Linux sensor visibility

- Pool replicas can declare an exact-match list of supported model IDs, validated
  at startup and configurable using repeated `lan.py providers add --model`
  options. Primary routing still depends on the original upstream, and this
  declaration is not an inventory probe or automatic capability verification.
- `GET /api/providers/pool` exposes each replica's declared model names
  without revealing upstream URLs or credentials.
- `GET /api/system/resources` now adds CPU utilization sampled across
  requests, kernel-visible RAM, and available DRM/sysfs GPU metrics (including
  temperature where present). These sensors are optional and not a universal
  NVIDIA/Windows/macOS exporter; an unavailable sensor is never reported as
  0% utilization.
- The React Console labels scope explicitly and displays the available
  metrics. Mock integration and LAN CLI regression tests enforce the
  new interfaces.

## Increment: privacy-preserving admin event audit

Operators may enable `YAG_ADMIN_AUDIT_FILE` to append private JSONL events
for administrative HTTP status responses (including authentication
failures). Events use fixed route/method labels and numeric status codes,
never request or response bodies, API keys or client identities. File
permissions and ownership are validated at startup, and the LAN profile
supports using the state volume. This is an event trail, not a complete
tamper-evident identity audit or persistent inference-request history.
See [admin audit operations](../operations/admin-audit.md).

## Increment: private LAN Provider Manager

- The local-only Console can list, create, edit, enable, disable, reprioritize
  and delete pool replicas with a primary administrator key. The private
  `YAG_PROVIDER_STORE` preserves a validated registry across restarts and
  overrides `YAG_UPSTREAM_POOL` after the first successful edit.
- Each entry uses a bounded URL, exact model allowlist, optional `key_env`
  alias (`YAG_POOL_KEY_1`–`YAG_POOL_KEY_8`), enable flag and priority
  (tie-breaker after least in-flight load). No raw upstream secrets are
  accepted from the browser or serialized to the provider store.
- Live replacement is serialized under the gateway configuration mutex and
  refused with HTTP 409 while any pooled inference is active. Requests
  already in flight are not migrated, retried or terminated for reconfig.
- Configured upstreams can be probed for advertised model IDs through
  a bounded `/models` query. The Console checks one when the operator
  presses **Check** in **Host** and **Servers**; this does not verify model
  capabilities or provide unattended health polling.
- Exact-model static routes and the primary upstream are still configured
  through private environment settings; editing those live is outside
  this increment. A full identity/security audit remains outstanding.
## Increment: resource-budget admission

- Pool replicas can specify `max_inflight`, `vram_budget_mb` and
  `vram_reservation_mb` (all optional; 0 disables a resource limit).
  VRAM values are operator-declared *per-inference reservations*, not
  measured GPU memory or verified model memory footprints.
- Optional `YAG_PRIMARY_MAX_INFLIGHT` limits primary concurrent inference.
  Optional `YAG_POOL_WAIT_MS` bounds how long a saturated pool waits for
  resources. Capacity exhaustion is distinguished from upstream failure
  and reported as HTTP 503 with resource saturation counters.
- Reservations and admission slots are held through an upstream request,
  including streaming, then released. The pool uses a condition variable
  to wake bounded waiting workers; live provider edits are refused while
  pool work is active or waiting.
- The LAN CLI and React Console can configure replica policies. Monitoring
  shows reservations, skips, waiting and capacity rejections, while
  explicitly identifying VRAM metrics as operator estimates.
- No verified host-level free-VRAM telemetry, GPU runtime integration,
  measured per-model memory requirements, or automatic workload sizing is
  provided. Other processes on the machine are not represented.
## Intended next increments

1. Qualify larger models and GPU runtimes using [live-model tests](../integrations/live-model.md).
2. Introduce a typed cross-protocol canonical representation for content blocks, messages, tool calls/results and streaming, with lossless mappings and explicit unsupported-feature errors.
3. Add dynamic credential issuance/revocation and security-audited TLS deployment, anti-abuse limits, structured logging policy and persistence only when explicitly designed for privacy.
4. Add token counting only for upstreams that can honor it, and add active health-aware scheduling if justified by real traffic.

The [libcurl tutorial](https://github.com/curl/curl/blob/master/docs/libcurl/libcurl-tutorial.md) and [yyjson API](https://github.com/ibireme/yyjson/blob/master/doc/API.md) were consulted. Codex's own [configuration entry point](https://github.com/openai/codex/blob/main/docs/config.md) links to its current configuration reference; merely configuring `wire_api = "responses"` would not make this implementation compatible.
