import { useCallback, useEffect, useRef, useState, type DependencyList } from "react";

interface State<T> {
  data: T | undefined;
  error: unknown;
  loading: boolean;
}

/**
 * Loads data and re-loads when `deps` change. `reload({ silent: true })`
 * refreshes in the background without flashing a loading state (used for
 * live updates). Out-of-order responses are discarded.
 */
export function useApi<T>(fetcher: () => Promise<T>, deps: DependencyList) {
  const [state, setState] = useState<State<T>>({ data: undefined, error: undefined, loading: true });
  const seq = useRef(0);

  const load = useCallback(async (opts: { silent?: boolean } = {}) => {
    const id = ++seq.current;
    if (!opts.silent) setState((s) => ({ ...s, loading: true, error: undefined }));
    try {
      const data = await fetcher();
      if (id === seq.current) setState({ data, error: undefined, loading: false });
    } catch (error) {
      if (id === seq.current) setState((s) => ({ ...s, error, loading: false }));
    }
  }, deps);

  useEffect(() => {
    void load();
  }, [load]);

  const setData = useCallback((update: (prev: T | undefined) => T | undefined) => {
    setState((s) => ({ ...s, data: update(s.data) }));
  }, []);

  return { ...state, reload: load, setData };
}
