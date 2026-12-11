import { createContext, useContext, useEffect, useReducer, useRef } from 'react';

export const AppCtx = createContext(null);
export const useApp = () => useContext(AppCtx);

// Re-render when the database changes (optionally only for some tables).
export function useStore(tables) {
  const { store } = useApp();
  const [, bump] = useReducer((x) => x + 1, 0);
  const want = useRef(tables);
  want.current = tables;
  useEffect(() => store.on('change', (e) => {
    if (!want.current || !e.tables || e.tables.some((t) => want.current.includes(t))) bump();
  }), [store]);
  return store;
}
