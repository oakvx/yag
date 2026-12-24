# YAG brand

The logo is a **sealed envelope whose seam is a Y**. An envelope carries a message and keeps
it closed, which is what YAG does between your apps and your models.

| File | Use |
|---|---|
| `logo.svg`, `logo-dark.svg` | Symbol and name, on light and on dark backgrounds |
| `mark.svg`, `mark-dark.svg` | Symbol alone |
| `mark-mono.svg` | One colour, taken from the text around it |
| `app-icon.svg` | App icon from 64 px up |
| `app-icon-small.svg` | App icon under 64 px and favicon: the symbol fills more of the tile |
| [`public/social-preview.png`](../public/social-preview.png) | Picture for links to the project, 1280 × 640 |

Give the logo free space at least as wide as one half of the envelope. Do not show it under
16 px, tilt it, outline it or change its colours; when only one colour is possible, use
`mark-mono.svg`.

## Colour

Colour has one job: it says **where a message goes**. Everything else is neutral.

| Meaning | Light | Dark |
|---|---|---|
| Stays with your YAG | `#0f7048` | `#4fcf94` |
| The same, as a background | `#e4f2ea` | `#1f332a` |
| Your network (Console) | `#1f5fc0` | `#82b1ff` |
| Leaves, or may leave, your network | `#b04a00` | `#ffa45c` |
| The same, as a background | `#fdeedf` | `#3b2a1d` |
| Error or deletion | `#b3202c` | `#ff8d92` |
| Text | `#14181c` | `#eef2f4` |
| Secondary text | `#55606a` | `#a9b5be` |
| Page | `#ffffff` | `#1d2226` |
| Side | `#eef1f3` | `#161a1d` |

Never use colour alone: a globe, a question mark or words say the same thing.

## The open envelope

Desktop opens the envelope and puts a letter in it: on the page to connect, and in a new chat, where
the letter fills up while you write. The flap moves while you wait for an answer. Use it large, at
least 100 px wide, for a moment like these. It never replaces the logo.

## Type

[Atkinson Hyperlegible Next](https://github.com/googlefonts/atkinson-hyperlegible-next) for text
and Atkinson Hyperlegible Mono for code, both under the SIL Open Font License. They ship with the
apps, so no page asks a font server for them. The letters in the logo are outlines and need no font.

## Words

- Say where data goes, with the name of the place: "What you write stays on 192.168.1.50."
- Promise only what the program checks. If YAG cannot tell, say so.
- Name buttons after what they do: "Delete all chats", not "OK".
- No slogans, no capitals for emphasis, no exclamation marks.

## Where it is used

`desktop/scripts/generate-icons.mjs` draws every Desktop icon and installer image from these
files. The Console, the website and the Desktop page contain a copy of the two paths in `mark.svg`,
and `desktop/tests/brand.test.cjs` fails if one of them differs.
