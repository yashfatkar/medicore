'use client';
import { Button } from '@/components/ui';
export default function ErrorPage({ reset }: { reset: () => void }) {
  return <main className="space-y-4 p-10"><h1>This page stopped working</h1><p>Your saved records are not affected.</p><Button kind="main" onClick={reset}>Open it again</Button></main>;
}
