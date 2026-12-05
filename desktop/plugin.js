/**
 * hermes-quote-chips — quote selections from the conversation as chips above the composer.
 *
 * Select text in a message: a small pill offers a comment and "Quote". A quote
 * becomes a chip in the composer's top slot (hover = highlight in the chat,
 * click = scroll to it, pencil = edit the comment, x = remove). The chips are the
 * single source of truth. When you send, a composer middleware prepends the quotes (and their
 * comments) to your message. The host enables Send / Enter only for a draft with text or
 * attachments, so while quotes wait and the draft is empty the plugin keeps one invisible word
 * joiner (MARK) in it: native Send and Enter then work, and the middleware removes the mark.
 *
 * Surfaces used (SDK only; app-owned elements are never modified):
 *   COMPOSER_AREAS.top / .middleware, PALETTE_AREA, host.composer.focus,
 *   host.state.focused*SessionId / busy, ctx.onEvent, ctx.storage, ctx.i18n,
 *   ctx.addEventListener / ctx.setTimeout / ctx.onDispose, CSS Custom Highlight API.
 * The only app markup that is read (never written) are the documented hooks
 * [data-chat-surface] and its [data-composer-target] attribute (or [data-floating-composer-target] while the composer is popped out), to scope a selection
 * to its own chat / tile.
 *
 * Earlier builds used the ids "quote-ask" and "quote-chips"; on first load the stored chips of
 * those ids are migrated once (see migrateLegacyStorage). The selection serializer
 * (fragmentToText) is original code written for this plugin.
 */
import {
  COMPOSER_AREAS,
  Codicon,
  haptic,
  host,
  PALETTE_AREA,
  Tip,
  useComposerSession,
  usePluginI18n
} from '@hermes/plugin-sdk'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { jsx, jsxs } from 'react/jsx-runtime'

const ID = 'hermes-quote-chips'
const ATTR = 'data-hermes-quote-chips'
const HL = 'hermes-quote-chips'
const HL_KEPT = 'hermes-quote-chips-kept'
const NEW_SCOPE = 'new'
/** U+2060 WORD JOINER: invisible, and not whitespace for String.trim(), so the host counts it as text. */
const MARK = '\u2060'
/** A quote longer than this is cut (with an ellipsis) when it is stored. */
const MAX_CHARS = 4000
const CHIP_CHARS = 150
const EXCERPT_CHARS = 18
const PILL_MARGIN = 8
const PILL_GAP = 8
const TA_MIN = 34
const TA_MAX = 160
/** A send is "confirmed" by message.start; give up on a pending one after this. */
const PENDING_TTL_MS = 2 * 60 * 1000
/** All quotes of one message together; the typed text is never cut. */
const MAX_TOTAL_CHARS = 16000
const TIP_CHARS = 2000
const PILL_DELAY_MS = 120
const REFIND_MAX_CHARS = 1500000
const KEEP_QUOTES_MS = 7 * 24 * 3600 * 1000
const KEEP_NEW_MS = 24 * 3600 * 1000
const ROTATION_CHECK_MS = 250
const STYLE_ID = 'hermes-quote-chips-styles'

/**
 * ALL UI STRINGS. One object per Hermes locale code; a missing locale or key falls back to English.
 * Hermes locales: bundled en, zh, zh-hant, ja, ar, ru, fr, de, es; backend packs add
 * af, ga, hu, it, ko, pt, tr, uk (hermes-agent/locales/*.yaml). All of them are filled in here
 * (short, native UI wording). To add a language, add one object
 * with the same keys (see `en`). Keep `{...}`-free plain text; the plugin follows the app language.
 */
const STRINGS = {
  en: {
    placeholder: 'Comment… (Enter to quote)',
    yes: 'Yes',
    no: 'No',
    more: 'Tell me more',
    quote: 'Quote',
    quoteHint: 'Add this selection as a quote',
    close: 'Close',
    edit: 'Edit comment',
    remove: 'Remove quote',
    save: 'Save',
    palette: 'Quote selection',
    comment: 'Comment'
  },
  ru: {
    placeholder: 'Комментарий… (Enter — цитировать)',
    yes: 'Да',
    no: 'Нет',
    more: 'Подробнее',
    quote: 'Цитата',
    quoteHint: 'Добавить выделенное как цитату',
    close: 'Закрыть',
    edit: 'Изменить комментарий',
    remove: 'Убрать цитату',
    save: 'Сохранить',
    palette: 'Процитировать выделенное',
    comment: 'Комментарий'
  },
  zh: {
    placeholder: '评论… (Enter 引用)',
    yes: '是',
    no: '否',
    more: '详细说明',
    quote: '引用',
    quoteHint: '将所选内容添加为引用',
    close: '关闭',
    edit: '编辑评论',
    remove: '移除引用',
    save: '保存',
    palette: '引用所选内容',
    comment: '评论'
  },
  'zh-hant': {
    placeholder: '評論… (Enter 引用)',
    yes: '是',
    no: '否',
    more: '詳細說明',
    quote: '引用',
    quoteHint: '將所選內容加入為引用',
    close: '關閉',
    edit: '編輯評論',
    remove: '移除引用',
    save: '儲存',
    palette: '引用所選內容',
    comment: '評論'
  },
  ja: {
    placeholder: 'コメント… (Enterで引用)',
    yes: 'はい',
    no: 'いいえ',
    more: '詳しく',
    quote: '引用',
    quoteHint: '選択範囲を引用として追加',
    close: '閉じる',
    edit: 'コメントを編集',
    remove: '引用を削除',
    save: '保存',
    palette: '選択部分を引用',
    comment: 'コメント'
  },
  ar: {
    placeholder: 'تعليق… (Enter للاقتباس)',
    yes: 'نعم',
    no: 'لا',
    more: 'أخبرني المزيد',
    quote: 'اقتباس',
    quoteHint: 'أضف التحديد كاقتباس',
    close: 'إغلاق',
    edit: 'تعديل التعليق',
    remove: 'إزالة الاقتباس',
    save: 'حفظ',
    palette: 'اقتباس التحديد',
    comment: 'تعليق'
  },
  fr: {
    placeholder: 'Commentaire… (Entrée pour citer)',
    yes: 'Oui',
    no: 'Non',
    more: 'Plus de détails',
    quote: 'Citer',
    quoteHint: 'Ajouter cette sélection comme citation',
    close: 'Fermer',
    edit: 'Modifier le commentaire',
    remove: 'Supprimer la citation',
    save: 'Enregistrer',
    palette: 'Citer la sélection',
    comment: 'Commentaire'
  },
  de: {
    placeholder: 'Kommentar… (Enter zum Zitieren)',
    yes: 'Ja',
    no: 'Nein',
    more: 'Mehr erklären',
    quote: 'Zitat',
    quoteHint: 'Diese Auswahl als Zitat hinzufügen',
    close: 'Schließen',
    edit: 'Kommentar bearbeiten',
    remove: 'Zitat entfernen',
    save: 'Speichern',
    palette: 'Auswahl zitieren',
    comment: 'Kommentar'
  },
  es: {
    placeholder: 'Comentario… (Intro para citar)',
    yes: 'Sí',
    no: 'No',
    more: 'Cuéntame más',
    quote: 'Citar',
    quoteHint: 'Añadir esta selección como cita',
    close: 'Cerrar',
    edit: 'Editar comentario',
    remove: 'Quitar cita',
    save: 'Guardar',
    palette: 'Citar selección',
    comment: 'Comentario'
  },
  af: {
    placeholder: 'Kommentaar… (Enter om aan te haal)',
    yes: 'Ja',
    no: 'Nee',
    more: 'Vertel my meer',
    quote: 'Haal aan',
    quoteHint: 'Voeg hierdie seleksie as aanhaling by',
    close: 'Sluit',
    edit: 'Wysig kommentaar',
    remove: 'Verwyder aanhaling',
    save: 'Stoor',
    palette: 'Haal seleksie aan',
    comment: 'Kommentaar'
  },
  ga: {
    placeholder: 'Trácht… (Enter chun athlua)',
    yes: 'Tá',
    no: 'Níl',
    more: 'Inis dom níos mó',
    quote: 'Athlua',
    quoteHint: 'Cuir an roghnú seo leis mar athluaite',
    close: 'Dún',
    edit: 'Cuir an tráchtaireacht in eagar',
    remove: 'Bain an athluaite',
    save: 'Sábháil',
    palette: 'Athlua an roghnú',
    comment: 'Trácht'
  },
  hu: {
    placeholder: 'Megjegyzés… (Enter: idézés)',
    yes: 'Igen',
    no: 'Nem',
    more: 'Részletek',
    quote: 'Idézet',
    quoteHint: 'A kijelölés hozzáadása idézetként',
    close: 'Bezárás',
    edit: 'Megjegyzés szerkesztése',
    remove: 'Idézet eltávolítása',
    save: 'Mentés',
    palette: 'Kijelölés idézése',
    comment: 'Megjegyzés'
  },
  it: {
    placeholder: 'Commento… (Invio per citare)',
    yes: 'Sì',
    no: 'No',
    more: 'Dimmi di più',
    quote: 'Cita',
    quoteHint: 'Aggiungi questa selezione come citazione',
    close: 'Chiudi',
    edit: 'Modifica commento',
    remove: 'Rimuovi citazione',
    save: 'Salva',
    palette: 'Cita selezione',
    comment: 'Commento'
  },
  ko: {
    placeholder: '댓글… (Enter로 인용)',
    yes: '예',
    no: '아니요',
    more: '자세히',
    quote: '인용',
    quoteHint: '선택 영역을 인용으로 추가',
    close: '닫기',
    edit: '댓글 수정',
    remove: '인용 삭제',
    save: '저장',
    palette: '선택 영역 인용',
    comment: '댓글'
  },
  pt: {
    placeholder: 'Comentário… (Enter para citar)',
    yes: 'Sim',
    no: 'Não',
    more: 'Me conte mais',
    quote: 'Citar',
    quoteHint: 'Adicionar esta seleção como citação',
    close: 'Fechar',
    edit: 'Editar comentário',
    remove: 'Remover citação',
    save: 'Salvar',
    palette: 'Citar seleção',
    comment: 'Comentário'
  },
  tr: {
    placeholder: 'Yorum… (Alıntılamak için Enter)',
    yes: 'Evet',
    no: 'Hayır',
    more: 'Daha fazla anlat',
    quote: 'Alıntı',
    quoteHint: 'Bu seçimi alıntı olarak ekle',
    close: 'Kapat',
    edit: 'Yorumu düzenle',
    remove: 'Alıntıyı kaldır',
    save: 'Kaydet',
    palette: 'Seçimi alıntıla',
    comment: 'Yorum'
  },
  uk: {
    placeholder: 'Коментар… (Enter — цитувати)',
    yes: 'Так',
    no: 'Ні',
    more: 'Докладніше',
    quote: 'Цитата',
    quoteHint: 'Додати виділене як цитату',
    close: 'Закрити',
    edit: 'Змінити коментар',
    remove: 'Прибрати цитату',
    save: 'Зберегти',
    palette: 'Процитувати виділене',
    comment: 'Коментар'
  }
}

