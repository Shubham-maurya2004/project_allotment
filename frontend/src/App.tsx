import { Component, createContext, useContext, useEffect, useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import {
  LayoutDashboard, Users, GraduationCap, CalendarDays, Building2,
  ClipboardList, FolderKanban, Bell, UserRound, FileText, Settings,
  BarChart3, Menu, TrendingUp, AlertTriangle, CheckCircle2, Clock3,
  BookOpen, Megaphone, Search, Download, ChevronLeft, ChevronRight,
  Camera, LockKeyhole, Pencil, Save, X, Home
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import type { Role } from './api';
import { apiRequest, downloadFile } from './api';
import { useIsFetching, useIsMutating, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

type NavItem = { label: string; icon: LucideIcon };
type RouteState = { kind: 'login' | 'workspace' | 'notFound' | 'unauthorized'; role?: Role; page?: string; nested?: string };
type ToastTone = 'success' | 'error' | 'info';
const ToastContext = createContext<(message: string, tone?: ToastTone) => void>(() => undefined);
const useToast = () => useContext(ToastContext);

declare global {
  interface Window {
    google?: {
      accounts: {
        id: {
          initialize: (options: { client_id: string; callback: (response: { credential: string }) => void }) => void;
          renderButton: (element: HTMLElement, options: { theme: string; size: string; text: string; width: number }) => void;
        };
      };
    };
  }
}

const navByRole: Record<Role, NavItem[]> = {
  STUDENT: [
    { label: 'Dashboard', icon: LayoutDashboard }, { label: 'My Group', icon: Users },
    { label: 'Faculty Preferences', icon: ClipboardList }, { label: 'My Project', icon: FolderKanban },
    { label: 'Milestones & Deadlines', icon: CalendarDays }, { label: 'Submissions', icon: FileText },
    { label: 'Meetings', icon: Building2 }, { label: 'Notifications', icon: Bell }, { label: 'Profile', icon: UserRound },
  ],
  ADMIN: [
    { label: 'Department Overview', icon: LayoutDashboard }, { label: 'Student Management', icon: Users },
    { label: 'Faculty Management', icon: GraduationCap }, { label: 'Academic Sessions', icon: CalendarDays },
    { label: 'Allocation Cycles', icon: Building2 }, { label: 'Group Registrations', icon: ClipboardList },
    { label: 'Faculty Preferences', icon: ClipboardList }, { label: 'Project Allocation', icon: FolderKanban },
    { label: 'Project Monitoring', icon: TrendingUp }, { label: 'Milestone Configuration', icon: CalendarDays },
    { label: 'Meetings', icon: Building2 }, { label: 'Reports & Analytics', icon: BarChart3 },
    { label: 'Audit Logs', icon: FileText }, { label: 'Settings', icon: Settings }, { label: 'Profile', icon: UserRound },
  ],
  FACULTY: [
    { label: 'Overview', icon: LayoutDashboard }, { label: 'My Assigned Groups', icon: Users },
    { label: 'Project Details', icon: FolderKanban }, { label: 'Milestone Reviews', icon: ClipboardList },
    { label: 'Submissions', icon: FileText }, { label: 'Meetings', icon: Building2 },
    { label: 'Feedback', icon: Megaphone }, { label: 'Notifications', icon: Bell }, { label: 'Profile', icon: UserRound },
  ],
};

function pageSlug(label: string) {
  return label.toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

function routePath(role: Role, page: string) {
  return `/${role.toLowerCase()}/${pageSlug(page)}`;
}

function parseRoute(pathname: string): RouteState {
  const parts = pathname.split('/').filter(Boolean);
  if (!parts.length || parts[0] === 'login') return { kind: 'login' };
  const role = ({ student: 'STUDENT', faculty: 'FACULTY', admin: 'ADMIN' } as Record<string, Role>)[parts[0]];
  if (!role || parts.length < 2 || parts.length > 3) return { kind: 'notFound' };
  const page = navByRole[role].find((item) => pageSlug(item.label) === parts[1])?.label;
  return page ? { kind: 'workspace', role, page, nested: parts[2] } : { kind: 'notFound' };
}

function Login({ onLogin, initialError = '' }: { onLogin: (role: Role) => void; initialError?: string }) {
  const [role, setRole] = useState<Role>('ADMIN');
  const [email, setEmail] = useState('admin@tezu.ac.in');
  const [password, setPassword] = useState('Admin@123');
  const [rollNumber, setRollNumber] = useState('');
  const [error, setError] = useState(initialError);
  const [submitting, setSubmitting] = useState(false);
  const rollNumberRef = useRef(rollNumber);
  const googleClientId = import.meta.env.VITE_GOOGLE_CLIENT_ID?.trim();
  rollNumberRef.current = rollNumber;
  useEffect(() => setError(initialError), [initialError]);

  useEffect(() => {
    if (role !== 'STUDENT' || !googleClientId) return;
    let disposed = false;
    const renderGoogleButton = () => {
      if (disposed || !window.google?.accounts.id) return;
      window.google.accounts.id.initialize({
        client_id: googleClientId,
        callback: async ({ credential }) => {
          if (!rollNumberRef.current.trim()) {
            setError('Enter your official student roll number before signing in.');
            return;
          }
          setError('');
          setSubmitting(true);
          try {
            const result = await apiRequest<{ accessToken: string; user: { role: Role } } | { verificationRequired: true; message: string }>(
              '/auth/student/google',
              { method: 'POST', body: JSON.stringify({ credential, rollNumber: rollNumberRef.current.trim() }) },
            );
            if (!('accessToken' in result)) {
              setError(result.message);
              return;
            }
            sessionStorage.setItem('spa_token', result.accessToken);
            onLogin(result.user.role);
          } catch (requestError) {
            setError(requestError instanceof Error ? requestError.message : 'Google sign-in failed');
          } finally {
            setSubmitting(false);
          }
        },
      });
      const target = document.getElementById('google-signin-button');
      if (target) {
        target.replaceChildren();
        window.google.accounts.id.renderButton(target, { theme: 'outline', size: 'large', text: 'signin_with', width: 320 });
      }
    };
    const selector = 'script[src="https://accounts.google.com/gsi/client"]';
    const existing = document.querySelector<HTMLScriptElement>(selector);
    if (existing) {
      if (window.google?.accounts.id) renderGoogleButton();
      else existing.addEventListener('load', renderGoogleButton, { once: true });
    } else {
      const script = document.createElement('script');
      script.src = 'https://accounts.google.com/gsi/client';
      script.async = true;
      script.defer = true;
      script.addEventListener('load', renderGoogleButton, { once: true });
      document.head.appendChild(script);
    }
    return () => {
      disposed = true;
      existing?.removeEventListener('load', renderGoogleButton);
    };
  }, [role, googleClientId, onLogin]);

  const signIn = async (event?: FormEvent) => {
    event?.preventDefault();
    if (submitting) return;
    setError('');
    setSubmitting(true);
    try {
      const result = await apiRequest<{ accessToken: string; user: { role: Role; name: string } }>(
        role === 'ADMIN' ? '/auth/admin/login' : role === 'FACULTY' ? '/auth/faculty/login' : '/auth/student/login',
        { method: 'POST', body: JSON.stringify({ email, password }) },
      );
      sessionStorage.setItem('spa_token', result.accessToken);
      onLogin(result.user.role);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : 'Sign-in failed');
    } finally {
      setSubmitting(false);
    }
  };
  return (
    <main className="login-page">
      <section className="login-art">
        <div className="brand-mark">TU</div>
        <h1>Student Project Allocation System</h1>
        <p>Department of Computer Science and Engineering<br />Tezpur University</p>
      </section>
      <section className="login-panel">
        <form className="login-box" onSubmit={signIn}>
          <span className="muted">Tezpur University CSE</span>
          <h2>Sign in</h2>
          <p className="muted">Use your official university account</p>
          <div className="role-row">
            {(['STUDENT', 'FACULTY', 'ADMIN'] as Role[]).map((item) => (
              <button type="button" key={item} className={role === item ? 'active' : ''} onClick={() => {
                setRole(item);
                setEmail(item === 'STUDENT' ? 'student@tezu.ac.in' : item === 'ADMIN' ? 'admin@tezu.ac.in' : 'faculty1@tezu.ac.in');
                setPassword(item === 'STUDENT' ? 'Student@123' : item === 'ADMIN' ? 'Admin@123' : 'Faculty@123');
                setError('');
              }}>
                {item === 'STUDENT' ? 'Student' : item === 'FACULTY' ? 'Faculty' : 'Admin'}
              </button>
            ))}
          </div>
          <>
              {role === 'STUDENT' && <>
                <label className="field"><span>Official student roll number</span><input autoComplete="off" value={rollNumber} onChange={(event) => setRollNumber(event.target.value)} placeholder="e.g. CSB23021" /></label>
                {googleClientId ? <div id="google-signin-button" aria-label="Sign in with Google" /> : <p className="badge amber">Google sign-in is unavailable until VITE_GOOGLE_CLIENT_ID is configured. Local student sign-in is for development only.</p>}
              </>}
              <label className="field"><span>Email address</span><input type="email" autoComplete="username" required value={email} onChange={(event) => setEmail(event.target.value)} placeholder="name@tezu.ac.in" /></label>
              <label className="field"><span>Password</span><input type="password" autoComplete="current-password" required value={password} onChange={(event) => setPassword(event.target.value)} /></label>
              {role === 'STUDENT' && <p className="muted">Password sign-in is available only in local development. Use Google sign-in for verified university accounts.</p>}
              {error && <p className="badge red" style={{ marginTop: 12 }}>{error}</p>}
              <button className="button primary" type="submit" disabled={submitting}>{submitting ? 'Signing in…' : 'Sign in'}</button>
          </>
        </form>
      </section>
    </main>
  );
}

function StatusBadge({ status }: { status: string }) {
  const tone = /allocated|approved|active|verified/i.test(status) ? 'green'
    : /pending|review|submitted/i.test(status) ? 'blue'
      : /rejected|overdue/i.test(status) ? 'red' : 'amber';
  return <span className={`badge ${tone}`}>{status}</span>;
}

type DataColumn<T> = { key: string; label: string; value: (row: T) => string; render?: (row: T) => ReactNode };
function DataTable<T extends { id: string }>({ rows, columns, emptyMessage }: { rows: T[]; columns: DataColumn<T>[]; emptyMessage: string }) {
  const [query, setQuery] = useState('');
  const [sortKey, setSortKey] = useState(columns[0]?.key || '');
  const [descending, setDescending] = useState(false);
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(10);
  const matching = rows.filter((row) => columns.some((column) => column.value(row).toLowerCase().includes(query.trim().toLowerCase())));
  const sorted = [...matching].sort((a, b) => {
    const column = columns.find((item) => item.key === sortKey);
    return (column?.value(a) || '').localeCompare(column?.value(b) || '', undefined, { numeric: true }) * (descending ? -1 : 1);
  });
  const pageCount = Math.max(1, Math.ceil(sorted.length / size));
  const visible = sorted.slice((page - 1) * size, page * size);
  const exportCsv = () => {
    const cell = (value: string) => {
      const safe = /^[\t\r ]*[=+\-@]/.test(value) ? `'${value}` : value;
      return `"${safe.replace(/"/g, '""')}"`;
    };
    const csv = [columns.map((column) => cell(column.label)).join(','), ...sorted.map((row) => columns.map((column) => cell(column.value(row))).join(','))].join('\r\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const anchor = document.createElement('a');
    anchor.href = url; anchor.download = 'workspace-records.csv'; anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  return <>
    <div className="table-toolbar">
      <label className="search-field"><Search size={16} /><input aria-label="Search table" placeholder="Search records…" value={query} onChange={(event) => { setQuery(event.target.value); setPage(1); }} /></label>
      <div className="table-tools-right">
        <select aria-label="Sort table" value={sortKey} onChange={(event) => setSortKey(event.target.value)}>{columns.map((column) => <option key={column.key} value={column.key}>{column.label}</option>)}</select>
        <button type="button" className="button secondary" onClick={() => setDescending((value) => !value)}>{descending ? 'Newest / Z–A' : 'Oldest / A–Z'}</button>
        <button type="button" className="button secondary" onClick={exportCsv} disabled={!sorted.length}><Download size={15} /> Export CSV</button>
      </div>
    </div>
    <div className="table-wrap"><table>
      <thead><tr>{columns.map((column) => <th key={column.key}>{column.label}</th>)}</tr></thead>
      <tbody>{visible.map((row) => <tr key={row.id}>{columns.map((column) => <td key={column.key}>{column.render ? column.render(row) : column.value(row) || '—'}</td>)}</tr>)}
        {!visible.length && <tr><td colSpan={columns.length} className="muted">{rows.length ? 'No records match your search.' : emptyMessage}</td></tr>}
      </tbody>
    </table></div>
    <div className="pagination">
      <span className="muted">Showing {sorted.length ? (page - 1) * size + 1 : 0}–{Math.min(page * size, sorted.length)} of {sorted.length}</span>
      <div className="pagination-controls"><label className="muted">Rows <select aria-label="Table rows per page" value={size} onChange={(event) => { setSize(Number(event.target.value)); setPage(1); }}><option value={5}>5</option><option value={10}>10</option><option value={25}>25</option></select></label>
        <button className="button secondary" aria-label="Previous table page" disabled={page <= 1} onClick={() => setPage((value) => Math.max(1, value - 1))}><ChevronLeft size={16} /></button>
        <span className="muted">Page {page} of {pageCount}</span>
        <button className="button secondary" aria-label="Next table page" disabled={page >= pageCount} onClick={() => setPage((value) => Math.min(pageCount, value + 1))}><ChevronRight size={16} /></button>
      </div>
    </div>
  </>;
}

function AdminDashboard({ onNavigate }: { onNavigate: (page: string) => void }) {
  const { data: groups = [] } = useQuery({
    queryKey: ['admin-dashboard-groups'],
    queryFn: () => apiRequest<any[]>('/allocation/groups'),
  });
  const { data: report } = useQuery({
    queryKey: ['admin-reports'],
    queryFn: () => apiRequest<{
      summary: { students: number; faculty: number; groups: number; activeAllocations: number; submissions: number; overdue: number };
      programmes: { programme: string; groups: number }[];
    }>('/admin/reports'),
  });
  const { data: submissions = [] } = useQuery({
    queryKey: ['admin-dashboard-submissions'],
    queryFn: () => apiRequest<any[]>('/submissions'),
  });
  const chartData = [
    ...(report?.programmes.map((item) => ({ name: item.programme, groups: item.groups })) || [
      { name: 'B.Tech', groups: 0 }, { name: 'M.Tech', groups: 0 }, { name: 'MCA', groups: 0 },
    ]),
  ];
  const stats = [
    { label: 'Total Students', value: String(report?.summary.students ?? 0), icon: Users, page: 'Student Management' },
    { label: 'Active Faculty', value: String(report?.summary.faculty ?? 0), icon: GraduationCap, page: 'Faculty Management' },
    { label: 'Project Groups', value: String(report?.summary.groups ?? 0), icon: FolderKanban, page: 'Group Registrations' },
    { label: 'Allocated Groups', value: String(report?.summary.activeAllocations ?? 0), icon: CheckCircle2, page: 'Project Allocation' },
  ];
  const allocationTotal = report?.summary.groups || 0;
  const pendingReviews = submissions.filter((submission: any) => ['SUBMITTED', 'UNDER_REVIEW'].includes(submission.status)).length;
  const health = [
    ['Allocated', report?.summary.activeAllocations ?? 0, allocationTotal, 'green'],
    ['Pending allocation', Math.max(0, allocationTotal - (report?.summary.activeAllocations ?? 0)), allocationTotal, 'amber'],
    ['Overdue milestones', report?.summary.overdue ?? 0, allocationTotal, 'red'],
    ['Pending reviews', pendingReviews, submissions.length, 'blue'],
  ] as const;
  const rows = groups.slice(0, 50);
  return (
    <>
      <p className="eyebrow">Academic Session 2026–2027</p>
      <h2 className="page-title">Department Overview</h2>
      <div className="stats">
        {stats.map(({ label, value, icon: Icon, page }) => (
          <button type="button" className="card stat stat-button" key={label} onClick={() => onNavigate(page)} aria-label={`Open ${page}`}>
            <div><div className="stat-label">{label}</div><div className="stat-value">{value}</div></div>
            <div className="stat-icon"><Icon size={21} /></div>
          </button>
        ))}
      </div>
      <div className="grid-2">
        <section className="card">
          <div className="card-head"><h3>Programme-wise groups</h3><span className="muted">Current cycle</span></div>
          <div className="card-body" style={{ height: 270 }}>
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={chartData}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} />
                <XAxis dataKey="name" /><YAxis allowDecimals={false} />
                <Tooltip /><Bar dataKey="groups" fill="#16827a" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </section>
        <section className="card">
          <div className="card-head"><h3>Allocation health</h3></div>
          <div className="card-body">
            {health.map(([label, count, total, tone]) => (
              <div key={String(label)} style={{ display:'flex', alignItems:'center', gap:12, marginBottom:17 }}>
                <div style={{ flex:1 }}><div style={{display:'flex',justifyContent:'space-between',fontSize:13,marginBottom:6}}><span>{label}</span><strong>{count}</strong></div><div className="progress"><div style={{ width:`${total ? Math.min(100, Math.round(count / total * 100)) : 0}%`, background: tone === 'red' ? '#c85b5b' : tone === 'amber' ? '#c18a24' : undefined }} /></div></div>
              </div>
            ))}
          </div>
        </section>
      </div>
      <section className="card" style={{ marginTop:16 }}>
        <div className="card-head"><h3>Recent group registrations</h3><button className="button secondary" onClick={() => onNavigate('Group Registrations')}>View all</button></div>
        <DataTable rows={rows} emptyMessage="No groups registered yet." columns={[
          { key: 'name', label: 'Group', value: (group: any) => group.name || group.id },
          { key: 'programme', label: 'Programme', value: (group: any) => `${group.cycle?.programme?.name || '—'} · Semester ${group.cycle?.semester || '—'}` },
          { key: 'status', label: 'Status', value: (group: any) => group.status, render: (group: any) => <StatusBadge status={group.status} /> },
          { key: 'faculty', label: 'Allocated faculty', value: (group: any) => group.allocations?.find((allocation: any) => allocation.status === 'ACTIVE')?.faculty?.name || 'Unallocated' },
        ]} />
      </section>
    </>
  );
}

function StudentDashboard({ onNavigate }: { onNavigate: (page: string) => void }) {
  const { data: groups = [], isLoading, error } = useQuery({
    queryKey: ['student-groups'],
    queryFn: () => apiRequest<any[]>('/groups'),
  });
  const { data: submissions = [] } = useQuery({
    queryKey: ['student-submissions'],
    queryFn: () => apiRequest<any[]>('/submissions'),
  });
  const group = groups[0];
  const milestones = group?.project?.groupMilestones || [];
  const approved = milestones.filter((item: any) => item.status === 'APPROVED' || item.status === 'COMPLETED').length;
  const progress = milestones.length ? Math.round(approved / milestones.length * 100) : 0;
  const pendingTasks = milestones.filter((item: any) => !['APPROVED', 'COMPLETED'].includes(item.status)).length;
  const guide = group?.allocations?.find((item: any) => item.status === 'ACTIVE')?.faculty?.name;
  const stats = [
    { label: 'Group status', value: group?.status || 'No group', icon: Users, page: 'My Group' },
    { label: 'Allocation', value: guide || (group ? 'Pending' : 'Not started'), icon: GraduationCap, page: 'My Project' },
    { label: 'Project progress', value: `${progress}%`, icon: TrendingUp, page: 'Milestones & Deadlines' },
    { label: 'Pending tasks', value: String(pendingTasks), icon: Clock3, page: 'Submissions' },
  ];
  return (
    <>
      <p className="eyebrow">{group ? `${group.cycle?.session?.name || 'Current session'} · ${group.cycle?.programme?.name || ''} · Semester ${group.cycle?.semester || ''}` : 'Project workspace'}</p><h2 className="page-title">Student Dashboard</h2>
      <div className="stats">{stats.map(({label,value,icon:Icon,page}) => <button type="button" className="card stat stat-button" key={label} onClick={() => onNavigate(page)}><div><div className="stat-label">{label}</div><div className="stat-value" style={{fontSize:22}}>{value}</div></div><div className="stat-icon"><Icon size={21}/></div></button>)}</div>
      <div className="grid-2">
        <section className="card"><div className="card-head"><h3>My project group</h3><button className="button secondary" onClick={() => onNavigate('My Group')}>Open group</button></div><div className="card-body">
          {isLoading ? <p className="muted">Loading group information…</p> : error ? <p className="badge red">{error instanceof Error ? error.message : 'Unable to load group.'}</p> : group ? <><div className="dashboard-group-title"><strong>{group.name || `Group ${group.id}`}</strong><StatusBadge status={group.status} /></div><p className="muted">{group.members?.length || 0} member(s) · {guide ? `Faculty: ${guide}` : 'Faculty not assigned yet'}</p></> : <p className="muted">No group is registered yet. Start from My Group when your allocation cycle is open.</p>}
        </div></section>
        <section className="card"><div className="card-head"><h3>Upcoming deadlines</h3><button className="button secondary" onClick={() => onNavigate('Milestones & Deadlines')}>View all</button></div><div className="card-body">
          {milestones.filter((item: any) => !['APPROVED', 'COMPLETED'].includes(item.status)).slice(0, 3).map((item: any) => <div key={item.id} className="dashboard-deadline"><span>{item.milestone.title}</span><strong>{new Date(item.revisedDeadline || item.originalDeadline || item.milestone.deadline).toLocaleDateString()}</strong></div>)}
          {!milestones.length && <p className="muted">Milestones appear after your group is allocated.</p>}
          {submissions.length > 0 && <p className="muted">{submissions.length} submission(s) recorded.</p>}
        </div></section>
      </div>
    </>
  );
}

function StudentWorkspace({ page, onNavigate }: { page: string; onNavigate: (page: string) => void }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const { data: groups = [], isLoading, error: groupsError, refetch: refetchGroups } = useQuery({
    queryKey: ['student-groups'],
    queryFn: () => apiRequest<any[]>('/groups'),
  });
  const group = groups[0];
  const { data: notifications = [], isLoading: notificationsLoading, error: notificationsError, refetch: refetchNotifications } = useQuery({
    queryKey: ['notifications'],
    queryFn: () => apiRequest<any[]>('/notifications'),
  });
  const { data: cycles = [], isLoading: cyclesLoading, error: cycleError } = useQuery({
    queryKey: ['student-allocation-cycles'],
    queryFn: () => apiRequest<any[]>('/groups/student/cycles'),
    enabled: page === 'My Group',
  });
  const { data: eligibleFaculty = [] } = useQuery({
    queryKey: ['student-eligible-faculty', group?.id],
    queryFn: () => apiRequest<{ id: string; name: string }[]>(`/groups/${group.id}/eligible-faculty`),
    enabled: page === 'Faculty Preferences' && Boolean(group?.id),
  });
  const { data: preferenceVersions = [] } = useQuery({
    queryKey: ['student-preferences', group?.id],
    queryFn: () => apiRequest<any[]>(`/groups/${group.id}/preferences`),
    enabled: page === 'Faculty Preferences' && Boolean(group?.id),
  });
  const { data: meetings = [], isLoading: meetingsLoading, error: meetingsError, refetch: refetchMeetings } = useQuery({
    queryKey: ['student-meetings'],
    queryFn: () => apiRequest<any[]>('/meetings'),
    enabled: page === 'Meetings',
  });
  const { data: submissions = [], isLoading: submissionsLoading, error: submissionsError, refetch: refetchSubmissions } = useQuery({
    queryKey: ['student-submissions'],
    queryFn: () => apiRequest<any[]>('/submissions'),
    enabled: page === 'Submissions',
  });
  const [selectedCycleId, setSelectedCycleId] = useState('');
  const [groupName, setGroupName] = useState('');
  const [memberRollNumber, setMemberRollNumber] = useState('');
  const [groupError, setGroupError] = useState('');
  const [memberError, setMemberError] = useState('');
  const [preferenceIds, setPreferenceIds] = useState<string[]>(['', '', '', '', '']);
  const [preferenceMessage, setPreferenceMessage] = useState('');
  const [submissionTitle, setSubmissionTitle] = useState('');
  const [submissionDescription, setSubmissionDescription] = useState('');
  const [submissionMilestoneId, setSubmissionMilestoneId] = useState('');
  const [submissionFile, setSubmissionFile] = useState<File | null>(null);
  const [submissionMessage, setSubmissionMessage] = useState('');
  const createGroup = useMutation({
    mutationFn: () => apiRequest<any>('/groups', {
      method: 'POST',
      body: JSON.stringify({ cycleId: selectedCycleId || cycles[0]?.id, name: groupName.trim() || undefined }),
    }),
    onSuccess: async () => {
      setGroupError('');
      await queryClient.invalidateQueries({ queryKey: ['student-groups'] });
      toast('Project group created.', 'success');
    },
    onError: (error) => {
      const message = error instanceof Error ? error.message : 'Unable to create group';
      setGroupError(message);
      toast(message, 'error');
    },
  });
  const addMember = useMutation({
    mutationFn: () => apiRequest<any>(`/groups/${group.id}/members`, {
      method: 'POST',
      body: JSON.stringify({ rollNumber: memberRollNumber.trim() }),
    }),
    onSuccess: async () => {
      setMemberRollNumber('');
      setMemberError('');
      await queryClient.invalidateQueries({ queryKey: ['student-groups'] });
      toast('Group member added.', 'success');
    },
    onError: (error) => setMemberError(error instanceof Error ? error.message : 'Unable to add member'),
  });
  const submitGroup = useMutation({
    mutationFn: () => apiRequest<any>(`/groups/${group.id}/submit`, { method: 'POST' }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['student-groups'] });
      toast('Group submitted for allocation.', 'success');
    },
    onError: (error) => toast(error instanceof Error ? error.message : 'Unable to submit group', 'error'),
  });
  const savePreferences = useMutation({
    mutationFn: () => apiRequest(`/groups/${group.id}/preferences`, {
      method: 'POST',
      body: JSON.stringify({ facultyIds: preferenceIds.filter(Boolean) }),
    }),
    onSuccess: () => {
      setPreferenceMessage('Faculty preferences saved.');
      queryClient.invalidateQueries({ queryKey: ['student-groups'] });
      queryClient.invalidateQueries({ queryKey: ['student-preferences', group.id] });
      toast('Faculty preferences saved.', 'success');
    },
    onError: (error) => {
      const message = error instanceof Error ? error.message : 'Unable to save preferences';
      setPreferenceMessage(message);
      toast(message, 'error');
    },
  });
  const submitWork = useMutation({
    mutationFn: () => {
      if (!group?.project?.id || !submissionFile) throw new Error('Choose a report file before submitting.');
      const body = new FormData();
      body.append('projectId', group.project.id);
      body.append('groupMilestoneId', submissionMilestoneId);
      body.append('title', submissionTitle.trim());
      body.append('description', submissionDescription.trim());
      body.append('file', submissionFile);
      return apiRequest('/submissions', { method: 'POST', body });
    },
    onSuccess: () => {
      setSubmissionMessage('Submission sent for review.');
      setSubmissionTitle('');
      setSubmissionDescription('');
      setSubmissionFile(null);
      setSubmissionMilestoneId('');
      queryClient.invalidateQueries({ queryKey: ['student-submissions'] });
      queryClient.invalidateQueries({ queryKey: ['student-groups'] });
      toast('Submission sent for review.', 'success');
    },
    onError: (error) => {
      const message = error instanceof Error ? error.message : 'Unable to submit work';
      setSubmissionMessage(message);
      toast(message, 'error');
    },
  });
  const markRead = useMutation({
    mutationFn: (id: string) => apiRequest(`/notifications/${id}/read`, { method: 'PUT' }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['notifications'] });
      toast('Notification marked as read.', 'success');
    },
    onError: (error) => toast(error instanceof Error ? error.message : 'Unable to update notification.', 'error'),
  });

  useEffect(() => {
    const latest = preferenceVersions[0];
    if (latest) {
      const saved = [...latest.preferences].sort((a: any, b: any) => a.rank - b.rank).map((item: any) => item.facultyId);
      setPreferenceIds([...saved, '', '', '', '', ''].slice(0, 5));
    }
  }, [preferenceVersions]);

  if (page === 'Dashboard') return <StudentDashboard onNavigate={onNavigate} />;

  const headings: Record<string, { title: string; description: string }> = {
    'My Group': { title: 'My Project Group', description: 'View members, leader details and registration status.' },
    'Faculty Preferences': { title: 'Faculty Preferences', description: 'Submit or review your group faculty preferences.' },
    'My Project': { title: 'My Project', description: 'View allocation, project details and assigned faculty.' },
    'Milestones & Deadlines': { title: 'Milestones & Deadlines', description: 'Track required activities and official deadlines.' },
    'Submissions': { title: 'Submissions', description: 'Upload work, view attempts and read faculty feedback.' },
    'Meetings': { title: 'Meetings', description: 'Review upcoming and completed project meetings.' },
    'Notifications': { title: 'Notifications', description: 'View group, allocation and project updates.' },
    'Profile': { title: 'Student Profile', description: 'View your verified academic and account information.' },
  };
  const section = headings[page] || headings['My Group'];

  if (page === 'My Group') {
    return (
      <>
        <p className="eyebrow">Student workspace</p><h2 className="page-title">{section.title}</h2>
        <section className="card">
          <div className="card-head"><h3>Group registration</h3>{group && <StatusBadge status={group.status} />}</div>
          <div className="card-body">
            {isLoading ? <PageState message="Loading group details…" loading /> : groupsError ? <PageState message={groupsError instanceof Error ? groupsError.message : 'Unable to load group details.'} onRetry={() => void refetchGroups()} /> : group ? (
              <>
                <strong>{group.name || `Group ${group.id}`}</strong>
                <p className="muted">{group.cycle?.session?.name} · {group.cycle?.programme?.name} · Semester {group.cycle?.semester}</p>
                <div className="table-wrap"><table><thead><tr><th>Member</th><th>Roll Number</th><th>Status</th></tr></thead><tbody>
                  {group.members?.map((member: any) => <tr key={member.id}><td>{member.student?.user?.name || 'Member'}</td><td>{member.student?.rollNumber || '—'}</td><td><StatusBadge status="Member" /></td></tr>)}
                </tbody></table></div>
                {['DRAFT', 'INCOMPLETE'].includes(group.status) && <>
                  {group.members.length < group.cycle.minGroupSize && <p className="muted">Add at least {group.cycle.minGroupSize - group.members.length} more member(s) before submitting.</p>}
                  <form className="inline-form" onSubmit={(event) => { event.preventDefault(); addMember.mutate(); }}>
                    <label className="field"><span>Add verified student by roll number</span><input value={memberRollNumber} onChange={(event) => setMemberRollNumber(event.target.value)} required placeholder="e.g. CSB23021" /></label>
                    <button className="button secondary" type="submit" disabled={!memberRollNumber.trim() || addMember.isPending || group.members.length >= group.cycle.maxGroupSize}>{addMember.isPending ? 'Adding…' : 'Add member'}</button>
                  </form>
                  {memberError && <p className="badge red" role="alert">{memberError}</p>}
                  <button className="button primary" style={{ marginTop: 16 }} disabled={group.members.length < group.cycle.minGroupSize || submitGroup.isPending} onClick={() => {
                    if (window.confirm('Submit this group for faculty allocation? You will not be able to edit its membership afterward.')) submitGroup.mutate();
                  }}>{submitGroup.isPending ? 'Submitting…' : 'Submit group for allocation'}</button>
                </>}
              </>
            ) : (
              <div style={{ maxWidth: 520 }}>
                <p className="muted">No project group has been created for this allocation cycle.</p>
                {cyclesLoading ? <p className="muted">Finding your open allocation cycles...</p> : cycleError ? <p className="badge red">{cycleError instanceof Error ? cycleError.message : 'Unable to load cycles'}</p> : cycles.length ? (
                  <>
                    <label className="field"><span>Allocation cycle</span><select value={selectedCycleId || cycles[0]?.id || ''} onChange={(event) => setSelectedCycleId(event.target.value)}>
                      {cycles.map((cycle: any) => <option value={cycle.id} key={cycle.id}>{cycle.session.name} · {cycle.programme.name} · {cycle.batch.name} · Semester {cycle.semester}</option>)}
                    </select></label>
                    <label className="field"><span>Group name (optional)</span><input value={groupName} onChange={(event) => setGroupName(event.target.value)} placeholder="For example, Group 1" /></label>
                    {groupError && <p className="badge red" style={{ marginTop: 12 }}>{groupError}</p>}
                    <button className="button primary" style={{ marginTop: 14 }} disabled={!selectedCycleId && !cycles[0]?.id || createGroup.isPending} onClick={() => createGroup.mutate()}>
                      {createGroup.isPending ? 'Creating group...' : 'Create project group'}
                    </button>
                  </>
                ) : <p className="badge amber">No open allocation cycle matches your verified programme, batch, and semester. Contact your department administrator.</p>}
              </div>
            )}
          </div>
        </section>
      </>
    );
  }

  if (page === 'Faculty Preferences') {
    const latestPreference = preferenceVersions[0];
    const preferencesLocked = Boolean(latestPreference?.submittedAt);
    const canEditPreferences = group?.status === 'SUBMITTED' && !preferencesLocked;
    return (
      <>
        <p className="eyebrow">Student workspace</p><h2 className="page-title">{section.title}</h2>
        <section className="card"><div className="card-head"><h3>Priority faculty preferences</h3><StatusBadge status={preferencesLocked ? 'Submitted / locked' : canEditPreferences ? 'Editable' : 'Unavailable'} /></div><div className="card-body">
          {preferencesLocked && <p className="muted">These preferences have been submitted and are locked. Contact an administrator if they need to be reopened.</p>}
          {group && !preferencesLocked && !canEditPreferences && <p className="muted">Submit your group registration before entering faculty preferences.</p>}
          {[1, 2, 3, 4, 5].map((rank) => (
            <label className="field" key={rank}><span>{rank === 1 ? 'First preference' : rank === 2 ? 'Second preference' : rank === 3 ? 'Third preference' : rank === 4 ? 'Fourth preference' : 'Fifth preference'}</span>
              <select disabled={!canEditPreferences || !eligibleFaculty.length} value={preferenceIds[rank - 1]} onChange={(event) => {
                const next = [...preferenceIds];
                next[rank - 1] = event.target.value;
                setPreferenceIds(next);
              }}>
                <option value="">Select faculty</option>
                {eligibleFaculty.map((faculty: { id: string; name: string }) => <option key={faculty.id} value={faculty.id} disabled={preferenceIds.includes(faculty.id) && preferenceIds[rank - 1] !== faculty.id}>{faculty.name}</option>)}
              </select>
            </label>
          ))}
          {!eligibleFaculty.length && group && <p className="muted">No eligible faculty are configured for this cycle.</p>}
          {!group && <div className="empty-state"><p className="muted">Create a project group before submitting faculty preferences.</p><button className="button secondary" onClick={() => onNavigate('My Group')}>Open My Group</button></div>}
          {preferenceMessage && <p className={savePreferences.isError ? 'badge red' : 'badge green'}>{preferenceMessage}</p>}
          <button className="button primary" style={{ marginTop: 16 }} disabled={!canEditPreferences || !preferenceIds.some(Boolean) || savePreferences.isPending} onClick={() => savePreferences.mutate()}>{savePreferences.isPending ? 'Submitting…' : preferencesLocked ? 'Preferences submitted' : 'Submit preferences'}</button>
        </div></section>
      </>
    );
  }

  if (page === 'My Project') {
    return (
      <>
        <p className="eyebrow">Student workspace</p><h2 className="page-title">{section.title}</h2>
        <section className="card"><div className="card-head"><h3>Project allocation</h3><StatusBadge status={group?.status === 'ALLOCATED' ? 'Allocated' : 'Pending Allocation'} /></div><div className="card-body">
          {group?.allocations?.length ? (
            <><strong>{group.project?.title || group.name || `Group ${group.id}`}</strong><p className="muted">Project title</p><strong>{group.allocations.find((item: any) => item.status === 'ACTIVE')?.faculty?.name || 'Assigned faculty pending'}</strong><p className="muted">Assigned faculty guide</p><p>{group.project?.description || 'No project description has been added.'}</p></>
          ) : <p className="muted">{group ? 'Your faculty guide will appear here after the allocation is confirmed.' : 'Create a group to begin the allocation workflow.'}</p>}
        </div></section>
      </>
    );
  }

  if (page === 'Milestones & Deadlines') {
    return (
      <>
        <p className="eyebrow">Student workspace</p><h2 className="page-title">{section.title}</h2>
        <section className="card"><div className="card-head"><h3>Project timeline</h3></div><div className="card-body">
          {group?.project?.groupMilestones?.length ? group.project.groupMilestones.slice().sort((a: any, b: any) => a.milestone.sequence - b.milestone.sequence).map((item: any) => (
            <div key={item.id} className="milestone-row">
              <span><strong>{item.milestone.sequence}. </strong>{item.milestone.title}<small>{item.milestone.description || ''}</small></span>
              <span className="milestone-meta"><span>{new Date(item.revisedDeadline || item.originalDeadline || item.milestone.deadline).toLocaleDateString()}</span><StatusBadge status={item.status} /></span>
            </div>
          )) : <p className="muted">{group ? 'Milestones will appear after a project is allocated.' : 'No project group is registered.'}</p>}
          <button type="button" className="button secondary" style={{ marginTop: 12 }} onClick={() => onNavigate('Submissions')}>Go to submissions</button>
        </div></section>
      </>
    );
  }

  if (page === 'Submissions') {
    return (
      <>
        <p className="eyebrow">Student workspace</p><h2 className="page-title">{section.title}</h2>
        <section className="card"><div className="card-head"><h3>New submission</h3></div><form className="card-body" onSubmit={(event) => { event.preventDefault(); submitWork.mutate(); }}>
          {!group?.project?.groupMilestones?.length ? <p className="muted">You need an allocated project with configured milestones before submitting work.</p> : <>
            <label className="field"><span>Milestone</span><select required value={submissionMilestoneId} onChange={(event) => setSubmissionMilestoneId(event.target.value)}><option value="">Select milestone</option>{group.project.groupMilestones.filter((item: any) => item.status !== 'APPROVED' && item.status !== 'COMPLETED').map((item: any) => <option key={item.id} value={item.id}>{item.milestone.title}</option>)}</select></label>
            <label className="field"><span>Submission title</span><input required maxLength={160} value={submissionTitle} onChange={(event) => setSubmissionTitle(event.target.value)} /></label>
            <label className="field"><span>Description</span><textarea maxLength={5000} value={submissionDescription} onChange={(event) => setSubmissionDescription(event.target.value)} rows={4} /></label>
            <label className="field"><span>Report file (PDF or Word, up to 20 MB)</span><input type="file" accept=".pdf,.doc,.docx,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document" required onChange={(event) => setSubmissionFile(event.target.files?.[0] || null)} /></label>
            {submissionMessage && <p className={submitWork.isError ? 'badge red' : 'badge green'}>{submissionMessage}</p>}
            <button type="submit" className="button primary" disabled={!submissionMilestoneId || !submissionTitle.trim() || !submissionFile || submitWork.isPending}>{submitWork.isPending ? 'Submitting…' : 'Submit for review'}</button>
          </>}
        </form></section>
        <section className="card" style={{ marginTop: 16 }}><div className="card-head"><h3>Submission history</h3></div>
          {submissionsError ? <PageState message={submissionsError instanceof Error ? submissionsError.message : 'Unable to load submissions.'} onRetry={() => void refetchSubmissions()} /> : submissionsLoading ? <PageState message="Loading submissions…" loading /> : <DataTable rows={submissions} emptyMessage="No submissions yet." columns={[
            { key: 'title', label: 'Title', value: (item: any) => item.title || '' },
            { key: 'milestone', label: 'Milestone', value: (item: any) => item.groupMilestone?.milestone?.title || '' },
            { key: 'attempt', label: 'Attempt', value: (item: any) => String(item.attempt) },
            { key: 'status', label: 'Status', value: (item: any) => item.status, render: (item: any) => <StatusBadge status={item.status} /> },
            { key: 'feedback', label: 'Feedback', value: (item: any) => item.feedback?.map((feedback: any) => feedback.message).join('; ') || '' },
            { key: 'files', label: 'Report files', value: (item: any) => item.files?.map((file: any) => file.originalName).join(', ') || '', render: (item: any) => <div className="table-actions">{item.files?.map((file: any) => <button key={file.id} className="button secondary" onClick={() => void downloadFile(`/files/${file.id}/download`, file.originalName).catch((downloadError) => toast(downloadError instanceof Error ? downloadError.message : 'Download failed.', 'error'))}>{file.originalName}</button>) || '—'}</div> },
          ]} />}
        </section>
      </>
    );
  }

  if (page === 'Meetings') {
    return (
      <>
        <p className="eyebrow">Student workspace</p><h2 className="page-title">{section.title}</h2>
        <section className="card"><div className="card-head"><h3>Scheduled meetings</h3></div>
          {meetingsError ? <PageState message={meetingsError instanceof Error ? meetingsError.message : 'Unable to load meetings.'} onRetry={() => void refetchMeetings()} /> : meetingsLoading ? <PageState message="Loading meetings…" loading /> : <DataTable rows={meetings} emptyMessage="No meetings have been scheduled." columns={[
            { key: 'title', label: 'Title', value: (meeting: any) => meeting.title || '' },
            { key: 'faculty', label: 'Faculty', value: (meeting: any) => meeting.faculty?.name || '' },
            { key: 'startsAt', label: 'Date and time', value: (meeting: any) => new Date(meeting.startsAt).toLocaleString() },
            { key: 'mode', label: 'Mode', value: (meeting: any) => meeting.mode || '' },
            { key: 'location', label: 'Location / link', value: (meeting: any) => meeting.locationOrLink || '' },
          ]} />}
        </section>
      </>
    );
  }

  if (page === 'Notifications') {
    return (
      <>
        <p className="eyebrow">Student workspace</p><h2 className="page-title">{section.title}</h2>
        <section className="card"><div className="card-head"><h3>Recent notifications</h3></div><div className="card-body">
          {notificationsError ? <PageState message={notificationsError instanceof Error ? notificationsError.message : 'Unable to load notifications.'} onRetry={() => void refetchNotifications()} /> : notificationsLoading ? <PageState message="Loading notifications…" loading /> : notifications.length ? notifications.map((item) => <div key={item.id} style={{ padding: '12px 0', borderBottom: '1px solid #edf1f5', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}><div><strong>{item.title}</strong><p className="muted">{item.message}</p></div>{item.read ? <StatusBadge status="Read"/> : <button className="button secondary" onClick={() => markRead.mutate(item.id)}>Mark as read</button>}</div>) : <p className="muted">You have no notifications.</p>}
        </div></section>
      </>
    );
  }

  return <ProfileManagement role="STUDENT" />;
}

type ProfileData = {
  id: string;
  name: string;
  email: string;
  role: Role;
  active: boolean;
  phone: string | null;
  profilePicture: string | null;
  student?: {
    rollNumber: string;
    semester: number;
    cgpa: number | string;
    verificationStatus: string;
    programme: { name: string };
    batch: { name: string };
    memberships: { group: { id: string; status: string; members: { student: { rollNumber: string; user: { name: string } } }[]; allocations: { faculty: { name: string } }[]; project?: { title: string | null } | null } }[];
  } | null;
  faculty?: { facultyId: string; designation: string; department: string; active: boolean } | null;
};

function ProfileManagement({ role }: { role: Role }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const { data: profile, isLoading, error, refetch } = useQuery({
    queryKey: ['profile', role],
    queryFn: () => apiRequest<ProfileData>('/profile'),
  });
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState({ name: '', phone: '', profilePicture: '' });
  const [validationError, setValidationError] = useState('');
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [passwordError, setPasswordError] = useState('');

  useEffect(() => {
    if (profile) setForm({ name: profile.name, phone: profile.phone || '', profilePicture: profile.profilePicture || '' });
  }, [profile]);

  const update = useMutation({
    mutationFn: () => apiRequest<ProfileData>('/profile', { method: 'PUT', body: JSON.stringify({ ...form, phone: form.phone.trim() || null, profilePicture: form.profilePicture || null }) }),
    onSuccess: (updated) => {
      queryClient.setQueryData(['profile', role], updated);
      setEditing(false);
      setValidationError('');
      toast('Profile saved.', 'success');
    },
    onError: (saveError) => {
      const message = saveError instanceof Error ? saveError.message : 'Unable to save profile.';
      setValidationError(message);
      toast(message, 'error');
    },
  });

  const changePassword = useMutation({
    mutationFn: () => apiRequest<{ changed: boolean }>('/profile/password', {
      method: 'PUT',
      body: JSON.stringify({ currentPassword, newPassword }),
    }),
    onSuccess: () => {
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setPasswordError('');
      toast('Password changed successfully.', 'success');
    },
    onError: (passwordSaveError) => {
      const message = passwordSaveError instanceof Error ? passwordSaveError.message : 'Unable to change password.';
      setPasswordError(message);
      toast(message, 'error');
    },
  });

  const cancelEdit = () => {
    if (profile) setForm({ name: profile.name, phone: profile.phone || '', profilePicture: profile.profilePicture || '' });
    setValidationError('');
    setEditing(false);
  };

  const readPicture = (file?: File) => {
    if (!file) return;
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 2 * 1024 * 1024) {
      setValidationError('Choose a PNG, JPEG or WebP image no larger than 2 MB.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setForm((value) => ({ ...value, profilePicture: reader.result as string }));
        setValidationError('');
      }
    };
    reader.onerror = () => setValidationError('The selected image could not be read.');
    reader.readAsDataURL(file);
  };

  const submitProfile = (event: FormEvent) => {
    event.preventDefault();
    if (form.name.trim().length < 2) {
      setValidationError('Name must contain at least 2 characters.');
      return;
    }
    if (form.phone.trim() && !/^\+?[0-9 ()-]{7,20}$/.test(form.phone.trim())) {
      setValidationError('Enter a valid phone number.');
      return;
    }
    setValidationError('');
    update.mutate();
  };

  const submitPassword = (event: FormEvent) => {
    event.preventDefault();
    if (newPassword.length < 8 || newPassword.length > 128) {
      setPasswordError('New password must be 8–128 characters.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setPasswordError('New password and confirmation do not match.');
      return;
    }
    setPasswordError('');
    changePassword.mutate();
  };

  if (isLoading) return <PageState message="Loading profile…" loading />;
  if (error || !profile) return <PageState message={error instanceof Error ? error.message : 'Profile details are unavailable.'} onRetry={() => void refetch()} />;

  const group = profile.student?.memberships?.[0]?.group;
  const displayName = editing ? form.name : profile.name;
  return (
    <>
      <p className="eyebrow">{role === 'STUDENT' ? 'Student workspace' : role === 'FACULTY' ? 'Faculty workspace' : 'Department administration'}</p>
      <h2 className="page-title">{role === 'STUDENT' ? 'Student Profile' : role === 'FACULTY' ? 'Faculty Profile' : 'Admin Profile'}</h2>
      <section className="card">
        <div className="card-head">
          <h3>Account details</h3>
          <div className="profile-actions">
            {!editing ? <button className="button secondary" onClick={() => setEditing(true)}><Pencil size={15} /> Edit profile</button> : null}
          </div>
        </div>
        <form className="card-body" onSubmit={submitProfile}>
          <div className="profile-summary">
            <div className="profile-photo">
              {form.profilePicture ? <img src={form.profilePicture} alt={`${displayName} profile`} /> : <span>{displayName.slice(0, 1).toUpperCase()}</span>}
            </div>
            <div><strong>{displayName}</strong><p className="muted">{profile.email} · {role}</p>
              {editing && <label className="button secondary upload-button"><Camera size={15} /> Change picture<input aria-label="Upload profile picture" type="file" accept="image/png,image/jpeg,image/webp" onChange={(event) => readPicture(event.target.files?.[0])} /></label>}
              {editing && form.profilePicture && <button type="button" className="button secondary" onClick={() => setForm((value) => ({ ...value, profilePicture: '' }))}>Remove picture</button>}
            </div>
          </div>
          <div className="grid-2 profile-fields">
            <label className="field"><span>Name</span><input required minLength={2} maxLength={100} value={editing ? form.name : profile.name} readOnly={!editing} onChange={(event) => setForm((value) => ({ ...value, name: event.target.value }))} /></label>
            <label className="field"><span>Official email (not editable)</span><input value={profile.email} readOnly /></label>
            <label className="field"><span>Phone number</span><input type="tel" maxLength={32} placeholder="Add a contact number" value={editing ? form.phone : profile.phone || ''} readOnly={!editing} onChange={(event) => setForm((value) => ({ ...value, phone: event.target.value }))} /></label>
            <label className="field"><span>Role (not editable)</span><input value={profile.role} readOnly /></label>
            {profile.student && <>
              <label className="field"><span>Roll number (verified)</span><input value={profile.student.rollNumber} readOnly /></label>
              <label className="field"><span>Programme</span><input value={profile.student.programme.name} readOnly /></label>
              <label className="field"><span>Batch</span><input value={profile.student.batch.name} readOnly /></label>
              <label className="field"><span>Semester / CGPA</span><input value={`${profile.student.semester} / ${profile.student.cgpa}`} readOnly /></label>
            </>}
            {profile.faculty && <>
              <label className="field"><span>Faculty ID</span><input value={profile.faculty.facultyId} readOnly /></label>
              <label className="field"><span>Designation</span><input value={profile.faculty.designation} readOnly /></label>
              <label className="field"><span>Department</span><input value={profile.faculty.department} readOnly /></label>
            </>}
            {role === 'ADMIN' && <label className="field"><span>Admin ID</span><input value={profile.id} readOnly /></label>}
            {role === 'STUDENT' && <label className="field"><span>Verification status</span><input value={profile.student?.verificationStatus || 'Unavailable'} readOnly /></label>}
            {role === 'FACULTY' && <label className="field"><span>Account status</span><input value={profile.faculty?.active ? 'Active' : 'Inactive'} readOnly /></label>}
          </div>
          {role === 'STUDENT' && <section className="profile-group">
            <h3>Group details</h3>
            {group ? <div className="grid-2">
              <p><strong>Group:</strong> {group.id}</p><p><strong>Status:</strong> <StatusBadge status={group.status} /></p>
              <p><strong>Project:</strong> {group.project?.title || 'Not titled yet'}</p>
              <p><strong>Faculty:</strong> {group.allocations?.[0]?.faculty.name || 'Not allocated'}</p>
              <p className="profile-members"><strong>Members:</strong> {group.members.map((member) => `${member.student.user.name} (${member.student.rollNumber})`).join(', ')}</p>
            </div> : <p className="muted">No active project group is associated with this profile.</p>}
          </section>}
          {validationError && <p className="badge red profile-message" role="alert">{validationError}</p>}
          {editing && <div className="profile-actions">
            <button type="submit" className="button primary" disabled={update.isPending}><Save size={15} /> {update.isPending ? 'Saving…' : 'Save changes'}</button>
            <button type="button" className="button secondary" onClick={cancelEdit} disabled={update.isPending}><X size={15} /> Cancel</button>
          </div>}
        </form>
      </section>
      <details className="card password-card">
        <summary><LockKeyhole size={17} /> Change password</summary>
        <form className="card-body" onSubmit={submitPassword}>
          <p className="muted">Available for accounts using password-based sign-in.</p>
          <div className="grid-2">
            <label className="field"><span>Current password</span><input type="password" autoComplete="current-password" required value={currentPassword} onChange={(event) => setCurrentPassword(event.target.value)} /></label>
            <label className="field"><span>New password</span><input type="password" autoComplete="new-password" minLength={8} maxLength={128} required value={newPassword} onChange={(event) => setNewPassword(event.target.value)} /></label>
            <label className="field"><span>Confirm new password</span><input type="password" autoComplete="new-password" minLength={8} maxLength={128} required value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} /></label>
          </div>
          {passwordError && <p className="badge red" role="alert">{passwordError}</p>}
          <button type="submit" className="button primary" disabled={changePassword.isPending}>{changePassword.isPending ? 'Changing…' : 'Change password'}</button>
        </form>
      </details>
    </>
  );
}

