'use client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { NoticeProvider } from '@/components/ui';
import { ApiError } from '@/lib/api';
import { SessionProvider } from '@/lib/session';

export function Providers({ children }: { children: ReactNode }) {
  const [client] = useState(() => new QueryClient({
    defaultOptions: { queries: {
      staleTime: 10_000,
      // Trying again only helps when the service was unreachable, not when it said no.
      retry: (count, err) => count < 2 && err instanceof ApiError && (err.status === 0 || err.status >= 500),
    } },
  }));
  return <QueryClientProvider client={client}><NoticeProvider><SessionProvider>{children}</SessionProvider></NoticeProvider></QueryClientProvider>;
}