// Module state is reset on every register(); ES modules are never unloaded.
let ctx = null

function t(key) {
  return ctx && ctx.i18n ? ctx.i18n.t(key) : key
}

// ── selection → text ─────────────────────────────────────────────────────────
// Turns a DocumentFragment (Range.cloneContents()) into plain text lines for the "│" quote format.
// Written for this plugin from the DOM node model only (nodeType / tagName / childNodes):
//   - text is whitespace-collapsed like a browser would render it, except inside <pre>
//   - block elements start a new line, paragraph-like blocks are separated by a blank line
//   - list items become "• " or "1. " lines, nested lists are indented two spaces
//   - code blocks keep every line as is (no fences); links and inline markup keep only their text
//   - table cells in a row are joined with " | "

const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'TEMPLATE', 'NOSCRIPT', 'SVG', 'BUTTON', 'IMG', 'CANVAS', 'VIDEO', 'AUDIO'])
/** Blocks separated from their neighbours by a blank line (at list depth 0). */
const PARA_TAGS = new Set(['P', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'PRE', 'BLOCKQUOTE', 'UL', 'OL', 'TABLE', 'FIGURE', 'DETAILS'])
/** Blocks that only start a new line. */
const LINE_TAGS = new Set([
  'DIV', 'SECTION', 'ARTICLE', 'ASIDE', 'HEADER', 'FOOTER', 'MAIN', 'NAV', 'FIGCAPTION', 'SUMMARY', 'DL', 'DT', 'DD',
  'TR', 'THEAD', 'TBODY', 'TFOOT', 'CAPTION', 'HR', 'ADDRESS', 'FORM', 'FIELDSET'
])

