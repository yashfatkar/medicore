'use client';
import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type Ref, type SelectHTMLAttributes, type TextareaHTMLAttributes } from 'react';
import type { ApiError } from '@/lib/api';
import type { Loaded } from '@/lib/data';
import type { Page } from '@/lib/types';

const KIND = {
  main: 'bg-line text-white hover:brightness-90',
  plain: 'border border-field bg-white hover:bg-floor',
  danger: 'border border-stop bg-white text-stop hover:bg-stop-soft',
};
interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> { kind?: keyof typeof KIND; busy?: boolean; ref?: Ref<HTMLButtonElement> }
export function Button({ kind = 'plain', busy, className = '', children, disabled, ...rest }: ButtonProps) {
  return (
    <button type="button" {...rest} disabled={disabled || busy} aria-busy={busy || undefined}
      className={`inline-flex min-h-11 items-center self-start justify-self-start justify-center rounded px-4 py-2 font-semibold disabled:opacity-55 ${KIND[kind]} ${className}`}>
      {busy ? 'Working…' : children}
    </button>
  );
}

interface FieldProps { label: string; error?: string; hint?: string }
function Field({ label, error, hint, id, children }: FieldProps & { id: string; children: ReactNode }) {
  return (
    <div>
      <label htmlFor={id} className="mb-1 block font-semibold">{label}</label>
      {hint && <p id={`${id}-hint`} className="mb-1 text-sm text-quiet">{hint}</p>}
      {children}
      {error && <p id={`${id}-error`} className="mt-1 font-semibold text-stop">{error}</p>}
    </div>
  );
}
const described = (id: string, p: FieldProps) => ({
  id, 'aria-invalid': p.error ? true : undefined,
  'aria-describedby': [p.hint && `${id}-hint`, p.error && `${id}-error`].filter(Boolean).join(' ') || undefined,
});
export function Input({ label, error, hint, className = '', ...rest }: FieldProps & InputHTMLAttributes<HTMLInputElement> & { ref?: Ref<HTMLInputElement> }) {
  const id = useId();
  return <Field {...{ label, error, hint, id }}><input {...rest} {...described(id, { label, error, hint })} className={`control ${className}`} /></Field>;
}
export function Select({ label, error, hint, children, ...rest }: FieldProps & SelectHTMLAttributes<HTMLSelectElement> & { ref?: Ref<HTMLSelectElement> }) {
  const id = useId();
  return <Field {...{ label, error, hint, id }}><select {...rest} {...described(id, { label, error, hint })} className="control">{children}</select></Field>;
}
export function TextArea({ label, error, hint, ...rest }: FieldProps & TextareaHTMLAttributes<HTMLTextAreaElement> & { ref?: Ref<HTMLTextAreaElement> }) {
  const id = useId();
  return <Field {...{ label, error, hint, id }}><textarea rows={5} {...rest} {...described(id, { label, error, hint })} className="control" /></Field>;
}

export function Problem({ error }: { error: ApiError | null | undefined }) {
  if (!error) return null;
  const details = Array.isArray(error.details) ? (error.details as { field?: string; problem?: string }[]).filter((d) => d.problem) : [];
  return (
    <div role="alert" className="border-l-4 border-stop bg-stop-soft px-4 py-3">
      <p className="font-semibold">{error.message}</p>
      {details.length > 0 && <ul className="mt-1 list-disc pl-5">{details.map((d, i) => <li key={i}>{d.field ? `${d.field}: ` : ''}{d.problem}</li>)}</ul>}
      {error.status >= 500 && error.requestId && <p className="mt-1 text-sm">Reference for support: {error.requestId}</p>}
    </div>
  );
}
export const Empty = ({ children }: { children: ReactNode }) => <p className="border-y border-rule py-6 text-quiet">{children}</p>;
export const Loading = ({ what = 'Loading…' }: { what?: string }) => <p role="status" className="py-6 text-quiet">{what}</p>;

/** Loading, error and ready states in one place, so no screen forgets one. */
export function Load<T>({ from, children }: { from: Loaded<T>; children: (data: T) => ReactNode }) {
  if (from.data !== undefined && !(from.error && from.error.status < 500 && from.error.status > 0)) return <>{children(from.data)}</>;
  if (from.error) {
    if (from.error.code === 'CONSENT_REQUIRED') {
      return (
        <div role="alert" className="border-l-4 border-ink bg-note px-4 py-3">
          <p className="font-semibold">These records are closed because the patient has not given treatment consent.</p>
          <p>Ask the patient to give consent on their own screen, or at reception.</p>
        </div>
      );
    }
    return <div className="space-y-3"><Problem error={from.error} /><Button onClick={() => void from.refetch()} busy={from.isFetching}>Try again</Button></div>;
  }
  return <Loading />;
}

