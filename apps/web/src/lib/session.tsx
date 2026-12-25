'use client';
import { useQueryClient } from '@tanstack/react-query';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { api, ApiError, refreshSession, setToken, whenSignedOut } from './api';
import type { Me, One, Role } from './types';

type State = { status: 'loading' } | { status: 'error'; message: string } | { status: 'out' } | { status: 'in'; me: Me };
interface Session { state: State; login(email: string, password: string): Promise<void>; logout(): Promise<void>; retry(): void }
const Context = createContext<Session | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<State>({ status: 'loading' });
  const queries = useQueryClient();

  const signOut = useCallback(() => {
    setToken(null);
    queries.clear(); // the next person at this computer must not see these records
    setState({ status: 'out' });
  }, [queries]);

  const loadMe = useCallback(async () => {
    const { data } = await api<One<Me>>('/auth/me');
    queries.clear();
    setState({ status: 'in', me: data });
  }, [queries]);

  const restore = useCallback(async () => {
    try {
      if (await refreshSession()) await loadMe(); else setState({ status: 'out' });
    } catch (err) {
      setState(err instanceof ApiError && err.status === 401 ? { status: 'out' }
        : { status: 'error', message: err instanceof ApiError ? err.message : 'MediCore cannot be reached. Check your connection and try again.' });
    }
  }, [loadMe]);

  useEffect(() => {
    whenSignedOut(signOut);
    void restore();
    return () => whenSignedOut(() => {});
  }, [signOut, restore]);

  const value = useMemo<Session>(() => ({
    state,
    retry: () => { setState({ status: 'loading' }); void restore(); },
    async login(email, password) {
      const { data } = await api<One<{ accessToken: string }>>('/auth/login', { method: 'POST', body: { email, password } });
      setToken(data.accessToken);
      await loadMe();
    },
    async logout() {
      await api('/auth/logout', { method: 'POST' });
      signOut();
    },
  }), [state, restore, loadMe, signOut]);
  return <Context value={value}>{children}</Context>;
}

export function useSession() {
  const s = useContext(Context);
  if (!s) throw new Error('SessionProvider is missing');
  return s;
}
/** For pages behind login. */
export function useMe(): Me & { role: Role } {
  const { state } = useSession();
  if (state.status !== 'in') throw new Error('Not logged in');
  return { ...state.me, role: state.me.roles[0]! };
}
