<div align="center">

```
██╗   ██╗ █████╗  ██████╗
╚██╗ ██╔╝██╔══██╗██╔════╝
 ╚████╔╝ ███████║██║  ███╗
  ╚██╔╝  ██╔══██║██║   ██║
   ██║   ██║  ██║╚██████╔╝
   ╚═╝   ╚═╝  ╚═╝ ╚═════╝
```

# Yet Another Gateway

**One host. Multiple models. Every interface.**

One native binary in front of Ollama, llama.cpp, LM Studio, vLLM or any OpenAI-compatible server.
Use your local models from **Claude Code**, **Codex**, any OpenAI SDK or the built-in Console.

Your upstream does the inference — YAG owns everything around it:
**auth, routing, protocol translation, limits.**

[![status](https://img.shields.io/badge/status-experimental-orange?style=flat-square)](docs/architecture/STATUS.md)
[![language](https://img.shields.io/badge/C-17-blue?style=flat-square)](#build-from-source)
[![build](https://img.shields.io/badge/CMake-3.16%2B-066DA5?style=flat-square)](#build-from-source)
[![deps](https://img.shields.io/badge/deps-libcurl%20·%20pthreads%20·%20yyjson-lightgrey?style=flat-square)](#build-from-source)
[![console](https://img.shields.io/badge/console-React%20·%20TypeScript-3178C6?style=flat-square)](console)
[![bind](https://img.shields.io/badge/default%20bind-127.0.0.1-success?style=flat-square)](#configuration)
[![tls](https://img.shields.io/badge/TLS-none-red?style=flat-square)](#security--threat-model)
[![CI](https://github.com/oakvx/yag/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/oakvx/yag/actions/workflows/ci.yml?query=branch%3Amain)

<p>
  <img src="docs/assets/console.png" alt="YAG Console: a conversation with a local model" width="820">
</p>

</div>

## Quick start

**1. Have a model server running.** With [Ollama](https://ollama.com):

```sh
ollama pull qwen3:8b
```

**2. Install YAG** (Linux x86_64 with glibc 2.34 or later: Debian 12, Ubuntu 22.04, current Fedora). Download
`yag-linux-x86_64.tar.gz` from [Releases](https://github.com/oakvx/yag/releases), then:

```sh
mkdir yag && tar -xzf yag-linux-x86_64.tar.gz -C yag
sh yag/install.sh
```

The installer needs no root access. It copies YAG to `~/.local/share/yag`, finds your
model server, and writes a private configuration with a random key to
`~/.config/yag/yag.env`. Running it again updates YAG and keeps your settings;
`sh yag/install.sh --uninstall` removes the program. Weekly packages published before
`v0.1.0-rc.3` do not contain the installer. On Windows and macOS, use
[Docker](docs/deployment/docker.md) for the Host.

**3. Check and start it.**

```sh
yag --check                        # is the model server reachable?
systemctl --user enable --now yag  # start now and at every login
```

If the shell does not find `yag`, use `~/.local/bin/yag` or open a new login session. Without
systemd, run `yag` in a terminal. Open <http://127.0.0.1:8080> and sign in with the
key printed by `grep ^YAG_API_KEY= ~/.config/yag/yag.env`.

**4. Connect an application.** The Console's **Connect an app** page shows ready-to-copy settings
with your address and model, and creates a key for each app. For Claude Code they look like this:

```sh
export ANTHROPIC_BASE_URL='http://127.0.0.1:8080'
export ANTHROPIC_AUTH_TOKEN='your-yag-api-key'
export ANTHROPIC_MODEL='qwen3:8b'
export CLAUDE_CODE_MAX_CONTEXT_TOKENS=65536
claude
```

Coding agents need a model with tool support and a large context. See
[Claude Code](docs/integrations/claude-code.md) and [Codex](docs/integrations/codex.md).

> [!WARNING]
> **YAG is pre-release software for your own computer or a trusted LAN.** It listens on
> localhost by default, has no built-in TLS and has not had an independent security audit.
> Do not expose it to the internet. To serve other PCs, use the
> [LAN setup](docs/deployment/lan-hub.md), which adds HTTPS and per-device keys.
> What has been tested, and what has not: [status](docs/architecture/STATUS.md).

---

## Follow development

- [Open the project site](https://oakvx.github.io/yag/) for architecture, configuration and source guides.
- [Browse release candidates](https://github.com/oakvx/yag/releases) for versioned Host and Desktop packages.
- [Track production readiness](https://github.com/oakvx/yag/issues/48) for Colibri qualification, installer signing and recovery work.
- [Review changes in progress](https://github.com/oakvx/yag/pulls) or [report a problem](https://github.com/oakvx/yag/issues/new).

## GitHub Actions automation

GitHub Actions now tests Host, Console and Desktop; performs scheduled
CodeQL and dependency checks; and packages the Linux Host plus native
Windows, macOS and Linux Desktop installers. Weekly snapshot packages
are available as Actions artifacts; reviewed `vMAJOR.MINOR.PATCH` tags
publish versioned GitHub Releases with SHA-256 checksums. If GitHub has no free
runner for one platform, only that job is retried. A separate,
opt-in self-hosted Colibri runner can qualify real inference models.
See [automation and runner setup](docs/operations/github-actions.md) and
[release packages](docs/deployment/releases.md).

The native POSIX Host and optional Linux LAN vault image can load provider pool keys from an [age-encrypted vault](docs/operations/native-byok-vault.md). The Console Models page also displays fresh, operator-imported Colibri reports for exact revisions.

## YAG Desktop (optional)

Need a client rather than an SDK? [YAG Desktop](desktop/README.md) provides a native
Windows/macOS/Linux chat workspace for remote models served by your YAG Host.
Each user connects to the HTTPS LAN gateway with a scoped client API key.
The client does **not** run the models or require Ollama locally. It offers
multiple chat sessions, a safe Markdown/code renderer, configurable inference
settings, and optional bounded local history (explicitly enabled by the user).
LAN hosts can be suggested via optional mDNS announcements without automatic
trust. YAG Desktop can also expose a temporary, authenticated localhost API
for IDEs and other OpenAI-compatible programs. Direct YAG Host API access
continues to work independently of the Desktop app.

YAG Host supports explicitly configured [OpenAI-compatible cloud providers](docs/operations/cloud-providers.md).
Operators configure BYOK credentials on the Host. Desktop shows a session confirmation
when an operator declares that a model uses an external provider.

## The idea

You run OpenAI-compatible servers. Clients speak OpenAI, Responses, or Anthropic.
YAG sits in the middle and makes the two ends meet.

It never runs a model and never executes a tool — and never will.
That's not a limitation. That's the scope. YAG is a router, a translator
and a gatekeeper. Boring on purpose: C17, libcurl, pthreads, vendored yyjson.

- **One key in front of many backends** — a default upstream plus up to 16 exact-model routes, each with its own secret read from the environment. Pool replicas can optionally declare exact model allowlists.
- **Credentials never leave the host.** The browser sees your gateway key; the upstream key stays server-side. Always.
- **Dedicated provider permission is per PC.** Managed LAN keys need an explicit `inference+models+dedicated` scope for models reserved to cloud/backends; ordinary inference keys are denied (HTTP 403). This does not enforce a monetary budget or constrain unrestricted static/default routes.

## Architecture

```mermaid
flowchart LR
    subgraph clients["Clients"]
        ui["Console<br/>browser, session key"]
        api["curl · SDKs · Claude Code · Codex"]
    end

    subgraph host["YAG Host — one C17 binary, :8080"]
        auth["Auth<br/>primary key + ≤16 extra keys"]
        proto["Protocols<br/>Chat passthrough · Responses→Chat · Anthropic→Chat"]
        routes["Routing<br/>default upstream + ≤16 exact-model routes"]
        limits["Limits<br/>1–8 MiB body · 16 KiB headers · 32 connections"]
    end

    subgraph upstreams["Upstreams"]
        def["Default<br/>OpenAI-compatible /v1"]
        alt["Route backends<br/>secrets via env, never exposed"]
    end

    clients --> auth
    auth --> proto
    proto --> routes
    routes --> def
    routes --> alt
```

## ✅ What works today

- **Host.** Strict request-line spacing and control-byte checks; duplicate Host and competing auth headers are rejected. Localhost HTTP server, public `/health`, one primary bearer key plus up to 16 extra keys, with optional read-only/scoped access for extra keys. HTTP header/body deadlines and connection caps are enforced.
- **Chat Completions.** `GET /v1/models`, `GET /v1/models/{id}`, `POST /v1/chat/completions`, `POST /v1/completions` and `POST /v1/embeddings`, including transparent upstream SSE streaming for generation and tool-call structures for Chat. Bodies are passed through; upstream errors and status codes are forwarded verbatim. The upstream decides what it supports — YAG does not validate OpenAI semantics.
- **Responses API (stateless), used by Codex.** Text, reasoning, images, function tools and tool results, including namespaced tools, with semantic SSE events. Unsupported features are rejected explicitly; see [Responses support](docs/architecture/STATUS.md).
- **Anthropic Messages, used by Claude Code.** Text, reasoning, images, function tools and tool results, streaming or not, with token usage and Anthropic-style errors. Accepts `Authorization: Bearer` or `x-api-key` with the YAG key.
- **Setup.** `yag init` writes a private configuration, `yag --check` tests the backend, and the release archive contains a per-user installer with a systemd service.
- **Console.** Served by the Host itself: chat with local models, files and images; a clear mark for every model that shows whether messages stay on the computer, stay on the network or reach the internet; model import from a file; copy-ready settings and separate keys for Claude Code, Codex and other apps; hardware and usage; and a built-in manual. It loads nothing from the internet. Chats are kept only in the browser, and only if you ask. The chat doesn't run tools — API clients handle those themselves.
- **Hard limits, enforced.** Bounded request size, connection count, socket and upstream timeouts.
- **Central AI Control Plane.** Local-only Console model downloads/deletion, persistent runtime LAN clients with immediate revocation, optional private administrator audit events, cgroup and optional Linux host-visible hardware metrics, FIFO inference scheduler and model-aware least-inflight replica pool with passive cooldowns, optional operator-estimated VRAM reservations and per-backend concurrency limits. Provider Manager supports local live replica editing, secure credential aliases and model discovery probes when a private provider store is configured. Operator CLI supports encrypted configuration backups and controlled updates. See [Control Plane operations](docs/operations/control-plane.md).
- **Additional multimodal passthrough.** OpenAI-compatible image generation and binary audio speech endpoints (backend support required, not implemented by Ollama automatically).
- **Tests.** Automated mock-upstream suite: auth, framing, discovery, tool data, streaming, errors, timeout, disconnection, concurrency and control-plane operations.

## ❌ What doesn't

- Server-side tools (web search, code execution, tool search), stored responses, token counting and prompt caching. Claude Code and Codex work without them.
- A quality guarantee for your model. YAG translates correctly formed tool calls, but small models often choose the wrong tool or arguments. The tested combinations are listed in the [status](docs/architecture/STATUS.md).
- Automatic capability verification and predictive provider routing. `/v1/models` combines the default upstream with static route IDs; an opt-in circuit breaker now suppresses calls to failing routed providers, and only definitively failed connection setup may be retried. Operator-declared capability hints and passive provider health counters are not live model verification.
- Native TLS, CORS configuration, **complete** security auditing, persistent request history, a security-audited identity system, encryption of all deployment credentials and unauthenticated connection-level abuse protection. An optional local JSONL trail records **administrative response status only**, without identities, secrets or request bodies. The LAN profile uses a **separate** Caddy TLS proxy; runtime-managed clients can be revoked without restart, but static bootstrap credentials still live in the private environment file. No independent security audit has been completed.
- Complete cross-platform GPU telemetry and automatic cross-server capability matching. Linux DRM/sysfs can supply GPU utilization, VRAM and temperature when present, while NVIDIA-specific and other inaccessible sensors still need an exporter. Managed replica pools support explicit model allowlists and on-demand inventory probes, but YAG does not automatically verify model semantics.
- Model inference. Tool execution. Not YAG's job.

The model list is **not** a health or capability guarantee. Static route entries
don't guarantee their backends are reachable or support the requested operations.

## Endpoints

| Method | Path | Auth | What it does |
| --- | --- | --- | --- |
| `GET` | `/health` | — | Liveness probe. Public. |
| `GET` | `/api/status` | key | Host status. |
| `GET` | `/api/routes` | key | Configured model IDs. No URLs, no credentials. |
| `GET` | `/api/metrics` | key | In-memory counters by protocol. No prompts, no history. Resets on restart. |
| `GET` | `/api/clients` | monitor key | Per-key accepted/throttled request counts, positional labels and scopes. No secrets or prompts. |
| `GET` | `/api/scheduler` | monitor key | Active/waiting requests and inference concurrency settings. |
| `GET` | `/api/system/resources` | monitor key | cgroup RAM, Linux-visible CPU and RAM, optional DRM/sysfs GPU counters; sensor scope explicit. |
| `GET` | `/api/providers/pool` | monitor key | Default + replica load, passive health and request aggregates without URLs or secrets. |
| `GET/POST` | `/api/admin/clients*` | primary only (local) | List, issue, rename, enable/disable and revoke runtime client keys. |
| `GET/POST` | `/api/admin/ollama/*` | primary only (local) | Ollama installed/loaded models, background pull jobs and deletion. |
| `GET` | `/api/capabilities` | key | Explicit gateway protocol/limit support matrix (not model capability discovery). |
| `GET` | `/api/models/capabilities` | key | Operator-declared model capabilities (never marked verified). |
| `GET` | `/api/providers/status` | key | In-memory per-provider attempts, failures, circuit state, latency and reported tokens. |
| `POST` | `/api/provider/check` | key | `{}` for the default provider or `{"model":"<id>"}` → probes that route's `/models` with a 3 s timeout. Reachability only, never returns upstream details. |
| `GET` | `/v1/models` | key | Default upstream discovery + configured static route IDs. |
| `GET` | `/v1/models/{id}` | key | Fetch an exact model ID from the merged inventory; 404 if unknown. |
| `POST` | `/v1/chat/completions` | key | Passthrough, SSE included. |
| `POST` | `/v1/completions` | key | Legacy text completions passthrough, SSE if supported upstream. |
| `POST` | `/v1/embeddings` | key | Vector embeddings passthrough; requires upstream embedding model. |
| `POST` | `/v1/images/generations` | key | Image generation passthrough to a capable image backend. |
| `POST` | `/v1/audio/speech` | key | Speech synthesis passthrough; forwards binary audio response. |
| `POST` | `/v1/responses` | key | Responses subset, translated to Chat. |
| `POST` | `/v1/messages` | key | Anthropic text/function Messages, optional SSE streaming; translated to Chat. |

Monitoring endpoints require a key with the `monitor` permission (or `all`); active `POST /api/provider/check` requires the primary/all-scope key. Inference and model discovery can be separately restricted for additional keys.

`/api/*` and `/v1/*` are rate-limited per key when `YAG_RATE_LIMIT_PER_MINUTE > 0` —
fixed 60-second windows, `429` on excess with a `Retry-After` header indicating seconds remaining in the current window. Metrics count **request attempts**
(invalid ones included), not successful generations.

## Build from source

Linux. CMake 3.16+, a C17 compiler, libcurl dev headers, pthreads, Python 3 (tests),
Node 20.19+ and npm (Console only).

```sh
sudo apt install build-essential cmake libcurl4-openssl-dev python3 nodejs npm
cmake -S . -B build
cmake --build build -j
cd console && npm ci && npm run build && cd ..
ctest --test-dir build --output-on-failure
```

yyjson 0.12.0 is vendored under `third_party/yyjson` with its license.
The Console build is optional — API-only users can skip it. Generated assets are not
committed. Without `YAG_ASSETS`, the Host looks for `console/dist` in the working directory,
then next to its executable.

The website's XMB category and item artwork comes from an MIT-licensed community
pack of XMB icons, converted to vector outlines for this repository. Provenance and
the conversion steps are recorded in `third_party/xmb-icons`.

## Run

```sh
./build/yag init --upstream http://127.0.0.1:8000/v1   # once; omit --upstream to search this computer
./build/yag
```

YAG reads `$YAG_CONFIG` or `~/.config/yag/yag.env` when `YAG_API_KEY` is not set. Under a service
manager, set the variables directly instead; a personal file is then ignored:

```sh
export YAG_API_KEY='REPLACE_WITH_A_LONG_RANDOM_SECRET'
export YAG_UPSTREAM_URL='http://127.0.0.1:8000/v1'
# Only if your upstream demands it:
# export YAG_UPSTREAM_KEY='YOUR_UPSTREAM_SECRET'
./build/yag
```

Open `http://127.0.0.1:8080`, pick **API key**, paste the YAG key. It lives in session
storage for the current tab — keep it private, clear it when done.
Or skip the browser entirely:

```sh
export YAG_API_KEY="$(sed -n 's/^YAG_API_KEY=//p' ~/.config/yag/yag.env)"
curl http://127.0.0.1:8080/health

curl http://127.0.0.1:8080/v1/models \
  -H "Authorization: Bearer $YAG_API_KEY"

curl http://127.0.0.1:8080/v1/chat/completions \
  -H "Authorization: Bearer $YAG_API_KEY" -H 'Content-Type: application/json' \
  -d '{"model":"YOUR_MODEL_ID","messages":[{"role":"user","content":"Hello"}],"stream":false}'
```

The Responses subset works without Codex too:

```sh
curl http://127.0.0.1:8080/v1/responses \
  -H "Authorization: Bearer $YAG_API_KEY" -H 'Content-Type: application/json' \
  -d '{"model":"YOUR_MODEL_ID","input":"Hello","store":false,"stream":false}'
```

Set `"stream":true` for SSE if the upstream supports it. Translation and validation
rules for Responses live in the [status doc](docs/architecture/STATUS.md).

> [!CAUTION]
> If a stream dies after the headers are sent, the connection just closes — the HTTP
> status cannot be changed retroactively. Clients must detect incomplete streams.

## Central LAN AI server (Colibri)

YAG can run on one central machine and serve multiple LAN PCs over
**HTTPS with a private CA**, separate scoped API keys and per-key rate
limits. The recommended Compose stack keeps Ollama's port private,
publishes only the TLS proxy on the server's selected LAN IP and keeps
the React Console local to the central machine.

```sh
python scripts/lan.py init --lan-ip 192.168.1.50 --clients 3 --managed-ollama
python scripts/lan.py doctor
python scripts/lan.py up
python scripts/lan.py model llama3.2
python scripts/lan.py ca
python scripts/lan.py check
```

The manager works on **Windows, Linux and macOS** with Python 3.9+ and
Docker Compose v2. On Windows use `py -3 scripts\\lan.py`; on Linux/macOS
use `python3 scripts/lan.py` if `python` is unavailable. Replace
`192.168.1.50` with your server's actual static LAN IP. Clients
connect to `https://192.168.1.50/v1` after installing the generated
private CA root. **Do not skip certificate verification or forward the
router's ports.** If Ollama already runs on the central host, use the
existing-host mode instead.

[Full LAN server deployment and client onboarding](docs/deployment/lan-hub.md).
[Control Plane APIs, resource limits, managed provider editing, encrypted backups and replica management](docs/operations/control-plane.md).
[Manual BYOK OpenAI-compatible cloud providers (OpenRouter, Gemini and others)](docs/operations/cloud-providers.md).
[Working without internet: installation, models and apps](docs/operations/offline.md).
[Private administrative audit log: configuration and limitations](docs/operations/admin-audit.md).

## Ollama / Colibri quickstart

If Ollama is installed on the same machine as YAG, point the default upstream
at `http://127.0.0.1:11434/v1`. If it runs on Colibri on a **private LAN**,
use `http://colibri:11434/v1` only after securing Ollama's network access.

```sh
yag init --upstream http://127.0.0.1:11434/v1
yag
```

Your applications connect to `http://127.0.0.1:8080/v1` with the YAG key
and select an installed model from `GET /v1/models`. Embedding clients use
`POST /v1/embeddings` with an embedding-capable model. The Ollama native
`/api` endpoints are not exposed.

**For another PC, IDE, automation or private-network device**, follow
[the Colibri / Ollama universal integration guide](docs/integrations/ollama-colibri.md).
Do not expose YAG or Ollama directly to the public internet.

## Configuration

Settings are read at startup from the environment or from the configuration file, one `NAME=value` per line; the environment wins. The file must belong to you and be closed to other users. Clients and providers can be changed live from the Console. `yag init` raises `YAG_TIMEOUT` and `YAG_MAX_BODY_BYTES` for coding agents and enables both stores.

| Variable | Default | Purpose |
| --- | --- | --- |
| `YAG_API_KEY` | *required* | Primary gateway bearer key, ≥16 chars. Generate something long and random. |
| `YAG_EXTRA_API_KEYS` | empty | Up to 16 extra keys, comma-separated, each ≥16 chars. No commas inside keys. |
| `YAG_EXTRA_KEY_SCOPES` | empty | Optional positional scopes for extra keys: `all`, `inference`, `models`, `monitor`, or `inference+models`. Primary key always has full access. |
| `YAG_RATE_LIMIT_PER_MINUTE` | `0` | Per-key limit on authenticated `/api/*` + `/v1/*`, fixed 60 s window. `0` = off, max `60000`. |
| `YAG_BIND` | `127.0.0.1` | Listen address. `0.0.0.0` only if you mean it. |
| `YAG_PORT` | `8080` | Listen port. |
| `YAG_UPSTREAM_URL` | `http://127.0.0.1:8000/v1` | HTTP(S) upstream API base. No trailing slash, query or fragment. |
| `YAG_UPSTREAM_KEY` | empty | Optional upstream bearer key. Never leaves the host. |
| `YAG_MODEL_ROUTES` | empty | JSON array of ≤16 `{model,url,key_env?}` routes, validated at startup. Matched models go there; everything else goes to the default. |
| `YAG_UPSTREAM_POOL` | empty | Up to 8 distinct replica backends for least-inflight scheduling. Replicas must serve identical model IDs. Keys via `key_env`. |
| `YAG_OLLAMA_ADMIN_URL` | empty | Explicit trusted Ollama native API origin for localhost-only admin model operations. |
| `YAG_CONFIG` | `~/.config/yag/yag.env` | Configuration file to load. `--config FILE` does the same. |
| `YAG_PROVIDER_STORE` | empty | Private owner-only JSON file enabling provider editing in the Console. |
| `YAG_CLIENT_STORE` | empty | Private owner-only JSON file enabling persistent runtime-issued client keys. |
| `YAG_MAX_INFERENCE` | `0` | Global in-flight inference limit (0 disabled; max 32). |
| `YAG_MAX_INFERENCE_PER_KEY` | `0` | Per-credential in-flight inference limit (0 disabled; max 32). |
| `YAG_INFERENCE_QUEUE_WAIT_MS` | `0` | FIFO queue timeout in ms (max 60000; max 24 waiting). |
| `YAG_MAX_BODY_BYTES` | `1048576` | Incoming request body limit (65536..8388608); LAN profile defaults to 4 MiB. |
| `YAG_MODEL_CAPABILITIES` | empty | JSON array (≤32) of `{model,features,context_window?}`. Features: streaming, function_tools, json_schema, reasoning, vision, audio. Operator assertions only, not probed. |
| `YAG_ENFORCE_MODEL_CAPABILITIES` | `0` | Opt-in (`1`) early HTTP 422 rejection if a declared model lacks requested tools, streaming, reasoning or JSON schema; unknown models are not presumed compatible. |
| `YAG_FALLBACK_TO_DEFAULT` | `0` | Opt-in (`1`) retry on DNS or connection errors only, before an upstream HTTP response; never on timeouts or HTTP errors. |
| `YAG_CIRCUIT_THRESHOLD` | `0` | 0 disables the circuit breaker; 1–20 upstream failures trip it for routed models. |
| `YAG_CIRCUIT_COOLDOWN_SECONDS` | `30` | Cooldown for a tripped route, 1–3600. One half-open request probes recovery. |
| `YAG_TRACE_ROUTES` | `0` | Opt-in (`1`) privacy-conscious route category diagnostics; does not log query values, prompts or credentials. |
| `YAG_TRACE_ANTHROPIC_SHAPE` | `0` | Opt-in (`1`) log allowlisted protocol fields and block categories on rejected Messages inputs, not prompt contents; use only for local diagnostics. |
| `YAG_TIMEOUT` | `120` | Total upstream timeout, 1–3600 s. Connect timeout: 10 s. |
| `YAG_HEADER_DEADLINE_SECONDS` | `10` | Monotonic deadline for incoming HTTP headers; 1–300. |
| `YAG_BODY_DEADLINE_SECONDS` | `30` | Monotonic deadline for HTTP request bodies; 1–3600. |
| `YAG_ASSETS` | found automatically | Path to the compiled Console assets. |

Multi-backend routing — secrets by reference, never inline:

```sh
export YAG_ROUTE_KEY='YOUR_SECOND_BACKEND_SECRET'
export YAG_MODEL_ROUTES='[{"model":"my-other-model","url":"http://127.0.0.1:9000/v1","key_env":"YAG_ROUTE_KEY"}]'
```

Routes are called by model ID. `GET /api/routes` lists them without leaking addresses
or secrets. `GET /v1/models` merges default-upstream discovery with static route IDs;
these entries do not guarantee backend capability. `YAG_FALLBACK_TO_DEFAULT=1` retries
only failed connection setup for mapped models; requests that received an HTTP response
or timed out are never transparently replayed.

SIGINT/SIGTERM drain in-flight workers before libcurl cleanup. The listener supports authenticated `Expect: 100-continue`, rejects invalid header names and serves Console assets without following symlinks. These hardening changes do **not** constitute a security audit.

Provider operations are visible through `/api/providers/status`. Token counters include **only usage actually reported by upstream Chat responses**, not estimates. Counters are in memory and reset at restart; a large stream may exceed the bounded usage observer and therefore not contribute tokens. Circuit breaker outcomes are passive: an HTTP `/models` probe or capability declaration does not certify tool calling or inference.

The default frontend exposes a model capability registry and per-provider operations summary. For production use, configure scopes, token rotation via your service manager, and a TLS reverse proxy. Static scopes cannot revoke live keys without restarting the gateway.

## Security & threat model

Read this before exposing anything to a network you don't fully control.

- **Keys live in the environment or a private file.** Use your service manager's restricted secret
  provisioning and account permissions. Environment variables can be visible to
  privileged users or via process inspection. Rotating the primary key = restart.
- **Extra keys ≠ accounts.** Each key has a scope, a request count and a rate limit. Keys issued
  from the Console can be revoked at once; those in `YAG_EXTRA_API_KEYS` need a restart.
- **What doesn't exist:** encrypted secret store, unauthenticated connection-level
  rate limiting, TLS server, CORS configuration, full security audit logging, request history.
- **Administration** (`/api/admin/*`) requires the primary key and is meant for the Host computer;
  the LAN proxy blocks it.
- **Public surface:** `/health` and Console assets only. Everything under `/v1/*`
  and `/api/*` requires the key.
- **Hard caps:** 1 MiB request bodies by default (8 MiB at most), 16 KiB headers, 32 concurrent connections,
  HTTP/1.x with connection close after each request, no chunked request bodies.
- **Networking:** localhost by default; LAN binding is explicit and emits a warning.
  Plain HTTP exposes your keys and your traffic. For anything remote: terminate TLS
  at a trusted reverse proxy, firewall the host, and independently assess this
  experimental server. **Wi-Fi membership is not authentication.** Native TLS and
  hardened network-facing operation are not implemented.

## Docs

- [Changelog](CHANGELOG.md)
- [Real-model qualification](docs/integrations/live-model.md)
- [Isolated YAG real-backend probe](docs/integrations/real-model.md)
- [Docker / Compose deployment](docs/deployment/docker.md)
- [Release packages and verification](docs/deployment/releases.md)
- [First-release acceptance](docs/operations/first-release.md)
- [Integration notes](docs/integrations/README.md)
- [Codex setup](docs/integrations/codex.md)
- [Claude Code setup](docs/integrations/claude-code.md)
- [Architecture, scope & status](docs/architecture/STATUS.md)

---

<div align="center">

**YAG doesn't think. It decides who gets to ask.**

</div>
