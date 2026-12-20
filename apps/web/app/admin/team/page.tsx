'use client';

import type { TeamMemberDTO, TeamRole } from '@valleyride/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { PageTitle, Panel } from '@/components/admin/ui';
import { Button } from '@/components/ui/button';
import { Select } from '@/components/ui/input';
import { api, ApiError } from '@/lib/api-client';
import { useMe } from '@/lib/use-me';

const ROLE: Record<TeamRole, { label: string; text: string }> = {
  staff: { label: 'Staff', text: 'Desk work: pickups, returns, bookings, fleet status, documents, content' },
  admin: { label: 'Admin', text: 'Everything staff can do, plus adding bikes, prices, coupons, finance, investors and this team page' },
};
const digits = (s: string) => s.replace(/\D/g, '').replace(/^91(?=\d{10}$)/, '').slice(0, 10);

/**
 * Admin only (the API enforces it). A person signs up on the website with their own password first; an admin then
 * adds their mobile number here. Removing someone keeps their account but closes the back office to them at once.
 */
export default function TeamPage() {
  const qc = useQueryClient();
  const { data: me } = useMe();
  const team = useQuery({ queryKey: ['admin', 'team'], queryFn: () => api.get<TeamMemberDTO[]>('/admin/team') });
  const [phone, setPhone] = useState('');
  const [role, setRole] = useState<TeamRole>('staff');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  async function run(key: string, fn: () => Promise<unknown>, ok: string) {
    setBusy(key); setError(null); setDone(null);
    try { await fn(); setDone(ok); await qc.invalidateQueries({ queryKey: ['admin', 'team'] }); }
    catch (e) { setError(e instanceof ApiError ? (e.code === 'VALIDATION' ? 'Enter a 10-digit Indian mobile number.' : e.message) : 'Could not save'); }
    finally { setBusy(null); }
  }

  if (team.error) return <><PageTitle title="Team" /><Panel>{(team.error as Error).message}</Panel></>;
  return (
    <>
      <PageTitle title="Team" />
      <Panel title="Add a team member">
        <ol className="m-0 flex list-decimal flex-col gap-1 pl-5 text-[15px] text-muted">
          <li>They sign up on valleyride.in with their own mobile number and password.</li>
          <li>You enter that number here and choose Staff or Admin. Their back office opens straight away.</li>
        </ol>
        <div className="flex flex-wrap items-end gap-2.5">
          <label className="label min-w-[220px] flex-1">Mobile number
            <span className="field flex items-center gap-2"><span className="text-muted">+91</span>
              <input inputMode="numeric" value={phone} onChange={(e) => setPhone(digits(e.target.value))} className="min-w-0 flex-1 border-0 bg-transparent outline-none" placeholder="98765 43210" /></span>
          </label>
          <label className="label w-[160px]">Access<Select value={role} onChange={(e) => setRole(e.target.value as TeamRole)}><option value="staff">Staff</option><option value="admin">Admin</option></Select></label>
          <Button disabled={phone.length !== 10 || !!busy} onClick={() => run('add', () => api.post('/admin/team', { phone: `+91${phone}`, role }), `+91 ${phone} now has ${ROLE[role].label.toLowerCase()} access.`).then(() => setPhone(''))}>
            {busy === 'add' ? 'Adding…' : 'Add'}
          </Button>
        </div>
        <p className="m-0 text-sm text-muted"><strong className="font-medium text-ink">Staff:</strong> {ROLE.staff.text}. <strong className="font-medium text-ink">Admin:</strong> {ROLE.admin.text}.</p>
        {error && <p role="alert" className="m-0 text-sm text-orange-ink">{error}</p>}
        {done && <p role="status" className="m-0 text-sm">{done}</p>}
      </Panel>
      <Panel title="People with access">
        {!team.data ? 'Loading…' : team.data.map((m) => (
          <div key={m.id} className="flex flex-wrap items-center justify-between gap-3 border-t border-line py-3 first:border-0 first:pt-0">
            <span><span className="block text-[17px]">{m.name ?? 'No name yet'}{m.id === me?.id ? ' (you)' : ''}</span><span className="text-sm text-muted">{m.phone.replace(/^\+91(\d{5})(\d{5})$/, '+91 $1 $2')} · {ROLE[m.role].label}</span></span>
            {m.id !== me?.id && (
              <div className="flex gap-2">
                <Button variant="field" size="sm" disabled={!!busy} onClick={() => run(m.id, () => api.post('/admin/team', { phone: m.phone, role: m.role === 'staff' ? 'admin' : 'staff' }), `${m.name ?? m.phone} is now ${m.role === 'staff' ? 'an admin' : 'staff'}.`)}>
                  {m.role === 'staff' ? 'Make admin' : 'Make staff'}
                </Button>
                <Button variant="ghost" size="sm" disabled={!!busy} onClick={() => { if (window.confirm(`Remove back-office access for ${m.name ?? m.phone}? Their customer account stays.`)) void run(m.id, () => api.delete(`/admin/team/${m.id}`), `${m.name ?? m.phone} no longer has access.`); }}>
                  Remove
                </Button>
              </div>
            )}
          </div>
        ))}
      </Panel>
    </>
  );
}