export function Pager({ page, info, onChange }: { page: number; info: Page<unknown>['page']; onChange: (p: number) => void }) {
  if (page === 1 && !info.hasMore) return null;
  return (
    <nav aria-label="Pages" className="mt-4 flex items-center gap-3">
      <Button disabled={page === 1} onClick={() => onChange(page - 1)}>Previous</Button>
      <span>Page {page}</span>
      <Button disabled={!info.hasMore} onClick={() => onChange(page + 1)}>Next</Button>
    </nav>
  );
}

const STATUS: Record<string, [string, string]> = {
  held: ['Held for waiting list', 'bg-note'], booked: ['Booked', 'bg-floor'], checked_in: ['Checked in', 'bg-note'],
  in_progress: ['With doctor', 'bg-line text-white'], completed: ['Completed', 'text-good'], cancelled: ['Cancelled', 'text-quiet line-through'],
  no_show: ['Did not come', 'text-stop'], open: ['Open', 'bg-line text-white'], active: ['Active', 'bg-floor'], ordered: ['Ordered', 'bg-floor'],
  collected: ['Sample collected', 'bg-note'], resulted: ['Result ready', 'text-good'], draft: ['Draft', 'bg-note'], issued: ['To pay', 'bg-floor'],
  paid: ['Paid', 'text-good'], void: ['Void', 'text-quiet'], waiting: ['Waiting', 'bg-floor'], offered: ['Slot offered', 'bg-note'],
  queued: ['Waiting', 'bg-note'], sending: ['Sending', 'bg-note'], sent: ['Sent', 'text-good'], delivered: ['Delivered', 'text-good'], not_sent: ['Not sent', 'text-stop'], not_needed: ['Not needed', 'text-quiet'],
  allowed: ['Allowed', 'text-good'], denied: ['Refused', 'text-stop'], failed: ['Failed', 'text-stop'],
};
export function Status({ value }: { value: string }) {
  const [label, look] = STATUS[value] ?? [value, 'bg-floor'];
  return <span className={`inline-block whitespace-nowrap font-semibold ${look.includes('bg-') ? 'rounded-sm px-2' : ''} ${look}`}>{label}</span>;
}

export function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => { const d = ref.current; d?.showModal(); return () => d?.close(); }, []);
  return (
    <dialog ref={ref} aria-labelledby={id} onCancel={(e) => { e.preventDefault(); onClose(); }}
      className="m-auto max-h-[92dvh] w-[min(46rem,94vw)] overflow-y-auto border-t-8 border-line bg-white p-6 text-ink">
      <div className="mb-5 flex items-start justify-between gap-4">
        <h2 id={id} className="text-2xl">{title}</h2>
        <Button onClick={onClose}>Close</Button>
      </div>
      {children}
    </dialog>
  );
}

/** A button that asks once more, in place, before something that is hard to undo. */
export function ConfirmButton({ children, question, confirm, onConfirm, busy }: { children: ReactNode; question: string; confirm: string; onConfirm: () => void; busy?: boolean }) {
  const [asking, setAsking] = useState(false);
  if (!asking) return <Button kind="danger" busy={busy} onClick={() => setAsking(true)}>{children}</Button>;
  return (
    <span role="group" aria-label={question} className="inline-flex flex-wrap items-center gap-2">
      <span className="font-semibold">{question}</span>
      <Button kind="danger" busy={busy} autoFocus onClick={() => { setAsking(false); onConfirm(); }}>{confirm}</Button>
      <Button onClick={() => setAsking(false)}>No, go back</Button>
    </span>
  );
}

const NoticeContext = createContext<(text: string) => void>(() => {});
export const useNotice = () => useContext(NoticeContext);
export function NoticeProvider({ children }: { children: ReactNode }) {
  const [text, setText] = useState('');
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const show = useCallback((t: string) => {
    clearTimeout(timer.current);
    setText(t);
    timer.current = setTimeout(() => setText(''), 6000);
  }, []);
  return (
    <NoticeContext value={show}>
      {children}
      <div role="status" aria-live="polite" className="pointer-events-none fixed inset-x-0 bottom-5 z-50 flex justify-center px-4">
        {text && <p className="bg-ink px-5 py-3 font-semibold text-white">{text}</p>}
      </div>
    </NoticeContext>
  );
}

/** Wide tables scroll inside this box. It can be reached with the Tab key, so it also scrolls without a mouse. */
// oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex
export const Wide = ({ label, children }: { label: string; children: ReactNode }) => <div role="region" aria-label={label} tabIndex={0} className="overflow-x-auto">{children}</div>;

export const PageHead = ({ title, children, sub }: { title: string; sub?: ReactNode; children?: ReactNode }) => (
  <header className="mb-6 flex flex-wrap items-end justify-between gap-4">
    <div><h1>{title}</h1>{sub && <p className="mt-1 text-quiet">{sub}</p>}</div>
    {children && <div className="flex flex-wrap gap-2">{children}</div>}
  </header>
);
