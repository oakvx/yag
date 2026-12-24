# YAG Desktop

A small native app for Windows, macOS and Linux that chats with the models of **your** YAG.
It runs no model itself and needs nothing else on this computer.

![YAG Desktop: a conversation with a model that stays on the same computer](../docs/assets/desktop.png)

The line at the top is the path of your message: you, your YAG, the model. Green means that it
stays with your YAG, orange that it leaves your network or that YAG cannot tell. A new chat takes
the same colour, and so does every message you send:

![A new chat: an open envelope over the words "What you write stays on this computer"](../docs/assets/desktop-new-chat.png)

The app is in English and Italian and follows the language of your system.

## What it does, and does not do, on its own

- **Contacts nothing until you ask.** There are no analytics and no account. Preferences lists every
  address the app has contacted since you opened it, with the reason.
- **Forgets the key when you close it.** The key is only in memory, never in a file or a log. Only
  the address of your YAG is remembered.
- **Saves no chat unless you turn it on.** Saved chats stay on this computer, up to 40, **without
  encryption**. They include the text of attached files, but only the names of pictures. Turning the setting off, or **Delete all chats**, also erases the files that held
  them. Deleting a single chat can leave traces in those files until the space is used again.
- **Asks before anything leaves your network.** A model on the internet, or one whose place YAG
  cannot tell, gets your first message only after a yes. The yes lasts until you disconnect. Moving
  to such a model starts a new chat, so earlier messages do not follow.
- **Cleans pictures before sending them.** The app draws each picture again as a smaller JPEG, without
  the place, date and camera that a photo can carry.
- **Never skips the certificate check.** Plain `http://` works only for this computer.

The fonts and icons are part of the app, so it also works without internet.

## Connect

1. On the computer that runs YAG, have at least one model installed. For access from other computers,
   follow [the LAN guide](../docs/deployment/lan-hub.md).
2. Open YAG Desktop and enter the address and the key.
   - **YAG on this computer:** press **This computer**. The key is the value of `YAG_API_KEY`, in
     `~/.config/yag/yag.env` after a normal installation.
   - **YAG on another computer:** use its `https://` address and a key of your own with the
     **inference+models** scope. Install its certificate on this computer first; export it with
     `python scripts/lan.py ca`. Never copy the private key of the certificate authority.
3. Write.

**Find on my network** looks for a YAG that its owner announces. It never connects by itself: you
still need the key and a trusted certificate. To announce yours, run this on the computer with YAG:

```sh
python -m pip install zeroconf
python scripts/mdns_advertise.py --lan-ip 192.168.1.50 --name Colibri --port 443
```

It publishes the address and the name, not keys or models.

## Use it

| To do this | Do this |
|---|---|
| Choose a model | Press its name at the top, or `Ctrl+K` (`Cmd+K` on macOS), type and press Enter |
| Keep a model at the top of the list | Press its star, up to 20 for each YAG |
| Start a chat | `Ctrl+N` |
| Attach text files or pictures | Press the paper clip, drop them on the window or paste them. Up to 10, 256 KiB for each text file. Pictures need a model that can see them |
| Change an earlier message | Point at it and press the pencil. What follows it is replaced |
| Read how the model reasoned | Press **How it got there** above the answer |
| Open Preferences | `Ctrl+,` |
| New line in a message | `Shift+Enter` |
| Stop an answer | Press the square or `Esc`. What already arrived stays |
| Copy the whole chat as Markdown | Press the icon at the top right |

Preferences also has instructions for every chat, creativity (the temperature), the longest answer,
light or dark colours, the language and the size of the text. They are remembered on this computer.
Not every model follows the first three.

## Use these models in other apps

**Preferences, Open local address** gives an OpenAI-compatible address that only programs on this
computer can reach, with its own key:

```text
Address: http://127.0.0.1:49152/v1
Key:     yag-relay-<new-random-token>
Model:   a name from the list in the app
```

The port and the key change every time. The address closes when you close the app or disconnect. It
answers `GET /v1/models` and `POST /v1/chat/completions`, also with streaming. For Responses,
embeddings or Anthropic Messages, connect the other app directly to YAG.

Only models that stay with your YAG are included. To include the others, turn on the option and
confirm; it turns off again when you close the address. The list is taken when you open the address,
so open it again after you add a model. Requests from pages in a browser are refused.

This does not protect you from malicious programs on the same computer.

## What "stays" means

YAG Host works out where each model runs from its own configuration; the app only shows the result.
"Stays on" means that every server configured for that model is on the same computer as YAG, and that
its name is not one of Ollama's cloud models. **YAG cannot see whether a local program forwards your
messages elsewhere.** Hosts too old to report the place count as "may leave your network", and so do
models with a dedicated provider.

## Install and update

Download the package for your system from the [releases](https://github.com/oakvx/yag/releases). On
Windows the installer is in Italian or English and needs no administrator rights. **The packages are
not signed yet**, so Windows and macOS show a warning.

**Preferences, Check now** asks GitHub for a newer version, including weekly and candidate releases.
**Look for updates when the app starts** does the same at every start and is off by default. GitHub
sees your IP address; no key, model or chat is sent.

**Download** checks the file against the published SHA-256 checksums and saves it in Downloads,
without replacing files. It never starts an installer. A checksum published next to the file does not
prove who made it; for that, run `gh attestation verify <package> --repo oakvx/yag`.

## Develop

You need Node.js 22, Rust and the [Tauri 2 prerequisites](https://v2.tauri.app/start/prerequisites/).

```sh
cd desktop
npm install
npm run dev
```

| Command | What it does |
|---|---|
| `npm run check` | Syntax and unit tests |
| `npm run check:browser` | Opens the page in Chrome or Chromium and checks the promises above |
| `cargo test --manifest-path src-tauri/Cargo.toml` | Native tests |
| `npm run icons` | Draws the icons and the installer images from [`brand/`](../brand/README.md) |
| `npm run build` | Packages the app |

The page in `ui/` is plain HTML, CSS and JavaScript with no network, file or shell access: its
security policy allows only its own files. The Rust side makes every request, uses only
`GET /v1/models` and `POST /v1/chat/completions`, keeps the certificate check on and does not follow
redirects. Answers become page elements one by one, never HTML.

The page is written in English. `ui/strings.js` has the translations, and `npm run check` fails if a
sentence has none.
