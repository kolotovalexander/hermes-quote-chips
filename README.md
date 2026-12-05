# Hermes Quote Chips

Quote passages from a Hermes Desktop conversation, add a short comment to each, and send them together with your next message. Quotes wait as small chips above the composer, per chat, until you send or remove them.

> Earlier local builds used the ids `quote-ask` and `quote-chips`. If you used one, the installer retires the old copy and the plugin carries your stored chips over once (see [Migration](#migration-from-earlier-ids)).

<!-- SCREENSHOT: docs/media/pill.png (selection pill). GIF: docs/media/demo.gif (select, comment, quote, send). Full capture list is in the release notes. -->

## What it does

1. Select text in a chat message. A small pill appears next to the selection with a comment field, quick replies (Yes / No / Tell me more), **Quote**, and close.
2. **Quote** turns the selection into a chip in the composer's top slot: the quoted text and your comment on one line, with edit (pencil) and remove (x). Hover a chip to highlight the passage in the chat; click it to scroll to the passage.
3. Press Enter as usual. The quotes are put in front of your message, then your text.

Chips are kept per chat, so you can collect passages across a long conversation and come back to them. With nothing typed, the host's own Send button and Enter send the quotes on their own (see [How quotes-only send works](#how-quotes-only-send-works)). The command palette (Cmd+K) has "Quote selection" for a keyboard-only flow.

### How quotes-only send works

Hermes enables Send and Enter only for a draft with text or attachments, and runs composer middleware only for those. So while quotes wait and the draft is empty, the plugin keeps one invisible character (U+2060 word joiner) in the draft. Send and Enter then work natively, and the composer middleware removes the character and puts the quotes in front. The character disappears when the quotes are sent or removed, or while the agent is busy. If it is deleted by hand, Enter in the empty composer still sends the quotes (the plugin takes that Enter over), so nothing is lost.

### What is sent

```
│ quoted text (every line gets the bar)
your comment on it

│ another quote

your typed message
```

The selection is turned into plain text lines: paragraphs separated by a blank line, list items as `• ` or their numbers, code blocks with their lines kept, links as their text. The `│ ` bar is used instead of Markdown `>` because user bubbles in Hermes Desktop render plain text. At most 16,000 characters of quotes go into one message; your typed text is never cut.

**Context references are neutralized.** Hermes expands `@file:`, `@folder:`, `@git:`, `@url:`, `@diff`, `@staged` and plugin prefixes such as `@session:` in an outgoing message. Text you merely quoted from the chat (and the comment on it) should not trigger that, so Hermes Quote Chips inserts an invisible zero-width joiner after the `@` of those patterns. The text looks the same; Hermes no longer treats it as a reference. What you type yourself is left alone.

## Install

From the Hermes plugin catalog (once the entry is merged):

```sh
hermes plugins install hermes-quote-chips
```

From Git (Desktop: Capabilities > Plugins > Install from Git, or the CLI):

```sh
hermes plugins install kolotovalexander/hermes-quote-chips
```

Manually, from a checkout of this package (copies `desktop/plugin.js` to `~/.hermes/desktop-plugins/hermes-quote-chips/`, backs up an earlier copy, and moves any old `quote-ask` install aside):

```sh
./install.sh              # install / update
./install.sh --uninstall  # remove
```

Desktop plugins start disabled until you switch them on in Capabilities > Plugins. The app hot-reloads the plugin; if it does not, use Cmd+K > Reload desktop plugins.

Requires Hermes `>=0.23.2`.

## What the plugin reads, writes and stores

Disclosure for reviewers and users:

- **Reads:** the text selection inside chat messages (`window.getSelection()` and its rectangle); the documented `data-chat-surface` / `data-composer-target` attributes (and `data-floating-composer-target` while the composer is popped out), read only, to know which chat or split-view tile a selection belongs to. Selections inside text fields are ignored.
- **Writes:** while quotes wait and your draft is empty, one invisible word joiner in the draft (`host.composer.setDraft`), so the host's Send works; it is removed on send. At send time a composer middleware (and, for busy-agent sends, `host.composer.submit`) puts the quotes in front of your message. It adds one element of its own (the pill) to `document.body` and removes it on unload, and it draws highlights with the CSS Custom Highlight API under its own names (`hermes-quote-chips`, `hermes-quote-chips-kept`).
- **Stores:** your quotes and comments in the plugin's own storage (`ctx.storage`, which is the app's local storage under `hermes.plugin.hermes-quote-chips.*`), per chat, for up to 7 days (24 hours for an unsaved new draft), then pruned. Nothing leaves your machine.
- **Clipboard:** not touched. The one exception is your own Cmd+C inside the pill's comment field while nothing is selected there: it copies the quoted text.
- **Network, model calls, shell, credentials, telemetry:** none.
- **One-time read of the former id's keys:** see Migration below.

## Usage notes

- Comment field: Enter adds the quote, Shift+Enter inserts a newline, Escape closes the pill.
- Chip: pencil edits the comment, x removes the quote. Up to four chips show at once; more scroll.
- Kept quotes get a soft neutral highlight in the chat; hovering or clicking a chip uses the accent highlight.
- If the agent is busy, a plain Enter in the composer with quotes waiting goes through `host.composer.submit` so the quotes are not lost; your busy-send mode (steer or queue) is respected. Slash commands are never taken over.
- Chips are cleared when the agent accepts the turn (`message.start`), not when the send is attempted, so a refused send keeps them.
- If the stored id of a chat changes (context compression), its chips move along after a short check.
- The interface follows the app language: en, zh, zh-hant, ja, ar, ru, fr, de, es, af, ga, hu, it, ko, pt, tr, uk. A missing string falls back to English.

## Known limits

- Chips of a brand-new, not yet saved draft live under a temporary scope. They are kept for 24 hours but are not moved to the chat once it gets an id.
- A send made while the agent is busy goes through `host.composer.submit`, which cannot carry draft attachments. Attachments stay in the composer.
- The invisible character takes one extra Backspace / arrow key press to pass; it is put back at once if you delete it.
- Putting it into the draft moves the caret to the composer, so it is only done on your own actions (adding or removing a chip, focusing or typing in the composer), never in the background.

## Migration from earlier ids

Chips saved under the earlier ids `quote-ask` and `quote-chips` live under `hermes.plugin.quote-ask.*` and `hermes.plugin.quote-chips.*` in the app's local storage. The SDK gives a plugin no access to another plugin's storage, so on first load hermes-quote-chips reads exactly those keys directly once, copies them into its own storage, deletes the old keys, and records that it did. That is the only place the plugin touches `localStorage` itself. Chips of an unsaved draft come along but keep the limits above.

`./install.sh` moves an existing `~/.hermes/desktop-plugins/quote-ask/` or `~/.hermes/desktop-plugins/quote-chips/` into `~/.hermes/desktop-plugins/.backups/` so two copies do not run side by side. Disable or remove the old entry in Capabilities > Plugins if it is still listed.

## How it compares

Several catalog plugins also work with selected text. As described in their catalog entries:

| Plugin | What it does |
|---|---|
| `quote-ask` (freefate258) | Pill on a selection; puts a Markdown quote into the composer draft, or copies it. Nothing persisted. |
| `hermes-quote-to-chat` | Add-to-chat button; removable quote cards above the composer, scoped per chat, in memory; Markdown blockquotes on send. |
| `hermes-action-bar` | Selection bar with Reply, Ask, Explain, Summarize, Fact-check, Copy; reply cards with one comment each; answer cards use a model call. |
| `quote-selection` (00cyre) | Selected passages with optional comments kept in a pill above the reply box; Markdown quotes on send; Enter with nothing typed sends them alone. In memory. |

Hermes Quote Chips overlaps with these on the basic idea. What it adds: chips that persist per chat across restarts (7 days); highlighting the passage in the chat on hover and scroll-to-source on click, including a soft highlight for quotes already kept; a plain-text `│` format that matches how user bubbles render; neutralized context references in quoted text; quick replies in the pill; and 17 interface languages. It makes no model calls and no network calls.

## Development

```sh
node --test                 # unit tests, no dependencies
tests/validate.sh           # hermes plugins validate on the real package layout
```

Layout: `plugin.yaml` (manifest) at the package root and the plugin in `desktop/plugin.js`, the shape Install from Git and the catalog expect. The plugin uses only `@hermes/plugin-sdk`, `react` and its own DOM element; there is no build step.

Design notes:

- The chips are the single source of truth. The draft only ever holds the invisible marker (no quote text), so there is no find-and-replace of quote blocks and no desync when you edit the input.
- SDK surfaces only: `COMPOSER_AREAS.top` (chips), `COMPOSER_AREAS.middleware` (compose on send), `PALETTE_AREA`, `host.composer.focus` / `submit`, `ctx.onEvent`, `ctx.storage`, `ctx.i18n`, tracked listeners and timers, theme tokens for colors. App markup is never modified; the only app markup read is the documented `data-chat-surface` / `data-composer-target` pair.

## Credits and license

MIT, see [LICENSE](LICENSE). All code is original.