function fragmentToText(fragment) {
  let out = ''
  let pending = 0
  /** True right after a list marker: the item's first block must not add a break. */
  let fresh = false

  const need = n => {
    if (out && !fresh) {
      pending = Math.max(pending, n)
    }
  }

  const flush = () => {
    if (pending && out) {
      out = out.replace(/ +$/, '') + '\n'.repeat(pending)
    }

    pending = 0
  }

  const addText = (raw, keepSpace) => {
    let s = raw

    if (!keepSpace) {
      s = s.replace(/[\s ]+/g, ' ')

      if (pending || !out || /[\n ]$/.test(out)) {
        s = s.replace(/^ /, '')
      }
    }

    if (!s) {
      return
    }

    flush()
    out += s
    fresh = false
  }

  const countItems = node => {
    let n = 0

    for (const kid of node.childNodes || []) {
      if (kid.nodeType === 1) {
        n += (String(kid.tagName).toUpperCase() === 'LI' ? 1 : 0) + countItems(kid)
      }
    }

    return n
  }

  // One selected list item reads better without its marker.
  const markers = countItems(fragment) > 1

  const walk = (node, depth, list) => {
    if (node.nodeType === 3) {
      addText(node.nodeValue || '', false)

      return
    }

    if (node.nodeType !== 1 && node.nodeType !== 11 && node.nodeType !== undefined) {
      return
    }

    const tag = String(node.tagName || '').toUpperCase()

    if (SKIP_TAGS.has(tag) || (node.getAttribute && node.getAttribute(ATTR) !== null && node.getAttribute(ATTR) !== undefined)) {
      return
    }

    if (tag === 'BR') {
      pending = Math.max(pending, 1)
      fresh = false

      return
    }

    if (tag === 'PRE') {
      need(depth ? 1 : 2)
      addText(String(node.textContent || '').replace(/\r\n?/g, '\n').replace(/^\n+|\s+$/g, '').replace(/[ \t]+$/gm, ''), true)
      need(depth ? 1 : 2)

      return
    }

    if (tag === 'UL' || tag === 'OL') {
      need(depth ? 1 : 2)

      const start = Number.parseInt(node.getAttribute ? node.getAttribute('start') : '', 10)
      const state = { ordered: tag === 'OL', n: Number.isFinite(start) ? start : 1 }

      for (const kid of node.childNodes || []) {
        walk(kid, depth + 1, state)
      }

      need(depth ? 1 : 2)

      return
    }

    if (tag === 'LI') {
      need(1)

      if (markers) {
        const mark = list && list.ordered ? `${list.n}. ` : '• '

        flush()
        out += `${'  '.repeat(Math.max(0, depth - 1))}${mark}`
        fresh = true
      }

      if (list) {
        list.n++
      }

      for (const kid of node.childNodes || []) {
        walk(kid, depth, null)
      }

      need(1)

      return
    }

    if (tag === 'TD' || tag === 'TH') {
      if (out && !fresh && !pending && !/\n$/.test(out)) {
        out += ' | '
      }

      for (const kid of node.childNodes || []) {
        walk(kid, depth, null)
      }

      return
    }

    const para = PARA_TAGS.has(tag)
    const line = LINE_TAGS.has(tag)

    if (para || line) {
      need(para && !depth ? 2 : 1)
    }

    for (const kid of node.childNodes || []) {
      walk(kid, depth, null)
    }

    if (para || line) {
      need(para && !depth ? 2 : 1)
    }
  }

  walk(fragment, 0, null)

  return out
    .split('\n')
    .map(l => l.replace(/[ \t]+$/, ''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/^\n+|\s+$/g, '')
}

/** Every line of the quote gets the bar; blank lines keep a bare bar. */
function quoteBlock(text) {
  const clean = String(text || '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map(l => l.replace(/[ \t]+$/, ''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/^\n+|\s+$/g, '')

  return clean
    .split('\n')
    .map(line => (line ? `│ ${line}` : '│'))
    .join('\n')
}

/** Hard cap for stored quotes; cut at a line break when one is near the end. */
function capQuote(markdown) {
  if (markdown.length <= MAX_CHARS) {
    return markdown
  }

  const head = markdown.slice(0, MAX_CHARS)
  const brk = head.lastIndexOf('\n')

  return `${(brk > MAX_CHARS * 0.5 ? head.slice(0, brk) : head).trimEnd()}…`
}

function oneLine(text) {
  return String(text || '').replace(/\s+/g, ' ').trim()
}

function ellipsize(text, max) {
  const line = oneLine(text)

  return line.length > max ? `${line.slice(0, max)}…` : line
}

/**
 * Hermes expands "@" context references in an outgoing message (agent/context_references.py):
 * the built-ins `@diff`, `@staged`, `@file:`, `@folder:`, `@git:`, `@url:`, and any plugin prefix
 * written as `@word:value` (for example `@session:`). Quoted chat text and comments are not
 * something the user typed, so a quoted `@file:` line must stay inert text. A zero-width
 * joiner after the "@" breaks the parser's match and is invisible. The typed message is left alone.
 * The parser ignores an "@" that follows a word character or "/", so those are skipped too.
 */
const CONTEXT_REF = /(?<![\w/])@(?=(?:diff|staged)\b|[a-zA-Z][a-zA-Z0-9_-]*:)/g
const ZWJ = '\u200d'

function neutralizeRefs(text) {
  return String(text || '').replace(CONTEXT_REF, `@${ZWJ}`)
}

/**
 * The message that is actually sent: quotes (numbered when there are several),
 * each followed by its comment, then the user's own text.
 */
function composeMessage(quotes, text) {
  const blocks = []
  let budget = MAX_TOTAL_CHARS
  // Always in the order the user made them (oldest first), whatever order the list arrived in.
  const ordered = [...quotes].sort((a, b) => (Number(a.createdAt) || 0) - (Number(b.createdAt) || 0))

  for (let i = 0; i < ordered.length; i++) {
    const q = ordered[i]
    const comment = neutralizeRefs(String(q.comment || '').trim())
    const block = `${quoteBlock(neutralizeRefs(q.text))}${comment ? `\n${comment}` : ''}`

    if (block.length > budget) {
      blocks.push(`${block.slice(0, Math.max(0, budget)).trimEnd()}…`)
      break
    }

    blocks.push(block)
    budget -= block.length + 2
  }

  const typed = String(text || '').trim()

  return typed ? `${blocks.join('\n\n')}\n\n${typed}` : blocks.join('\n\n')
}

// ── store: chips per composer scope ──────────────────────────────────────────
// Quotes live in memory (immutable arrays, so React can compare snapshots) and
// mirror to ctx.storage under `quotes:<storedSessionId>`. A brand-new draft has
// no stored id yet and uses the scope `new`.

const EMPTY = Object.freeze([])
const lists = new Map()
const listeners = new Set()
/** quote id → live Range in the chat (memory only, never persisted). */
const ranges = new Map()
let counter = 0

function storageKey(scope) {
  return `quotes:${scope}`
}

function sanitize(raw) {
  if (!Array.isArray(raw)) {
    return EMPTY
  }

  const clean = raw
    .filter(q => q && typeof q.id === 'string' && typeof q.text === 'string')
    .map(q => ({
      id: q.id,
      text: q.text,
      plain: typeof q.plain === 'string' ? q.plain : q.text,
      comment: typeof q.comment === 'string' ? q.comment : '',
      createdAt: Number(q.createdAt) || 0
    }))

  return clean.length ? clean : EMPTY
}

function getList(scope) {
  if (!lists.has(scope)) {
    let stored = []

    try {
      stored = ctx.storage.get(storageKey(scope), [])
    } catch {
      stored = []
    }

    lists.set(scope, sanitize(stored))
  }

  return lists.get(scope)
}

function setList(scope, next) {
  const list = next.length ? Object.freeze(next.slice()) : EMPTY

  lists.set(scope, list)

  try {
    const index = ctx.storage.get('index', [])
    const known = Array.isArray(index) ? index : []

    if (list.length) {
      ctx.storage.set(storageKey(scope), list)

      if (!known.includes(scope)) {
        ctx.storage.set('index', [...known, scope])
      }
    } else {
      ctx.storage.remove(storageKey(scope))

      if (known.includes(scope)) {
        ctx.storage.set('index', known.filter(k => k !== scope))
      }
    }
  } catch {
    // storage unavailable: chips still work for this session
  }

  listeners.forEach(listener => listener())
  refreshKept()
}

/** Drop stale stored quotes: > 7 days old, or > 24 h for the unsaved-draft scope. */
function pruneStored() {
  let index = []

  try {
    index = ctx.storage.get('index', [])
  } catch {
    return
  }

  const now = Date.now()

  for (const scope of Array.isArray(index) ? index : []) {
    const max = scope === NEW_SCOPE ? KEEP_NEW_MS : KEEP_QUOTES_MS
    const list = getList(scope)
    const fresh = list.filter(q => !q.createdAt || now - q.createdAt < max)

    if (fresh.length !== list.length) {
      setList(scope, fresh)
    }
  }
}

/** The stored session id rotated (context compression): carry the quotes over. */
function migrateScope(from, to) {
  const moved = getList(from)

  if (!from || !to || from === to || !moved.length) {
    return
  }

  setList(to, [...getList(to), ...moved])
  setList(from, [])
}

// ── one-time migration from the plugin's former ids ─────────────────────────
// Earlier builds were "quote-ask" and then "quote-chips"; their chips live under the host's per-plugin
// keys `hermes.plugin.<former id>.<key>`. The SDK deliberately gives a plugin no door to another
// plugin's ctx.storage (a plugin cannot read or clobber its neighbours), and a renamed id is a
// different plugin as far as the host knows, so there is no SDK route for carrying the data over.
// This is the single place that reads localStorage directly: only the former ids' own `quotes:*` keys,
// once, to copy them into ctx.storage; all keys of those namespaces are then removed so nothing is left
// behind. The flag key keeps a later reinstall of an old copy from being merged a second time.

const LEGACY_PREFIXES = ['hermes.plugin.quote-ask.', 'hermes.plugin.quote-chips.']
const MIGRATED_FLAG = 'migrated-legacy-ids'

function migrateLegacyStorage(ls = globalThis.localStorage) {
  let moved = 0

  try {
    if (!ls || ctx.storage.get(MIGRATED_FLAG, false)) {
      return 0
    }

    const keys = []

    for (let i = 0; i < ls.length; i++) {
      const key = ls.key(i)

      if (key && LEGACY_PREFIXES.some(prefix => key.startsWith(prefix))) {
        keys.push(key)
      }
    }

    const known = ctx.storage.get('index', [])
    const index = Array.isArray(known) ? [...known] : []

    for (const key of keys) {
      const prefix = LEGACY_PREFIXES.find(p => key.startsWith(p))
      const name = key.slice(prefix.length)

      if (!name.startsWith('quotes:')) {
        continue
      }

      const scope = name.slice('quotes:'.length)
      let old = []

      try {
        old = sanitize(JSON.parse(ls.getItem(key)))
      } catch {
        old = EMPTY
      }

      if (scope && old.length) {
        const have = ctx.storage.get(storageKey(scope), [])
        const list = Array.isArray(have) ? have : []
        const ids = new Set(list.map(q => q && q.id))

        ctx.storage.set(storageKey(scope), [...list, ...old.filter(q => !ids.has(q.id))])

        if (!index.includes(scope)) {
          index.push(scope)
        }

        moved += old.length
      }
    }

    if (moved) {
      ctx.storage.set('index', index)
    }

    // Only after the copy succeeded: drop the old keys, then mark the migration done.
    for (const key of keys) {
      ls.removeItem(key)
    }

    ctx.storage.set(MIGRATED_FLAG, true)
  } catch {
    // storage unavailable or malformed: start clean, never block the plugin from loading
  }

  return moved
}

function subscribe(listener) {
  listeners.add(listener)

  return () => listeners.delete(listener)
}

function isDraftEmpty(scope) {
  return draftEmpty.get(scope) !== false
}

/**
 * Ask the host for the live draft of one composer and publish whether it is empty (the mark does not
 * count as text). No polling. With `paint`, also keep the mark in step: present while quotes wait,
 * the agent is idle and the draft is empty (so the host's own Send / Enter work), gone otherwise.
 * Writing a draft puts the caret in that composer, so `paint` is only used for the user's own actions.
 */
async function refreshDraftState(sid, scope, paint = false) {
  const token = (draftTokens.get(scope) || 0) + 1

  draftTokens.set(scope, token)

  let text = null

  try {
    text = await host.composer.getDraft(sid)
  } catch {
    text = null
  }

  if (draftTokens.get(scope) !== token) {
    return
  }

  const raw = text || ''
  const clean = stripMark(raw)
  const empty = !clean.trim()

  draftSlash.set(scope, /^\s*\//.test(clean))
  draftMarked.set(scope, empty && raw.includes(MARK))

  if (draftEmpty.get(scope) !== empty) {
    draftEmpty.set(scope, empty)
    listeners.forEach(listener => listener())
  }

  if (!paint || !empty) {
    return
  }

  const now = Date.now()
  // A send of these quotes is under way (waiting for message.start): do not arm a second one.
  const inFlight = pendingSends.some(p => p.scope === scope && now - p.at < PENDING_TTL_MS)
  const want = getList(scope).length > 0 && !host.state.busy.get() && !inFlight

  try {
    if (want && raw !== MARK) {
      if (await host.composer.setDraft(sid, MARK)) {
        draftMarked.set(scope, true)
      }
    } else if (!want && raw.includes(MARK)) {
      if (await host.composer.setDraft(sid, '')) {
        draftMarked.set(scope, false)
      }
    }
  } catch {
    // the composer went away; the next event retries
  }
}

/** The element that names a composer: its chat surface, or the floating host while the composer is popped out. */
function surfaceOf(el) {
  return el.closest('[data-composer-target]') || el.closest('[data-floating-composer-target]')
}

function targetOf(surface) {
  return surface.getAttribute('data-composer-target') || surface.getAttribute('data-floating-composer-target') || ''
}

function stripMark(text) {
  return String(text || '').split(MARK).join('')
}

/** The composer an event target belongs to (documented [data-composer-target] hook), or null. */
function composerOf(target) {
  const el = target && target.nodeType === 3 ? target.parentElement : target

  if (!el || !el.closest || el.closest(`[${ATTR}]`)) {
    return null
  }

  const surface = surfaceOf(el)

  if (!surface || !(el.isContentEditable || el.tagName === 'TEXTAREA')) {
    return null
  }

  return composerForTarget(targetOf(surface))
}

/** Scope + runtime session id of the composer a [data-composer-target] value names (tile id, or the focused chat). */
function composerForTarget(targetId) {
  const tile = targetId.startsWith('tile:') && targetId.length > 5
  const scope = tile ? targetId.slice(5) : currentScope()
  const sid = tile ? targetId.slice(5) : host.state.focusedSessionId.get() || (scope === NEW_SCOPE ? 'new' : scope)

  return { scope, sid }
}

/** Enter in an empty composer: the host ignores it, so send the quotes. Skips if a send just happened. */
function onEnterKey(e, delayed) {
  if (e.key !== 'Enter' || e.shiftKey || e.altKey || e.metaKey || e.ctrlKey || e.isComposing) {
    return
  }

  const c = composerOf(e.target)

  // Idle + quotes + only our mark in the draft: Send is enabled, the host submits it and our middleware
  // composes the message. Nothing to do here (a second send would double it).
  if (c && !host.state.busy.get() && draftMarked.get(c.scope) && getList(c.scope).length) {
    return
  }

  // Busy agent: the host would steer/queue the typed text WITHOUT running middleware, silently
  // dropping the quotes. Take this Enter over (the listener is on document in the capture phase, so
  // it runs before React's root listeners) and hand quotes + draft to host.composer.submit instead.
  if (c && host.state.busy.get() && !sending && getList(c.scope).length && !draftSlash.get(c.scope)) {
    e.preventDefault()

    if (e.stopImmediatePropagation) {
      e.stopImmediatePropagation()
    }

    void sendQuotes(c.sid, c.scope)

    return
  }

  // The tracked state is read synchronously, before the host's own Enter handler can clear a draft.
  if (!c || sending || !getList(c.scope).length || !isDraftEmpty(c.scope)) {
    return
  }

  const startedAt = Date.now()

  delayed(() => {
    // If the host sent a typed draft in the meantime, its middleware ran: do not send again.
    if (sending || (middlewareAt.get(c.scope) || 0) >= startedAt) {
      return
    }

    void host.composer.getDraft(c.sid).then(draft => {
      if (!(draft && draft.trim())) {
        void sendQuotes(c.sid, c.scope)
      }
    })
  })
}

function newId() {
  counter += 1

  return `${Date.now().toString(36)}${counter.toString(36)}`
}

/** The scope of whichever composer the user is working in right now. */
function currentScope() {
  return host.state.focusedStoredSessionId.get() || NEW_SCOPE
}

/** Which composer a chat surface belongs to: a tile names its stored id, the primary uses focus. */
function scopeForSurface(surface) {
  const target = surface && surface.getAttribute ? surface.getAttribute('data-composer-target') : null

  if (target && target.startsWith('tile:') && target.length > 5) {
    return target.slice(5)
  }

  return currentScope()
}

function addQuote(scope, quote) {
  setList(scope, [...getList(scope), quote])
}

function removeQuote(scope, id) {
  ranges.delete(id)
  setList(scope, getList(scope).filter(q => q.id !== id))
}

function updateComment(scope, id, comment) {
  setList(scope, getList(scope).map(q => (q.id === id ? { ...q, comment } : q)))
}

// ── highlight (CSS Custom Highlight API; only our own named entry) ───────────

let hlToken = 0

function setHighlight(range) {
  const registry = globalThis.CSS && globalThis.CSS.highlights
  const Highlight = globalThis.Highlight

  if (!registry || !Highlight || !range) {
    return
  }

  try {
    const highlight = new Highlight(range)

    highlight.priority = 1
    registry.set(HL, highlight)
  } catch {
    // detached range
  }
}

function clearHighlight() {
  hlToken += 1

  const registry = globalThis.CSS && globalThis.CSS.highlights

  if (registry) {
    registry.delete(HL)
  }
}

/** Show a highlight and drop it after `ms`, unless something replaced it. */
function flashHighlight(range, ms) {
  setHighlight(range)

  const token = ++hlToken

  ctx.setTimeout(() => {
    if (token === hlToken) {
      clearHighlight()
    }
  }, ms)
}

let keptMiss = new Map()

/** Soft neutral highlight on every quote of the current chat whose text is on screen. */
function refreshKept() {
  const registry = globalThis.CSS && globalThis.CSS.highlights
  const Highlight = globalThis.Highlight

  if (!registry || !Highlight || !ctx) {
    return
  }

  const now = Date.now()
  const found = []

  for (const quote of getList(currentScope())) {
    const missed = keptMiss.get(quote.id)

    if (!ranges.has(quote.id) && missed && now - missed < 5000) {
      continue
    }

    const range = rangeFor(quote)

    if (range) {
      found.push(range)
      keptMiss.delete(quote.id)
    } else {
      keptMiss.set(quote.id, now)
    }
  }

  if (found.length) {
    try {
      registry.set(HL_KEPT, new Highlight(...found))
    } catch {
      registry.delete(HL_KEPT)
    }
  } else {
    registry.delete(HL_KEPT)
  }
}

// ── locating a quote in the chat ─────────────────────────────────────────────

function rangeAlive(range) {
  return !!(range && range.startContainer.isConnected && range.endContainer.isConnected && !range.collapsed)
}

/** Find the quote's text again inside the chat surfaces (after a reload or re-render). */
function refind(plain) {
  const lines = String(plain || '')
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean)

  if (!lines.length) {
    return null
  }

  const single = lines.length === 1
  const startNeedle = single ? lines[0] : lines[0].slice(0, 120)
  const endNeedle = lines[lines.length - 1].slice(-120)

  for (const surface of document.querySelectorAll('[data-chat-surface]')) {
    const walker = document.createTreeWalker(surface, NodeFilter.SHOW_TEXT)
    const nodes = []
    let text = ''

    const verdict = new Map()

    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const parent = node.parentElement

      if (parent) {
        let skip = verdict.get(parent)

        if (skip === undefined) {
          skip = !!parent.closest(EXCLUDED)
          verdict.set(parent, skip)
        }

        if (skip) {
          continue
        }
      }

      nodes.push({ node, start: text.length })
      text += node.nodeValue

      if (text.length > REFIND_MAX_CHARS) {
        break
      }
    }

    const from = text.indexOf(startNeedle)

    if (from < 0) {
      continue
    }

    const to = single ? from + startNeedle.length : text.indexOf(endNeedle, from + startNeedle.length)

    if (to < 0) {
      continue
    }

    const end = single ? to : to + endNeedle.length
    const locate = pos => {
      for (let i = nodes.length - 1; i >= 0; i--) {
        if (nodes[i].start <= pos) {
          return { node: nodes[i].node, offset: Math.min(pos - nodes[i].start, nodes[i].node.nodeValue.length) }
        }
      }

      return null
    }

    const a = locate(from)
    const b = locate(Math.max(end - 1, from))

    if (!a || !b) {
      continue
    }

    const range = document.createRange()

    range.setStart(a.node, a.offset)
    range.setEnd(b.node, Math.min(b.offset + 1, b.node.nodeValue.length))

    return range
  }

  return null
}

function rangeFor(quote) {
  let range = ranges.get(quote.id)

  if (!rangeAlive(range)) {
    range = refind(quote.plain)

    if (range) {
      ranges.set(quote.id, range)
    } else {
      ranges.delete(quote.id)
    }
  }

  return range || null
}

function revealQuote(quote) {
  const range = rangeFor(quote)

  if (!range) {
    return
  }

  const node = range.startContainer
  const el = node.nodeType === 3 ? node.parentElement : node

  if (el && el.scrollIntoView) {
    el.scrollIntoView({ block: 'center', behavior: 'smooth' })
  }

  flashHighlight(range, 2000)
}

// ── reading the live selection ───────────────────────────────────────────────

function elementOf(node) {
  if (!node) {
    return null
  }

  return node.nodeType === 3 ? node.parentElement : node
}

function closestOf(node, selector) {
  const el = elementOf(node)

  return el && el.closest ? el.closest(selector) : null
}

const EXCLUDED = `input,textarea,[contenteditable]:not([contenteditable="false"]),[${ATTR}]`

/** The selection inside a chat surface (never an input / our own UI), or null. */
function readSelection() {
  const sel = typeof window !== 'undefined' && window.getSelection ? window.getSelection() : null

  if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
    return null
  }

  const range = sel.getRangeAt(0)

  if (closestOf(sel.anchorNode, EXCLUDED) || closestOf(sel.focusNode, EXCLUDED)) {
    return null
  }

  if (!closestOf(range.commonAncestorContainer, '[data-chat-surface]')) {
    return null
  }

  const markdown = capQuote(fragmentToText(range.cloneContents()))
  const plain = sel.toString().trim()

  if (!markdown || !plain) {
    return null
  }

  const rect = range.getBoundingClientRect()

  if (!rect || (!rect.width && !rect.height)) {
    return null
  }

  const surface = closestOf(range.commonAncestorContainer, '[data-chat-surface]')
  const scope = scopeForSurface(surface)

  return {
    scope,
    surface,
    markdown,
    plain: plain.length > MAX_CHARS ? plain.slice(0, MAX_CHARS) : plain,
    range: range.cloneRange(),
    rect: { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, width: rect.width },
    at: Date.now()
  }
}

