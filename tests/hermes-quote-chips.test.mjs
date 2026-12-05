import assert from 'node:assert/strict'
import { beforeEach, describe, test } from 'node:test'

import { register } from 'node:module'

// Maps the SDK specifiers to stubs; plugin.js must be imported only after this.
register('./hooks.mjs', import.meta.url)

const { default: plugin, _test } = await import('../desktop/plugin.js')
const { calls, state, setComposerSession, host } = await import('./stubs/sdk.mjs')
const { forced } = await import('./stubs/react.mjs')

// ── a fake ctx that records every tracked resource ───────────────────────────
function makeCtx() {
  const store = new Map()
  const registered = []
  const disposers = []
  const events = {}

  return {
    registered,
    disposers,
    events,
    store,
    source: 'plugin:hermes-quote-chips',
    register: c => (registered.push(c), () => {}),
    onEvent: (type, fn) => ((events[type] ||= []).push(fn), () => {}),
    onDispose: fn => disposers.push(fn),
    setTimeout: () => () => {},
    listeners: [],
    addEventListener(target, type, fn, opts) { this.listeners.push({ target, type, fn, opts }); return () => {} },
    storage: {
      get: (k, d) => (store.has(k) ? JSON.parse(store.get(k)) : d),
      set: (k, v) => store.set(k, JSON.stringify(v)),
      remove: k => store.delete(k)
    },
    i18n: { register: () => () => {}, t: k => k, onLocaleChange: () => () => {} }
  }
}

// ── just enough DOM for register() to run ────────────────────────────────────
function fakeEl(tag) {
  const el = {
    tagName: tag.toUpperCase(),
    children: [],
    style: {},
    dataset: {},
    attrs: {},
    hidden: false,
    append(...kids) { this.children.push(...kids) },
    remove() { this.removed = true },
    setAttribute(k, v) { this.attrs[k] = v },
    contains() { return false },
    getBoundingClientRect() { return { width: 300, height: 80 } }
  }

  return el
}

globalThis.document = {
  head: fakeEl('head'),
  body: fakeEl('body'),
  createElement: fakeEl,
  activeElement: null
}
globalThis.window = { innerWidth: 1000, innerHeight: 800, getSelection: () => null }

const quote = (id, comment = '') => ({ id, text: `text ${id}`, plain: `text ${id}`, comment, createdAt: 1 })

let ctx

beforeEach(() => {
  state.focusedStoredSessionId.set('s1')
  state.focusedSessionId.set('rt1')
  calls.focus.length = 0
  ctx = makeCtx()
  plugin.register(ctx)
})

describe('register', () => {
  test('contract: id, name, tracked contributions only', () => {
    assert.equal(plugin.id, 'hermes-quote-chips')
    const areas = ctx.registered.map(c => c.area)

    assert.deepEqual(areas.sort(), ['composer.middleware', 'composer.top', 'palette'])
    assert.equal(typeof ctx.events['message.start'][0], 'function')
    assert.ok(ctx.disposers.length >= 2, 'style/pill/highlight cleanup registered')
  })

  test('dispose removes the pill and the style element', () => {
    const pill = document.body.children.at(-1)
    const style = document.head.children.at(-1)

    ctx.disposers.forEach(fn => fn())
    assert.equal(pill.removed, true)
    assert.equal(style.removed, true)
  })
})

describe('composeMessage', () => {
  const { composeMessage } = _test

  test('one quote: no marker; comment, then typed text', () => {
    assert.equal(composeMessage([quote('a', 'why?')], 'hello'), '│ text a\nwhy?\n\nhello')
  })

  test('several quotes: no numbering, separated by blank lines', () => {
    assert.equal(composeMessage([quote('a', 'one'), quote('b')], 'go'), '│ text a\none\n\n│ text b\n\ngo')
  })

  test('no typed text: only the quotes; multi-line quote keeps blank > lines', () => {
    const q = { ...quote('a'), text: 'l1\n\nl2' }

    assert.equal(composeMessage([q], '  '), '│ l1\n│\n│ l2')
  })

  test('capQuote cuts long text with an ellipsis', () => {
    const out = _test.capQuote('x'.repeat(5000))

    assert.ok(out.length <= 4001)
    assert.ok(out.endsWith('…'))
    assert.equal(_test.capQuote('short'), 'short')
  })
})

