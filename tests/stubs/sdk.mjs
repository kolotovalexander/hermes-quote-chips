// Minimal stand-in for @hermes/plugin-sdk: only what hermes-quote-chips imports.
const atom = initial => ({
  value: initial,
  subs: [],
  get() { return this.value },
  set(v) { this.value = v; this.subs.forEach(fn => fn(v)) },
  listen(fn) { this.subs.push(fn); return () => { this.subs = this.subs.filter(f => f !== fn) } }
})

export const state = { focusedSessionId: atom('rt1'), focusedStoredSessionId: atom('s1'), busy: atom(false) }
export const calls = { focus: [], haptic: [] }

export const host = {
  state,
  composer: {
    focus: sid => calls.focus.push(sid),
    draft: '',
    refuse: false,
    getDraft: async () => host.composer.draft,
    setDraft: async (sid, text) => ((host.composer.draft = text), true),
    submit: (sid, text) => ((calls.submit ||= []).push({ sid, text }), !host.composer.refuse)
  }
}

export const COMPOSER_AREAS = { top: 'composer.top', actions: 'composer.actions', middleware: 'composer.middleware' }
export const PALETTE_AREA = 'palette'
export const haptic = intent => calls.haptic.push(intent)
export const Tip = () => null
export let composerSession = { sessionId: 'rt1', storedSessionId: 's1' }
export const setComposerSession = v => { composerSession = v }
export const useComposerSession = () => composerSession
export const Codicon = () => null
export const usePluginI18n = () => key => key
export const useValue = a => a.get()