// ── committing a quote ───────────────────────────────────────────────────────

function commitSelection(snap, comment) {
  if (!snap) {
    return
  }

  const quote = {
    id: newId(),
    text: snap.markdown,
    plain: snap.plain,
    comment: String(comment || '').trim(),
    createdAt: Date.now()
  }

  const scope = snap.scope || currentScope()

  addQuote(scope, quote)
  ranges.set(quote.id, snap.range)

  const sel = window.getSelection()

  if (sel) {
    sel.removeAllRanges()
  }

  flashHighlight(snap.range, 1600)

  try {
    haptic('tap')
  } catch {
    // haptics are optional
  }

  // Put the caret in the composer so the user can type their message right away.
  host.composer.focus(scope !== NEW_SCOPE && scope !== host.state.focusedStoredSessionId.get() ? scope : host.state.focusedSessionId.get())
}

// ── sending: middleware ──────────────────────────────────────────────────────
// The host calls middleware only for a draft that already has text or
// attachments (use-composer-submit: `payloadPresent`), so an empty input cannot
// be sent with quotes alone. Quote therefore focuses the composer.
//
// Chips are cleared when the send is CONFIRMED, not when middleware returns:
// the host may still refuse the send and restore the draft. `message.start`
// for the session is the first sign the agent accepted the turn.