describe('middleware + clearing on send confirmation', () => {
  test('no quotes: draft passes through untouched', () => {
    const draft = { text: 'hi' }

    assert.equal(_test.middleware(draft), draft)
  })

  test('prepends quotes, keeps attachments, leaves chips until message.start', () => {
    _test.setList('s1', [quote('a', 'c')])
    const att = [{ id: 1 }]
    const out = _test.middleware({ text: 'ask', attachments: att })

    assert.equal(out.text, '│ text a\nc\n\nask')
    assert.equal(out.attachments, att)
    assert.equal(_test.getList('s1').length, 1, 'not cleared synchronously')

    ctx.events['message.start'][0]({ session_id: 'other' })
    assert.equal(_test.getList('s1').length, 1, 'other session does not clear')

    ctx.events['message.start'][0]({ session_id: 'rt1' })
    assert.equal(_test.getList('s1').length, 0)
    assert.equal(ctx.store.has('quotes:s1'), false, 'storage cleaned')
  })

  test('quotes added after the send survive the confirmation', () => {
    _test.setList('s1', [quote('a')])
    _test.middleware({ text: 'ask' })
    _test.setList('s1', [..._test.getList('s1'), quote('b')])
    ctx.events['message.start'][0]({ session_id: 'rt1' })
    assert.deepEqual(_test.getList('s1').map(q => q.id), ['b'])
  })

  test('slash commands are not rewritten', () => {
    _test.setList('s1', [quote('a')])
    const draft = { text: '/help' }

    assert.equal(_test.middleware(draft), draft)
  })

  test('new-draft scope: matched only by the focused session', () => {
    state.focusedStoredSessionId.set(null)
    state.focusedSessionId.set(null)
    _test.setList('new', [quote('n')])
    assert.equal(_test.middleware({ text: 'x' }).text, '│ text n\n\nx')
    ctx.events['message.start'][0]({ session_id: 'foreign' })
    assert.equal(_test.getList('new').length, 1, 'foreign session does not clear')
    state.focusedSessionId.set('fresh')
    ctx.events['message.start'][0]({ session_id: 'fresh' })
    assert.equal(_test.getList('new').length, 0)
  })

  test('empty text and attachment-only drafts are not rewritten', () => {
    _test.setList('s1', [quote('a')])
    const draft = { text: '  ', attachments: [{}] }

    assert.equal(_test.middleware(draft), draft)
  })

  test('pending send expires after the TTL', () => {
    _test.setList('s1', [quote('a')])
    const real = Date.now
    const t0 = real()

    _test.middleware({ text: 'x' })
    Date.now = () => t0 + 3 * 60 * 1000
    ctx.events['message.start'][0]({ session_id: 'rt1' })
    Date.now = real
    assert.equal(_test.getList('s1').length, 1)
  })
})

describe('storage', () => {
  test('persists text/comment/createdAt per session key, never a Range', () => {
    _test.setList('s1', [quote('a', 'c')])
    const saved = JSON.parse(ctx.store.get('quotes:s1'))

    assert.deepEqual(Object.keys(saved[0]).sort(), ['comment', 'createdAt', 'id', 'plain', 'text'])
  })

  test('restores after a reload and drops malformed rows', () => {
    ctx.store.set('quotes:s2', JSON.stringify([quote('a'), { nope: true }]))
    plugin.register(ctx)
    assert.deepEqual(_test.getList('s2').map(q => q.id), ['a'])
  })
})

describe('chips component', () => {
  test('null when empty, one chip per quote otherwise', () => {
    assert.equal(_test.Chips(), null)
    _test.setList('s1', [quote('a'), quote('b')])
    const tree = _test.Chips()

    const chips = tree.props.children

    assert.equal(chips.length, 2)
    assert.equal(chips[1].props.scope, 's1')
    assert.ok(!JSON.stringify(tree.props.className).includes('foot'), 'no separate footer row in the tray')
  })

  test('a resuming session uses the focused scope', () => {
    _test.setList('s1', [quote('a')])
    setComposerSession({ sessionId: 'rt1', storedSessionId: null })
    assert.equal(_test.Chips().props.children[0].props.scope, 's1', 'focused stored id s1 while resuming')
    setComposerSession({ sessionId: 'rt1', storedSessionId: 's1' })
  })
})