function parseCsv(source: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index];
    if (character === '"') {
      if (quoted && source[index + 1] === '"') { field += '"'; index += 1; }
      else quoted = !quoted;
    } else if (character === ',' && !quoted) {
      row.push(field.trim()); field = '';
    } else if ((character === '\n' || character === '\r') && !quoted) {
      if (character === '\r' && source[index + 1] === '\n') index += 1;
      row.push(field.trim()); field = '';
      if (row.some(Boolean)) rows.push(row);
      row = [];
    } else field += character;
  }
  if (quoted) throw new Error('The CSV file contains an unmatched quote.');
  row.push(field.trim());
  if (row.some(Boolean)) rows.push(row);
  return rows;
}

function AdminActionPanel({ page }: { page: string }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [values, setValues] = useState<Record<string, string>>({});
  const [studentRows, setStudentRows] = useState<Record<string, string>[] | null>(null);
  const [fileError, setFileError] = useState('');
  const [importPreview, setImportPreview] = useState<any>(null);
  const [importResults, setImportResults] = useState<any[]>([]);
  const [invitationUrl, setInvitationUrl] = useState('');
  const [selectedCycleId, setSelectedCycleId] = useState('');
  const [selectedSessionId, setSelectedSessionId] = useState('');
  const [selectedMilestoneId, setSelectedMilestoneId] = useState('');
  const { data: programmes = [] } = useQuery({
    queryKey: ['admin-programmes-for-forms'],
    queryFn: () => apiRequest<any[]>('/admin/programmes'),
    enabled: ['Settings', 'Allocation Cycles', 'Student Management'].includes(page),
  });
  const { data: sessions = [] } = useQuery({
    queryKey: ['admin-sessions-for-forms'],
    queryFn: () => apiRequest<any[]>('/admin/sessions'),
    enabled: ['Allocation Cycles', 'Academic Sessions'].includes(page),
  });
  const { data: cycles = [] } = useQuery({
    queryKey: ['admin-cycles-for-forms'],
    queryFn: () => apiRequest<any[]>('/admin/cycles'),
    enabled: ['Milestone Configuration', 'Allocation Cycles'].includes(page),
  });
  const { data: milestones = [] } = useQuery({
    queryKey: ['admin-milestones-for-forms'],
    queryFn: () => apiRequest<any[]>('/admin/milestones'),
    enabled: page === 'Milestone Configuration',
  });
  const { data: faculty = [] } = useQuery({
    queryKey: ['admin-faculty-for-forms'],
    queryFn: () => apiRequest<any[]>('/admin/faculty'),
    enabled: ['Faculty Management', 'Allocation Cycles'].includes(page),
  });
  const { data: settings } = useQuery({
    queryKey: ['admin-system-settings'],
    queryFn: () => apiRequest<any>('/admin/settings'),
    enabled: page === 'Settings',
  });
  const { data: invitations = [] } = useQuery({
    queryKey: ['admin-faculty-invitations'],
    queryFn: () => apiRequest<any[]>('/admin/invitations'),
    enabled: page === 'Faculty Management',
  });
  const { data: projectGroups = [] } = useQuery({
    queryKey: ['admin-milestone-projects'],
    queryFn: () => apiRequest<any[]>('/monitoring/groups'),
    enabled: page === 'Milestone Configuration',
  });
  const invalidateAdmin = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['workspace', 'ADMIN'] }),
      queryClient.invalidateQueries({ queryKey: ['admin-dashboard-groups'] }),
      queryClient.invalidateQueries({ queryKey: ['admin-reports'] }),
      queryClient.invalidateQueries({ queryKey: ['admin-programmes-for-forms'] }),
      queryClient.invalidateQueries({ queryKey: ['admin-sessions-for-forms'] }),
      queryClient.invalidateQueries({ queryKey: ['admin-cycles-for-forms'] }),
      queryClient.invalidateQueries({ queryKey: ['admin-faculty-for-forms'] }),
      queryClient.invalidateQueries({ queryKey: ['admin-faculty-invitations'] }),
      queryClient.invalidateQueries({ queryKey: ['admin-system-settings'] }),
    ]);
  };
  const create = useMutation({
    mutationFn: ({ endpoint, body }: { endpoint: string; body: unknown; success: string }) =>
      apiRequest<any>(endpoint, { method: 'POST', body: JSON.stringify(body) }),
    onSuccess: async (_result, request) => {
      setValues({});
      if (request.endpoint !== '/admin/students') {
        setStudentRows(null);
        setImportPreview(null);
      }
      setFileError('');
      await invalidateAdmin();
      toast(request.success, 'success');
    },
    onError: (error) => toast(error instanceof Error ? error.message : 'Unable to save this record.', 'error'),
  });
  const save = useMutation({
    mutationFn: ({ endpoint, method = 'PUT', body }: { endpoint: string; method?: 'PUT' | 'DELETE'; body?: unknown }) =>
      apiRequest<any>(endpoint, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }),
    onSuccess: async () => { await invalidateAdmin(); toast('Changes saved.', 'success'); },
    onError: (error) => toast(error instanceof Error ? error.message : 'Unable to save changes.', 'error'),
  });
  useEffect(() => {
    if (!settings) return;
    setValues((current) => ({
      ...current,
      defaultSemester: current.defaultSemester ?? String(settings.academicDefaults?.semester ?? 6),
      defaultMinGroupSize: current.defaultMinGroupSize ?? String(settings.academicDefaults?.minGroupSize ?? 2),
      defaultMaxGroupSize: current.defaultMaxGroupSize ?? String(settings.academicDefaults?.maxGroupSize ?? 3),
      defaultPreferenceCount: current.defaultPreferenceCount ?? String(settings.academicDefaults?.preferenceCount ?? 5),
    }));
  }, [settings]);
  const preview = useMutation({
    mutationFn: (students: Record<string, string>[]) =>
      apiRequest<any>('/admin/students/import/preview', { method: 'POST', body: JSON.stringify({ students }) }),
    onSuccess: setImportPreview,
    onError: (error) => setFileError(error instanceof Error ? error.message : 'Unable to validate the import.'),
  });
  const importStudents = useMutation({
    mutationFn: (students: Record<string, string>[]) =>
      apiRequest<any>('/admin/students/import', { method: 'POST', body: JSON.stringify({ students }) }),
    onSuccess: async (result) => {
      setImportResults(result.records || []);
      await invalidateAdmin();
      toast(`Imported ${result.imported}; ${result.failed} row(s) failed.`, result.failed ? 'error' : 'success');
    },
    onError: (error) => toast(error instanceof Error ? error.message : 'Unable to import student records.', 'error'),
  });
  const sendInvitation = useMutation({
    mutationFn: ({ facultyId, invitationId }: { facultyId: string; invitationId?: string }) =>
      apiRequest<any>(invitationId ? `/admin/invitations/${invitationId}/resend` : `/admin/faculty/${facultyId}/invitations`, { method: 'POST' }),
    onSuccess: async (result) => {
      setInvitationUrl(result.inviteUrl);
      await invalidateAdmin();
      toast('Invitation link generated. Copy and share it with the faculty member.', 'success');
    },
    onError: (error) => toast(error instanceof Error ? error.message : 'Unable to create the faculty invitation.', 'error'),
  });
  if (!['Student Management', 'Faculty Management', 'Academic Sessions', 'Allocation Cycles', 'Milestone Configuration', 'Settings'].includes(page)) return null;

  const set = (key: string, value: string) => setValues((current) => ({ ...current, [key]: value }));
  const input = (key: string, label: string, type = 'text', required = true, extra: Record<string, string> = {}) => (
    <label className="field" key={key}><span>{label}</span><input type={type} required={required} value={values[key] || ''} onChange={(event) => set(key, event.target.value)} {...extra} /></label>
  );
  const date = (key: string) => {
    const parsed = new Date(values[key]);
    if (!Number.isFinite(parsed.getTime())) throw new Error(`${key} is not a valid date`);
    return parsed.toISOString();
  };
  const downloadTemplate = () => {
    const csv = 'name,email,rollNumber,programmeCode,batch,semester,cgpa,admissionYear\r\n';
    const link = document.createElement('a');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    link.href = url;
    link.download = 'student-import-template.csv';
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const readStudentImport = async (file?: File) => {
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) { setFileError('Import file must be 5 MB or smaller.'); return; }
    try {
      let parsed: unknown[][];
      if (/\.xlsx$/i.test(file.name)) {
        const ExcelJS = await import('exceljs');
        const workbook = new ExcelJS.Workbook();
        await workbook.xlsx.load(await file.arrayBuffer());
        const worksheet = workbook.worksheets[0];
        if (!worksheet) throw new Error('The Excel workbook does not contain a worksheet.');
        parsed = [];
        worksheet.eachRow((row) => parsed.push((row.values as unknown[]).slice(1)));
      } else {
        parsed = parseCsv(await file.text());
      }
      const normalizeHeader = (value: unknown) => String(value ?? '').trim().toLowerCase().replace(/[\s_-]+/g, '');
      const header = parsed[0]?.map(normalizeHeader) || [];
      const required = ['name', 'email', 'rollnumber', 'programmecode', 'batch', 'semester', 'cgpa', 'admissionyear'];
      const missing = required.filter((column) => !header.includes(column));
      if (missing.length) throw new Error(`Missing file columns: ${missing.join(', ')}`);
      const rows = parsed.slice(1).map((cells) => Object.fromEntries(header.map((column, index) => [column, String(cells[index] ?? '').trim()])))
        .map((row) => ({
          name: row.name,
          email: row.email,
          rollNumber: row.rollnumber,
          programmeCode: row.programmecode,
          batch: row.batch,
          semester: row.semester,
          cgpa: row.cgpa,
          admissionYear: row.admissionyear,
        }));
      if (!rows.length) throw new Error('The import file does not contain any student rows.');
      if (rows.length > 2000) throw new Error('Import files may contain at most 2,000 student rows.');
      setStudentRows(rows);
      setImportResults([]);
      setFileError('');
      preview.mutate(rows);
    } catch (error) {
      setStudentRows(null);
      setImportPreview(null);
      setFileError(error instanceof Error ? error.message : 'Unable to read the import file.');
    }
  };
  const dateTimeValue = (value: string) => {
    const parsed = new Date(value);
    if (!Number.isFinite(parsed.getTime())) return '';
    return new Date(parsed.getTime() - parsed.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  };
  const selectSession = (id: string) => {
    setSelectedSessionId(id);
    const session = sessions.find((item: any) => item.id === id);
    if (session) setValues({ name: session.name, startDate: session.startDate.slice(0, 10), endDate: session.endDate.slice(0, 10) });
  };
  const selectCycle = (id: string) => {
    setSelectedCycleId(id);
    const cycle = cycles.find((item: any) => item.id === id);
    if (cycle) setValues({
      name: cycle.name,
      sessionId: cycle.sessionId,
      programmeId: cycle.programmeId,
      batchId: cycle.batchId,
      semester: String(cycle.semester),
      registrationOpen: dateTimeValue(cycle.registrationOpen),
      registrationClose: dateTimeValue(cycle.registrationClose),
      allocationOpen: dateTimeValue(cycle.allocationOpen),
      allocationClose: dateTimeValue(cycle.allocationClose),
      minGroupSize: String(cycle.minGroupSize),
      maxGroupSize: String(cycle.maxGroupSize),
      preferenceCount: String(cycle.preferenceCount),
      allowLateRegistration: String(cycle.config?.allowLateRegistration || false),
      monitoringEnabled: String(cycle.config?.monitoringEnabled !== false),
    });
  };
  const selectMilestone = (id: string) => {
    setSelectedMilestoneId(id);
    const milestone = milestones.find((item: any) => item.id === id);
    if (milestone) setValues({
      cycleId: milestone.cycleId,
      title: milestone.title,
      description: milestone.description || '',
      sequence: String(milestone.sequence),
      deadline: new Date(milestone.deadline).toISOString().slice(0, 10),
      milestoneActive: String(milestone.active),
    });
  };
  const groupMilestoneRows = projectGroups.flatMap((project: any) =>
    (project.groupMilestones || []).map((item: any) => ({
      ...item,
      groupName: project.group?.name || project.group?.id,
      programmeName: project.group?.cycle?.programme?.name || '',
      milestoneTitle: item.milestone?.title || 'Milestone',
    })),
  );

  return (
    <details className="card admin-action-panel">
      <summary>{page === 'Student Management' ? 'Add or import students' : page === 'Faculty Management' ? 'Add faculty account' : page === 'Academic Sessions' ? 'Manage academic sessions' : page === 'Allocation Cycles' ? 'Configure allocation cycles' : page === 'Milestone Configuration' ? 'Manage milestones and deadlines' : 'Manage programmes and batches'}</summary>
      <div className="card-body">
        {page === 'Student Management' && <div className="admin-form-block">
          <form className="grid-2" onSubmit={(event) => {
            event.preventDefault();
            create.mutate({ endpoint: '/admin/students', body: {
              name: values.studentName, email: values.studentEmail, rollNumber: values.studentRollNumber,
              programmeId: values.studentProgrammeId, batchId: values.studentBatchId, semester: Number(values.studentSemester),
              cgpa: Number(values.studentCgpa), admissionYear: Number(values.studentAdmissionYear),
            }, success: 'Student added as pending verification.' });
          }}>
            {input('studentName', 'Student name')}
            {input('studentEmail', 'Official email', 'email')}
            {input('studentRollNumber', 'Roll number')}
            <label className="field"><span>Programme</span><select required value={values.studentProgrammeId || ''} onChange={(event) => { set('studentProgrammeId', event.target.value); set('studentBatchId', ''); }}><option value="">Select programme</option>{programmes.map((item: any) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
            <label className="field"><span>Batch</span><select required value={values.studentBatchId || ''} onChange={(event) => set('studentBatchId', event.target.value)}><option value="">Select batch</option>{programmes.find((item: any) => item.id === values.studentProgrammeId)?.batches.map((item: any) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
            {input('studentSemester', 'Semester', 'number', true, { min: '1', max: '12' })}
            {input('studentCgpa', 'CGPA', 'number', true, { min: '0', max: '10', step: '0.01' })}
            {input('studentAdmissionYear', 'Admission year', 'number', true, { min: '1950', max: '2100' })}
            <div className="form-actions"><button type="submit" className="button primary" disabled={create.isPending || !programmes.length}>{create.isPending ? 'Saving…' : 'Add student'}</button></div>
          </form>
          <h3>Import student roster</h3>
          <p className="muted">Upload a CSV or Excel .xlsx workbook (up to 5 MB / 2,000 rows). Preview validation runs against PostgreSQL before import. New accounts remain pending verification.</p>
          <div className="inline-form">
            <label className="field"><span>Student roster file</span><input type="file" accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={(event) => void readStudentImport(event.target.files?.[0])} /></label>
            <button type="button" className="button secondary" onClick={downloadTemplate}><Download size={15} /> Download template</button>
          </div>
          {fileError && <p className="badge red" role="alert">{fileError}</p>}
          {preview.isPending && <p className="muted">Checking rows against existing students…</p>}
          {importPreview && <><p className="muted">Preview: {importPreview.valid} valid · {importPreview.invalid} invalid of {importPreview.requested} rows.</p>
            <DataTable rows={importPreview.records.map((record: any) => ({ ...record, id: String(record.row), issues: record.errors.join('; ') || 'Ready to import' }))} emptyMessage="No import rows." columns={[
              { key: 'row', label: 'File row', value: (record: any) => String(record.row) },
              { key: 'rollNumber', label: 'Roll number', value: (record: any) => record.rollNumber },
              { key: 'email', label: 'Email', value: (record: any) => record.email },
              { key: 'valid', label: 'Validation', value: (record: any) => record.valid ? 'Ready' : 'Failed' },
              { key: 'issues', label: 'Result', value: (record: any) => record.issues },
            ]} />
            <button className="button primary" style={{ marginTop: 12 }} disabled={!studentRows?.length || importStudents.isPending || preview.isPending} onClick={() => studentRows && importStudents.mutate(studentRows)}>{importStudents.isPending ? 'Importing…' : 'Import valid rows and report failures'}</button>
          </>}
          {importResults.length > 0 && <><h4>Import results</h4><DataTable rows={importResults.map((record, index) => ({ ...record, id: `${record.row}-${index}`, message: record.reason || 'Imported successfully' }))} emptyMessage="No records were processed." columns={[
            { key: 'row', label: 'File row', value: (record: any) => String(record.row) },
            { key: 'rollNumber', label: 'Roll number', value: (record: any) => record.rollNumber },
            { key: 'email', label: 'Email', value: (record: any) => record.email },
            { key: 'status', label: 'Status', value: (record: any) => record.status },
            { key: 'message', label: 'Result', value: (record: any) => record.message },
          ]} /></>}
          <button type="button" className="button secondary" onClick={() => void downloadFile('/admin/students/export', 'students.csv').catch((error) => toast(error instanceof Error ? error.message : 'Export failed.', 'error'))}><Download size={15} /> Export student roster</button>
        </div>}
        {page === 'Faculty Management' && <>
          <form className="grid-2 admin-form-block" onSubmit={(event) => { event.preventDefault(); create.mutate({ endpoint: '/admin/faculty', body: { name: values.facultyName, email: values.facultyEmail, facultyId: values.facultyId, designation: values.designation, department: values.department, ...(values.initialPassword ? { initialPassword: values.initialPassword } : {}) }, success: values.initialPassword ? 'Active faculty account created.' : 'Inactive faculty account created; send an invitation to activate it.' }); }}>
            {input('facultyName', 'Full name')}{input('facultyEmail', 'Official email', 'email')}{input('facultyId', 'Faculty ID')}{input('designation', 'Designation')}{input('department', 'Department', 'text', false)}
            {input('initialPassword', 'Initial password (optional; at least 8 characters)', 'password', false, { minLength: '8' })}
            <div className="form-actions"><button className="button primary" type="submit" disabled={create.isPending}>{create.isPending ? 'Saving…' : 'Add faculty account'}</button></div>
          </form>
          {invitationUrl && <div className="card-body">
            <p className="muted">Share this single-use invitation link with the faculty member. It expires in seven days.</p>
            <label className="field"><span>Faculty invitation link</span><input readOnly value={invitationUrl} /></label>
            <button type="button" className="button secondary" onClick={() => void navigator.clipboard.writeText(invitationUrl).then(() => toast('Invitation link copied.', 'success')).catch(() => toast('Copy failed. Select and copy the link manually.', 'error'))}>Copy invitation link</button>
          </div>}
          <h3>Invitation history</h3>
          <DataTable rows={invitations.map((invite: any) => ({ ...invite, id: invite.id, received: new Date(invite.createdAt).toLocaleString(), expires: new Date(invite.expiresAt).toLocaleDateString() }))} emptyMessage="No faculty invitations have been created." columns={[
            { key: 'email', label: 'Faculty email', value: (invite: any) => invite.email },
            { key: 'status', label: 'Status', value: (invite: any) => invite.status },
            { key: 'received', label: 'Created', value: (invite: any) => invite.received },
            { key: 'expires', label: 'Expires', value: (invite: any) => invite.expires },
            { key: 'actions', label: 'Actions', value: (invite: any) => invite.status, render: (invite: any) => invite.status === 'PENDING' || invite.status === 'EXPIRED' ? <button type="button" className="button secondary" disabled={sendInvitation.isPending} onClick={() => {
              if (window.confirm(`Generate a new invitation for ${invite.email}?`)) sendInvitation.mutate({ facultyId: '', invitationId: invite.id });
            }}>Resend invitation</button> : <span className="muted">—</span> },
          ]} />
        </>}
        {page === 'Academic Sessions' && <>
          <form className="grid-2 admin-form-block" onSubmit={(event) => {
            event.preventDefault();
            if (selectedSessionId) save.mutate({ endpoint: `/admin/sessions/${selectedSessionId}`, body: { name: values.name, startDate: date('startDate'), endDate: date('endDate') } });
            else create.mutate({ endpoint: '/admin/sessions', body: { name: values.name, startDate: date('startDate'), endDate: date('endDate') }, success: 'Academic session created.' });
          }}>
          {selectedSessionId && <p className="muted">Editing an existing session. Cycle date ranges must remain within the session.</p>}
          {input('name', 'Session name')}{input('startDate', 'Start date', 'date')}{input('endDate', 'End date', 'date')}
          <div className="form-actions"><button className="button primary" type="submit" disabled={create.isPending || save.isPending}>{create.isPending || save.isPending ? 'Saving…' : selectedSessionId ? 'Save session changes' : 'Create session'}</button>
            {selectedSessionId && <button type="button" className="button secondary" onClick={() => { setSelectedSessionId(''); setValues({}); }}>Cancel edit</button>}</div>
          </form>
          <h3>Existing sessions</h3>
          <DataTable rows={sessions.map((session: any) => ({ ...session, status: session.active ? 'ACTIVE' : 'INACTIVE', dateRange: `${new Date(session.startDate).toLocaleDateString()} – ${new Date(session.endDate).toLocaleDateString()}` }))} emptyMessage="No academic sessions have been created." columns={[
            { key: 'name', label: 'Session', value: (session: any) => session.name },
            { key: 'dateRange', label: 'Date range', value: (session: any) => session.dateRange },
            { key: 'status', label: 'Status', value: (session: any) => session.status },
          ]} />
          <div className="table-actions">{sessions.map((session: any) => <span key={session.id} className="table-actions">
            <button type="button" className="button secondary" onClick={() => selectSession(session.id)}>Edit {session.name}</button>
            <button type="button" className="button secondary" disabled={save.isPending} onClick={() => {
              if (window.confirm(`${session.active ? 'Deactivate' : 'Activate'} academic session ${session.name}?`)) save.mutate({ endpoint: `/admin/sessions/${session.id}`, body: { active: !session.active } });
            }}>{session.active ? 'Deactivate' : 'Activate'}</button>
          </span>)}</div>
        </>}
        {page === 'Allocation Cycles' && <form className="grid-2 admin-form-block" onSubmit={(event) => { event.preventDefault(); const cycleBody = {
          name: values.name, sessionId: values.sessionId, programmeId: values.programmeId, batchId: values.batchId, semester: values.semester,
          registrationOpen: date('registrationOpen'), registrationClose: date('registrationClose'), allocationOpen: date('allocationOpen'), allocationClose: date('allocationClose'),
          minGroupSize: values.minGroupSize || 2, maxGroupSize: values.maxGroupSize || 3, preferenceCount: values.preferenceCount || 5,
          allowLateRegistration: values.allowLateRegistration === 'true', monitoringEnabled: values.monitoringEnabled !== 'false',
        };
        if (selectedCycleId) save.mutate({ endpoint: `/admin/cycles/${selectedCycleId}`, body: cycleBody });
        else create.mutate({ endpoint: '/admin/cycles', body: cycleBody, success: 'Allocation cycle created.' }); }}>
          {selectedCycleId && <p className="muted">Editing selected cycle. Registered groups prevent changing its programme, batch or semester.</p>}
          {input('name', 'Cycle name')}
          <label className="field"><span>Academic session</span><select required value={values.sessionId || ''} onChange={(event) => set('sessionId', event.target.value)}><option value="">Select session</option>{sessions.map((item: any) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
          <label className="field"><span>Programme</span><select required value={values.programmeId || ''} onChange={(event) => { set('programmeId', event.target.value); set('batchId', ''); }}><option value="">Select programme</option>{programmes.map((item: any) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
          <label className="field"><span>Batch</span><select required value={values.batchId || ''} onChange={(event) => set('batchId', event.target.value)}><option value="">Select batch</option>{programmes.find((item: any) => item.id === values.programmeId)?.batches.map((item: any) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
          {input('semester', 'Semester', 'number', true, { min: '1', max: '12' })}
          {input('registrationOpen', 'Registration opens', 'datetime-local')}{input('registrationClose', 'Registration closes', 'datetime-local')}
          {input('allocationOpen', 'Allocation opens', 'datetime-local')}{input('allocationClose', 'Allocation closes', 'datetime-local')}
          {input('minGroupSize', 'Minimum group size', 'number', true, { min: '2', max: '20' })}{input('maxGroupSize', 'Maximum group size', 'number', true, { min: '2', max: '20' })}
          {input('preferenceCount', 'Faculty preference count', 'number', true, { min: '1', max: '20' })}
          <label className="field"><span><input type="checkbox" checked={values.allowLateRegistration === 'true'} onChange={(event) => set('allowLateRegistration', String(event.target.checked))} /> Allow late registration</span></label>
          <label className="field"><span><input type="checkbox" checked={values.monitoringEnabled !== 'false'} onChange={(event) => set('monitoringEnabled', String(event.target.checked))} /> Enable project monitoring</span></label>
          <div className="form-actions"><button className="button primary" type="submit" disabled={create.isPending || save.isPending || !sessions.length || !programmes.length}>{create.isPending || save.isPending ? 'Saving…' : selectedCycleId ? 'Save cycle changes' : 'Create allocation cycle'}</button>
            {selectedCycleId && <button type="button" className="button secondary" onClick={() => { setSelectedCycleId(''); setValues({}); }}>Cancel edit</button>}</div>
        </form>}
        {page === 'Allocation Cycles' && <>
          <h3>Existing cycles</h3>
          <DataTable rows={cycles.map((cycle: any) => ({ ...cycle, status: cycle.active ? 'ACTIVE' : 'INACTIVE', dateRange: `${new Date(cycle.registrationOpen).toLocaleDateString()} – ${new Date(cycle.registrationClose).toLocaleDateString()}` }))} emptyMessage="No allocation cycles have been created." columns={[
            { key: 'name', label: 'Cycle', value: (cycle: any) => cycle.name },
            { key: 'programme', label: 'Programme', value: (cycle: any) => cycle.programme?.name },
            { key: 'batch', label: 'Batch', value: (cycle: any) => cycle.batch?.name },
            { key: 'semester', label: 'Semester', value: (cycle: any) => String(cycle.semester) },
            { key: 'dateRange', label: 'Registration window', value: (cycle: any) => cycle.dateRange },
            { key: 'allocationRange', label: 'Allocation window', value: (cycle: any) => `${new Date(cycle.allocationOpen).toLocaleDateString()} – ${new Date(cycle.allocationClose).toLocaleDateString()}` },
            { key: 'status', label: 'Status', value: (cycle: any) => cycle.status },
          ]} />
          <div className="table-actions">{cycles.map((cycle: any) => <span key={cycle.id} className="table-actions">
            <button type="button" className="button secondary" onClick={() => selectCycle(cycle.id)}>Edit {cycle.name}</button>
            <button type="button" className="button secondary" disabled={save.isPending} onClick={() => {
              const action = cycle.active ? 'deactivate' : 'activate';
              if (window.confirm(`${action === 'deactivate' ? 'Deactivate' : 'Activate'} ${cycle.name}? Registration and allocation remain restricted to the configured date windows.`))
                save.mutate({ endpoint: `/admin/cycles/${cycle.id}`, body: { active: !cycle.active } });
            }}>{cycle.active ? 'Deactivate cycle' : 'Activate cycle'}</button>
          </span>)}</div>
          <h3>Cycle-specific faculty eligibility and capacity</h3>
          <form className="grid-2 admin-form-block" onSubmit={(event) => {
            event.preventDefault();
            save.mutate({ endpoint: `/admin/cycles/${values.capacityCycleId}/configure-faculty`, body: { facultyId: values.capacityFacultyId, maxGroups: Number(values.maxGroups), eligible: values.facultyEligible !== 'false' } });
          }}>
            <label className="field"><span>Cycle</span><select required value={values.capacityCycleId || ''} onChange={(event) => set('capacityCycleId', event.target.value)}><option value="">Select cycle</option>{cycles.map((cycle: any) => <option key={cycle.id} value={cycle.id}>{cycle.name}</option>)}</select></label>
            <label className="field"><span>Faculty</span><select required value={values.capacityFacultyId || ''} onChange={(event) => set('capacityFacultyId', event.target.value)}><option value="">Select faculty</option>{faculty.map((member: any) => <option key={member.id} value={member.id}>{member.name} ({member.facultyId})</option>)}</select></label>
            {input('maxGroups', 'Maximum active groups', 'number', true, { min: '0', max: '100' })}
            <label className="field"><span><input type="checkbox" checked={values.facultyEligible !== 'false'} onChange={(event) => set('facultyEligible', String(event.target.checked))} /> Eligible for this cycle</span></label>
            <div className="form-actions"><button className="button primary" type="submit" disabled={!values.capacityCycleId || !values.capacityFacultyId || save.isPending}>{save.isPending ? 'Saving…' : 'Save faculty capacity'}</button></div>
          </form>
          {cycles.map((cycle: any) => cycle.cycleFaculty?.length > 0 && <div key={cycle.id}>
            <h4>{cycle.name} capacity</h4>
            <DataTable rows={cycle.cycleFaculty.map((entry: any) => ({ ...entry, id: entry.facultyId, facultyName: entry.faculty?.name, status: entry.eligible && entry.faculty?.active && entry.faculty?.user?.active ? 'ELIGIBLE' : 'INELIGIBLE' }))} emptyMessage="No faculty capacity configured." columns={[
              { key: 'facultyName', label: 'Faculty', value: (entry: any) => entry.facultyName },
              { key: 'maxGroups', label: 'Capacity', value: (entry: any) => String(entry.maxGroups) },
              { key: 'status', label: 'Eligibility', value: (entry: any) => entry.status },
            ]} />
          </div>)}
        </>}
        {page === 'Milestone Configuration' && <form className="grid-2 admin-form-block" onSubmit={(event) => {
          event.preventDefault();
          const body = { title: values.title, description: values.description, sequence: Number(values.sequence), deadline: date('deadline'), active: values.milestoneActive !== 'false' };
          if (selectedMilestoneId) save.mutate({ endpoint: `/milestones/${selectedMilestoneId}`, body });
          else create.mutate({ endpoint: '/milestones', body: { ...body, cycleId: values.cycleId }, success: 'Milestone created.' });
        }}>
          {selectedMilestoneId && <p className="muted">Editing a milestone. Linked group deadlines are updated only when they have no individual override and no submission.</p>}
          <label className="field"><span>Allocation cycle</span><select required value={values.cycleId || ''} onChange={(event) => set('cycleId', event.target.value)}><option value="">Select cycle</option>{cycles.map((item: any) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
          {input('title', 'Milestone title')}{input('sequence', 'Sequence', 'number', true, { min: '1' })}{input('deadline', 'Deadline', 'date')}
          <label className="field"><span>Description</span><textarea rows={2} maxLength={1000} value={values.description || ''} onChange={(event) => set('description', event.target.value)} /></label>
          {selectedMilestoneId && <label className="field"><span><input type="checkbox" checked={values.milestoneActive !== 'false'} onChange={(event) => set('milestoneActive', String(event.target.checked))} /> Milestone active</span></label>}
          <div className="form-actions"><button className="button primary" type="submit" disabled={create.isPending || save.isPending || !cycles.length}>{create.isPending || save.isPending ? 'Saving…' : selectedMilestoneId ? 'Save milestone' : 'Create milestone'}</button>
            {selectedMilestoneId && <button type="button" className="button secondary" onClick={() => { setSelectedMilestoneId(''); setValues({}); }}>Cancel edit</button>}</div>
        </form>}
        {page === 'Milestone Configuration' && <>
          <h3>Configured milestones</h3>
          <DataTable rows={milestones.map((item: any) => ({ ...item, cycleName: item.cycle?.name, programmeName: item.cycle?.programme?.name, status: item.active ? 'ACTIVE' : 'INACTIVE', groupCount: item._count?.groupMilestones || 0 }))} emptyMessage="No milestones configured." columns={[
            { key: 'sequence', label: '#', value: (item: any) => String(item.sequence) },
            { key: 'title', label: 'Milestone', value: (item: any) => item.title },
            { key: 'cycleName', label: 'Cycle', value: (item: any) => item.cycleName },
            { key: 'programmeName', label: 'Programme', value: (item: any) => item.programmeName },
            { key: 'deadline', label: 'Deadline', value: (item: any) => new Date(item.deadline).toLocaleDateString() },
            { key: 'groupCount', label: 'Linked groups', value: (item: any) => String(item.groupCount) },
            { key: 'status', label: 'Status', value: (item: any) => item.status },
          ]} />
          <div className="table-actions">{milestones.map((item: any) => <span key={item.id} className="table-actions">
            <button type="button" className="button secondary" onClick={() => selectMilestone(item.id)}>Edit {item.title}</button>
            <button type="button" className="button danger" disabled={save.isPending} onClick={() => {
              if (window.confirm(item._count?.groupMilestones ? `This milestone is linked to ${item._count.groupMilestones} group(s). Deactivate it while preserving history?` : `Permanently delete ${item.title}?`)) {
                save.mutate({ endpoint: `/milestones/${item.id}`, method: 'DELETE' });
              }
            }}>{item._count?.groupMilestones ? 'Deactivate' : 'Delete'}</button>
          </span>)}</div>
          <h3>Individual group deadlines</h3>
          <form className="grid-2 admin-form-block" onSubmit={(event) => {
            event.preventDefault();
            save.mutate({ endpoint: `/group-milestones/${values.groupMilestoneId}/deadline`, body: { revisedDeadline: date('groupDeadline'), reason: values.deadlineReason } });
          }}>
            <label className="field"><span>Project milestone</span><select required value={values.groupMilestoneId || ''} onChange={(event) => set('groupMilestoneId', event.target.value)}><option value="">Select a group milestone</option>{groupMilestoneRows.map((item: any) => <option key={item.id} value={item.id}>{item.groupName} · {item.milestoneTitle}</option>)}</select></label>
            {input('groupDeadline', 'Revised deadline', 'datetime-local')}
            <label className="field"><span>Reason for change</span><textarea required maxLength={1000} value={values.deadlineReason || ''} onChange={(event) => set('deadlineReason', event.target.value)} /></label>
            <div className="form-actions"><button type="submit" className="button primary" disabled={!values.groupMilestoneId || !values.deadlineReason?.trim() || save.isPending}>{save.isPending ? 'Saving…' : 'Save group deadline'}</button></div>
          </form>
          <DataTable rows={groupMilestoneRows.map((item: any) => ({ ...item, deadline: new Date(item.revisedDeadline || item.originalDeadline).toLocaleString(), reason: item.deadlineReason || '—' }))} emptyMessage="No allocated project milestones have group-specific deadlines." columns={[
            { key: 'groupName', label: 'Group', value: (item: any) => item.groupName },
            { key: 'milestoneTitle', label: 'Milestone', value: (item: any) => item.milestoneTitle },
            { key: 'deadline', label: 'Effective deadline', value: (item: any) => item.deadline },
            { key: 'reason', label: 'Modification reason', value: (item: any) => item.reason },
          ]} />
        </>}
        {page === 'Settings' && <div className="grid-2 admin-settings-forms">
          <form className="admin-form-block" onSubmit={(event) => { event.preventDefault(); create.mutate({ endpoint: '/admin/programmes', body: { code: values.code, name: values.programmeName }, success: 'Programme created.' }); }}>
            <h3>Add programme</h3>{input('code', 'Programme code')}{input('programmeName', 'Programme name')}
            <button className="button primary" type="submit" disabled={create.isPending}>Create programme</button>
          </form>
          <form className="admin-form-block" onSubmit={(event) => { event.preventDefault(); create.mutate({ endpoint: '/admin/batches', body: { programmeId: values.batchProgrammeId, name: values.batchName, admissionYear: Number(values.admissionYear) }, success: 'Academic batch created.' }); }}>
            <h3>Add batch</h3>
            <label className="field"><span>Programme</span><select required value={values.batchProgrammeId || ''} onChange={(event) => set('batchProgrammeId', event.target.value)}><option value="">Select programme</option>{programmes.map((item: any) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
            {input('batchName', 'Batch name')}{input('admissionYear', 'Admission year', 'number', true, { min: '2000', max: '2100' })}
            <button className="button primary" type="submit" disabled={create.isPending || !programmes.length}>Create batch</button>
          </form>
          <section className="admin-form-block">
            <h3>Programmes and batches</h3>
            {programmes.map((programme: any) => <div key={programme.id} className="admin-form-block">
              <p><strong>{programme.code}</strong> · {programme.name}</p>
              <button type="button" className="button secondary" onClick={() => {
                const code = window.prompt('Programme code:', programme.code);
                if (code === null) return;
                const name = window.prompt('Programme name:', programme.name);
                if (name === null) return;
                save.mutate({ endpoint: `/admin/programmes/${programme.id}`, body: { code, name } });
              }}>Edit programme</button>
              {(programme.batches || []).map((batch: any) => <div key={batch.id} className="table-actions">
                <span>{batch.name} · admission year {batch.admissionYear}</span>
                <button type="button" className="button secondary" onClick={() => {
                  const name = window.prompt('Batch name:', batch.name);
                  if (name === null) return;
                  const admissionYear = window.prompt('Admission year:', String(batch.admissionYear));
                  if (admissionYear === null) return;
                  save.mutate({ endpoint: `/admin/batches/${batch.id}`, body: { name, admissionYear: Number(admissionYear) } });
                }}>Edit batch</button>
              </div>)}
            </div>)}
            {!programmes.length && <p className="muted">No programmes configured.</p>}
          </section>
          <form className="admin-form-block" onSubmit={(event) => {
            event.preventDefault();
            save.mutate({ endpoint: '/admin/settings', body: {
              academicDefaults: {
                semester: Number(values.defaultSemester ?? settings?.academicDefaults?.semester ?? 6),
                minGroupSize: Number(values.defaultMinGroupSize ?? settings?.academicDefaults?.minGroupSize ?? 2),
                maxGroupSize: Number(values.defaultMaxGroupSize ?? settings?.academicDefaults?.maxGroupSize ?? 3),
                preferenceCount: Number(values.defaultPreferenceCount ?? settings?.academicDefaults?.preferenceCount ?? 5),
              },
              notificationPreferences: Object.fromEntries(['studentVerification', 'groupRegistration', 'facultyAllocation', 'milestoneUpdates', 'meetingUpdates']
                .map((key) => [key, values[`notify_${key}`] === undefined ? settings?.notificationPreferences?.[key] !== false : values[`notify_${key}`] === 'true'])),
            } });
          }}>
            <h3>Permitted academic defaults</h3>
            {(['semester', 'minGroupSize', 'maxGroupSize', 'preferenceCount'] as const).map((field) => {
              const labels = { semester: 'Default semester', minGroupSize: 'Minimum group size', maxGroupSize: 'Maximum group size', preferenceCount: 'Preference count' };
              const key = `default${field[0].toUpperCase()}${field.slice(1)}`;
              const limits = { semester: { min: '1', max: '12' }, minGroupSize: { min: '2', max: '20' }, maxGroupSize: { min: '2', max: '20' }, preferenceCount: { min: '1', max: '20' } };
              return input(key, labels[field], 'number', true, limits[field]);
            })}
            <h4>Notification preferences</h4>
            {(['studentVerification', 'groupRegistration', 'facultyAllocation', 'milestoneUpdates', 'meetingUpdates'] as const).map((key) => (
              <label className="field" key={key}><span><input type="checkbox" checked={values[`notify_${key}`] === undefined ? settings?.notificationPreferences?.[key] !== false : values[`notify_${key}`] === 'true'} onChange={(event) => set(`notify_${key}`, String(event.target.checked))} /> {key.replace(/([A-Z])/g, ' $1')}</span></label>
            ))}
            <button type="submit" className="button primary" disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save permitted settings'}</button>
            <p className="muted">Secrets, OAuth credentials and privileged account settings are intentionally not editable here.</p>
          </form>
        </div>}
      </div>
    </details>
  );
}

function PageState({ message, loading = false, onRetry }: { message: string; loading?: boolean; onRetry?: () => void }) {
  return <section className="card page-state" aria-live="polite">
    {loading && <span className="loading-spinner" aria-hidden="true" />}
    <p className={loading ? 'muted' : 'badge red'}>{message}</p>
    {onRetry && <button className="button secondary" onClick={onRetry}>Retry</button>}
  </section>;
}

function FacultyDashboard({ onNavigate }: { onNavigate: (page: string) => void }) {
  const { data: projects = [], isLoading: projectsLoading, error: projectsError } = useQuery({ queryKey: ['faculty-dashboard-projects'], queryFn: () => apiRequest<any[]>('/monitoring/groups') });
  const { data: submissions = [] } = useQuery({ queryKey: ['faculty-dashboard-submissions'], queryFn: () => apiRequest<any[]>('/submissions') });
  const { data: meetings = [] } = useQuery({ queryKey: ['faculty-dashboard-meetings'], queryFn: () => apiRequest<any[]>('/meetings') });
  const stats = [
    ['Assigned Groups', String(projects.length), Users, 'My Assigned Groups'],
    ['Pending Reviews', String(submissions.filter((item: any) => item.status === 'SUBMITTED' || item.status === 'UNDER_REVIEW').length), ClipboardList, 'Milestone Reviews'],
    ['Approved Milestones', String(projects.reduce((sum: number, project: any) => sum + (project.groupMilestones?.filter((item: any) => item.status === 'APPROVED').length || 0), 0)), CheckCircle2, 'Project Details'],
    ['Upcoming Meetings', String(meetings.filter((meeting: any) => new Date(meeting.startsAt) >= new Date()).length), CalendarDays, 'Meetings'],
  ] as const;
  return (
    <>
      <p className="eyebrow">2026–2027 · Computer Science and Engineering</p><h2 className="page-title">Faculty Overview</h2>
      <div className="stats">{stats.map(([label,value,Icon,page])=><button type="button" className="card stat stat-button" key={label} onClick={() => onNavigate(page)}><div><div className="stat-label">{label}</div><div className="stat-value">{value}</div></div><div className="stat-icon"><Icon size={21}/></div></button>)}</div>
      <section className="card"><div className="card-head"><h3>Assigned project groups</h3><button className="button secondary" onClick={() => onNavigate('My Assigned Groups')}>View all</button></div>
        {projectsError ? <PageState message={projectsError instanceof Error ? projectsError.message : 'Unable to load groups.'} /> : projectsLoading ? <PageState message="Loading assigned groups…" loading /> : <DataTable rows={projects.slice(0, 50)} emptyMessage="No groups are assigned to your account." columns={[
          { key: 'group', label: 'Group', value: (project: any) => project.group?.name || project.group?.id || '' },
          { key: 'programme', label: 'Programme', value: (project: any) => project.group?.cycle?.programme?.name || '' },
          { key: 'title', label: 'Project', value: (project: any) => project.title || 'Project not titled' },
          { key: 'progress', label: 'Approved milestones', value: (project: any) => `${project.groupMilestones?.filter((item: any) => item.status === 'APPROVED').length || 0}/${project.groupMilestones?.length || 0}` },
          { key: 'status', label: 'Status', value: (project: any) => project.status, render: (project: any) => <StatusBadge status={project.status} /> },
        ]} />}
      </section>
    </>
  );
}

function RoleWorkspace({ role, page }: { role: Role; page: string }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const paths: Record<string, string> = role === 'ADMIN' ? {
    'Student Management': '/admin/students',
    'Faculty Management': '/admin/faculty',
    'Academic Sessions': '/admin/sessions',
    'Allocation Cycles': '/admin/cycles',
    'Group Registrations': '/allocation/groups',
    'Faculty Preferences': '/allocation/groups',
    'Project Allocation': '/allocation/groups',
    'Project Monitoring': '/monitoring/groups',
    'Milestone Configuration': '/admin/milestones',
    Meetings: '/meetings',
    'Reports & Analytics': '/admin/reports',
    'Audit Logs': '/admin/audit-logs',
    Settings: '/admin/programmes',
  } : {
    Overview: '/monitoring/groups',
    'My Assigned Groups': '/monitoring/groups',
    'Project Details': '/monitoring/groups',
    'Milestone Reviews': '/submissions',
    Submissions: '/submissions',
    Meetings: '/meetings',
    Feedback: '/submissions',
    Notifications: '/notifications',
    Profile: '/profile',
  };
  const [auditFilters, setAuditFilters] = useState({ search: '', entityType: '', from: '', to: '' });
  const [appliedAuditFilters, setAppliedAuditFilters] = useState(auditFilters);
  const [reportFilters, setReportFilters] = useState({ programmeId: '', from: '', to: '' });
  const [reportType, setReportType] = useState('allocations');
  const [groupHistoryId, setGroupHistoryId] = useState('');
  const [expandedPreferenceGroup, setExpandedPreferenceGroup] = useState('');
  const auditParams = new URLSearchParams(Object.entries(appliedAuditFilters).filter(([, value]) => value));
  const auditQuery = auditParams.toString();
  const baseEndpoint = paths[page];
  const endpoint = baseEndpoint ? baseEndpoint + (page === 'Audit Logs' && auditQuery ? `?${auditQuery}` : '') : undefined;
  const { data, isLoading, error } = useQuery({
    queryKey: ['workspace', role, page, endpoint],
    queryFn: () => apiRequest<any>(endpoint!),
    enabled: Boolean(endpoint),
  });
  const { data: faculty = [] } = useQuery({
    queryKey: ['allocation-faculty'],
    queryFn: () => apiRequest<any[]>('/admin/faculty'),
    enabled: role === 'ADMIN' && page === 'Project Allocation',
  });
  const { data: meetingProjects = [] } = useQuery({
    queryKey: ['meeting-project-groups', role],
    queryFn: () => apiRequest<any[]>('/monitoring/groups'),
    enabled: page === 'Meetings' && role !== 'STUDENT',
  });
  const { data: verificationRequests = [], isLoading: verificationRequestsLoading, error: verificationRequestsError, refetch: refetchVerificationRequests } = useQuery({
    queryKey: ['student-verification-requests'],
    queryFn: () => apiRequest<any[]>('/admin/student-verification-requests'),
    enabled: role === 'ADMIN' && page === 'Student Management',
  });
  const { data: disputes = [] } = useQuery({
    queryKey: ['admin-group-disputes'],
    queryFn: () => apiRequest<any[]>('/admin/disputes'),
    enabled: role === 'ADMIN' && page === 'Group Registrations',
  });
  const { data: groupHistory, error: groupHistoryError, isFetching: groupHistoryLoading } = useQuery({
    queryKey: ['admin-group-history', groupHistoryId],
    queryFn: () => apiRequest<any>(`/admin/groups/${groupHistoryId}/history`),
    enabled: role === 'ADMIN' && page === 'Group Registrations' && Boolean(groupHistoryId),
  });
  const { data: allocationHistory = [] } = useQuery({
    queryKey: ['admin-allocation-history'],
    queryFn: () => apiRequest<any[]>('/admin/allocations/history'),
    enabled: role === 'ADMIN' && page === 'Project Allocation',
  });
  const { data: reportProgrammes = [] } = useQuery({
    queryKey: ['admin-report-programmes'],
    queryFn: () => apiRequest<any[]>('/admin/programmes'),
    enabled: role === 'ADMIN' && page === 'Reports & Analytics',
  });
  const [facultyByGroup, setFacultyByGroup] = useState<Record<string, string>>({});
  const [facultyInvitationUrl, setFacultyInvitationUrl] = useState('');
  const [actionMessage, setActionMessage] = useState('');
  const [searchText, setSearchText] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [sortKey, setSortKey] = useState('name');
  const [sortDirection, setSortDirection] = useState<'asc' | 'desc'>('asc');
  const [currentPage, setCurrentPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [meetingForm, setMeetingForm] = useState({ groupId: '', title: '', startsAt: '', mode: 'ONLINE', locationOrLink: '', agenda: '' });
  const resolveDispute = useMutation({
    mutationFn: ({ id, decision, resolution }: { id: string; decision: 'APPROVE_REMOVAL' | 'REJECT'; resolution: string }) =>
      apiRequest(`/admin/disputes/${id}/resolve`, { method: 'PUT', body: JSON.stringify({ decision, resolution }) }),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['admin-group-disputes'] }),
        queryClient.invalidateQueries({ queryKey: ['workspace', 'ADMIN', 'Group Registrations'] }),
      ]);
      toast('Membership dispute reviewed.', 'success');
    },
    onError: (error) => toast(error instanceof Error ? error.message : 'Unable to resolve membership dispute.', 'error'),
  });
  const editStudent = useMutation({
    mutationFn: ({ id, body }: { id: string; body: Record<string, unknown> }) =>
      apiRequest(`/admin/students/${id}`, { method: 'PUT', body: JSON.stringify(body) }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['workspace', 'ADMIN', 'Student Management'] });
      toast('Student details updated.', 'success');
    },
    onError: (error) => toast(error instanceof Error ? error.message : 'Unable to update student.', 'error'),
  });
  const editFaculty = useMutation({
    mutationFn: ({ id, body }: { id: string; body: Record<string, unknown> }) =>
      apiRequest(`/admin/faculty/${id}`, { method: 'PUT', body: JSON.stringify(body) }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['workspace', 'ADMIN', 'Faculty Management'] });
      toast('Faculty details updated.', 'success');
    },
    onError: (error) => toast(error instanceof Error ? error.message : 'Unable to update faculty.', 'error'),
  });
  const toggleFaculty = useMutation({
    mutationFn: ({ id, active }: { id: string; active: boolean }) =>
      apiRequest(`/admin/faculty/${id}/activation`, { method: 'PUT', body: JSON.stringify({ active }) }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['workspace', 'ADMIN', 'Faculty Management'] });
      await queryClient.invalidateQueries({ queryKey: ['allocation-faculty'] });
      toast('Faculty account status updated.', 'success');
    },
    onError: (error) => toast(error instanceof Error ? error.message : 'Unable to change faculty activation.', 'error'),
  });
  const sendFacultyInvitation = useMutation({
    mutationFn: (id: string) => apiRequest<any>(`/admin/faculty/${id}/invitations`, { method: 'POST' }),
    onSuccess: async (result) => {
      await queryClient.invalidateQueries({ queryKey: ['admin-faculty-invitations'] });
      queryClient.invalidateQueries({ queryKey: ['workspace', 'ADMIN', 'Faculty Management'] });
      setFacultyInvitationUrl(result.inviteUrl);
      const copied = await navigator.clipboard?.writeText?.(result.inviteUrl).then(() => true).catch(() => false);
      toast(copied ? 'Invitation created and copied to clipboard.' : 'Invitation created. Copy the displayed link to share it.', 'success');
    },
    onError: (error) => toast(error instanceof Error ? error.message : 'Unable to create invitation.', 'error'),
  });
  const allocate = useMutation({
    mutationFn: ({ groupId, facultyId }: { groupId: string; facultyId: string }) =>
      apiRequest(`/allocation/groups/${groupId}`, { method: 'POST', body: JSON.stringify({ facultyId }) }),
    onSuccess: async () => {
      setActionMessage('Group allocated successfully.');
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['workspace', 'ADMIN'] }),
        queryClient.invalidateQueries({ queryKey: ['admin-dashboard-groups'] }),
        queryClient.invalidateQueries({ queryKey: ['admin-allocation-history'] }),
      ]);
      toast('Group allocated successfully.', 'success');
    },
    onError: (error) => { const message = error instanceof Error ? error.message : 'Allocation failed'; setActionMessage(message); toast(message, 'error'); },
  });
  const reviewSubmission = useMutation({
    mutationFn: ({ id, status, feedback }: { id: string; status: 'APPROVED' | 'REJECTED'; feedback?: string }) =>
      apiRequest(`/submissions/${id}/review`, { method: 'POST', body: JSON.stringify({ status, feedback }) }),
    onSuccess: () => {
      setActionMessage('Submission review saved.');
      queryClient.invalidateQueries({ queryKey: ['workspace', 'FACULTY'] });
      queryClient.invalidateQueries({ queryKey: ['faculty-dashboard-submissions'] });
      queryClient.invalidateQueries({ queryKey: ['faculty-dashboard-projects'] });
      toast('Submission review saved.', 'success');
    },
    onError: (error) => { const message = error instanceof Error ? error.message : 'Review failed'; setActionMessage(message); toast(message, 'error'); },
  });
  const markRead = useMutation({
    mutationFn: (id: string) => apiRequest(`/notifications/${id}/read`, { method: 'PUT' }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['workspace', role, page] });
      toast('Notification marked as read.', 'success');
    },
    onError: (error) => toast(error instanceof Error ? error.message : 'Unable to update notification.', 'error'),
  });
  const scheduleMeeting = useMutation({
    mutationFn: () => apiRequest('/meetings', {
      method: 'POST',
      body: JSON.stringify({ ...meetingForm, startsAt: new Date(meetingForm.startsAt).toISOString() }),
    }),
    onSuccess: () => {
      setMeetingForm({ groupId: '', title: '', startsAt: '', mode: 'ONLINE', locationOrLink: '', agenda: '' });
      queryClient.invalidateQueries({ queryKey: ['workspace', role, 'Meetings'] });
      toast('Meeting scheduled.', 'success');
    },
    onError: (error) => toast(error instanceof Error ? error.message : 'Unable to schedule meeting.', 'error'),
  });
  const meetingAction = useMutation({
    mutationFn: ({ id, action, body }: { id: string; action: 'edit' | 'cancel' | 'complete' | 'attendance'; body: Record<string, unknown> }) =>
      apiRequest(`/meetings/${id}${action === 'edit' ? '' : `/${action}`}`, {
        method: action === 'edit' ? 'PUT' : 'POST',
        body: JSON.stringify(body),
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['workspace', role, 'Meetings'] });
      toast('Meeting changes saved.', 'success');
    },
    onError: (error) => toast(error instanceof Error ? error.message : 'Unable to update meeting.', 'error'),
  });
  const reopenPreferences = useMutation({
    mutationFn: (id: string) => apiRequest(`/groups/${id}/reopen-preferences`, { method: 'POST' }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['workspace', role, 'Faculty Preferences'] });
      toast('Faculty preferences reopened.', 'success');
    },
    onError: (error) => toast(error instanceof Error ? error.message : 'Unable to reopen preferences.', 'error'),
  });
  const reviewVerificationRequest = useMutation({
    mutationFn: ({ id, status, rollNumber, resolution }: { id: string; status: 'APPROVED' | 'REJECTED'; rollNumber?: string; resolution: string }) =>
      apiRequest(`/admin/student-verification-requests/${id}/review`, { method: 'PUT', body: JSON.stringify({ status, rollNumber, resolution }) }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['student-verification-requests'] });
      await queryClient.invalidateQueries({ queryKey: ['workspace', 'ADMIN', 'Student Management'] });
      toast('Student verification request reviewed.', 'success');
    },
    onError: (error) => toast(error instanceof Error ? error.message : 'Unable to review verification request.', 'error'),
  });
  const verifyStudent = useMutation({
    mutationFn: ({ id, status }: { id: string; status: 'VERIFIED' | 'REJECTED' }) =>
      apiRequest(`/admin/students/${id}/verification`, { method: 'PUT', body: JSON.stringify({ status }) }),
    onSuccess: async (_result, variables) => {
      await queryClient.invalidateQueries({ queryKey: ['workspace', 'ADMIN', 'Student Management'] });
      toast(`Student ${variables.status.toLowerCase()}.`, 'success');
    },
    onError: (error) => toast(error instanceof Error ? error.message : 'Unable to update verification.', 'error'),
  });

  const headings: Record<string, string> = {
    'Student Management': 'Student directory and verification status',
    'Faculty Management': 'Faculty accounts and supervision eligibility',
    'Academic Sessions': 'Academic session schedule',
    'Allocation Cycles': 'Programme-specific registration and allocation cycles',
    'Group Registrations': 'Submitted project groups and membership',
    'Faculty Preferences': 'Preference history for submitted groups',
    'Project Allocation': 'Manually assign submitted groups to eligible faculty',
    'Project Monitoring': 'Project lifecycle and milestone status',
    'Milestone Configuration': 'Milestones configured for each cycle',
    Meetings: 'Scheduled project meetings',
    'Reports & Analytics': 'Department-wide live reports',
    'Audit Logs': 'Recorded administrative actions',
    Settings: 'Programme and academic configuration',
    'My Assigned Groups': 'Groups assigned to your faculty account',
    'Project Details': 'Projects and milestone progress for your groups',
    'Milestone Reviews': 'Submissions awaiting faculty review',
    Submissions: 'Submission history for your assigned groups',
    Feedback: 'Feedback recorded on your assigned projects',
    Notifications: 'Updates sent to your account',
    Profile: 'Your account and faculty profile',
  };

  const records = Array.isArray(data) ? data
    : page === 'Reports & Analytics' && data?.programmes ? data.programmes
      : page === 'Profile' && data ? [data] : [];
  const tableData = records.map((item: any) => {
    const group = item.group || item;
    const members = (item.members || group.members)?.map((member: any) => member.student?.rollNumber || member.studentId).join(', ');
    const leader = (item.members || group.members)?.find((member: any) => member.studentId === group.leaderId)?.student;
    const currentPreferenceVersion = item.preferenceVersions?.[0];
    const preferenceList = currentPreferenceVersion?.submittedAt
      ? [...currentPreferenceVersion.preferences].sort((a: any, b: any) => a.rank - b.rank)
        .map((preference: any) => `${preference.rank}. ${preference.faculty?.name || preference.facultyId}`).join(' · ')
      : 'No submitted preferences';
    const activeAllocation = item.allocations?.find((allocation: any) => allocation.status === 'ACTIVE');
    const cycle = item.cycle || group.cycle;
    const project = item.project || item;
    const milestones = item.groupMilestones?.map((milestone: any) => `${milestone.milestone?.title}: ${milestone.status}`).join(' · ');
    const latestMilestone = item.groupMilestone?.milestone?.title;
    return {
      raw: item,
      id: ['Milestone Reviews', 'Submissions', 'Feedback', 'Meetings'].includes(page)
        ? item.id
        : group.id || item.id || item.facultyId || item.code || item.programme,
      name: item.name || item.user?.name || item.title || item.action || item.originalName || item.email || item.programme || '—',
      email: item.user?.email || item.actor?.email || item.email || '—',
      rollNumber: item.rollNumber || item.student?.rollNumber || '—',
      groupName: group.name || item.group?.name || group.id || '—',
      entityType: item.entityType || '—',
      recordId: item.entityId || '—',
      programme: item.programme?.name || cycle?.programme?.name || item.cycle?.programme?.name || '—',
      batch: item.batch?.name || cycle?.batch?.name || '—',
      semester: item.semester || cycle?.semester || '—',
      status: item.status || item.verificationStatus || group.status || (item.read === false ? 'Unread' : item.read === true ? 'Read' : item.active === false ? 'Inactive' : 'Active'),
      members: members || '—',
      leader: leader?.user?.name || leader?.rollNumber || '—',
      facultyId: item.facultyId || item.id || '—',
      guide: activeAllocation?.faculty?.name || item.faculty?.name || group.allocations?.find((allocation: any) => allocation.status === 'ACTIVE')?.faculty?.name || activeAllocation?.facultyId || 'Unallocated',
      preferences: preferenceList || '—',
      capacity: item.cycleFaculty?.map((entry: any) => `${entry.maxGroups} max`).join(', ') || '—',
      deadline: item.deadline ? new Date(item.deadline).toLocaleDateString() : '—',
      date: item.startsAt || item.createdAt || item.startDate ? new Date(item.startsAt || item.createdAt || item.startDate).toLocaleString() : '—',
      details: item.message || item.description || item.resolution || (item.details ? JSON.stringify(item.details) : item.entityType) || item.session?.name || item.group?.id || latestMilestone || project.title || milestones || item.programme || '—',
      sequence: item.sequence ?? '—',
      count: item._count?.groupMilestones ?? item._count?.students ?? item.students ?? item.groups ?? '—',
    };
  });
  const availableAllocationCandidates = (group: any) => {
    const latestVersion = group.preferenceVersions?.[0];
    if (!latestVersion?.submittedAt) return [];
    const cycleFaculty = group.cycle?.cycleFaculty || [];
    return [...latestVersion.preferences]
      .sort((a: any, b: any) => a.rank - b.rank)
      .map((preference: any) => {
        const cycleEntry = cycleFaculty.find((entry: any) => entry.facultyId === preference.facultyId);
        const currentCount = records.reduce((count: number, candidateGroup: any) =>
          count + (candidateGroup.cycleId === group.cycleId
            ? candidateGroup.allocations.filter((allocation: any) => allocation.facultyId === preference.facultyId && allocation.status === 'ACTIVE').length
            : 0), 0);
        if (!cycleEntry?.eligible || !cycleEntry.faculty?.active || !cycleEntry.faculty?.user?.active || currentCount >= cycleEntry.maxGroups) return null;
        return { ...preference, name: cycleEntry.faculty.name, remaining: cycleEntry.maxGroups - currentCount };
      })
      .filter(Boolean);
  };

  const columnsByPage: Record<string, { key: string; label: string }[]> = {
    'Student Management': [{ key: 'rollNumber', label: 'Roll number' }, { key: 'name', label: 'Student' }, { key: 'email', label: 'Email' }, { key: 'programme', label: 'Programme' }, { key: 'batch', label: 'Batch' }, { key: 'status', label: 'Verification' }],
    'Faculty Management': [{ key: 'facultyId', label: 'Faculty ID' }, { key: 'name', label: 'Faculty' }, { key: 'email', label: 'Email' }, { key: 'status', label: 'Status' }, { key: 'capacity', label: 'Cycle capacity' }],
    'Academic Sessions': [{ key: 'name', label: 'Session' }, { key: 'date', label: 'Starts' }, { key: 'status', label: 'Status' }],
    'Allocation Cycles': [{ key: 'name', label: 'Cycle' }, { key: 'programme', label: 'Programme' }, { key: 'batch', label: 'Batch' }, { key: 'semester', label: 'Semester' }, { key: 'status', label: 'Status' }],
    'Group Registrations': [{ key: 'groupName', label: 'Group' }, { key: 'leader', label: 'Group leader' }, { key: 'programme', label: 'Programme' }, { key: 'batch', label: 'Batch' }, { key: 'members', label: 'Members' }, { key: 'status', label: 'Status' }],
    'Faculty Preferences': [{ key: 'groupName', label: 'Group' }, { key: 'programme', label: 'Programme' }, { key: 'preferences', label: 'Latest preferences' }, { key: 'status', label: 'Group status' }],
    'Project Allocation': [{ key: 'groupName', label: 'Group' }, { key: 'programme', label: 'Programme' }, { key: 'members', label: 'Members' }, { key: 'preferences', label: 'Preferences' }, { key: 'guide', label: 'Allocated faculty' }],
    'Project Monitoring': [{ key: 'id', label: 'Project' }, { key: 'programme', label: 'Programme' }, { key: 'guide', label: 'Faculty' }, { key: 'details', label: 'Milestones' }],
    'Milestone Configuration': [{ key: 'sequence', label: '#' }, { key: 'name', label: 'Milestone' }, { key: 'programme', label: 'Programme' }, { key: 'deadline', label: 'Deadline' }, { key: 'count', label: 'Groups' }],
    Meetings: [{ key: 'name', label: 'Meeting' }, { key: 'guide', label: 'Faculty' }, { key: 'date', label: 'Date and time' }, { key: 'status', label: 'Mode' }, { key: 'details', label: 'Group / agenda' }],
    'Audit Logs': [{ key: 'date', label: 'Time' }, { key: 'name', label: 'Action' }, { key: 'email', label: 'Actor' }, { key: 'entityType', label: 'Entity type' }, { key: 'recordId', label: 'Affected record' }, { key: 'details', label: 'Details' }],
    'Reports & Analytics': [{ key: 'name', label: 'Programme' }, { key: 'count', label: 'Groups' }],
    Settings: [{ key: 'id', label: 'Code' }, { key: 'name', label: 'Programme' }, { key: 'count', label: 'Students' }],
    'My Assigned Groups': [{ key: 'id', label: 'Project' }, { key: 'programme', label: 'Programme' }, { key: 'members', label: 'Members' }, { key: 'details', label: 'Progress' }],
    Overview: [{ key: 'id', label: 'Project' }, { key: 'programme', label: 'Programme' }, { key: 'members', label: 'Members' }, { key: 'details', label: 'Milestones' }],
    'Project Details': [{ key: 'id', label: 'Project' }, { key: 'programme', label: 'Programme' }, { key: 'members', label: 'Members' }, { key: 'details', label: 'Milestones' }],
    'Milestone Reviews': [{ key: 'name', label: 'Submission' }, { key: 'details', label: 'Milestone' }, { key: 'id', label: 'Project' }, { key: 'status', label: 'Status' }, { key: 'date', label: 'Submitted' }],
    Submissions: [{ key: 'name', label: 'Submission' }, { key: 'details', label: 'Milestone' }, { key: 'id', label: 'Project' }, { key: 'status', label: 'Status' }, { key: 'date', label: 'Submitted' }],
    Feedback: [{ key: 'name', label: 'Submission' }, { key: 'details', label: 'Milestone' }, { key: 'status', label: 'Status' }, { key: 'date', label: 'Submitted' }],
    Notifications: [{ key: 'name', label: 'Notification' }, { key: 'details', label: 'Message' }, { key: 'date', label: 'Received' }, { key: 'status', label: 'Status' }],
    Profile: [{ key: 'name', label: 'Profile' }, { key: 'email', label: 'Email' }, { key: 'status', label: 'Role' }, { key: 'details', label: 'Account details' }],
  };

  const profileData: Record<string, any>[] = !Array.isArray(data) && data ? [{
    id: data.id, name: data.name, email: data.email, status: data.role,
    details: data.faculty?.facultyId || data.student?.rollNumber || 'Account active',
  }] : tableData;
  const rows: Record<string, any>[] = page === 'Profile' ? profileData : tableData;
  const columns = columnsByPage[page] || [];
  useEffect(() => {
    setCurrentPage(1);
    setSearchText('');
    setStatusFilter('');
  }, [page]);

  const statusOptions = Array.from(new Set(rows.map((row) => String(row.status ?? '')).filter(Boolean))).sort();
  const matchingRows = rows.filter((row) => {
    const matchesStatus = !statusFilter || String(row.status) === statusFilter;
    const needle = searchText.trim().toLowerCase();
    const matchesSearch = !needle || Object.entries(row).some(([key, value]) => key !== 'raw' && String(value ?? '').toLowerCase().includes(needle));
    return matchesStatus && matchesSearch;
  });
  const sortedRows = [...matchingRows].sort((a, b) => {
    const left = String(a[sortKey] ?? '').toLocaleLowerCase();
    const right = String(b[sortKey] ?? '').toLocaleLowerCase();
    return left.localeCompare(right, undefined, { numeric: true }) * (sortDirection === 'asc' ? 1 : -1);
  });
  const pageCount = Math.max(1, Math.ceil(sortedRows.length / pageSize));
  const visibleRows = sortedRows.slice((currentPage - 1) * pageSize, currentPage * pageSize);
  const exportCsv = () => {
    const escapeCell = (value: unknown) => {
      const raw = String(value ?? '');
      const safe = /^[\t\r ]*[=+\-@]/.test(raw) ? `'${raw}` : raw;
      return `"${safe.replace(/"/g, '""')}"`;
    };
    const csv = [columns.map((column) => escapeCell(column.label)).join(','), ...sortedRows.map((row) => columns.map((column) => escapeCell(row[column.key])).join(','))].join('\r\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `${pageSlug(page)}.csv`;
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast(`Exported ${sortedRows.length} ${page.toLowerCase()} record(s).`, 'success');
  };
  const downloadReport = (format: 'csv' | 'pdf') => {
    const params = new URLSearchParams({ type: reportType, format });
    if (reportFilters.programmeId) params.set('programmeId', reportFilters.programmeId);
    if (reportFilters.from) params.set('from', reportFilters.from);
    if (reportFilters.to) params.set('to', reportFilters.to);
    void downloadFile(`/admin/reports/export?${params.toString()}`, `admin-${reportType}.${format}`)
      .then(() => toast(`${reportType} report downloaded.`, 'success'))
      .catch((downloadError) => toast(downloadError instanceof Error ? downloadError.message : 'Unable to download report.', 'error'));
  };

  return (
    <>
      <p className="eyebrow">{role === 'ADMIN' ? 'Department administration' : 'Faculty workspace'}</p>
      <h2 className="page-title">{page}</h2>
      <p className="muted" style={{ marginTop: -10, marginBottom: 18 }}>{headings[page]}</p>
      {actionMessage && <p className={allocate.isError || reviewSubmission.isError ? 'badge red' : 'badge green'} style={{ marginBottom: 14 }}>{actionMessage}</p>}
      {page === 'Project Allocation' && rows.some((row) => row.raw.status === 'SUBMITTED') && (
        <section className="card" style={{ marginBottom: 16 }}>
          <div className="card-head"><h3>Manual allocation</h3></div>
          <div className="card-body muted">Select eligible faculty on each submitted group below. Capacity is validated by the API before allocation.</div>
        </section>
      )}
      {role === 'ADMIN' && <AdminActionPanel key={page} page={page} />}
      {role === 'ADMIN' && page === 'Faculty Management' && facultyInvitationUrl && (
        <section className="card" style={{ marginBottom: 16 }}>
          <div className="card-head"><h3>Share the faculty invitation link</h3></div>
          <div className="card-body"><label className="field"><span>Single-use link (expires in seven days)</span><input readOnly value={facultyInvitationUrl} /></label></div>
        </section>
      )}
      {role === 'ADMIN' && page === 'Reports & Analytics' && (
        <section className="card" style={{ marginBottom: 16 }}>
          <div className="card-head"><h3>Export filtered reports</h3></div>
          <form className="card-body grid-2" onSubmit={(event) => event.preventDefault()}>
            <label className="field"><span>Report</span><select value={reportType} onChange={(event) => setReportType(event.target.value)}>
              <option value="students">Student directory</option><option value="faculty">Faculty capacity</option>
              <option value="allocations">Group allocations</option><option value="milestones">Milestone progress</option><option value="overdue">Overdue milestones</option>
            </select></label>
            <label className="field"><span>Programme (optional)</span><select value={reportFilters.programmeId} onChange={(event) => setReportFilters((current) => ({ ...current, programmeId: event.target.value }))}>
              <option value="">All programmes</option>{reportProgrammes.map((programme: any) => <option key={programme.id} value={programme.id}>{programme.name}</option>)}
            </select></label>
            <label className="field"><span>From date (optional)</span><input type="date" value={reportFilters.from} onChange={(event) => setReportFilters((current) => ({ ...current, from: event.target.value }))} /></label>
            <label className="field"><span>To date (optional)</span><input type="date" min={reportFilters.from || undefined} value={reportFilters.to} onChange={(event) => setReportFilters((current) => ({ ...current, to: event.target.value }))} /></label>
            <div className="form-actions"><button type="button" className="button secondary" onClick={() => downloadReport('csv')}><Download size={15} /> Download CSV</button><button type="button" className="button primary" onClick={() => downloadReport('pdf')}><Download size={15} /> Download PDF</button></div>
          </form>
        </section>
      )}
      {role === 'ADMIN' && page === 'Audit Logs' && (
        <section className="card" style={{ marginBottom: 16 }}>
          <div className="card-head"><h3>Filter audit history</h3></div>
          <form className="card-body grid-2" onSubmit={(event) => { event.preventDefault(); setAppliedAuditFilters(auditFilters); }}>
            <label className="field"><span>Search action, entity or record ID</span><input value={auditFilters.search} onChange={(event) => setAuditFilters((current) => ({ ...current, search: event.target.value }))} /></label>
            <label className="field"><span>Entity type</span><input value={auditFilters.entityType} onChange={(event) => setAuditFilters((current) => ({ ...current, entityType: event.target.value }))} /></label>
            <label className="field"><span>From date</span><input type="date" value={auditFilters.from} onChange={(event) => setAuditFilters((current) => ({ ...current, from: event.target.value }))} /></label>
            <label className="field"><span>To date</span><input type="date" min={auditFilters.from || undefined} value={auditFilters.to} onChange={(event) => setAuditFilters((current) => ({ ...current, to: event.target.value }))} /></label>
            <div className="form-actions"><button type="submit" className="button primary">Apply filters</button><button type="button" className="button secondary" onClick={() => { const cleared = { search: '', entityType: '', from: '', to: '' }; setAuditFilters(cleared); setAppliedAuditFilters(cleared); }}>Clear filters</button></div>
          </form>
        </section>
      )}
      {role === 'ADMIN' && page === 'Group Registrations' && (
        <>
          <section className="card" style={{ marginBottom: 16 }}>
            <div className="card-head"><h3>Membership disputes</h3></div>
            <DataTable rows={disputes.map((item: any) => ({ ...item, id: item.id, groupName: item.group?.name || item.groupId, studentName: item.student?.user?.name, rollNumber: item.student?.rollNumber, status: item.resolved ? item.decision || 'RESOLVED' : 'PENDING' }))} emptyMessage="No membership disputes have been filed." columns={[
              { key: 'groupName', label: 'Group', value: (item: any) => item.groupName },
              { key: 'studentName', label: 'Student', value: (item: any) => `${item.studentName} (${item.rollNumber})` },
              { key: 'reason', label: 'Reason', value: (item: any) => item.reason },
              { key: 'status', label: 'Decision', value: (item: any) => item.status },
              { key: 'resolution', label: 'Resolution', value: (item: any) => item.resolution || '—' },
              { key: 'actions', label: 'Actions', value: (item: any) => item.status, render: (item: any) => item.resolved ? <StatusBadge status={item.status} /> : <div className="table-actions">
                <button className="button secondary" disabled={resolveDispute.isPending} onClick={() => {
                  if (!window.confirm(`Approve removal of ${item.rollNumber} from ${item.groupName}?`)) return;
                  const resolution = window.prompt('Reason for approving this membership change:');
                  if (resolution === null || !resolution.trim()) return;
                  resolveDispute.mutate({ id: item.id, decision: 'APPROVE_REMOVAL', resolution: resolution.trim() });
                }}>Approve change</button>
                <button className="button danger" disabled={resolveDispute.isPending} onClick={() => {
                  const resolution = window.prompt('Reason for rejecting this membership dispute:');
                  if (resolution === null || !resolution.trim()) return;
                  resolveDispute.mutate({ id: item.id, decision: 'REJECT', resolution: resolution.trim() });
                }}>Reject</button>
              </div> },
            ]} />
          </section>
          <section className="card" style={{ marginBottom: 16 }}>
            <div className="card-head"><h3>Group registration history</h3></div>
            <div className="card-body">
              <label className="field"><span>Choose group</span><select value={groupHistoryId} onChange={(event) => setGroupHistoryId(event.target.value)}><option value="">Select a group</option>{records.map((group: any) => <option key={group.id} value={group.id}>{group.name || group.id}</option>)}</select></label>
              {groupHistoryLoading && <p className="muted">Loading group history…</p>}
              {groupHistoryError && <p className="badge red">{groupHistoryError instanceof Error ? groupHistoryError.message : 'Unable to load group history.'}</p>}
              {groupHistory && <>
                <p><strong>Leader:</strong> {groupHistory.leader?.user?.name || groupHistory.leader?.rollNumber || '—'} · <strong>Registration:</strong> {groupHistory.status}</p>
                <h4>Members</h4>
                <DataTable rows={(groupHistory.members || []).map((member: any) => ({ ...member, id: member.id, studentName: member.student?.user?.name, rollNumber: member.student?.rollNumber, membershipStatus: member.active ? 'ACTIVE' : 'REMOVED' }))} emptyMessage="No membership history." columns={[
                  { key: 'studentName', label: 'Student', value: (member: any) => member.studentName },
                  { key: 'rollNumber', label: 'Roll number', value: (member: any) => member.rollNumber },
                  { key: 'joinedAt', label: 'Joined', value: (member: any) => new Date(member.joinedAt).toLocaleString() },
                  { key: 'membershipStatus', label: 'Status', value: (member: any) => member.membershipStatus },
                ]} />
                <h4>Recorded group actions</h4>
                <DataTable rows={groupHistory.auditLogs || []} emptyMessage="No audit history recorded." columns={[
                  { key: 'action', label: 'Action', value: (entry: any) => entry.action },
                  { key: 'actor', label: 'Performed by', value: (entry: any) => entry.actor?.name || entry.actor?.email || 'System' },
                  { key: 'createdAt', label: 'Date', value: (entry: any) => new Date(entry.createdAt).toLocaleString() },
                  { key: 'details', label: 'Details', value: (entry: any) => JSON.stringify(entry.details || {}) },
                ]} />
              </>}
            </div>
          </section>
        </>
      )}
      {role === 'ADMIN' && page === 'Project Allocation' && (
        <section className="card" style={{ marginBottom: 16 }}>
          <div className="card-head"><h3>Allocation history</h3></div>
          <DataTable rows={allocationHistory.map((allocation: any) => ({ ...allocation, id: allocation.id, groupName: allocation.group?.name || allocation.groupId, facultyName: allocation.faculty?.name, programmeName: allocation.cycle?.programme?.name || allocation.group?.cycle?.programme?.name, cycleName: allocation.cycle?.name }))} emptyMessage="No allocations have been recorded." columns={[
            { key: 'groupName', label: 'Group', value: (item: any) => item.groupName },
            { key: 'programmeName', label: 'Programme', value: (item: any) => item.programmeName },
            { key: 'cycleName', label: 'Cycle', value: (item: any) => item.cycleName },
            { key: 'facultyName', label: 'Faculty', value: (item: any) => item.facultyName },
            { key: 'status', label: 'Status', value: (item: any) => item.status },
            { key: 'allocatedAt', label: 'Allocated at', value: (item: any) => new Date(item.allocatedAt).toLocaleString() },
          ]} />
        </section>
      )}
      {page === 'Reports & Analytics' && data && (
        <section className="card" style={{ marginBottom: 16 }}>
          <div className="card-head"><h3>Live workflow monitoring</h3></div>
          <div className="card-body">
            <div className="stats">
              {Object.entries(data.summary || {}).map(([label, count]) => (
                <div className="card stat" key={label}><div><div className="stat-label">{label.replace(/[A-Z]/g, (letter: string) => ` ${letter}`).trim()}</div><div className="stat-value">{String(count)}</div></div></div>
              ))}
            </div>
            <div className="grid-2" style={{ marginTop: 16 }}>
              <section><h4>Registrations by status</h4>{data.registrations?.map((row: any) => <p key={row.status}><StatusBadge status={row.status} /> {row.count}</p>)}</section>
              <section><h4>Milestone progress</h4>{data.milestoneProgress?.map((row: any) => <p key={row.status}><StatusBadge status={row.status} /> {row.count}</p>)}</section>
            </div>
            <h4 style={{ marginTop: 20 }}>Faculty capacity by cycle</h4>
            <DataTable rows={(data.facultyCapacity || []).map((row: any) => ({ ...row, id: `${row.cycleId}:${row.facultyId}` }))} emptyMessage="No faculty capacity has been configured." columns={[
              { key: 'cycle', label: 'Cycle', value: (row: any) => row.cycle },
              { key: 'faculty', label: 'Faculty', value: (row: any) => row.faculty },
              { key: 'allocated', label: 'Allocated', value: (row: any) => String(row.allocated) },
              { key: 'capacity', label: 'Capacity', value: (row: any) => String(row.capacity) },
              { key: 'remaining', label: 'Remaining', value: (row: any) => String(row.remaining) },
            ]} />
            <h4 style={{ marginTop: 20 }}>Overdue milestones (up to 200)</h4>
            <DataTable rows={(data.overdueMilestones || []).map((row: any) => ({
              id: row.id,
              group: row.project.group.name || row.project.group.id,
              milestone: row.milestone.title,
              programme: row.project.group.cycle.programme.name,
              deadline: new Date(row.revisedDeadline || row.originalDeadline).toLocaleDateString(),
              faculty: row.project.group.allocations?.[0]?.faculty?.name || 'Unallocated',
            }))} emptyMessage="No overdue milestones." columns={[
              { key: 'group', label: 'Group', value: (row: any) => row.group },
              { key: 'milestone', label: 'Milestone', value: (row: any) => row.milestone },
              { key: 'programme', label: 'Programme', value: (row: any) => row.programme },
              { key: 'deadline', label: 'Deadline', value: (row: any) => row.deadline },
              { key: 'faculty', label: 'Faculty', value: (row: any) => row.faculty },
            ]} />
          </div>
        </section>
      )}
      {role === 'ADMIN' && page === 'Student Management' && (
        <section className="card" style={{ marginBottom: 16 }}>
          <div className="card-head"><h3>Google sign-in verification requests</h3></div>
          {verificationRequestsError ? <PageState message={verificationRequestsError instanceof Error ? verificationRequestsError.message : 'Unable to load verification requests.'} onRetry={() => void refetchVerificationRequests()} /> : verificationRequestsLoading ? <PageState message="Loading verification requests…" loading /> : (
            <div className="card-body">
              {verificationRequests.filter((request: any) => request.status === 'PENDING').length ? verificationRequests.filter((request: any) => request.status === 'PENDING').map((request: any) => (
                <div className="table-actions" key={request.id} style={{ justifyContent: 'space-between', padding: '10px 0', borderBottom: '1px solid var(--border)' }}>
                  <span><strong>{request.name}</strong> · {request.email} · Roll {request.rollNumber}</span>
                  <span className="table-actions">
                    <button className="button secondary" disabled={reviewVerificationRequest.isPending} onClick={() => {
                      const rollNumber = window.prompt('Enter the verified roster roll number to link:', request.rollNumber);
                      if (rollNumber === null || !rollNumber.trim()) return;
                      const resolution = window.prompt('Reason for approving this request:', 'Matched to imported student roster');
                      if (resolution === null || !resolution.trim()) return;
                      reviewVerificationRequest.mutate({ id: request.id, status: 'APPROVED', rollNumber: rollNumber.trim(), resolution: resolution.trim() });
                    }}>Approve & link roster</button>
                    <button className="button danger" disabled={reviewVerificationRequest.isPending} onClick={() => {
                      const resolution = window.prompt('Reason for rejecting this request:');
                      if (resolution === null || !resolution.trim()) return;
                      reviewVerificationRequest.mutate({ id: request.id, status: 'REJECTED', resolution: resolution.trim() });
                    }}>Reject</button>
                  </span>
                </div>
              )) : <p className="muted">No pending Google sign-in verification requests.</p>}
            </div>
          )}
        </section>
      )}
      {page === 'Meetings' && (
        <section className="card meeting-form-card">
          <div className="card-head"><h3>Schedule a meeting</h3></div>
          <form className="card-body grid-2" onSubmit={(event) => { event.preventDefault(); scheduleMeeting.mutate(); }}>
            <label className="field"><span>Allocated project group</span><select required value={meetingForm.groupId} onChange={(event) => setMeetingForm((value) => ({ ...value, groupId: event.target.value }))}>
              <option value="">Select group</option>{meetingProjects.filter((project: any) => project.group?.allocations?.some((item: any) => item.status === 'ACTIVE')).map((project: any) => <option key={project.group.id} value={project.group.id}>{project.group.name || project.group.id}</option>)}
            </select></label>
            <label className="field"><span>Meeting title</span><input required maxLength={120} value={meetingForm.title} onChange={(event) => setMeetingForm((value) => ({ ...value, title: event.target.value }))} /></label>
            <label className="field"><span>Date and time</span><input type="datetime-local" required min={new Date().toISOString().slice(0, 16)} value={meetingForm.startsAt} onChange={(event) => setMeetingForm((value) => ({ ...value, startsAt: event.target.value }))} /></label>
            <label className="field"><span>Mode</span><select value={meetingForm.mode} onChange={(event) => setMeetingForm((value) => ({ ...value, mode: event.target.value }))}><option value="ONLINE">Online</option><option value="IN_PERSON">In person</option></select></label>
            <label className="field"><span>Location or meeting link</span><input maxLength={500} value={meetingForm.locationOrLink} onChange={(event) => setMeetingForm((value) => ({ ...value, locationOrLink: event.target.value }))} /></label>
            <label className="field"><span>Agenda</span><textarea rows={2} maxLength={1000} value={meetingForm.agenda} onChange={(event) => setMeetingForm((value) => ({ ...value, agenda: event.target.value }))} /></label>
            <div className="meeting-form-actions"><button className="button primary" type="submit" disabled={!meetingForm.groupId || !meetingForm.title.trim() || !meetingForm.startsAt || scheduleMeeting.isPending}>{scheduleMeeting.isPending ? 'Scheduling…' : 'Schedule meeting'}</button>
              {!meetingProjects.some((project: any) => project.group?.allocations?.some((item: any) => item.status === 'ACTIVE')) && <p className="muted">There are no allocated groups available for meeting scheduling.</p>}
            </div>
          </form>
        </section>
      )}
      <section className="card">
        <div className="card-head"><h3>{page}</h3>{isLoading && <span className="muted">Loading…</span>}</div>
        {error ? <div className="card-body"><p className="badge red">{error instanceof Error ? error.message : 'Unable to load records'}</p></div> : (
          <>
          <div className="table-toolbar">
            <div className="table-tools-left">
              <label className="search-field"><Search size={16} /><input aria-label={`Search ${page}`} placeholder="Search records…" value={searchText} onChange={(event) => { setSearchText(event.target.value); setCurrentPage(1); }} /></label>
              <select aria-label="Filter by status" value={statusFilter} onChange={(event) => { setStatusFilter(event.target.value); setCurrentPage(1); }}>
                <option value="">All statuses</option>{statusOptions.map((status) => <option key={status} value={status}>{status}</option>)}
              </select>
              <select aria-label="Sort records by" value={sortKey} onChange={(event) => setSortKey(event.target.value)}>
                <option value="name">Name / title</option><option value="date">Date</option><option value="status">Status</option><option value="id">ID</option>
              </select>
              <button type="button" className="button secondary" onClick={() => setSortDirection((direction) => direction === 'asc' ? 'desc' : 'asc')} aria-label={`Sort ${sortDirection === 'asc' ? 'descending' : 'ascending'}`}>{sortDirection === 'asc' ? 'A–Z' : 'Z–A'}</button>
            </div>
            <div className="table-tools-right">
              <button type="button" className="button secondary" onClick={exportCsv} disabled={sortedRows.length === 0}><Download size={15} /> Export CSV</button>
            </div>
          </div>
          <div className="table-wrap">
            <table>
              <thead><tr>{columns.map((column) => <th key={column.key}>{column.label}</th>)}{['Project Allocation', 'Faculty Preferences', 'Milestone Reviews', 'Submissions', 'Meetings', 'Notifications', 'Student Management', 'Faculty Management'].includes(page) && <th>Action</th>}</tr></thead>
              <tbody>
                {visibleRows.map((row) => (
                  <tr key={String(row.id)}>
                    {columns.map((column) => (
                      <td key={column.key}>{column.key === 'status' ? <StatusBadge status={String(row[column.key])} /> : String(row[column.key] ?? '—')}</td>
                    ))}
                    {page === 'Project Allocation' && (
                      <td>
                        {row.raw.status === 'SUBMITTED' ? (
                          <div style={{ display: 'flex', gap: 7 }}>
                            <select aria-label={`Faculty for group ${row.id}`} value={facultyByGroup[String(row.id)] || ''} onChange={(event) => setFacultyByGroup((current) => ({ ...current, [String(row.id)]: event.target.value }))}>
                              <option value="">{row.raw.preferenceVersions?.[0]?.submittedAt ? 'Choose preferred faculty' : 'No submitted preferences'}</option>
                              {availableAllocationCandidates(row.raw).map((item: any) => <option value={item.facultyId} key={item.facultyId}>{item.rank}. {item.name} ({item.remaining} slot(s) left)</option>)}
                            </select>
                            <button className="button primary" disabled={!facultyByGroup[String(row.id)] || allocate.isPending} onClick={() => {
                              if (window.confirm(`Allocate ${row.name} to the selected faculty member?`)) allocate.mutate({ groupId: String(row.id), facultyId: facultyByGroup[String(row.id)] });
                            }}>Allocate</button>
                          </div>
                        ) : <StatusBadge status={row.raw.status || 'Not Submitted'} />}
                      </td>
                    )}
                    {page === 'Faculty Preferences' && (
                      <td><div className="table-actions">
                        {row.raw.preferenceVersions?.length > 0 && <button className="button secondary" onClick={() => setExpandedPreferenceGroup((current) => current === String(row.id) ? '' : String(row.id))}>
                          {expandedPreferenceGroup === String(row.id) ? 'Hide versions' : `View ${row.raw.preferenceVersions.length} version(s)`}
                        </button>}
                        {row.raw.preferenceVersions?.[0]?.submittedAt && !row.raw.allocations?.some((item: any) => item.status === 'ACTIVE') ? (
                          <button className="button secondary" disabled={reopenPreferences.isPending} onClick={() => {
                            if (window.confirm(`Reopen faculty preferences for ${row.name}? The group can submit a new version while the registration window is open.`)) reopenPreferences.mutate(String(row.id));
                          }}>Reopen preferences</button>
                        ) : <StatusBadge status={row.raw.preferenceVersions?.[0]?.submittedAt ? 'Locked / allocated' : 'Awaiting submission'} />}
                      </div></td>
                    )}
                    {page === 'Student Management' && (
                      <td><div className="table-actions">
                        <button className="button secondary" disabled={editStudent.isPending} onClick={() => {
                          const name = window.prompt('Student name:', row.raw.user?.name || row.name);
                          if (name === null) return;
                          const semester = window.prompt('Semester:', String(row.raw.semester));
                          if (semester === null) return;
                          const cgpa = window.prompt('CGPA (0–10):', String(row.raw.cgpa));
                          if (cgpa === null) return;
                          const admissionYear = window.prompt('Admission year:', String(row.raw.admissionYear));
                          if (admissionYear === null) return;
                          if (!window.confirm(`Save permitted profile changes for ${row.rollNumber}? Roll number, email, and verification status remain protected.`)) return;
                          editStudent.mutate({ id: String(row.id), body: { name, semester: Number(semester), cgpa: Number(cgpa), admissionYear: Number(admissionYear) } });
                        }}>Edit permitted fields</button>
                        {row.raw.verificationStatus === 'PENDING' ? <>
                        <button className="button secondary" disabled={verifyStudent.isPending} onClick={() => {
                          if (window.confirm(`Verify student ${row.name} (${row.rollNumber})?`)) verifyStudent.mutate({ id: String(row.id), status: 'VERIFIED' });
                        }}>Verify</button>
                        <button className="button danger" disabled={verifyStudent.isPending} onClick={() => {
                          if (window.confirm(`Reject verification for ${row.name} (${row.rollNumber})?`)) verifyStudent.mutate({ id: String(row.id), status: 'REJECTED' });
                        }}>Reject</button>
                        </> : <StatusBadge status={row.raw.verificationStatus || row.status} />}
                      </div></td>
                    )}
                    {page === 'Faculty Management' && (
                      <td><div className="table-actions">
                        <button className="button secondary" disabled={editFaculty.isPending} onClick={() => {
                          const name = window.prompt('Faculty name:', row.raw.name);
                          if (name === null) return;
                          const email = window.prompt('Official email:', row.raw.user?.email);
                          if (email === null) return;
                          const facultyId = window.prompt('Faculty ID:', row.raw.facultyId);
                          if (facultyId === null) return;
                          const designation = window.prompt('Designation:', row.raw.designation);
                          if (designation === null) return;
                          const department = window.prompt('Department:', row.raw.department);
                          if (department === null) return;
                          if (!window.confirm(`Save faculty profile changes for ${name}?`)) return;
                          editFaculty.mutate({ id: String(row.id), body: { name, email, facultyId, designation, department } });
                        }}>Edit faculty</button>
                        <button className="button secondary" disabled={toggleFaculty.isPending || (row.raw.active && row.raw.allocations?.length > 0)} onClick={() => {
                          const nextActive = !row.raw.active;
                          if (window.confirm(`${nextActive ? 'Activate' : 'Deactivate'} faculty ${row.name}?${nextActive && !row.raw.user?.active ? ' An accepted invitation or password is required.' : ''}`)) toggleFaculty.mutate({ id: String(row.id), active: nextActive });
                        }}>{row.raw.active ? 'Deactivate' : 'Activate'}</button>
                        {!row.raw.active && <button className="button primary" disabled={sendFacultyInvitation.isPending} onClick={() => {
                          if (window.confirm(`Generate a single-use invitation for ${row.email}?`)) sendFacultyInvitation.mutate(String(row.id));
                        }}>Invite / resend</button>}
                      </div></td>
                    )}
                    {page === 'Milestone Reviews' && (
                      <td>
                        {['SUBMITTED', 'UNDER_REVIEW'].includes(row.raw.status) ? <div style={{ display: 'flex', gap: 6 }}>
                          <button className="button secondary" disabled={reviewSubmission.isPending} onClick={() => {
                            if (window.confirm('Approve this submission?')) reviewSubmission.mutate({ id: String(row.id), status: 'APPROVED', feedback: 'Approved' });
                          }}>Approve</button>
                          <button className="button primary" disabled={reviewSubmission.isPending} onClick={() => {
                            const feedback = window.prompt('Enter feedback required for rejection:');
                            if (feedback === null) return;
                            if (!feedback.trim()) { toast('Feedback is required to reject a submission.', 'error'); return; }
                            if (window.confirm('Reject this submission with the entered feedback?')) reviewSubmission.mutate({ id: String(row.id), status: 'REJECTED', feedback: feedback.trim() });
                          }}>Reject</button>
                        </div> : <StatusBadge status={row.raw.status}/>}
                      </td>
                    )}
                    {page === 'Submissions' && (
                      <td><div className="table-actions">{row.raw.files?.map((file: any) => <button key={file.id} className="button secondary" onClick={() => void downloadFile(`/files/${file.id}/download`, file.originalName).catch((downloadError) => toast(downloadError instanceof Error ? downloadError.message : 'Download failed.', 'error'))}>{file.originalName}</button>) || '—'}</div></td>
                    )}
                    {page === 'Meetings' && (
                      <td><div className="table-actions">
                        {row.raw.status === 'SCHEDULED' && <>
                          <button className="button secondary" disabled={meetingAction.isPending} onClick={() => {
                            const title = window.prompt('Meeting title:', row.raw.title);
                            if (title === null || !title.trim()) return;
                            const startsAt = window.prompt('New meeting date and time (ISO format):', new Date(row.raw.startsAt).toISOString());
                            if (startsAt === null) return;
                            const agenda = window.prompt('Meeting agenda:', row.raw.agenda || '');
                            if (agenda === null) return;
                            meetingAction.mutate({ id: row.raw.id, action: 'edit', body: { title: title.trim(), startsAt, agenda } });
                          }}>Edit</button>
                          <button className="button primary" disabled={meetingAction.isPending} onClick={() => {
                            const notes = window.prompt('Record the meeting outcome:');
                            if (notes === null || !notes.trim()) return;
                            meetingAction.mutate({ id: row.raw.id, action: 'complete', body: { notes: notes.trim() } });
                          }}>Complete</button>
                          <button className="button danger" disabled={meetingAction.isPending} onClick={() => {
                            if (!window.confirm(`Cancel ${row.raw.title}?`)) return;
                            const reason = window.prompt('Cancellation reason (optional):');
                            if (reason === null) return;
                            meetingAction.mutate({ id: row.raw.id, action: 'cancel', body: { reason } });
                          }}>Cancel</button>
                        </>}
                        {row.raw.status === 'COMPLETED' && <button className="button secondary" disabled={meetingAction.isPending} onClick={() => {
                          const members = row.raw.group?.members || [];
                          const promptMessage = `Enter roll numbers present, separated by commas. Active members: ${members.map((member: any) => member.student.rollNumber).join(', ')}`;
                          const presentText = window.prompt(promptMessage, row.raw.attendance?.filter((item: any) => item.present).map((item: any) => members.find((member: any) => member.studentId === item.studentId)?.student.rollNumber).filter(Boolean).join(', ') || '');
                          if (presentText === null) return;
                          const presentRolls = new Set(presentText.split(',').map((roll: string) => roll.trim().toUpperCase()).filter(Boolean));
                          const attendance = members.map((member: any) => ({ studentId: member.studentId, present: presentRolls.has(member.student.rollNumber.toUpperCase()) }));
                          if (presentRolls.size !== attendance.filter((entry: any) => entry.present).length) {
                            toast('One or more roll numbers were not active members of this group.', 'error');
                            return;
                          }
                          meetingAction.mutate({ id: row.raw.id, action: 'attendance', body: { attendance } });
                        }}>Record attendance</button>}
                        {!['SCHEDULED', 'COMPLETED'].includes(row.raw.status) && <StatusBadge status={row.raw.status} />}
                      </div></td>
                    )}
                    {page === 'Notifications' && (
                      <td>{row.raw.read ? <StatusBadge status="Read"/> : <button className="button secondary" onClick={() => markRead.mutate(String(row.id))}>Mark as read</button>}</td>
                    )}
                  </tr>
                ))}
                {!isLoading && visibleRows.length === 0 && <tr><td colSpan={columns.length + (['Project Allocation', 'Faculty Preferences', 'Milestone Reviews', 'Submissions', 'Meetings', 'Notifications', 'Student Management', 'Faculty Management'].includes(page) ? 1 : 0)} className="muted">{rows.length === 0 ? 'No records yet. Data will appear here when the department creates records for this cycle.' : 'No records match these filters.'}</td></tr>}
              </tbody>
            </table>
          </div>
          <div className="pagination">
            <span className="muted">Showing {sortedRows.length ? (currentPage - 1) * pageSize + 1 : 0}–{Math.min(currentPage * pageSize, sortedRows.length)} of {sortedRows.length}</span>
            <div className="pagination-controls">
              <label className="muted">Rows <select aria-label="Rows per page" value={pageSize} onChange={(event) => { setPageSize(Number(event.target.value)); setCurrentPage(1); }}><option value={5}>5</option><option value={10}>10</option><option value={25}>25</option></select></label>
              <button type="button" className="button secondary" aria-label="Previous page" disabled={currentPage <= 1} onClick={() => setCurrentPage((current) => Math.max(1, current - 1))}><ChevronLeft size={16} /></button>
              <span className="muted">Page {currentPage} of {pageCount}</span>
              <button type="button" className="button secondary" aria-label="Next page" disabled={currentPage >= pageCount} onClick={() => setCurrentPage((current) => Math.min(pageCount, current + 1))}><ChevronRight size={16} /></button>
            </div>
          </div>
          </>
        )}
      </section>
      {page === 'Faculty Preferences' && expandedPreferenceGroup && (
        <section className="card" style={{ marginTop: 16 }}>
          <div className="card-head"><h3>Preference versions for {records.find((group: any) => group.id === expandedPreferenceGroup)?.name || expandedPreferenceGroup}</h3></div>
          <DataTable rows={records.find((group: any) => group.id === expandedPreferenceGroup)?.preferenceVersions || []} emptyMessage="No preference versions are available." columns={[
            { key: 'version', label: 'Version', value: (version: any) => String(version.version) },
            { key: 'submittedAt', label: 'Submitted', value: (version: any) => version.submittedAt ? new Date(version.submittedAt).toLocaleString() : 'Draft / reopened' },
            { key: 'preferences', label: 'Ordered preferences', value: (version: any) => [...(version.preferences || [])].sort((a: any, b: any) => a.rank - b.rank).map((preference: any) => `${preference.rank}. ${preference.faculty?.name || preference.facultyId}`).join(' · ') || 'No preferences submitted' },
          ]} />
        </section>
      )}
    </>
  );
}

class AppErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error: Error) { console.error('Application rendering failed', error); }
  render() {
    if (this.state.failed) return <main className="fatal-error"><h1>Something went wrong</h1><p>The page could not be displayed.</p><button className="button primary" onClick={() => window.location.reload()}>Reload page</button></main>;
    return this.props.children;
  }
}

function RouteMessage({ title, message, action, onAction }: { title: string; message: string; action: string; onAction: () => void }) {
  return <main className="route-message"><section className="card">
    <div className="route-message-icon"><AlertTriangle size={25} /></div>
    <h1>{title}</h1><p className="muted">{message}</p>
    <button className="button primary" onClick={onAction}><Home size={15} /> {action}</button>
  </section></main>;
}

function AppContent() {
  const queryClient = useQueryClient();
  const [role, setRole] = useState<Role | null>(null);
  const [route, setRoute] = useState<RouteState>(() => parseRoute(window.location.pathname));
  const [authReady, setAuthReady] = useState(!sessionStorage.getItem('spa_token'));
  const [authError, setAuthError] = useState('');
  const [mobileOpen, setMobileOpen] = useState(false);
  const [toasts, setToasts] = useState<{ id: number; message: string; tone: ToastTone }[]>([]);
  const fetching = useIsFetching();
  const mutating = useIsMutating();

  const showToast = (message: string, tone: ToastTone = 'info') => {
    const id = Date.now() + Math.floor(Math.random() * 1000);
    setToasts((current) => [...current, { id, message, tone }]);
    window.setTimeout(() => setToasts((current) => current.filter((toast) => toast.id !== id)), 4500);
  };
  const removeToast = (id: number) => setToasts((current) => current.filter((toast) => toast.id !== id));
  const navigateTo = (path: string, replace = false) => {
    if (replace) window.history.replaceState({}, '', path);
    else if (window.location.pathname !== path) window.history.pushState({}, '', path);
    setRoute(parseRoute(path));
    setMobileOpen(false);
  };

  useEffect(() => {
    const onPopState = () => {
      setRoute(parseRoute(window.location.pathname));
      setMobileOpen(false);
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  useEffect(() => {
    const token = sessionStorage.getItem('spa_token');
    if (!token) {
      setAuthReady(true);
      return;
    }
    let active = true;
    setAuthReady(false);
    apiRequest<{ role: Role }>('/auth/me').then((user) => {
      if (!active) return;
      setRole(user.role);
      setAuthError('');
      setAuthReady(true);
      const current = parseRoute(window.location.pathname);
      if (current.kind === 'login') navigateTo(routePath(user.role, navByRole[user.role][0].label), true);
    }).catch((error: unknown) => {
      if (!active) return;
      sessionStorage.removeItem('spa_token');
      setRole(null);
      setAuthReady(true);
      setAuthError(error instanceof Error ? `Your session expired. ${error.message}` : 'Your session expired. Please sign in again.');
      navigateTo('/login', true);
    });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (route.kind === 'workspace' && authReady && !role) navigateTo('/login', true);
    if (route.kind === 'login' && authReady && role) navigateTo(routePath(role, navByRole[role][0].label), true);
  }, [route.kind, authReady, role]);

  const onLogin = (selected: Role) => {
    queryClient.clear();
    setRole(selected);
    setAuthError('');
    navigateTo(routePath(selected, navByRole[selected][0].label), true);
  };
  const signOut = () => {
    if (!window.confirm('Sign out of your account?')) return;
    sessionStorage.removeItem('spa_token');
    queryClient.clear();
    setRole(null);
    setAuthError('');
    navigateTo('/login', true);
    showToast('You have signed out.', 'success');
  };
  const goToHome = () => navigateTo(role ? routePath(role, navByRole[role][0].label) : '/login', true);

  let content;
  if (route.kind === 'notFound') {
    content = <RouteMessage title="Page not found" message="This URL does not match a page in the project workspace." action={role ? 'Go to dashboard' : 'Go to sign in'} onAction={goToHome} />;
  } else if (route.kind === 'unauthorized' || (route.kind === 'workspace' && route.role !== role && authReady && role)) {
    content = <RouteMessage title="Access denied" message="This page belongs to a different role. Sign in with an authorized account to continue." action="Go to your dashboard" onAction={goToHome} />;
  } else if (!authReady && route.kind === 'workspace') {
    content = <main className="auth-loading"><span className="loading-spinner" /><p>Checking your session…</p></main>;
  } else if (!role || route.kind === 'login') {
    content = <Login onLogin={onLogin} initialError={authError} />;
  } else if (route.kind === 'workspace' && route.page) {
    const active = route.page;
    const nav = navByRole[role];
    const isDashboard = (role === 'ADMIN' && active === 'Department Overview') || (role === 'FACULTY' && active === 'Overview') || (role === 'STUDENT' && active === 'Dashboard');
    content = (
      <div className="shell">
        {mobileOpen && <button className="sidebar-backdrop" aria-label="Close navigation" onClick={() => setMobileOpen(false)} />}
        <aside className={`sidebar ${mobileOpen ? 'open' : ''}`}>
          <button className="brand brand-button" onClick={goToHome} aria-label="Go to dashboard">
            <span className="brand-mark">TU</span><span className="brand-copy"><strong>Project Allocation</strong><span>Tezpur University</span></span>
          </button>
          <nav className="nav" aria-label={`${role.toLowerCase()} navigation`}>
            {nav.map(({ label, icon: Icon }) => (
              <button key={label} aria-current={active === label ? 'page' : undefined} className={active === label ? 'active' : ''} onClick={() => navigateTo(routePath(role, label))}>
                <Icon size={17} /><span>{label}</span>
              </button>
            ))}
          </nav>
          <div className="sidebar-foot">{role === 'STUDENT' ? 'Student Portal' : role === 'FACULTY' ? 'Faculty Portal' : 'Department Administration'}</div>
        </aside>
        <main className="main">
          <header className="topbar">
            <div className="topbar-title">
              <button className="mobile-menu" aria-label={mobileOpen ? 'Close navigation' : 'Open navigation'} aria-expanded={mobileOpen} onClick={() => setMobileOpen((open) => !open)}><Menu size={19} /></button>
              <h1>{active}</h1>
              {(fetching + mutating) > 0 && <span className="global-loading" role="status"><span className="loading-spinner small" /> Loading</span>}
            </div>
            <div className="profile">
              <button className="account-link" onClick={() => navigateTo(routePath(role, 'Profile'))} aria-label="Open profile">
                <strong>{role === 'ADMIN' ? 'Department Admin' : role === 'FACULTY' ? 'Faculty Account' : 'Student Account'}</strong>
                <span className="muted">{role}</span>
              </button>
              <button className="avatar avatar-button" onClick={() => navigateTo(routePath(role, 'Profile'))} aria-label="Open profile">{role === 'ADMIN' ? 'A' : role === 'FACULTY' ? 'F' : 'S'}</button>
              <button className="button secondary" onClick={signOut}>Sign out</button>
            </div>
          </header>
          <div className="content">
            {role === 'ADMIN'
              ? isDashboard ? <AdminDashboard onNavigate={(page) => navigateTo(routePath(role, page))} /> : active === 'Profile' ? <ProfileManagement role={role} /> : <RoleWorkspace role={role} page={active} />
              : role === 'FACULTY'
                ? isDashboard ? <FacultyDashboard onNavigate={(page) => navigateTo(routePath(role, page))} /> : active === 'Profile' ? <ProfileManagement role={role} /> : <RoleWorkspace role={role} page={active} />
                : <StudentWorkspace page={active} onNavigate={(page) => navigateTo(routePath(role, page))} />}
          </div>
        </main>
      </div>
    );
  }

  return (
    <ToastContext.Provider value={showToast}>
      {content}
      <div className="toast-stack" aria-live="polite" aria-relevant="additions">
        {toasts.map((toast) => <div key={toast.id} className={`toast ${toast.tone}`} role={toast.tone === 'error' ? 'alert' : 'status'}>{toast.message}<button aria-label="Dismiss notification" onClick={() => removeToast(toast.id)}>×</button></div>)}
      </div>
    </ToastContext.Provider>
  );
}

export default function App() {
  return <AppErrorBoundary><AppContent /></AppErrorBoundary>;
}