/** [{ sid: runtime id | null, scope, ids, at }] */
let pendingSends = []
/** The exact text of a quotes-only send we started ourselves (consumed by the middleware once). */
let selfSend = null
let sending = false
/** scope -> draft is empty (undefined = unknown, treated as empty); scope -> last middleware run. */
const draftEmpty = new Map()
const draftTokens = new Map()
/** scope -> the draft is a slash command (never taken over). */
const draftSlash = new Map()
/** scope -> the draft holds only our mark. */
const draftMarked = new Map()
const middlewareAt = new Map()

function middleware(draft) {
  const raw = draft && typeof draft.text === 'string' ? draft.text : ''
  const text = stripMark(raw)
  const marked = text !== raw
  const out = marked ? { ...draft, text } : draft
  const blank = !text.trim()

  // Empty text (without our mark) and slash commands are not messages to the agent.
  if ((blank && !marked) || (!blank && /^\s*\//.test(text))) {
    return out
  }

  const scope = currentScope()
  const quotes = getList(scope)

  middlewareAt.set(scope, Date.now())

  if (!quotes.length) {
    if (blank && !(draft.attachments && draft.attachments.length)) {
      // Only a leftover mark (the quotes are gone): nothing to send. Drop the mark from the draft.
      const sid = host.state.focusedSessionId.get() || 'new'

      ctx.setTimeout(() => void host.composer.setDraft(sid, ''), 200)

      return null
    }

    return out
  }

  const now = Date.now()

  // Busy session: this send is being admitted to the host's queue (middleware runs at enqueue for a
  // gateway-owned queue, or at drain for a local one). The quotes are inside the text handed over, and
  // message.start for it may be minutes away, so release the chips now instead of waiting for it.
  if (host.state.busy.get() && !(selfSend && selfSend === text)) {
    const ids = quotes.map(q => q.id)

    ctx.setTimeout(() => releaseQuotes(scope, ids), 0)

    return { ...out, text: composeMessage(quotes, text) }
  }

  pendingSends = pendingSends.filter(p => now - p.at < PENDING_TTL_MS && p.scope !== scope)
  pendingSends.push({ sid: host.state.focusedSessionId.get(), scope, ids: quotes.map(q => q.id), at: now })

  // Our own "send quotes" already composed this text: do not prepend the quotes a second time.
  if (selfSend && selfSend === text) {
    selfSend = null

    return out
  }

  return { ...out, text: composeMessage(quotes, text) }
}

/** Drop quotes that were handed to the host (a sent or enqueued message already contains them). */
function releaseQuotes(scope, ids) {
  const gone = new Set(ids)

  for (const id of gone) {
    ranges.delete(id)
  }

  setList(scope, getList(scope).filter(q => !gone.has(q.id)))
}

function onMessageStart(event) {
  const now = Date.now()
  const sid = (event && event.session_id) || null
  const focusedSid = host.state.focusedSessionId.get()
  const focusedScope = currentScope()

  // A send from a draft had no runtime id yet: it belongs to the focused session,
  // and only when that is the session this event is about.
  const matches = p => {
    if (now - p.at >= PENDING_TTL_MS) {
      return false
    }

    if (p.sid) {
      return sid ? p.sid === sid : p.scope === focusedScope
    }

    return !!sid && sid === focusedSid && (p.scope === NEW_SCOPE || p.scope === focusedScope)
  }

  const done = pendingSends.filter(matches)

  pendingSends = pendingSends.filter(p => now - p.at < PENDING_TTL_MS && !done.includes(p))

  for (const p of done) {
    const gone = new Set(p.ids)

    for (const id of gone) {
      ranges.delete(id)
    }

    setList(p.scope, getList(p.scope).filter(q => !gone.has(q.id)))
  }
}

/**
 * Quotes-only send for the cases the native path cannot cover (the mark is missing, or the agent is busy).
 * The host never runs middleware for an empty draft (use-composer-submit.ts `payloadPresent`) and
 * host.composer.submit refuses empty text, so the quotes themselves are the text.
 * A typed draft is moved into the send (cleared first, restored if the host refuses).
 */
async function sendQuotes(sid, scope) {
  const quotes = getList(scope)

  if (sending || !quotes.length) {
    return false
  }

  sending = true

  let ok = false

  try {
    const raw = (await host.composer.getDraft(sid)) || ''
    const draft = stripMark(raw).trim()

    // The mark goes too: the composed text is what gets submitted.
    if (raw) {
      await host.composer.setDraft(sid, '')
    }

    // While the agent is busy the host steers or queues the text without running middleware on it,
    // so the quotes must already be inside; the hand-over is then final and the chips are released.
    const busy = host.state.busy.get()
    const text = draft && !busy ? draft : composeMessage(quotes, draft)

    selfSend = draft && !busy ? null : text

    ok = host.composer.submit(sid, text)

    if (!ok) {
      selfSend = null

      if (draft) {
        await host.composer.setDraft(sid, draft)
      }
    } else if (busy) {
      selfSend = null
      releaseQuotes(scope, quotes.map(q => q.id))
    }

    return ok
  } finally {
    sending = false
    // A refused send re-arms the mark; an accepted one leaves the draft to the host until message.start.
    void refreshDraftState(sid, scope, !ok)
  }
}

// ── chips (React, composer.top) ──────────────────────────────────────────────

function autosize(el, min, max) {
  el.style.height = 'auto'

  const h = Math.min(Math.max(el.scrollHeight, min), max)

  el.style.height = `${h}px`
  el.style.overflowY = el.scrollHeight > max ? 'auto' : 'hidden'
}

function ChipTip({ quote }) {
  return jsxs('div', {
    className: 'qa-tip',
    children: [
      jsx('div', { className: 'qa-tip-text', children: ellipsize(quote.plain, TIP_CHARS) }),
      quote.comment ? jsx('div', { className: 'qa-tip-comment', children: quote.comment }) : null
    ]
  })
}

function CommentEditor({ initial, onSave, onCancel }) {
  const tr = usePluginI18n(ID)
  const ref = useRef(null)
  // Removing a focused field can fire blur; settle exactly once.
  const settled = useRef(false)

  const finish = fn => {
    if (!settled.current) {
      settled.current = true
      fn()
    }
  }

  useEffect(() => {
    const el = ref.current

    if (el) {
      el.focus({ preventScroll: true })
      el.setSelectionRange(el.value.length, el.value.length)
      autosize(el, 24, 96)
    }
  }, [])

  return jsx('textarea', {
    ref,
    className: 'qa-edit-field',
    rows: 1,
    defaultValue: initial,
    placeholder: tr('placeholder'),
    'aria-label': tr('comment'),
    onInput: e => autosize(e.currentTarget, 24, 96),
    onKeyDown: e => {
      if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
        e.preventDefault()

        const value = e.currentTarget.value

        finish(() => onSave(value))
      } else if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        finish(onCancel)
      }
    },
    onBlur: e => {
      const value = e.currentTarget.value

      finish(() => onSave(value))
    }
  })
}