describe('selection → text (fragmentToText)', () => {
  const T = value => ({ nodeType: 3, nodeValue: value, textContent: value })
  const text = (node) => (node.nodeType === 3 ? node.nodeValue : (node.childNodes || []).map(text).join(''))
  const el = (tagName, ...kids) => {
    const node = { nodeType: 1, tagName, childNodes: kids, getAttribute: () => null, className: '' }

    Object.defineProperty(node, 'textContent', { get: () => text(node) })

    return node
  }
  const attr = (node, name, value) => ((node.getAttribute = k => (k === name ? value : null)), node)
  const frag = (...kids) => ({ nodeType: 11, childNodes: kids })
  const f = (...kids) => _test.fragmentToText(frag(...kids))

  test('paragraphs are separated by a blank line; inline markup keeps only its text', () => {
    assert.equal(f(el('P', T('a '), el('STRONG', T('b')), T(' c')), el('P', el('CODE', T('x')))), 'a b c\n\nx')
  })

  test('whitespace collapses like rendered text; <br> breaks the line', () => {
    assert.equal(f(el('P', T('  one\n   two  '), el('BR'), T('three   '))), 'one two\nthree')
  })

  test('bullet and numbered lists, nested items indented', () => {
    const ul = el('UL', el('LI', T('a')), el('LI', T('b'), el('UL', el('LI', T('b1')), el('LI', T('b2')))))
    const ol = attr(el('OL', el('LI', T('x')), el('LI', T('y'))), 'start', '3')

    assert.equal(f(ul), '• a\n• b\n  • b1\n  • b2')
    assert.equal(f(ol), '3. x\n4. y')
    assert.equal(f(el('P', T('intro')), ul), 'intro\n\n• a\n• b\n  • b1\n  • b2')
  })

  test('a single selected list item has no marker', () => {
    assert.equal(f(el('UL', el('LI', T('only this')))), 'only this')
  })

  test('code block keeps its lines and indentation, without fences', () => {
    const pre = el('PRE', el('CODE', T('function f() {\n  return 1\n}\n')))

    assert.equal(f(el('P', T('see:')), pre, el('P', T('done'))), 'see:\n\nfunction f() {\n  return 1\n}\n\ndone')
  })

  test('link keeps its text only', () => {
    assert.equal(f(el('P', T('go to '), attr(el('A', T('the docs')), 'href', 'https://example.com'), T('.'))), 'go to the docs.')
  })

  test('partial selection across elements: tail of one paragraph, a whole one, head of the next', () => {
    assert.equal(f(el('P', T('ond half.')), el('P', T('Middle paragraph.')), el('P', T('Start of th'))), 'ond half.\n\nMiddle paragraph.\n\nStart of th')
  })

  test('partial selection starting inside a list item and ending in the next', () => {
    assert.equal(f(el('UL', el('LI', T('rest of one')), el('LI', T('start of tw')))), '• rest of one\n• start of tw')
  })

  test('table cells are joined with " | "; scripts, buttons and our own elements are skipped', () => {
    const row = el('TR', el('TD', T('a')), el('TD', T('b')))
    const own = attr(el('DIV', T('pill')), 'data-hermes-quote-chips', 'pill')

    assert.equal(f(el('TABLE', row), el('BUTTON', T('Copy')), el('SCRIPT', T('x=1')), own), 'a | b')
  })

  test('divs only start a new line; leading and trailing blanks are trimmed', () => {
    assert.equal(f(el('DIV', T('one')), el('DIV', T(' two '))), 'one\ntwo')
    assert.equal(f(T('   ')), '')
  })
})

