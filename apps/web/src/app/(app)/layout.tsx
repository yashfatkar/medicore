'use client';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { Button, Loading, useNotice } from '@/components/ui';
import { mayOpen, ROLES } from '@/lib/roles';
import { useSession } from '@/lib/session';

export default function AppLayout({ children }: { children: ReactNode }) {
  const { state, logout, retry } = useSession();
  const router = useRouter();
  const path = usePathname();
  const notice = useNotice();
  const [leaving, setLeaving] = useState(false);
  useEffect(() => { if (state.status === 'out') router.replace('/login'); }, [state.status, router]);

  if (state.status === 'error') {
    return <main className="mx-auto max-w-md space-y-4 p-10"><h1>MediCore did not open</h1><p>{state.message}</p><Button kind="main" onClick={retry}>Try again</Button></main>;
  }
  if (state.status !== 'in') return <div className="p-10"><Loading what="Opening MediCore…" /></div>;

  const role = state.me.roles[0]!;
  const { color, label, nav } = ROLES[role];
  // Patient and visit pages belong to the item that leads to them.
  const current = nav.find((n) => n.href !== '/' && (path === n.href || path.startsWith(`${n.href}/`))) ?? (path === '/' ? nav[0] : nav.find((n) => n.label.startsWith('Patients')) ?? nav[1]);
  return (
    <div style={{ '--color-line': color } as CSSProperties} className="min-h-dvh md:grid md:grid-cols-[15rem_1fr]">
      <a href="#content" className="sr-only focus:not-sr-only focus:absolute focus:z-50 focus:bg-white focus:p-3">Skip to content</a>
      <div className="border-line bg-floor max-md:border-b-8 md:min-h-dvh md:border-r-8">
        <div className="flex flex-col md:sticky md:top-0 md:h-dvh">
          <div className="px-5 pt-5 pb-3 md:pb-6">
            <p className="text-2xl font-bold">MediCore</p>
            <p className="text-sm text-quiet">{state.me.hospital}</p>
          </div>
          <nav aria-label="Main" className="flex overflow-x-auto md:flex-col">
            {nav.map((n) => {
              const here = n === current;
              return <Link key={n.href} href={n.href} aria-current={here ? 'page' : undefined}
                className={`whitespace-nowrap px-5 py-3 text-lg font-semibold ${here ? 'bg-line text-white' : 'hover:bg-white'}`}>{n.label}</Link>;
            })}
          </nav>
          <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4 md:mt-auto md:block md:space-y-3">
            <div className="min-w-0 text-sm"><p className="font-bold">{label}</p><p className="break-words text-quiet">{state.me.email.split('@')[0]}<wbr />@{state.me.email.split('@')[1]}</p></div>
            <Button busy={leaving} onClick={async () => {
              setLeaving(true);
              try { await logout(); } catch { notice('You are still logged in. Check your connection and try again.'); }
              setLeaving(false);
            }}>Log out</Button>
          </div>
        </div>
      </div>
      <main id="content" className="min-w-0 px-5 py-7 md:px-10 md:py-9">
        <div className="max-w-5xl">
          {mayOpen(path, role) ? children : <><h1>This page is not for your role</h1><p className="mt-3"><Link className="link" href="/">Go to your start page</Link></p></>}
        </div>
      </main>
    </div>
  );
}