/** Chip buttons must not move focus (the composer / an open editor keeps it) nor bubble to the chip. */
function keepFocus(e) {
  e.preventDefault()
  e.stopPropagation()
}

function Chip({ quote, n, scope }) {
  const tr = usePluginI18n(ID)
  const [editing, setEditing] = useState(false)

  const save = value => {
    setEditing(false)

    if (value.trim() !== quote.comment) {
      updateComment(scope, quote.id, value.trim())
    }
  }

  return jsxs('div', {
    className: 'qa-chip',
    onMouseEnter: () => setHighlight(rangeFor(quote)),
    onMouseLeave: clearHighlight,
    children: [
      editing
        ? jsx(CommentEditor, { initial: quote.comment, onSave: save, onCancel: () => setEditing(false) })
        : jsx(Tip, {
            label: jsx(ChipTip, { quote }),
            children: jsxs('button', {
              type: 'button',
              className: 'qa-body',
              onMouseDown: keepFocus,
              onClick: () => revealQuote(quote),
              children: [
                jsx('span', { className: 'qa-q', children: oneLine(quote.plain) }),
                quote.comment ? jsx('span', { className: 'qa-c', children: `— ${oneLine(quote.comment)}` }) : null
              ]
            })
          }),
      editing
        ? null
        : jsx('button', {
            type: 'button',
            className: 'qa-btn',
            'aria-label': tr('edit'),
            title: tr('edit'),
            onMouseDown: keepFocus,
            onClick: e => {
              e.stopPropagation()
              setEditing(true)
            },
            children: jsx(Codicon, { name: 'edit', size: '0.8125rem' })
          }),
      jsx('button', {
        type: 'button',
        className: 'qa-btn',
        'aria-label': tr('remove'),
        title: tr('remove'),
        onMouseDown: keepFocus,
        onClick: e => {
          e.stopPropagation()
          clearHighlight()
          removeQuote(scope, quote.id)
        },
        children: jsx(Codicon, { name: 'close', size: '0.8125rem' })
      })
    ]
  })
}

/** Re-render when the focused chat changes (the primary composer follows focus). */
function Chips() {
  const { sessionId, storedSessionId } = useComposerSession()
  const tray = useRef(null)
  const seen = useRef(0)
  // A session that is still resuming has a runtime id but no stored id yet: use focus, not the draft list.
  const scope = storedSessionId || (sessionId ? host.state.focusedStoredSessionId.get() : null) || NEW_SCOPE
  const list = useSyncExternalStore(subscribe, () => getList(scope), () => EMPTY)
  const sid = sessionId || (scope === NEW_SCOPE ? 'new' : scope)

  const prev = useRef(null)

  // Adding / removing a chip keeps the mark in step (native Send); mounting or switching chats only reads.
  useEffect(() => {
    const paint = prev.current !== null && prev.current.scope === scope && prev.current.len !== list.length

    prev.current = { scope, len: list.length }
    void refreshDraftState(sid, scope, paint)
  }, [sid, scope, list.length])

  // A newly added chip (the last one) scrolls into view inside the tray.
  useEffect(() => {
    if (list.length > seen.current && tray.current) {
      tray.current.scrollTop = tray.current.scrollHeight
    }

    seen.current = list.length
  }, [list.length])

  if (!list.length) {
    return null
  }

  return jsxs('div', {
    ref: tray,
    [ATTR]: 'chips',
    className: 'qa-chips',
    children: list.map(quote => jsx(Chip, { quote, scope }, quote.id))
  })
}

// ── styles (theme tokens only) ───────────────────────────────────────────────