describe('scope, migration, prune, cap', () => {
  const surface = target => ({ getAttribute: k => (k === 'data-composer-target' ? target : null) })

  test('a tile surface names its own stored id; main follows focus', () => {
    assert.equal(_test.scopeForSurface(surface('tile:abc')), 'abc')
    assert.equal(_test.scopeForSurface(surface('main')), 's1')
    assert.equal(_test.scopeForSurface(null), 's1')
  })

  test('migrateScope moves quotes to the rotated id', () => {
    _test.setList('old', [quote('a')])
    _test.migrateScope('old', 'new-id')
    assert.equal(_test.getList('old').length, 0)
    assert.deepEqual(_test.getList('new-id').map(q => q.id), ['a'])
    assert.equal(ctx.store.has('quotes:old'), false)
  })

  test('rotation is verified: navigation to another runtime does not migrate', async () => {
    const timers = []

    ctx.setTimeout = fn => (timers.push(fn), () => {})
    plugin.register(ctx)
    _test.setList('s1', [quote('a')])
    state.focusedStoredSessionId.set('s2')
    state.focusedSessionId.set('rt2')
    timers.forEach(fn => fn())
    assert.equal(_test.getList('s2').length, 0, 'navigation keeps lists apart')
  })

  test('prune drops quotes older than 7 days and stale draft quotes after 24h', () => {
    const day = 24 * 3600 * 1000
    const now = Date.now()

    _test.setList('s9', [{ ...quote('old'), createdAt: now - 8 * day }, { ...quote('fresh'), createdAt: now }])
    _test.setList('new', [{ ...quote('d'), createdAt: now - 2 * day }])
    _test.pruneStored()
    assert.deepEqual(_test.getList('s9').map(q => q.id), ['fresh'])
    assert.equal(_test.getList('new').length, 0)
  })

  test('all quotes together are capped at 16000 chars; typed text is kept', () => {
    const big = { ...quote('a'), text: 'x'.repeat(9000) }
    const out = _test.composeMessage([big, { ...big, id: 'b' }, { ...big, id: 'c' }], 'typed')

    assert.ok(out.length < 16000 + 100)
    assert.ok(out.endsWith('typed'))
    assert.ok(out.includes('…'))
  })
})

describe('i18n table', () => {
  test('every locale defines the same keys as en, no empty strings', () => {
    const en = Object.keys(_test.STRINGS.en).sort()

    for (const [locale, lang] of Object.entries(_test.STRINGS)) {
      assert.deepEqual(Object.keys(lang).sort(), en, `locale ${locale}`)

      for (const v of Object.values(lang)) {
        assert.ok(typeof v === 'string' && v.length, `locale ${locale}`)
      }
    }
    assert.deepEqual(
      Object.keys(_test.STRINGS).sort(),
      ['af', 'ar', 'de', 'en', 'es', 'fr', 'ga', 'hu', 'it', 'ja', 'ko', 'pt', 'ru', 'tr', 'uk', 'zh', 'zh-hant']
    )
  })

  test('the registered table is passed whole and a locale switch relabels the palette row', () => {
    let bundles = null
    let locale = 'en'
    let listener = null

    ctx = makeCtx()
    ctx.i18n = {
      register: b => ((bundles = b), () => {}),
      t: k => _test.STRINGS[locale][k],
      onLocaleChange: fn => ((listener = fn), () => {})
    }
    plugin.register(ctx)
    assert.equal(bundles, _test.STRINGS)

    const row = ctx.registered.find(c => c.area === 'palette')

    assert.equal(row.data.label, 'Quote selection')
    locale = 'ru'
    listener()
    assert.equal(row.data.label, 'Процитировать выделенное')
  })
})

describe('quotes-only send', () => {
  beforeEach(() => {
    calls.submit = []
    host.composer.draft = ''
    host.composer.refuse = false
  })

  test('empty draft: submits the composed quotes once; middleware does not prepend again', async () => {
    _test.setList('s1', [quote('a', 'c')])
    assert.equal(await _test.sendQuotes('rt1', 's1'), true)
    assert.deepEqual(calls.submit, [{ sid: 'rt1', text: '│ text a\nc' }])

    // what the host does with the external submit: run middleware over the same text
    const out = _test.middleware({ text: calls.submit[0].text })

    assert.equal(out.text, '│ text a\nc')
    ctx.events['message.start'][0]({ session_id: 'rt1' })
    assert.equal(_test.getList('s1').length, 0, 'cleared on confirmation')
  })

  test('typed draft: moved into the send and the middleware prepends the quotes', async () => {
    _test.setList('s1', [quote('a')])
    host.composer.draft = 'my question'
    await _test.sendQuotes('rt1', 's1')
    assert.equal(host.composer.draft, '')
    assert.equal(calls.submit[0].text, 'my question')
    assert.equal(_test.middleware({ text: 'my question' }).text, '│ text a\n\nmy question')
  })

  test('refused submit restores the draft; no quotes means no send', async () => {
    _test.setList('s1', [quote('a')])
    host.composer.draft = 'keep me'
    host.composer.refuse = true
    assert.equal(await _test.sendQuotes('rt1', 's1'), false)
    assert.equal(host.composer.draft, 'keep me')
    assert.equal(await _test.sendQuotes('rt1', 'empty-scope'), false)
  })

  test('there are 17 locales', () => {
    assert.equal(Object.keys(_test.STRINGS).length, 17)
  })
})

