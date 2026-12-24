# Changelog

## Unreleased

### Added

- **A logo:** a sealed envelope whose seam is a Y, for the apps, the installer and the website. The
  files and the rules are in [`brand/`](brand/README.md).
- **Desktop lists every address it has contacted** since you opened it, and why.
- **Desktop accepts text files and pictures**, from the paper clip, dropped or pasted. Pictures are made
  smaller and lose the place and the camera that a photo can carry.
- Desktop shows how a model reasoned and how fast it answered, lets you change an earlier message, and
  copy or repeat an answer. It also shows tables, quotes and all levels of headings.
- **Desktop in Italian**, chosen from the language of the system or in Preferences, with light or dark
  colours and three sizes of text.

### Changed

- **New Desktop interface.** The line at the top is the path of your message: you, your YAG, the
  model. A new chat and every message you send take the colour of the place they go to. One page to
  connect replaces the three-step assistant, and Preferences is a page too.
- Desktop remembers the instructions, the creativity and the longest answer that you set.
- Moving to a model that may leave your network starts a new chat, so earlier messages do not follow.

### Fixed

- Desktop could lose a saved chat when one answer was longer than 32,768 characters, and refused to
  send such a chat again.
- Turning off saved chats in Desktop, or deleting them all, now erases the files that held them. Before,
  the text stayed readable inside the storage of the web view.
- The Windows icon has a drawing for each small size instead of one large picture.

## v0.1.0-rc.3 — 2026-12-24

The first candidate meant to be installed and used, not only evaluated.

### Added

- **Installer.** The Linux archive contains `install.sh`: per-user installation without
  root, updates that keep your settings, a systemd user service and `--uninstall`.
- **`yag init`** finds Ollama, LM Studio, llama.cpp or another local server and writes a
  private configuration with a random key. `yag --check` tests the backend. `--config`,
  `--version` and `--help` are new.
- **Reasoning** from local models is passed on to Codex, Claude Code and the Console.
- **Images** work through the Responses and Anthropic Messages APIs.
- **New Console,** built around the chat. It accepts text files and images, shows reasoning
  and speed, and lets you stop, edit, retry, export and back up. Chats are saved in the
  browser only if you ask.
- **Every model shows where messages go:** this computer, your network or the internet.
  Ollama's cloud models count as internet although Ollama answers locally, and the Console
  asks before it sends anything there.
- **Works without internet.** Fonts, icons and the manual are part of the Console. It can
  explain how to add a model from a GGUF file or from another computer. See
  [Working without internet](docs/operations/offline.md).
- **Connect an app** writes the settings for Claude Code, Codex, Python, curl and other
  apps, and creates a separate key for each.
- Desktop shows when a model is still reasoning.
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
- A refused request with a large body, such as one with too many images, now receives the
  reason instead of a broken connection.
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