const CSS_TEXT = `
::highlight(${HL_KEPT}){background-color:color-mix(in srgb,var(--ui-text-primary) 10%,transparent)}
::highlight(${HL}){background-color:color-mix(in srgb,var(--ui-accent) 28%,transparent)}
.qa-chips{display:flex;flex-direction:column;align-items:stretch;gap:4px;padding:6px 8px 2px;font-size:.75rem;line-height:1rem;
  box-sizing:border-box;max-height:124px;overflow-y:auto;scrollbar-width:thin}
.qa-chip{flex:none;display:flex;align-items:center;gap:6px;width:100%;box-sizing:border-box;min-height:26px;padding:2px 4px 2px 8px;
  background:var(--ui-bg-elevated);color:var(--ui-text-primary);border:1px solid var(--ui-stroke-secondary);
  border-radius:var(--radius-lg);box-shadow:var(--shadow-nous)}
.qa-body{appearance:none;border:0;background:transparent;color:inherit;font:inherit;padding:0 2px;margin:0;cursor:pointer;
  display:flex;align-items:center;gap:6px;flex:1 1 auto;min-width:0;overflow:hidden;text-align:left}
.qa-q{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--ui-text-tertiary)}
.qa-c{flex:0 0 auto;max-width:45%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--ui-text-primary)}
.qa-btn{flex:none;appearance:none;border:0;background:transparent;color:var(--ui-text-tertiary);font:inherit;width:20px;height:20px;
  border-radius:calc(var(--radius-lg) - 2px);cursor:pointer;display:inline-flex;align-items:center;justify-content:center;padding:0}
.qa-btn:hover{background:var(--chrome-action-hover);color:var(--ui-text-primary)}
.qa-body:focus-visible,.qa-btn:focus-visible{outline:1px solid var(--ui-accent);outline-offset:1px}
.qa-edit-field{flex:1 1 auto;min-width:0;resize:none;border:1px solid var(--ui-stroke-secondary);border-radius:calc(var(--radius-lg) - 2px);
  background:var(--ui-bg-chrome);color:var(--ui-text-primary);font:inherit;padding:2px 6px;outline:none}
.qa-edit-field:focus{border-color:var(--ui-accent)}
.qa-tip{max-width:22rem;white-space:pre-wrap;word-break:break-word}
.qa-tip-comment{margin-top:4px;opacity:.8}
.qa-pill{position:fixed;left:0;top:0;width:300px;display:flex;flex-wrap:wrap;align-items:center;gap:4px;padding:6px;
  background:color-mix(in srgb,var(--ui-bg-elevated) 96%,transparent);backdrop-filter:blur(8px);color:var(--ui-text-primary);border:1px solid var(--ui-stroke-secondary);
  border-radius:var(--radius-lg);box-shadow:var(--shadow-md,var(--shadow-nous));z-index:var(--z-modal-popover);font-size:.75rem;line-height:1rem}
.qa-pill[hidden]{display:none}
.qa-excerpt{flex:1 1 0;min-width:0;max-width:170px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--ui-text-secondary)}
.qa-comment{flex:1 1 100%;box-sizing:border-box;resize:none;overflow:hidden;min-height:${TA_MIN}px;max-height:${TA_MAX}px;
  border:1px solid var(--ui-stroke-secondary);border-radius:calc(var(--radius-lg) - 2px);background:var(--ui-bg-chrome);
  color:var(--ui-text-primary);font:inherit;padding:6px 8px;outline:none}
.qa-comment::placeholder{color:var(--ui-text-quaternary)}
.qa-comment:focus{border-color:var(--ui-accent)}
.qa-actions{display:flex;flex:1 1 100%;align-items:center;gap:4px}
.qa-actions .qa-spacer{flex:1}
.qa-pill button{appearance:none;border:0;background:transparent;color:inherit;font:inherit;padding:2px 8px;border-radius:calc(var(--radius-lg) - 2px);cursor:pointer;white-space:nowrap}
.qa-pill button:hover{background:var(--chrome-action-hover)}
.qa-pill button:focus-visible{outline:1px solid var(--ui-accent);outline-offset:1px}
.qa-pill .qa-primary{background:var(--ui-accent);color:var(--ui-bg-elevated)}
.qa-pill .qa-primary:hover{background:var(--ui-accent);opacity:.9}
.qa-pill .qa-x{color:var(--ui-text-tertiary);padding:2px 6px}
`

function installStyle() {
  const style = document.createElement('style')

  style.id = STYLE_ID
  style.textContent = CSS_TEXT
  document.head.append(style)
  ctx.onDispose(() => style.remove())
}

// ── the pill (one tracked element on document.body) ──────────────────────────

function buildPill() {
  const pill = document.createElement('div')

  pill.className = 'qa-pill'
  pill.setAttribute(ATTR, 'pill')
  pill.setAttribute('role', 'dialog')
  pill.hidden = true

  const excerpt = document.createElement('span')
  const close = document.createElement('button')
  const field = document.createElement('textarea')
  const actions = document.createElement('div')
  const spacer = document.createElement('span')

  excerpt.className = 'qa-excerpt'
  close.type = 'button'
  close.className = 'qa-x'
  close.textContent = '×'
  field.className = 'qa-comment'
  field.rows = 1
  actions.className = 'qa-actions'
  spacer.className = 'qa-spacer'

  const quick = ['yes', 'no', 'more'].map(key => {
    const b = document.createElement('button')

    b.type = 'button'
    b.dataset.key = key

    return b
  })

  const submit = document.createElement('button')

  submit.type = 'button'
  submit.className = 'qa-primary'
  actions.append(...quick, spacer, submit)
  pill.append(excerpt, close, field, actions)

  return { pill, excerpt, close, field, quick, submit }
}