describe('line format details', () => {
  test('blank runs collapse, edges are trimmed, every line gets the bar', () => {
    const q = { ...quote('a'), text: '\n\nl1\n\n\n\nl2  \n\n' }

    assert.equal(_test.quoteBlock(q.text), '│ l1\n│\n│ l2')
    assert.equal(_test.quoteBlock('  indented\n    code'), '│   indented\n│     code')
  })

  test('the 16000 cap still applies to the line format', () => {
    const big = { ...quote('a'), text: Array.from({ length: 3000 }, (_, i) => `line ${i}`).join('\n') }
    const out = _test.composeMessage([big, { ...big, id: 'b' }], 'typed')

    assert.ok(out.length < 16100 && out.endsWith('typed') && out.includes('…'))
  })
})

describe('Enter sends quotes only from an empty composer', () => {
  const surface = { getAttribute: () => 'main' }
  const editor = { nodeType: 1, isContentEditable: true, closest: sel => (sel === '[data-composer-target]' ? surface : null) }
  const enter = { key: 'Enter', target: editor }
  let timers

  beforeEach(() => {
    calls.submit = []
    host.composer.draft = ''
    timers = []
    _test.setList('s1', [quote('a')])
  })

  const press = (e = enter) => {
    _test.onEnterKey(e, fn => timers.push(fn))
    timers.forEach(fn => fn())

    return new Promise(r => setTimeout(r, 5))
  }

  test('empty tracked draft: quotes are submitted', async () => {
    await press()
    assert.equal(calls.submit.length, 1)
    assert.equal(calls.submit[0].text, '│ text a')
  })

  test('modifiers, IME, non-composer targets, and no quotes do nothing', async () => {
    await press({ ...enter, shiftKey: true })
    await press({ ...enter, isComposing: true })
    await press({ key: 'Enter', target: { nodeType: 1, isContentEditable: true, closest: () => null } })
    _test.setList('s1', [])
    await press()
    assert.equal(calls.submit.length, 0)
  })

  test('tracked non-empty draft: host sends, we do nothing', async () => {
    host.composer.draft = 'typed'
    await _test.refreshDraftState('rt1', 's1')
    assert.equal(_test.isDraftEmpty('s1'), false)
    await press()
    assert.equal(calls.submit.length, 0)
  })

  test('a middleware run after the keydown (host sent typed text) cancels our send', async () => {
    const real = Date.now
    const t0 = real()

    Date.now = () => t0
    _test.onEnterKey(enter, fn => timers.push(fn))
    Date.now = () => t0 + 10
    _test.middleware({ text: 'typed' })
    Date.now = real
    timers.forEach(fn => fn())
    await new Promise(r => setTimeout(r, 5))
    assert.equal(calls.submit.length, 0)
  })

  test('a draft holding only our mark counts as empty; the host sends it natively', async () => {
    host.composer.draft = _test.MARK
    await _test.refreshDraftState('rt1', 's1')
    assert.equal(_test.isDraftEmpty('s1'), true)
    await press()
    assert.equal(calls.submit.length, 0, 'Enter is left to the host while the mark is in the draft')
  })

  test('a popped-out composer is found through data-floating-composer-target', () => {
    const floating = { getAttribute: n => (n === 'data-floating-composer-target' ? 'tile:s7' : null) }
    const el = { nodeType: 1, isContentEditable: true, closest: sel => (sel === '[data-floating-composer-target]' ? floating : null) }

    assert.deepEqual(_test.composerOf(el), { scope: 's7', sid: 's7' })
  })

  test('composerForTarget: tile id, else the focused chat', () => {
    assert.deepEqual(_test.composerForTarget('tile:s9'), { scope: 's9', sid: 's9' })
    assert.deepEqual(_test.composerForTarget('main'), { scope: 's1', sid: 'rt1' })
  })

  test('registers capture listeners for keydown and draft tracking', () => {
    const types = ctx.listeners.filter(l => l.target === document && l.opts && l.opts.capture).map(l => l.type)

    for (const t of ['keydown', 'input', 'keyup', 'paste', 'cut', 'drop', 'focusin']) {
      assert.ok(types.includes(t), t)
    }
  })
})

