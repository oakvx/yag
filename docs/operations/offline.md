# Working without internet

YAG needs no account, no license check and no connection of its own. It contacts only
the model servers that you configure. The Console contains its fonts, icons and this
manual, and never loads anything from another address.

## What needs a connection

| Step | Internet |
| --- | --- |
| Chat with a model on this computer or on your network | No |
| Claude Code, Codex and other apps through YAG | No |
| Keys, servers, statistics and this manual | No |
| Import a model from a file | No |
| Download a model from the Ollama library | Yes, once |
| Install or update YAG | Only to get the archive |
| A model marked **Internet** in the Console | Yes, always |

## Install on a computer without internet

On a connected computer, download the archive for Linux and `SHA256SUMS` from the
releases page. Copy both to the other computer, check them and install:

```sh
sha256sum --check --ignore-missing SHA256SUMS
tar xzf yag-linux-x86_64.tar.gz
cd yag-linux-x86_64 && ./install.sh
```

The archive already contains the Console. It needs glibc and libcurl 4 from the Linux
distribution, which desktop systems normally include.

## Add a model from a GGUF file

Bring the `.gguf` file on a USB drive or over your network. In its folder:

```sh
echo 'FROM ./my-model.gguf' > Modelfile
ollama create my-model -f Modelfile
```

The model appears in the Console within 15 seconds. Tools and images work only if the
file contains the template and the parts for them; the **Models** page shows what Ollama
recognized.

## Copy models from another computer

Ollama's models folder can be copied as it is. It is `~/.ollama/models` for a personal
installation and `/usr/share/ollama/.ollama/models` for the Linux service, whose files
must belong to the `ollama` user.

```sh
# computer with internet
ollama pull qwen3:8b
tar -C ~/.ollama -cf ollama-models.tar models

# YAG computer, with Ollama stopped
tar -C ~/.ollama -xf ollama-models.tar
```

## Keep everything local

- Ollama can also offer cloud models, which it forwards to its own service. Start it with
  `OLLAMA_NO_CLOUD=1` to refuse them. Without that setting, the Console marks them
  **Internet** and asks before it sends a chat.
- For Claude Code, set `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`. It stops updates,
  error reports and statistics.
- For Codex, set `check_for_update_on_startup = false` and `web_search = "disabled"`.
- A server on your own computer can still forward requests elsewhere. YAG shows where it
  sends a message, not what that server does with it. Use a firewall if you need a
  guarantee.

## Where your chats are

A chat lives in the browser tab and disappears with it. **Save chats in this browser**
keeps chats in that browser, without encryption, so do not use it on a shared account.
**Back up chats** writes them to a file, which you can restore in another browser. YAG
itself counts requests and tokens and never stores their content.

## Tested

The Host, the Console in Chromium, Ollama, Codex 0.180.0 and Claude Code 2.1.358 were run
on Linux with no network interface except loopback. The models came from a GGUF file and
from a copied folder.