function register(c) {
  ctx = c
  lists.clear()
  listeners.clear()
  ranges.clear()
  pendingSends = []
  selfSend = null
  sending = false
  draftEmpty.clear()
  draftTokens.clear()
  draftSlash.clear()
  draftMarked.clear()
  middlewareAt.clear()
  keptMiss = new Map()
  counter = 0

  migrateLegacyStorage()
  ctx.i18n.register(STRINGS)
  installStyle()

  const ui = buildPill()
  const { pill, excerpt, close, field, quick, submit } = ui

  document.body.append(pill)
  ctx.onDispose(() => {
    pill.remove()
    clearHighlight()
    if (globalThis.CSS && globalThis.CSS.highlights) {
      globalThis.CSS.highlights.delete(HL_KEPT)
    }
    lists.clear()
    listeners.clear()
    ranges.clear()
    pendingSends = []
  })

  let current = null
  let lastSnap = null
  let mouseDown = false
  let raf = 0
  let cancelDelay = null

  const paletteData = { id: 'quote-selection', label: t('palette'), keywords: ['quote', 'ask', 'цитата'], run: () => {} }

  const localize = () => {
    field.placeholder = t('placeholder')
    close.setAttribute('aria-label', t('close'))
    submit.textContent = t('quote')
    submit.title = t('quoteHint')
    paletteData.label = t('palette')

    for (const b of quick) {
      b.textContent = t(b.dataset.key)
    }
  }

  localize()
  ctx.i18n.onLocaleChange(localize)

  const place = () => {
    if (pill.hidden || !current) {
      return
    }

    // Clamp to the chat surface (the app's top bar lives outside it), never beyond the window.
    const sb = current.surface && current.surface.isConnected ? current.surface.getBoundingClientRect() : null
    const minX = Math.max(0, sb ? sb.left : 0) + PILL_MARGIN
    const maxX = Math.min(window.innerWidth, sb ? sb.right : window.innerWidth) - PILL_MARGIN
    const minY = Math.max(0, sb ? sb.top : 0) + PILL_MARGIN
    const maxY = Math.min(window.innerHeight, sb ? sb.bottom : window.innerHeight) - PILL_MARGIN
    const { width, height } = pill.getBoundingClientRect()
    const r = current.rect
    const left = Math.min(Math.max(r.left + r.width / 2 - width / 2, minX), Math.max(minX, maxX - width))
    let top = r.top - height - PILL_GAP

    // No room above: place below the selection.
    if (top < minY) {
      top = r.bottom + PILL_GAP
    }

    if (top + height > maxY) {
      top = Math.max(minY, maxY - height)
    }

    pill.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`
  }

  const reanchor = () => {
    if (!current || !rangeAlive(current.range)) {
      return
    }

    const r = current.range.getBoundingClientRect()

    current.rect = { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width }
    place()
  }

  const grow = () => {
    autosize(field, TA_MIN, TA_MAX)
    place()
  }

  const closePill = () => {
    if (pill.hidden) {
      return
    }

    pill.hidden = true
    current = null
    field.value = ''
    clearHighlight()
  }

  const openPill = snap => {
    current = snap
    lastSnap = snap
    field.value = ''
    excerpt.textContent = `${ellipsize(snap.plain, EXCERPT_CHARS)}`
    excerpt.title = ''
    pill.hidden = false
    grow()
    // Focus the comment field at once; the highlight stands in for the native selection (copy is handled below).
    field.focus({ preventScroll: true })
    // The textarea steals the native selection; keep it visible as our own highlight.
    setHighlight(snap.range)
  }

  const commit = comment => {
    const snap = current

    closePill()
    commitSelection(snap, comment)
  }

  const quickReply = key => {
    const word = t(key)
    const typed = field.value.trim()

    commit(typed ? `${typed}\n${word}` : word)
  }

  const sameSelection = (a, b) => !!a && !!b && a.plain === b.plain && Math.abs(a.rect.top - b.rect.top) < 2

  const evaluate = () => {
    raf = 0

    if (mouseDown) {
      return
    }

    // While the user works inside the pill, the document selection is allowed to move.
    if (!pill.hidden && pill.contains(document.activeElement)) {
      return
    }

    const snap = readSelection()

    if (!snap) {
      closePill()

      return
    }

    lastSnap = snap

    if (!pill.hidden && sameSelection(snap, current)) {
      return
    }

    openPill(snap)
  }

  const queue = delay => {
    if (cancelDelay) {
      cancelDelay()
      cancelDelay = null
    }

    const run = () => {
      cancelDelay = null

      if (!raf) {
        raf = window.requestAnimationFrame(evaluate)
      }
    }

    if (delay > 0) {
      cancelDelay = ctx.setTimeout(run, delay)
    } else {
      run()
    }
  }

  ctx.onDispose(() => {
    if (raf) {
      window.cancelAnimationFrame(raf)
    }

    if (cancelDelay) {
      cancelDelay()
    }
  })

  // Pill interaction. Everything except the comment field keeps the selection alive.
  ctx.addEventListener(pill, 'mousedown', e => {
    if (e.target !== field) {
      e.preventDefault()
    }
  })
  ctx.addEventListener(close, 'click', closePill)
  ctx.addEventListener(submit, 'click', () => commit(field.value))

  for (const b of quick) {
    ctx.addEventListener(b, 'click', () => quickReply(b.dataset.key))
  }

  // The field has stolen the selection: the user's own copy (⌘C) with nothing selected in
  // the field copies the quoted text. This is the native copy event, not a plugin-initiated write.
  ctx.addEventListener(field, 'copy', e => {
    if (current && field.selectionStart === field.selectionEnd && e.clipboardData) {
      e.clipboardData.setData('text/plain', current.plain)
      e.preventDefault()
    }
  })
  ctx.addEventListener(field, 'input', grow)
  ctx.addEventListener(field, 'keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault()
      commit(field.value)
    }
  })

  // Document-level triggers.
  ctx.addEventListener(
    document,
    'mousedown',
    e => {
      if (pill.contains(e.target)) {
        return
      }

      mouseDown = true
      closePill()
    },
    true
  )
  ctx.addEventListener(document, 'mouseup', () => {
    mouseDown = false
    queue(PILL_DELAY_MS)
  })
  ctx.addEventListener(document, 'keyup', e => {
    if (!pill.contains(e.target)) {
      queue(PILL_DELAY_MS)
    }
  })
  ctx.addEventListener(document, 'selectionchange', () => queue(PILL_DELAY_MS))
  ctx.addEventListener(
    document,
    'keydown',
    e => {
      if (e.key === 'Escape' && !pill.hidden) {
        closePill()
      }
    },
    true
  )
  ctx.addEventListener(
    document,
    'scroll',
    e => {
      if (pill.hidden || pill.contains(e.target)) {
        return
      }

      // Streaming auto-scroll must not eat a typed comment: follow the text instead.
      if (field.value.trim()) {
        reanchor()
      } else {
        closePill()
      }
    },
    true
  )
  ctx.addEventListener(window, 'resize', () => (field.value.trim() ? reanchor() : closePill()))
  ctx.addEventListener(window, 'blur', () => {
    mouseDown = false

    if (!field.value.trim()) {
      closePill()
    }
  })

  // Contributions: all tracked and removed with the plugin.
  ctx.register({ id: 'chips', area: COMPOSER_AREAS.top, order: 50, render: () => jsx(Chips, {}) })
  ctx.register({ id: 'send', area: COMPOSER_AREAS.middleware, data: { handler: middleware } })
  paletteData.run = () => {
    const snap = readSelection() || (lastSnap && Date.now() - lastSnap.at < 30000 && rangeAlive(lastSnap.range) ? lastSnap : null)

    if (snap) {
      closePill()
      commitSelection(snap, '')
    }
  }

  // The same object is re-labelled by localize() when the app language changes.
  ctx.register({ id: 'palette', area: PALETTE_AREA, data: paletteData })
  ctx.onEvent('message.start', onMessageStart)

  // Enter in an empty composer sends the quotes; typing/paste/cut/drop/focus keep the tray's
  // "draft is empty" flag current (one getDraft per event, stale answers dropped).
  ctx.addEventListener(document, 'keydown', e => onEnterKey(e, fn => ctx.setTimeout(fn, 150)), { capture: true })

  const track = e => {
    const c = composerOf(e.target)

    if (c) {
      void refreshDraftState(c.sid, c.scope, true)
    }
  }

  for (const type of ['input', 'keyup', 'focusin']) {
    ctx.addEventListener(document, type, track, { capture: true })
  }

  for (const type of ['paste', 'cut', 'drop']) {
    ctx.addEventListener(document, type, e => ctx.setTimeout(() => track(e), 0), { capture: true })
  }

  pruneStored()
  refreshKept()

  // Stored-id rotation (context compression keeps the runtime session, changes the stored id):
  // verified after a short delay so a plain navigation A -> B (runtime id changes too) never migrates.
  let prevStored = host.state.focusedStoredSessionId.get()
  let prevRuntime = host.state.focusedSessionId.get()

  const onFocusChange = () => {
    const stored = host.state.focusedStoredSessionId.get()
    const runtime = host.state.focusedSessionId.get()

    if (stored !== prevStored) {
      if (prevStored && stored && prevRuntime) {
        const from = prevStored
        const to = stored
        const rt = prevRuntime

        ctx.setTimeout(() => {
          if (host.state.focusedStoredSessionId.get() === to && host.state.focusedSessionId.get() === rt) {
            migrateScope(from, to)
          }
        }, ROTATION_CHECK_MS)
      }

      refreshKept()
    }

    prevStored = stored
    prevRuntime = runtime
  }

  // The agent starts a turn while our mark sits in the draft: Send would steer/queue the mark without
  // running middleware, so take it out (Enter is taken over while busy, see onEnterKey).
  ctx.onDispose(
    host.state.busy.listen(busy => {
      const scope = currentScope()

      if (busy && draftMarked.get(scope)) {
        void refreshDraftState(host.state.focusedSessionId.get() || 'new', scope, true)
      }
    })
  )

  ctx.onDispose(host.state.focusedStoredSessionId.listen(onFocusChange))
  ctx.onDispose(host.state.focusedSessionId.listen(onFocusChange))
}

export const _test = { releaseQuotes, quoteBlock, onEnterKey, composerForTarget, stripMark, MARK, refreshDraftState, isDraftEmpty, composerOf, sendQuotes, STRINGS, migrateScope, migrateLegacyStorage, pruneStored, scopeForSurface, composeMessage, neutralizeRefs, quoteBlock, capQuote, fragmentToText, middleware, onMessageStart, Chips, getList, setList, refind }

export default {
  id: ID,
  name: 'Hermes Quote Chips',
  description: 'Quote chat selections as chips above the composer; quotes are prepended to the message on send.',
  register
}
