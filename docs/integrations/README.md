# Integrations

## Ollama on Colibri

For a single local AI exposed to multiple IDEs, scripts and automations,
follow the [Colibri / Ollama universal gateway guide](ollama-colibri.md).
YAG accepts OpenAI-compatible Chat, legacy Completions and Embeddings requests
in addition to its bounded Responses and Anthropic adapters. Use a separate
embedding-capable model for RAG workloads; chat models are not necessarily
embedding models.

## OpenAI-compatible applications

Set the SDK base URL to `http://127.0.0.1:8080/v1` (or the URL of your TLS-protected reverse proxy), set its API key to `YAG_API_KEY`, and choose a model ID returned by `GET /v1/models`. This is a Chat Completions proxy; support for individual request parameters, streaming and tool calls depends on the upstream.

Example using the Python OpenAI SDK, installed separately:

```python
import os
from openai import OpenAI

client = OpenAI(base_url="http://127.0.0.1:8080/v1", api_key=os.environ["YAG_API_KEY"])
result = client.chat.completions.create(
    model="YOUR_MODEL_ID", messages=[{"role": "user", "content": "Hello"}]
)
print(result.choices[0].message.content)
```

The Console's **Connect an app** page writes this example, and one for curl, with your address and model. Never put a real key into a committed example.

## Anthropic Messages

YAG supports streaming and non-streaming requests to `POST /v1/messages` with either `Authorization: Bearer <YAG_API_KEY>` or `x-api-key: <YAG_API_KEY>`. The key authenticates to YAG, not the inference provider. Both headers together are rejected. The adapter supports text, reasoning, images, function tools, tool-result replay and token usage. Token counting and server-side tools are not supported.

For example, when a supported upstream model is running:

```sh
curl http://127.0.0.1:8080/v1/messages \
  -H "Authorization: Bearer $YAG_API_KEY" \
  -H 'Content-Type: application/json' \
  -d '{"model":"YOUR_MODEL_ID","max_tokens":128,"messages":[{"role":"user","content":"Hello"}]}'
```

Claude Code may authenticate with `ANTHROPIC_AUTH_TOKEN` (sent as `Authorization: Bearer`) or `ANTHROPIC_API_KEY` (`x-api-key`); both values must be YAG gateway keys. The non-streaming backend must return a single assistant text choice with prompt and completion token counts. The adapter rejects unsupported request and response types instead of silently discarding tool calls.

## Real-model validation

Run the [opt-in real-model qualification script](live-model.md) or the [isolated-host probe](real-model.md) against a running YAG gateway and a model you control. Text, SSE and tool-result replay can be checked individually; no real-model checks are executed in the default CI.

## Codex and Claude Code

Setup, limits and tested versions: [Codex](codex.md) and [Claude Code](claude-code.md). The Console's **Connect an app** page shows both configurations with your address and model, and can create a separate key for each app.

## HTTP request interoperability

Use a single bearer Authorization header for OpenAI-compatible endpoints.
For Anthropic Messages endpoints, either bearer Authorization or X-API-Key
may be used, but not both on the same request. HTTP/1.x request-line tokens
must be separated by exactly one ASCII space; avoid injecting control bytes
or duplicate Host headers from custom SDK transports.
