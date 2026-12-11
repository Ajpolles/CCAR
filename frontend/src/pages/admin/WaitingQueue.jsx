import { useCallback, useContext, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { AuthContext } from '../../context/AuthContext';
import { apiFetch } from '../../services/api';
import {
    Activity, CalendarDays, CheckCircle, Clock, Phone, Settings, Square, Stethoscope, Users
} from 'lucide-react';
import './WaitingQueue.css';

const localDate = () => {
    const date = new Date();
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
};

const initials = (name) => String(name || '?').split(/\s+/).map(part => part.charAt(0)).slice(0, 2).join('').toUpperCase();
const formatDuration = (totalSeconds) => {
    const seconds = Math.max(0, Math.floor(totalSeconds || 0));
    const minutes = Math.floor(seconds / 60);
    if (minutes < 1) return 'Just now';
    if (minutes < 60) return `${minutes} min`;
    const hours = Math.floor(minutes / 60);
    return `${hours}h ${minutes % 60}m`;
};
const formatTime = (timeString) => {
    if (!timeString) return '—';
    const [hours, minutes] = String(timeString).split(':').map(Number);
    if (Number.isNaN(hours)) return '—';
    const date = new Date();
    date.setHours(hours, minutes || 0, 0, 0);
    return date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
};
const formatClock = (totalSeconds) => {
    const seconds = Math.max(0, Math.floor(totalSeconds || 0));
    const mm = String(Math.floor(seconds / 60)).padStart(2, '0');
    const ss = String(seconds % 60).padStart(2, '0');
    const hh = Math.floor(seconds / 3600);
    return hh > 0 ? `${String(hh).padStart(2, '0')}:${mm}:${ss}` : `${mm}:${ss}`;
};

export default function WaitingQueue() {
    const { user } = useContext(AuthContext);
    const navigate = useNavigate();
    const token = user?.token;
    const [date, setDate] = useState(localDate);
    const [entries, setEntries] = useState([]);
    const [completedToday, setCompletedToday] = useState(0);
    const [activities, setActivities] = useState([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const [message, setMessage] = useState('');
    const [busyId, setBusyId] = useState('');
    const [autoRefresh, setAutoRefresh] = useState(false);
    const [currentPage, setCurrentPage] = useState(1);
    const [now, setNow] = useState(() => Date.now());

    const itemsPerPage = 5;

    const load = useCallback(async () => {
        setError('');
        try {
            const headers = { Authorization: `Bearer ${token}` };
            const [queueRes, appointmentsRes, activityRes] = await Promise.all([
                apiFetch(`/api/admin/waiting-queue?date=${encodeURIComponent(date)}`, { headers }),
                apiFetch('/api/admin/appointments', { headers }).catch(() => null),
                apiFetch('/api/admin/activity-logs', { headers }).catch(() => null)
            ]);
            const queueData = await queueRes.json().catch(() => ({}));
            if (!queueRes.ok) throw new Error(queueData.error || 'Could not load the waiting queue.');
            setEntries(Array.isArray(queueData) ? queueData : []);
            if (appointmentsRes?.ok) {
                const rows = await appointmentsRes.json().catch(() => []);
                if (Array.isArray(rows)) {
                    // Same scoping as the queue itself: a staff member's
                    // "Completed Today" counts only their own patients.
                    setCompletedToday(rows.filter(item => String(item.status || '').toLowerCase() === 'completed'
                        && String(item.appointment_date || '').slice(0, 10) === localDate()
                        && (user?.role === 'super_admin' || String(item.assigned_staff_id ?? '') === String(user?.id ?? ''))).length);
                }
            }
            if (activityRes?.ok) {
                const rows = await activityRes.json().catch(() => []);
                if (Array.isArray(rows)) setActivities(rows.slice(0, 5));
            }
        } catch (reason) {
            setError(reason.message);
        } finally {
            setLoading(false);
        }
    }, [date, token, user]);

    useEffect(() => { Promise.resolve().then(load); }, [load]);

    useEffect(() => {
        if (!autoRefresh) return;
        const timer = setInterval(() => { load(); }, 30000);
        return () => clearInterval(timer);
    }, [autoRefresh, load]);

    useEffect(() => {
        const timer = setInterval(() => setNow(Date.now()), 1000);
        return () => clearInterval(timer);
    }, []);

    const updateStatus = async (entry, status) => {
        setError('');
        setMessage('');
        const reason = status === 'removed' ? window.prompt('Reason for removing this student from the queue:') : undefined;
        if (status === 'removed' && !reason?.trim()) return;
        setBusyId(`status-${entry.queue_entry_id}`);
        try {
            const response = await apiFetch(`/api/admin/waiting-queue/${entry.queue_entry_id}/status`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
                body: JSON.stringify({ status, ...(reason ? { reason } : {}) })
            });
            const data = await response.json();
            if (!response.ok) throw new Error(data.error || 'Could not update the queue entry.');
            setMessage(`Queue position ${data.entry.position} updated to ${status.replace('_', ' ')}.`);
            await load();
        } catch (failure) {
            setError(failure.message);
        } finally {
            setBusyId('');
        }
    };

    const startConsultation = async entry => {
        setError('');
        setMessage('');
        setBusyId(`start-${entry.queue_entry_id}`);
        try {
            const response = await apiFetch(`/api/admin/appointments/${entry.appointment_id}/status`, {
                method: 'PATCH', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
                body: JSON.stringify({ status: 'in_consultation' })
            });
            const data = await response.json();
            if (!response.ok) throw new Error(data.error || 'Could not start the consultation.');
            setMessage(`Consultation started for ${entry.student_name}. Continue documenting it from Appointments.`);
            await load();
        } catch (failure) { setError(failure.message); }
        finally { setBusyId(''); }
    };

    const waitingEntries = entries.filter(entry => entry.queue_status === 'waiting');
    const consultingEntries = entries.filter(entry => entry.queue_status === 'in_consultation');
    const consultingEntry = consultingEntries[0] || null;
    const nextEntry = waitingEntries[0] || null;

    const waitValues = waitingEntries
        .map(entry => (now - new Date(entry.queue_entered_at).getTime()) / 1000)
        .filter(value => Number.isFinite(value) && value >= 0);
    const averageWaitSeconds = waitValues.length ? waitValues.reduce((sum, value) => sum + value, 0) / waitValues.length : null;

    const totalPages = Math.max(1, Math.ceil(entries.length / itemsPerPage));
    const safePage = Math.min(currentPage, totalPages);
    const paginatedEntries = entries.slice((safePage - 1) * itemsPerPage, safePage * itemsPerPage);
    const rangeStart = entries.length ? (safePage - 1) * itemsPerPage + 1 : 0;
    const rangeEnd = Math.min(safePage * itemsPerPage, entries.length);

    const elapsedFor = (entry) => {
        const startedAt = entry.called_at || entry.queue_entered_at;
        return startedAt ? (now - new Date(startedAt).getTime()) / 1000 : 0;
    };

    const statCards = [
        { label: 'Patients In Queue', value: waitingEntries.length, icon: <Users size={24} />, bg: '#e8f1fe', color: '#2f54d8' },
        { label: 'Currently In Consultation', value: consultingEntries.length, icon: <Stethoscope size={24} />, bg: '#e3eefc', color: '#0b4fd6' },
        { label: 'Completed Today', value: completedToday, icon: <CheckCircle size={24} />, bg: '#fdeeda', color: '#b97d10' },
        { label: 'Average Waiting Time', value: averageWaitSeconds === null ? '—' : `~ ${formatDuration(averageWaitSeconds)}`, icon: <Clock size={24} />, bg: '#fdeeda', color: '#b97d10' }
    ];

    const quickActions = [
        { label: 'Call Next Patient', icon: <Phone size={22} />, action: () => nextEntry && updateStatus(nextEntry, 'called'), disabled: !nextEntry },
        { label: 'View Appointments', icon: <CalendarDays size={22} />, action: () => navigate('/admin/appointments'), disabled: false },
        { label: 'Clinic Availability', icon: <Settings size={22} />, action: () => navigate('/admin/clinic-availability'), disabled: false }
    ];

    return <div className="dashboard-container dash-page wq-page">
        <div className="wq-header">
            <div className="wq-title-row">
                <div className="wq-title-icon"><Users size={26} /></div>
                <div>
                    <h1>Waiting Queue</h1>
                    <p>Manage patient queue and track consultation status.</p>
                </div>
            </div>
            <span className="staff-date-badge">
                <CalendarDays size={16} />
                {new Date(now).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })} · {new Date(now).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}
            </span>
        </div>

        <div className="wq-stats" aria-label="Queue summary">
            {statCards.map(card => (
                <div key={card.label} className="wq-stat-card">
                    <span className="wq-stat-icon" style={{ background: card.bg, color: card.color }}>{card.icon}</span>
                    <span>
                        <span className="wq-stat-value">{loading ? '…' : card.value}</span>
                        <div className="wq-stat-label">{card.label}</div>
                    </span>
                </div>
            ))}
        </div>

        {error && <p role="alert" className="alert alert-error">{error}</p>}
        {message && <p role="status" className="alert alert-success">{message}</p>}

        <div className="wq-main-grid">
            <section className="wq-panel" aria-label="Current queue">
                <div className="wq-panel-head">
                    <h2><Users size={19} /> Current Queue</h2>
                    <span className="wq-date-controls">
                        <label htmlFor="queue-date">Date</label>
                        <input id="queue-date" type="date" value={date} onChange={event => { setDate(event.target.value); setCurrentPage(1); }} />
                        <label className="wq-autorefresh">
                            Auto Refresh
                            <input type="checkbox" checked={autoRefresh} onChange={event => setAutoRefresh(event.target.checked)} />
                        </label>
                    </span>
                </div>
                {loading ? <p role="status" className="wq-empty">Loading queue…</p> : entries.length === 0 ? <p className="wq-empty">No students are in the queue for this date.</p> : <>
                    <div className="wq-table-wrap">
                        <table className="wq-table">
                            <thead><tr><th>#</th><th>Patient Name</th><th>Patient ID</th><th>Purpose</th><th>Wait Time</th><th>Status</th><th>Actions</th></tr></thead>
                            <tbody>{paginatedEntries.map(entry => (
                                <tr key={entry.queue_entry_id}>
                                    <td>{entry.position}</td>
                                    <td>
                                        <span className="wq-patient-cell">
                                            <span className="wq-avatar">{initials(entry.student_name)}</span>
                                            {entry.student_name || 'Student account unavailable'}
                                        </span>
                                    </td>
                                    <td>{entry.student_number || '—'}</td>
                                    <td>{entry.appointment_type_name || 'Appointment'}</td>
                                    <td>{formatDuration((now - new Date(entry.queue_entered_at).getTime()) / 1000)}</td>
                                    <td><span className={`wq-status wq-status-${entry.queue_status}`}>{entry.queue_status.replace('_', ' ')}</span></td>
                                    <td>
                                        <span className="wq-row-actions">
                                            <button type="button" className="wq-view-btn" onClick={() => navigate(`/admin/appointments?appointment=${entry.appointment_id}`)}>View</button>
                                            {entry.queue_status === 'waiting' && <button type="button" disabled={busyId === `status-${entry.queue_entry_id}`} onClick={() => updateStatus(entry, 'called')}>Call</button>}
                                            {entry.queue_status === 'called' && <>
                                                <button type="button" disabled={busyId === `start-${entry.queue_entry_id}`} onClick={() => startConsultation(entry)}>Start consultation</button>
                                                <button type="button" disabled={busyId === `status-${entry.queue_entry_id}`} onClick={() => updateStatus(entry, 'waiting')}>Return to waiting</button>
                                            </>}
                                            {entry.queue_status === 'in_consultation' && <span>Consultation in progress</span>}
                                            {entry.queue_status !== 'in_consultation' && <button type="button" disabled={busyId === `status-${entry.queue_entry_id}`} onClick={() => updateStatus(entry, 'removed')}>Remove</button>}
                                        </span>
                                    </td>
                                </tr>
                            ))}</tbody>
                        </table>
                    </div>
                    <div className="wq-pagination">
                        <span>Showing {rangeStart}–{rangeEnd} of {entries.length} patients</span>
                        <span className="wq-page-controls">
                            <button type="button" className="wq-page-btn" aria-label="Previous page" disabled={safePage <= 1} onClick={() => setCurrentPage(p => Math.max(p - 1, 1))}>&lt;</button>
                            {Array.from({ length: totalPages }, (_, i) => i + 1).slice(0, 7).map(page => (
                                <button type="button" key={page} className={`wq-page-btn${page === safePage ? ' wq-page-btn-active' : ''}`} onClick={() => setCurrentPage(page)}>{page}</button>
                            ))}
                            {totalPages > 7 && <span>…</span>}
                            <button type="button" className="wq-page-btn" aria-label="Next page" disabled={safePage >= totalPages} onClick={() => setCurrentPage(p => Math.min(p + 1, totalPages))}>&gt;</button>
                        </span>
                    </div>
                </>}
            </section>

            <div style={{ display: 'grid', gap: 14, alignContent: 'start' }}>
                <section className="wq-panel wq-consulting" aria-label="Currently consulting">
                    <div className="wq-panel-head"><h2><Stethoscope size={19} /> Currently Consulting</h2></div>
                    {consultingEntry ? <>
                        <div className="wq-consulting-body">
                            <span className="wq-consulting-avatar">{initials(consultingEntry.student_name)}</span>
                            <span>
                                <span className="wq-consulting-name">{consultingEntry.student_name || 'Student'}</span>
                                <div className="wq-consulting-sub">{consultingEntry.student_number || ''} · {consultingEntry.appointment_type_name || 'Consultation'}</div>
                            </span>
                            <span className="wq-elapsed">
                                <span className="wq-elapsed-value">{formatClock(elapsedFor(consultingEntry))}</span>
                                <div className="wq-elapsed-label">Elapsed Time</div>
                            </span>
                        </div>
                        <button type="button" className="wq-end-btn" onClick={() => navigate(`/admin/appointments?appointment=${consultingEntry.appointment_id}`)}>
                            <Square size={14} /> End Consultation
                        </button>
                    </> : <p className="wq-consulting-empty">No consultation is in progress right now.</p>}
                </section>

                <section className="wq-panel" aria-label="Next patient">
                    <div className="wq-panel-head"><h2><Phone size={19} /> Next Patient</h2></div>
                    {nextEntry ? <div className="wq-next-body">
                        <span className="wq-patient-cell">
                            <span className="wq-avatar">{initials(nextEntry.student_name)}</span>
                            <span>
                                <span className="wq-patient-cell" style={{ fontWeight: 700 }}>{nextEntry.student_name || 'Student'}</span>
                                <div className="dash-list-sub">{nextEntry.student_number || ''} · {nextEntry.appointment_type_name || 'Appointment'}</div>
                            </span>
                        </span>
                        <button type="button" className="wq-call-btn" disabled={busyId === `status-${nextEntry.queue_entry_id}`} onClick={() => updateStatus(nextEntry, 'called')}>
                            <Phone size={16} /> Call Next Patient
                        </button>
                    </div> : <p className="wq-empty">No patient is waiting to be called.</p>}
                </section>
            </div>
        </div>

        <div className="wq-main-grid" style={{ gridTemplateColumns: '3fr 2fr' }}>
            <section className="wq-panel" aria-label="Recent activity">
                <div className="wq-panel-head">
                    <h2><Activity size={19} /> Recent Activity</h2>
                    <button type="button" className="wq-viewall" onClick={() => navigate('/admin/notifications')}>View All →</button>
                </div>
                <div className="wq-activity">
                    {activities.length === 0 ? <p className="wq-empty">{loading ? 'Loading…' : 'No recent activity.'}</p> : activities.map(item => (
                        <div key={item.id} className="wq-activity-row">
                            <span className={`wq-activity-icon${String(item.action || '').includes('complet') ? ' wq-activity-icon-green' : ''}${String(item.action || '').includes('cancel') || String(item.action || '').includes('reject') ? ' wq-activity-icon-red' : ''}`}>
                                <Activity size={15} />
                            </span>
                            <span style={{ textTransform: 'capitalize' }}>{String(item.action || 'System event').replace(/_/g, ' ')}</span>
                            <span className="wq-activity-time">{item.created_at ? formatTime(String(item.created_at).slice(11, 19)) : ''}</span>
                        </div>
                    ))}
                </div>
            </section>

            <section className="wq-panel" aria-label="Quick actions">
                <div className="wq-panel-head"><h2>Quick Actions</h2></div>
                <div className="wq-quick-grid">
                    {quickActions.map(action => (
                        <button type="button" key={action.label} className="wq-quick-tile" disabled={action.disabled} onClick={action.action}>
                            {action.icon}<span>{action.label}</span>
                        </button>
                    ))}
                </div>
            </section>
        </div>
    </div>;
}
