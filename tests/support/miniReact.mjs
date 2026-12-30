// "react" ridotto, solo per i test degli hook con stato: `useState` ridisegna,
// gli effetti girano dopo ogni disegno e ogni disegno resta in `renders`, così
// una prova può dire «mai», non solo «alla fine no». `tests/support/reactHooks.mjs`
// non ridisegna, per questo non basta.
let current = null;
export const context = { value: null };

const same = (a, b) => Boolean(a && b) && a.length === b.length && b.every((dep, i) => Object.is(dep, a[i]));

function slot(create) {
  const index = current.cursor++;
  current.slots[index] ??= create();
  return current.slots[index];
}

export function useState(initial) {
  const host = current;
  const state = slot(() => ({ value: typeof initial === "function" ? initial() : initial }));
  state.set ??= (next) => {
    const value = typeof next === "function" ? next(state.value) : next;
    if (Object.is(value, state.value)) return;
    state.value = value;
    host.schedule();
  };
  return [state.value, state.set];
}

export const useRef = (initial) => slot(() => ({ current: initial }));

export function useMemo(factory, deps) {
  const memo = slot(() => ({}));
  if (!same(memo.deps, deps)) Object.assign(memo, { deps, value: factory() });
  return memo.value;
}

export const useCallback = (callback, deps) => useMemo(() => callback, deps);

export function useEffect(create, deps) {
  const effect = slot(() => ({ effect: true }));
  if (!same(effect.deps, deps)) current.pending.push({ effect, create, deps });
}

export const useContext = () => context.value;
export const createContext = () => ({ Provider: "provider" });
export default {};

export function mount(callback) {
  const host = {
    slots: [],
    pending: [],
    renders: [],
    cursor: 0,
    busy: false,
    dirty: false,
    schedule() {
      host.dirty = true;
      if (!host.busy) host.rerender();
    },
    rerender() {
      host.busy = true;
      do {
        host.dirty = false;
        host.cursor = 0;
        current = host;
        host.renders.push(callback());
        current = null;
        for (const { effect, create, deps } of host.pending.splice(0)) {
          effect.cleanup?.();
          effect.cleanup = create();
          effect.deps = deps;
        }
      } while (host.dirty);
      host.busy = false;
    },
    get result() {
      return host.renders[host.renders.length - 1];
    },
  };
  host.rerender();
  return host;
}
