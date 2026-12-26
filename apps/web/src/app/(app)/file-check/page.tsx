'use client';
import { useState } from 'react';
import { Button, Input, PageHead, Problem, Select, Wide } from '@/components/ui';
import { api } from '@/lib/api';
import { useAction } from '@/lib/data';
import { reasonText, type FileReport } from '@/lib/reports';
import type { One } from '@/lib/types';

const COLUMNS = {
  labs: 'result_id, patient_ref, test_code, value, unit, reference_low, reference_high, ordered_at, resulted_at',
  appointments: 'appointment_id, patient_ref, department, starts_at, checked_in_at, seen_at, status',
};

export default function FileCheckPage() {
  const [kind, setKind] = useState<keyof typeof COLUMNS>('labs');
  const [file, setFile] = useState<File | null>(null);
  const [tried, setTried] = useState(false);
  const check = useAction(() => api<One<FileReport>>(`/reports/file-check/${kind}`, { method: 'POST', body: file! }));
  const fileError = !file ? 'Choose a file' : file.size === 0 ? 'The file is empty' : file.size > 2_000_000 ? 'Choose a file below 2 MB' : undefined;
  const result = check.data?.data;
  return <>
    <PageHead title="Check a file" sub="Finds mistakes in a CSV file before anyone uses it. Nothing is saved in MediCore. Use synthetic data only." />
    <form noValidate className="max-w-xl space-y-5" onSubmit={(e) => { e.preventDefault(); setTried(true); if (!fileError) check.mutate(); }}>
      <Select label="What is in the file" value={kind} onChange={(e) => { setKind(e.target.value as 'labs'); check.reset(); }}><option value="labs">Lab results</option><option value="appointments">Appointments</option></Select>
      <Input label="CSV file" type="file" accept=".csv,text/csv" hint={`Columns: ${COLUMNS[kind]}`} error={tried ? fileError : undefined} onChange={(e) => { setFile(e.target.files?.[0] ?? null); check.reset(); }} />
      <Problem error={check.error} />
      <Button type="submit" kind="main" busy={check.isPending}>Check file</Button>
    </form>
    {result && <section aria-live="polite" className="mt-10"><h2 className="figures">{result.dataQuality.used} of {result.dataQuality.received} rows can be used</h2>
      {result.issues.length > 0 ? <>
        <p className="mb-3 text-quiet">Correct these rows in your file and check it again.{result.dataQuality.received - result.dataQuality.used > result.issuesShown && ` The first ${result.issuesShown} are shown.`}</p>
        <Wide label="Problems table"><table className="table"><thead><tr><th scope="col">Row</th><th scope="col">Column</th><th scope="col">Problem</th></tr></thead>
          <tbody>{result.issues.map((i, n) => <tr key={n}><td>{i.row}</td><td>{i.column || 'Whole row'}</td><td>{reasonText(i.reason)}</td></tr>)}</tbody></table></Wide>
      </> : <p>No problems found.</p>}</section>}
  </>;
}
