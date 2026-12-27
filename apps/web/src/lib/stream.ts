'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, apiStream } from './api';

/** Runs one request that answers in steps. A new one, a click on Stop, or leaving the page ends the old one. */
export function useStream<E extends { type: string }>(onEvent: (e: E) => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const current = useRef<AbortController>(undefined);
  const stop = useCallback(() => current.current?.abort(), []);
  useEffect(() => stop, [stop]);
  const start = async (path: string, body: unknown): Promise<boolean> => {
    stop();
    const mine = new AbortController();
    current.current = mine;
    setBusy(true); setError(null);
    try {
      let finished = false;
      await apiStream<E>(path, body, mine.signal, (e) => {
        if (mine.signal.aborted) return;
        if (e.type === 'answer' || e.type === 'overview' || e.type === 'run') finished = true;
        onEvent(e);
      });
      if (mine.signal.aborted) return false;
      // The connection can close before the last step arrives.
      if (!finished) throw new ApiError(0, 'NETWORK', 'The answer stopped. Try again.');
      return true;
    } catch (e) {
      if (!mine.signal.aborted) setError(e instanceof ApiError ? e : new ApiError(0, 'NETWORK', 'The answer stopped. Try again.'));
      return false;
    } finally { if (current.current === mine) setBusy(false); }
  };
  return { busy, error, start, stop };
}
