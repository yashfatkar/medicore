'use client';
import { zodResolver } from '@hookform/resolvers/zod';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { api } from '@/lib/api';
import { useAction, useApi } from '@/lib/data';
import { ROLES } from '@/lib/roles';
import { useMe } from '@/lib/session';
import type { One, Page, Role, Staff } from '@/lib/types';
import { Button, ConfirmButton, Dialog, Input, Load, PageHead, Pager, Problem, Select, useNotice } from './ui';

export function StaffList() {
  const me = useMe();
  const notice = useNotice();
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<'staff' | 'department' | null>(null);
  const list = useApi<Page<Staff>>(`/staff?page=${page}`);
  const change = useAction(({ id, isActive }: { id: string; isActive: boolean }) => api(`/staff/${id}`, { method: 'PATCH', body: { isActive } }),
    (_r, v) => notice(v.isActive ? 'Account opened' : 'Account closed and logged out'));
  return (
    <>
      <PageHead title="Staff"><Button onClick={() => setOpen('department')}>Add department</Button><Button kind="main" onClick={() => setOpen('staff')}>Add staff member</Button></PageHead>
      <Problem error={change.error} />
      <Load from={list}>{(l) => <>
        <div className="overflow-x-auto"><table className="table">
          <thead><tr><th scope="col">Name</th><th scope="col">Role</th><th scope="col">Department</th><th scope="col">Account</th></tr></thead>
          <tbody>{l.data.map((s) => (
            <tr key={s.id}><td><strong>{s.fullName}</strong><br /><span className="text-sm text-quiet">{s.email}</span></td><td>{s.roles.map((r) => ROLES[r].label).join(', ')}</td><td>{s.department ?? 'None'}</td>
              <td>{s.id === me.staffId ? 'This is you' : s.isActive
                ? <ConfirmButton question={`Close the account of ${s.fullName}?`} confirm="Yes, close it" busy={change.isPending} onConfirm={() => change.mutate({ id: s.id, isActive: false })}>Close account</ConfirmButton>
                : <div className="space-y-1"><p className="font-semibold text-stop">Closed</p><Button busy={change.isPending} onClick={() => change.mutate({ id: s.id, isActive: true })}>Open again</Button></div>}</td></tr>))}</tbody>
        </table></div>
        <Pager page={page} info={l.page} onChange={setPage} />
      </>}</Load>
      {open === 'staff' && <AddStaff onClose={() => setOpen(null)} />}
      {open === 'department' && <AddDepartment onClose={() => setOpen(null)} />}
    </>
  );
}

const staffRoles = ['receptionist', 'doctor', 'nurse', 'lab_technician', 'billing_officer', 'administrator'] as const satisfies Role[];
const schema = z.object({
  fullName: z.string().trim().min(1, 'Enter the full name').max(200), email: z.email('Enter a full email address'),
  role: z.enum(staffRoles, 'Choose a role'), departmentId: z.string(), password: z.string().min(12, 'Use at least 12 characters').max(200),
});
function AddStaff({ onClose }: { onClose: () => void }) {
  const notice = useNotice();
  const departments = useApi<One<{ id: string; name: string }[]>>('/departments');
  const { register, handleSubmit, formState: { errors } } = useForm({ resolver: zodResolver(schema), defaultValues: { fullName: '', email: '', role: '' as 'doctor', departmentId: '', password: '' } });
  const save = useAction(({ departmentId, ...v }: z.infer<typeof schema>) => api('/staff', { method: 'POST', body: { ...v, ...(departmentId && { departmentId }) } }), () => { notice('Staff member added'); onClose(); });
  return (
    <Dialog title="Add staff member" onClose={onClose}>
      <form noValidate className="space-y-5" onSubmit={handleSubmit((v) => save.mutate(v))}>
        <div className="grid gap-5 sm:grid-cols-2">
          <Input label="Full name" error={errors.fullName?.message} {...register('fullName')} />
          <Input label="Email" type="email" autoComplete="off" error={errors.email?.message} {...register('email')} />
          <Select label="Role" error={errors.role?.message} {...register('role')}><option value="">Choose</option>{staffRoles.map((r) => <option key={r} value={r}>{ROLES[r].label}</option>)}</Select>
          <Select label="Department (optional)" hint="Nurses can open records of patients treated in their department." {...register('departmentId')}><option value="">None</option>{departments.data?.data.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</Select>
        </div>
        <Input label="First password" type="password" autoComplete="new-password" hint="At least 12 characters. Give it to the person in private." error={errors.password?.message} {...register('password')} />
        <Problem error={save.error} />
        <Button type="submit" kind="main" busy={save.isPending}>Add staff member</Button>
      </form>
    </Dialog>
  );
}
function AddDepartment({ onClose }: { onClose: () => void }) {
  const notice = useNotice();
  const [name, setName] = useState('');
  const [checked, setChecked] = useState(false);
  const save = useAction(() => api('/departments', { method: 'POST', body: { name: name.trim() } }), () => { notice('Department added'); onClose(); });
  return (
    <Dialog title="Add department" onClose={onClose}>
      <form noValidate className="max-w-sm space-y-5" onSubmit={(e) => { e.preventDefault(); setChecked(true); if (name.trim()) save.mutate(); }}>
        <Input label="Name" maxLength={200} value={name} error={checked && !name.trim() ? 'Enter a name' : undefined} onChange={(e) => setName(e.target.value)} />
        <Problem error={save.error} /><Button type="submit" kind="main" busy={save.isPending}>Add department</Button>
      </form>
    </Dialog>
  );
}
