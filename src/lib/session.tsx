import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api, ApiError, getToken, onUnauthorized, setToken, type Bootstrap, type Member, type NavCategory } from './api';

type Status = 'loading' | 'anon' | 'ready' | 'error';

interface SessionValue {
  status: Status;
  error: string | null;
  member: Member | null;
  categories: NavCategory[];
  requestsPending: number;
  /** suggestions sans réponse (Conclave) */
  suggestionsNew: number;
  activeTrames: { id: number; title: string }[];
  /** slugs des sceaux cochés « je maîtrise » par le shinobi connecté (coche verte du sommaire) */
  mastered: ReadonlySet<string>;
  /** met à jour la coche tout de suite, sans recharger le site */
  setMastered: (slug: string, on: boolean) => void;
  login: (prenom: string, nom: string, password: string) => Promise<string | null>;
  logout: () => Promise<void>;
  refresh: () => Promise<void>;
}

const SessionContext = createContext<SessionValue | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<Status>(getToken() ? 'loading' : 'anon');
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<Bootstrap | null>(null);
  const [mastered, setMasteredSet] = useState<ReadonlySet<string>>(() => new Set());
  // coches changées pendant qu'une lecture est en route : elles passent devant la réponse du serveur
  const pending = useRef(new Map<string, boolean>());

  const clear = useCallback(() => {
    setToken(null);
    setData(null);
    setMasteredSet(new Set());
    pending.current.clear();
    setStatus('anon');
  }, []);

  const applyMastered = useCallback((slugs: Iterable<string>) => {
    const next = new Set(slugs);
    for (const [slug, on] of pending.current) {
      if (on) next.add(slug);
      else next.delete(slug);
    }
    pending.current.clear();
    setMasteredSet(next);
  }, []);

  const refresh = useCallback(async () => {
    if (!getToken()) {
      clear();
      return;
    }
    const token = getToken();
    pending.current.clear();
    try {
      const b = await api.bootstrap();
      const pages = b.categories.flatMap((c) => c.pages);
      if (pages.some((p) => p.mastered !== undefined)) {
        applyMastered(pages.filter((p) => p.mastered).map((p) => p.slug));
      } else if (b.member) {
        // base pas encore à jour (migration 015) : on lit la liste « Mes sceaux maîtrisés »
        api
          .masteries()
          .then((groups) => {
            if (getToken() === token) applyMastered(groups.flatMap((g) => g.pages.filter((p) => p.mastered).map((p) => p.slug)));
          })
          .catch(() => {
            /* la coche est un confort : sans elle le site marche */
          });
      }
      setData(b);
      setError(null);
      setStatus('ready');
    } catch (e) {
      if (e instanceof ApiError && e.code === 'FU401') {
        clear();
      } else {
        setError(e instanceof Error ? e.message : String(e));
        setStatus('error');
      }
    }
  }, [clear, applyMastered]);

  const setMastered = useCallback((slug: string, on: boolean) => {
    pending.current.set(slug, on);
    setMasteredSet((prev) => {
      if (prev.has(slug) === on) return prev;
      const next = new Set(prev);
      if (on) next.add(slug);
      else next.delete(slug);
      return next;
    });
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => onUnauthorized(clear), [clear]);

  const login = useCallback(
    async (prenom: string, nom: string, password: string) => {
      try {
        const r = await api.login(prenom, nom, password);
        if (!r.ok || !r.token) return r.error || 'Connexion refusée.';
        setToken(r.token);
        setStatus('loading');
        await refresh();
        return null;
      } catch (e) {
        return e instanceof Error ? e.message : String(e);
      }
    },
    [refresh],
  );

  const logout = useCallback(async () => {
    try {
      await api.logout();
    } catch {
      /* la session locale est effacée quoi qu'il arrive */
    }
    clear();
  }, [clear]);

  const value = useMemo<SessionValue>(
    () => ({
      status,
      error,
      member: data?.member ?? null,
      categories: data?.categories ?? [],
      requestsPending: data?.requests_pending ?? 0,
      suggestionsNew: data?.suggestions_new ?? 0,
      activeTrames: data?.active_trames ?? [],
      mastered,
      setMastered,
      login,
      logout,
      refresh,
    }),
    [status, error, data, mastered, setMastered, login, logout, refresh],
  );

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession() {
  const v = useContext(SessionContext);
  if (!v) throw new Error('useSession hors SessionProvider');
  return v;
}