describe('mark keeps native Send and Enter working with an empty draft', () => {
  const { MARK } = _test

  beforeEach(() => {
    calls.submit = []
    host.composer.draft = ''
    state.busy.set(false)
    _test.setList('s1', [quote('a', 'c')])
  })

  test('paint puts the mark into an empty draft while quotes wait', async () => {
    await _test.refreshDraftState('rt1', 's1', true)
    assert.equal(host.composer.draft, MARK)
    await _test.refreshDraftState('rt1', 's1', true)
    assert.equal(host.composer.draft, MARK, 'idempotent')
  })

  test('without paint the draft is only read', async () => {
    await _test.refreshDraftState('rt1', 's1')
    assert.equal(host.composer.draft, '')
  })

  test('typed text, a busy agent, no quotes: no mark; a leftover mark is removed', async () => {
    host.composer.draft = 'typing'
    await _test.refreshDraftState('rt1', 's1', true)
    assert.equal(host.composer.draft, 'typing')

    host.composer.draft = ''
    state.busy.set(true)
    await _test.refreshDraftState('rt1', 's1', true)
    assert.equal(host.composer.draft, '')
    state.busy.set(false)

    host.composer.draft = MARK
    state.busy.set(true)
    await _test.refreshDraftState('rt1', 's1', true)
    assert.equal(host.composer.draft, '', 'busy: mark removed')
    state.busy.set(false)

    host.composer.draft = MARK
    _test.setList('s1', [])
    await _test.refreshDraftState('rt1', 's1', true)
    assert.equal(host.composer.draft, '', 'no quotes: mark removed')
  })

  test('middleware: mark only -> the quotes are the message, mark removed', () => {
    const out = _test.middleware({ text: MARK })

    assert.equal(out.text, '│ text a\nc')
    ctx.events['message.start'][0]({ session_id: 'rt1' })
    assert.equal(_test.getList('s1').length, 0)
  })

  test('middleware: typed text after the mark keeps the text, drops the mark, prepends quotes', () => {
    assert.equal(_test.middleware({ text: `${MARK}hello` }).text, '│ text a\nc\n\nhello')
  })

  test('middleware: mark + attachment keeps the attachment', () => {
    const out = _test.middleware({ text: MARK, attachments: [{ id: 'x' }] })

    assert.deepEqual(out.attachments, [{ id: 'x' }])
    assert.equal(out.text, '│ text a\nc')
  })

  test('middleware: leftover mark without quotes cancels the send', () => {
    _test.setList('s1', [])
    assert.equal(_test.middleware({ text: MARK }), null)
    assert.equal(_test.middleware({ text: `${MARK}hi` }).text, 'hi')
  })

  test('middleware: a slash command with a mark is passed on without it', () => {
    assert.equal(_test.middleware({ text: `${MARK}/help` }).text, '/help')
  })

  test('quotes-only send over a marked draft clears the mark and submits the composed text', async () => {
    host.composer.draft = MARK
    assert.equal(await _test.sendQuotes('rt1', 's1'), true)
    assert.equal(calls.submit.at(-1).text, '│ text a\nc')
  })
})

