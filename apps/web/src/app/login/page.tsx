'use client';
import { zodResolver } from '@hookform/resolvers/zod';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { Button, Input, Problem } from '@/components/ui';
import { ApiError } from '@/lib/api';
import { ROLES } from '@/lib/roles';
import { useSession } from '@/lib/session';

const schema = z.object({ email: z.email('Enter your full email address'), password: z.string().min(1, 'Enter your password') });

export default function LoginPage() {
  const { state, login } = useSession();
  const router = useRouter();
  const [error, setError] = useState<ApiError | null>(null);
  const { register, handleSubmit, formState } = useForm({ resolver: zodResolver(schema), defaultValues: { email: '', password: '' } });
  useEffect(() => { if (state.status === 'in') router.replace('/'); }, [state.status, router]);

  return (
    <div className="grid min-h-dvh lg:grid-cols-[1fr_1.1fr]">
      <main className="flex flex-col justify-center px-6 py-12 sm:px-14">
        <div className="w-full max-w-sm">
          <h1 className="text-4xl">MediCore</h1>
          <p className="mt-2 mb-8 text-quiet">Appointments, records and bills for patients and hospital staff.</p>
          <form method="post" noValidate className="space-y-5" onSubmit={handleSubmit(async (v) => {
            setError(null);
            try { await login(v.email, v.password); } catch (e) { setError(e as ApiError); }
          })}>
            <Problem error={error} />
            <Input label="Email" type="email" autoComplete="username" error={formState.errors.email?.message} {...register('email')} />
            <Input label="Password" type="password" autoComplete="current-password" error={formState.errors.password?.message} {...register('password')} />
            <Button type="submit" kind="main" className="w-full" busy={formState.isSubmitting}>Log in</Button>
          </form>
          <p className="mt-8 border-t border-rule pt-4 text-sm text-quiet">Training system. All patients and records are invented.</p>
        </div>
      </main>
      <FloorLines />
    </div>
  );
}

/** Hospital floor lines: one colour for each kind of user, all starting at the same door. */
function FloorLines() {
  const roles = Object.values(ROLES);
  return (
    <div aria-hidden className="relative hidden overflow-hidden bg-floor lg:block">
      <svg viewBox="0 0 700 900" preserveAspectRatio="xMinYMid slice" className="absolute inset-0 h-full w-full">
        {roles.map((r, i) => {
          const from = 390 + i * 20, turn = 90 + (i < 3 ? i : 6 - i) * 34 + 60, to = 120 + i * 110;
          return <path key={r.label} d={`M0 ${from} H${turn} L${turn + Math.abs(to - from) * 0.6} ${to} H480`} fill="none" stroke={r.color} strokeWidth="13" strokeLinejoin="round" />;
        })}
        {roles.map((r, i) => <text key={r.label} x="500" y={128 + i * 110} fontSize="26" fontWeight="700" fill={r.color}>{r.label}</text>)}
      </svg>
    </div>
  );
}
