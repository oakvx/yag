# Changelog

## Unreleased — next candidate: v0.1.0-rc.3

The first candidate meant to be installed and used, not only evaluated.

### Added

- **Installer.** The Linux archive contains `install.sh`: per-user installation without
  root, updates that keep your settings, a systemd user service and `--uninstall`.
- **`yag init`** finds Ollama, LM Studio, llama.cpp or another local server and writes a
  private configuration with a random key. `yag --check` tests the backend. `--config`,
  `--version` and `--help` are new.
- **Reasoning** from local models is passed on to Codex, Claude Code and the Playground.
- **Images** work through the Responses and Anthropic Messages APIs.
- **Console:** copy-ready settings for Claude Code and Codex, visible reasoning, and the
  Host version. Desktop shows when a model is still reasoning.
- `/api/status` reports the version. `/api/capabilities` reports `image_input`, which
  replaces `multimodal`.
- Reviewed model runs, encrypted provider aliases for Docker and durable request quotas
  for dedicated providers.

### Fixed

- Codex and Claude Code failed with real local models: Responses returned HTTP 502 as soon
  as a model produced reasoning, and Claude Code requests were refused with HTTP 400.
- Claude Code now receives token usage and Anthropic error types, so it can shorten long
  conversations. Slow answers no longer look like a dead connection.
- Models without reasoning support no longer fail when a client asks for it.
- `GET /v1/models/{id}` accepts encoded names such as `qwen3%3A8b`.
- A memory leak while translating Anthropic streams.
- The Console is found when YAG is started from another directory.
- Weekly releases are no longer lost when GitHub has no free macOS runner.
- Website navigation and search on GitHub Pages.

### Changed

- Unknown command-line arguments are an error instead of being ignored.
- Console: React 19, Vite 8 and TypeScript 7. Building it needs Node 20.19 or later.

### Known limits

- Tested with one small real model on a CPU, through Ollama and llama.cpp. Larger models,
  GPUs and the Colibri machine are not yet qualified.
- Desktop installers are not signed; Windows and macOS show a warning.
- No independent security audit. Use YAG on your computer or a trusted LAN only.

## v0.1.0-rc.2 — 2026-11-15

First public candidate: Host, Console, Desktop for Windows, macOS and Linux, LAN server
with HTTPS, client keys, Ollama management, provider pools and signed build provenance.
