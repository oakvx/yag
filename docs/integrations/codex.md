# Codex

Codex works with a local model through YAG's Responses API adapter: text,
reasoning, images and function tools, with streaming.

## Set up

1. Choose a model with **tool support** and a context of at least 32,768 tokens.
   Codex sends about 9,000 tokens of instructions and tool definitions before your
   first word. With Ollama, set `OLLAMA_CONTEXT_LENGTH=65536` for the Ollama server;
   its default can be as low as 4,096 on computers with little VRAM.
2. Copy the settings from the Console's **Connect an app** page into
   `~/.codex/config.toml`, or adapt these:

```toml
model = "YOUR_MODEL_ID"
model_provider = "yag"
model_context_window = 65536   # the context of your server
web_search = "disabled"        # YAG has no server-side web search
check_for_update_on_startup = false   # works without internet

[model_providers.yag]
name = "YAG"
base_url = "http://127.0.0.1:8080/v1"
wire_api = "responses"
env_key = "YAG_API_KEY"
```

3. Export the YAG key and start Codex:

```sh
export YAG_API_KEY="$(sed -n 's/^YAG_API_KEY=//p' ~/.config/yag/yag.env)"
codex
```

Codex warns that it has no metadata for a local model. This is expected. The
[Codex configuration reference](https://developers.openai.com/codex/config-reference)
describes every setting. Provider settings belong in the user configuration, not in a
project file.

## What to expect

- The first answer is slow on a CPU or a small GPU, because the server must read all
  instructions.
- Reasoning models can think for a long time. Lower `model_reasoning_effort`, or set it
  to `"none"` if your model and server support that.
- Very small models often produce invalid tool arguments. Codex reports these as tool
  errors; they are not gateway errors.
- Stored responses, `previous_response_id` and server-side tools are refused with a clear
  error. YAG never executes tools; Codex runs them in its own sandbox.

## Tested

With Codex 0.180.0, a complete shell-tool cycle passed with a real model (Qwen3 0.6B on
Ollama, CPU only, reasoning off) when the prompt named the exact tool arguments. With a
free-form prompt, the same small model added invalid arguments and Codex refused the call.
Text and tool cycles also pass with the deterministic mock server used in CI. This shows
that the protocol works, not that a given model writes good code.

To repeat the mock test:

```sh
npm install --prefix /tmp/yag-codex --no-save @openai/codex@0.180.0
python3 tests/codex_probe.py --host ./build/yag --binary /tmp/yag-codex/node_modules/.bin/codex
python3 tests/codex_probe.py --host ./build/yag --binary /tmp/yag-codex/node_modules/.bin/codex --tool-cycle
```
