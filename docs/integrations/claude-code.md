# Claude Code

Claude Code works with a local model through YAG's Anthropic Messages adapter:
text, reasoning, images, function tools and token usage, with streaming.

## Set up

1. Choose a model with **tool support** and give it a **large context**. Claude Code
   sends up to about 20,000 tokens of instructions and tool definitions before your
   first word, so 32,768 tokens is the practical minimum and 65,536 or more is better.
   With Ollama, set `OLLAMA_CONTEXT_LENGTH=65536` for the Ollama server; its default
   can be as low as 4,096 on computers with little VRAM.
2. Copy the settings from the Console's **Connect an app** page, or adapt these:

```sh
export ANTHROPIC_BASE_URL='http://127.0.0.1:8080'   # no /v1 at the end
export ANTHROPIC_AUTH_TOKEN='your-yag-api-key'      # the YAG key, not a provider key
export ANTHROPIC_MODEL='YOUR_MODEL_ID'
export ANTHROPIC_DEFAULT_OPUS_MODEL='YOUR_MODEL_ID'
export ANTHROPIC_DEFAULT_SONNET_MODEL='YOUR_MODEL_ID'
export ANTHROPIC_DEFAULT_HAIKU_MODEL='YOUR_MODEL_ID'
export CLAUDE_CODE_MAX_CONTEXT_TOKENS=65536         # the context of your server
export CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1   # works without internet
claude
```

Without `CLAUDE_CODE_MAX_CONTEXT_TOKENS`, Claude Code assumes that an unknown model
has a context of 1,000,000 tokens and does not shorten long conversations in time.

## What to expect

- The first request of a session is refused up to three times within milliseconds.
  Claude Code first tries features that need Anthropic's servers, then continues with
  the standard format. No inference is started for the refused attempts.
- The first answer is slow on a CPU or a small GPU, because the server must read all
  instructions. Later answers reuse that work if the server caches prompts.
- Very small models understand the protocol but often pick the wrong tool.

| Message | Meaning |
| --- | --- |
| `prompt is too long` | The conversation exceeds the server's context. Increase it or run `/compact`. |
| `does not support tools` | Choose a model with tool support. |
| `Inference backend rejected the credential configured in YAG` | Check `YAG_UPSTREAM_KEY`. |
| HTTP 413 | Increase `YAG_MAX_BODY_BYTES` (at most 8388608). |

## How requests are translated

- `thinking` and `output_config.effort` become Chat `reasoning_effort`; disabled
  thinking becomes `none`. If a model rejects the setting, YAG retries once without it.
  Token budgets cannot be enforced.
- Reasoning returned by the model is shown as thinking when the client asks for it. It
  carries no signature and is not sent back to the model.
- Images are forwarded as Chat image parts (PNG, JPEG, GIF, WebP or an HTTPS URL).
- `cache_control` is accepted but has no effect; caching depends on the server.
- Tool search, server-side tools such as web search, token counting and unknown fields
  are refused with a clear error instead of being dropped.
- YAG never executes tools. Claude Code runs them on your computer.

## Tested

With Claude Code 2.1.358, a complete Read-tool cycle passed with a real model (Qwen3 0.6B
on llama.cpp, CPU only) and with the deterministic mock server used in CI. This shows that the
protocol works, not that a given model writes good code. To repeat the mock test:

```sh
python3 tests/claude_probe.py --host ./build/yag
python3 tests/claude_probe.py --host ./build/yag --tool-cycle
```

To diagnose a refused request, set `YAG_TRACE_ANTHROPIC_SHAPE=1` on a local instance. It
logs known field names and block types, never prompts or credentials.
