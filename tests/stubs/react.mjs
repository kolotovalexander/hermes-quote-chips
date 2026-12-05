// Hooks are enough for calling a component function once, outside React.
export const forced = { target: null }
// `forced.target` stands in for the anchor ref callback having found a [data-composer-target].
export const useState = init => [init === null && forced.target !== null ? forced.target : typeof init === 'function' ? init() : init, () => {}]
export const useRef = init => ({ current: init })
export const useEffect = () => {}
export const useSyncExternalStore = (_subscribe, getSnapshot) => getSnapshot()
