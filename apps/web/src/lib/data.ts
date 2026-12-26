'use client';
import { useMutation, useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query';
import { api, ApiError } from './api';

export type Loaded<T> = UseQueryResult<T, ApiError>;
export const useApi = <T,>(path: string, enabled = true): Loaded<T> => useQuery<T, ApiError>({ queryKey: [path], queryFn: () => api<T>(path), enabled });

/** Sends a change, then reloads what is on the screen so it shows the saved state. */
export function useAction<V = void, R = unknown>(run: (value: V) => Promise<R>, done?: (result: R, value: V) => void) {
  const queries = useQueryClient();
  return useMutation<R, ApiError, V>({
    mutationFn: run,
    onSuccess: (result, value) => { done?.(result, value); void queries.invalidateQueries(); },
    // Someone else changed it first: show the new state beside the message.
    onError: (err) => { if (err.status === 409) void queries.invalidateQueries(); },
  });
}