describe('busy session', () => {
  beforeEach(() => {
    calls.submit = []
    host.composer.draft = ''
    host.composer.refuse = false
    state.busy.set(true)
  })

  test('middleware while busy releases the chips right away (message.start may be far away)', () => {
    const timers = []

    ctx.setTimeout = fn => (timers.push(fn), () => {})
    plugin.register(ctx)
    _test.setList('s1', [quote('a')])

    const out = _test.middleware({ text: 'follow up' })

    assert.equal(out.text, '│ text a\n\nfollow up')
    timers.forEach(fn => fn())
    assert.equal(_test.getList('s1').length, 0)
    state.busy.set(false)
  })

  test('quotes-only send while busy: composed text is handed over and chips are released', async () => {
    _test.setList('s1', [quote('a', 'c')])
    assert.equal(await _test.sendQuotes('rt1', 's1'), true)
    assert.equal(calls.submit[0].text, '│ text a\nc')
    assert.equal(_test.getList('s1').length, 0)
    state.busy.set(false)
  })

  test('typed draft while busy: quotes are put in front by us (steer bypasses middleware)', async () => {
    _test.setList('s1', [quote('a')])
    host.composer.draft = 'now'
    await _test.sendQuotes('rt1', 's1')
    assert.equal(calls.submit[0].text, '│ text a\n\nnow')
    assert.equal(_test.getList('s1').length, 0)
    state.busy.set(false)
  })

  test('a refused busy hand-over keeps the chips and restores the draft', async () => {
    _test.setList('s1', [quote('a')])
    host.composer.draft = 'now'
    host.composer.refuse = true
    assert.equal(await _test.sendQuotes('rt1', 's1'), false)
    assert.equal(_test.getList('s1').length, 1)
    assert.equal(host.composer.draft, 'now')
    state.busy.set(false)
  })
})

describe('busy Enter is taken over', () => {
  const surface = { getAttribute: () => 'main' }
  const editor = { nodeType: 1, isContentEditable: true, closest: sel => (sel === '[data-composer-target]' ? surface : null) }

  const key = () => {
    const ev = { key: 'Enter', target: editor, prevented: false, stopped: false }

    ev.preventDefault = () => (ev.prevented = true)
    ev.stopImmediatePropagation = () => (ev.stopped = true)

    return ev
  }

  beforeEach(() => {
    calls.submit = []
    host.composer.draft = 'steer me'
    host.composer.refuse = false
    state.busy.set(true)
    _test.setList('s1', [quote('a')])
  })

  test('busy + quotes: Enter is swallowed and quotes + draft go through submit; chips released', async () => {
    const ev = key()

    _test.onEnterKey(ev, () => {})
    await new Promise(r => setTimeout(r, 5))
    assert.ok(ev.prevented && ev.stopped)
    assert.equal(calls.submit[0].text, '│ text a\n\nsteer me')
    assert.equal(_test.getList('s1').length, 0)
    state.busy.set(false)
  })

  test('busy but no quotes, or a slash draft: the host keeps its Enter', async () => {
    _test.setList('s1', [])

    const ev = key()

    _test.onEnterKey(ev, () => {})
    assert.equal(ev.prevented, false)

    _test.setList('s1', [quote('a')])
    host.composer.draft = '/stop'
    await _test.refreshDraftState('rt1', 's1')

    const ev2 = key()

    _test.onEnterKey(ev2, () => {})
    assert.equal(ev2.prevented, false)
    state.busy.set(false)
  })

  test('idle Enter is not swallowed', () => {
    state.busy.set(false)

    const ev = key()

    _test.onEnterKey(ev, fn => fn())
    assert.equal(ev.prevented, false)
  })
})

describe('context reference neutralization', () => {
  const { neutralizeRefs, composeMessage } = _test
  const Z = '‍'
  // Mirror of Hermes' agent/context_references.py patterns: a match here means the host would expand it.
  const HOST = /(?<![\w/])@(?:(?:diff|staged)\b|(?:file|folder|git|url):\S+)/
  const HOST_PLUGIN = /(?<![\w/])@[a-zA-Z][a-zA-Z0-9_-]*:\S+/

  test('built-in references get a zero-width joiner after the @', () => {
    for (const ref of ['@file:/etc/hosts', '@folder:src/', '@git:3', '@url:https://example.com', '@diff', '@staged']) {
      const out = neutralizeRefs(`see ${ref} here`)

      assert.equal(out, `see @${Z}${ref.slice(1)} here`)
      assert.ok(!HOST.test(out), `${ref} must no longer parse`)
    }
  })

  test('plugin prefixes (@word:value) are neutralized too', () => {
    const out = neutralizeRefs('look at @session:abc and @Issue:42')

    assert.ok(!HOST_PLUGIN.test(out))
    assert.equal(out, `look at @${Z}session:abc and @${Z}Issue:42`)
  })

  test('ordinary text is untouched: emails, handles, @ in the middle of a word, paths', () => {
    for (const text of ['mail me at a@b.com', '@alice said hi', 'user@file:x', 'a/@diff', '@diffs', 'no refs']) {
      assert.equal(neutralizeRefs(text), text)
    }
  })

  test('composeMessage neutralizes quoted text and comments, never the typed message', () => {
    const q = { ...quote('a'), text: 'run @file:secret.txt\n@diff', comment: 'and @url:https://x.y' }
    const out = composeMessage([q], 'my own @file:notes.md')
    const [quoted, typed] = out.split('\n\nmy own ')

    assert.ok(!HOST.test(quoted), 'quoted text and comment are inert')
    assert.ok(!HOST_PLUGIN.test(quoted))
    assert.equal(typed, '@file:notes.md', 'the user typed this: left as is')
    assert.ok(quoted.includes(`@${Z}file:secret.txt`) && quoted.includes(`@${Z}diff`) && quoted.includes(`@${Z}url:`))
  })
})

describe('one-time migration from quote-ask and quote-chips', () => {
  const OLD = 'hermes.plugin.quote-ask.'

  function fakeLs(entries) {
    const data = new Map(Object.entries(entries))

    return {
      data,
      get length() { return data.size },
      key: i => [...data.keys()][i] ?? null,
      getItem: k => (data.has(k) ? data.get(k) : null),
      removeItem: k => data.delete(k)
    }
  }

  test('copies quotes and index into the new namespace, then removes the old keys', () => {
    const ls = fakeLs({
      [`${OLD}quotes:s9`]: JSON.stringify([quote('a', 'c')]),
      [`${OLD}quotes:new`]: JSON.stringify([quote('b')]),
      [`${OLD}index`]: JSON.stringify(['s9', 'new']),
      'hermes.plugin.other.keep': '1'
    })

    assert.equal(_test.migrateLegacyStorage(ls), 2)
    assert.deepEqual(ctx.storage.get('quotes:s9', []).map(q => q.id), ['a'])
    assert.equal(ctx.storage.get('quotes:s9', [])[0].comment, 'c')
    assert.deepEqual(ctx.storage.get('index', []).sort(), ['new', 's9'])
    assert.equal(ctx.storage.get('migrated-legacy-ids', false), true)
    assert.deepEqual([...ls.data.keys()], ['hermes.plugin.other.keep'], 'only the old id keys are removed')
  })

  test('also migrates the interim quote-chips id', () => {
    const ls = fakeLs({
      'hermes.plugin.quote-chips.quotes:s5': JSON.stringify([quote('q')]),
      'hermes.plugin.quote-chips.index': JSON.stringify(['s5']),
      'hermes.plugin.hermes-quote-chips.quotes:s5': JSON.stringify([quote('mine')])
    })

    assert.equal(_test.migrateLegacyStorage(ls), 1)
    assert.deepEqual(ctx.storage.get('quotes:s5', []).map(q => q.id), ['q'])
    assert.deepEqual([...ls.data.keys()], ['hermes.plugin.hermes-quote-chips.quotes:s5'], 'own namespace untouched')
  })

  test('runs once and merges without duplicating ids', () => {
    ctx.storage.set('quotes:s9', [quote('a')])
    const ls = fakeLs({ [`${OLD}quotes:s9`]: JSON.stringify([quote('a'), quote('z')]) })

    _test.migrateLegacyStorage(ls)
    assert.deepEqual(ctx.storage.get('quotes:s9', []).map(q => q.id), ['a', 'z'])

    ls.data.set(`${OLD}quotes:s9`, JSON.stringify([quote('late')]))
    assert.equal(_test.migrateLegacyStorage(ls), 0, 'flag set: a reappearing old key is ignored')
    assert.deepEqual(ctx.storage.get('quotes:s9', []).map(q => q.id), ['a', 'z'])
  })

  test('malformed old data and missing localStorage never throw', () => {
    assert.equal(_test.migrateLegacyStorage(fakeLs({ [`${OLD}quotes:s1`]: '{not json' })), 0)
    assert.equal(_test.migrateLegacyStorage(null), 0)
  })
})

describe('quote order', () => {
  test('quotes are sent in the order they were made, oldest first', () => {
    const q = (text, createdAt) => ({ id: text, text, comment: '', createdAt })
    const out = _test.composeMessage([q('three', 3), q('one', 1), q('two', 2)], '')
    assert.equal(out, '│ one\n\n│ two\n\n│ three')
  })
})
