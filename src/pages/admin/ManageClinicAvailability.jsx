import { useContext, useEffect, useRef, useState } from 'react';
import { AuthContext } from '../../context/AuthContext';
import { apiFetch } from '../../services/api';
import { CalendarDays, CalendarPlus, Eye, Pencil, Power, X } from 'lucide-react';
import { formatTime12 } from '../../utils/timeFormat';
import './ClinicAvailability.css';

const WEEKDAY_OPTIONS = [
    { day: 1, label: 'Monday' }, { day: 2, label: 'Tuesday' }, { day: 3, label: 'Wednesday' },
    { day: 4, label: 'Thursday' }, { day: 5, label: 'Friday' }, { day: 6, label: 'Saturday' }, { day: 0, label: 'Sunday' }
];
const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const weekdayOfSchedule = (item) => item.is_recurring
    ? Number(item.weekday)
    : new Date(`${String(item.available_date).slice(0, 10)}T00:00:00`).getDay();
const dayDisplayOrder = (weekday) => (Number(weekday) + 6) % 7;

export default function ManageClinicAvailability() {
    const { user } = useContext(AuthContext);
    const [error, setError] = useState('');
    const [message, setMessage] = useState('');
    const [saving, setSaving] = useState(false);
    const [affectedAppointments, setAffectedAppointments] = useState([]);
    const [clinicalPermissions, setClinicalPermissions] = useState([]);
    const [mySchedules, setMySchedules] = useState([]);
    const [scheduleForm, setScheduleForm] = useState({ weekday: '1', start_time: '', end_time: '' });
    const [editingScheduleId, setEditingScheduleId] = useState(null);
    const [scheduleStatusFilter, setScheduleStatusFilter] = useState('all');
    const [schedulePage, setSchedulePage] = useState(1);
    const [viewSchedule, setViewSchedule] = useState(null);
    const [now, setNow] = useState(() => Date.now());
    const scheduleFormRef = useRef(null);

    const currentUserId = user?.id || user?.user_id;
    const loadMySchedules = async () => {
        const res = await apiFetch('/api/admin/schedules', { headers: { Authorization: `Bearer ${user?.token}` } }).catch(() => null);
        if (!res?.ok) return;
        const data = await res.json().catch(() => []);
        if (Array.isArray(data)) {
            setMySchedules(data.filter(item => String(item.user_id) === String(currentUserId)));
        }
    };
    const load = async () => {
        const headers = { Authorization: `Bearer ${user?.token}` };
        const [clinicalResponse, schedulesResponse] = await Promise.all([
            user?.role === 'super_admin' ? apiFetch('/api/admin/clinical-permissions', { headers }) : Promise.resolve(new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } })),
            apiFetch('/api/admin/schedules', { headers }).catch(() => null)
        ]);
        const [clinicalData, schedulesData] = await Promise.all([clinicalResponse.json(), schedulesResponse?.json().catch(() => [])]);
        if (!clinicalResponse.ok) throw new Error(clinicalData.error || 'Could not load clinic availability.');
        setClinicalPermissions(clinicalData);
        if (schedulesResponse?.ok && Array.isArray(schedulesData)) {
            setMySchedules(schedulesData.filter(item => String(item.user_id) === String(currentUserId)));
        }
    };

    useEffect(() => {
        const timer = setInterval(() => setNow(Date.now()), 60000);
        return () => clearInterval(timer);
    }, []);

    const submitSchedule = async (event) => {
        event.preventDefault();
        setError('');
        setMessage('');
        if (scheduleForm.weekday === '' || Number.isNaN(Number(scheduleForm.weekday))) {
            setError('Choose a day of the week for your schedule.');
            return;
        }
        if (!scheduleForm.start_time || !scheduleForm.end_time || scheduleForm.end_time <= scheduleForm.start_time) {
            setError('End time must be later than start time.');
            return;
        }
        setSaving(true);
        try {
            const response = await apiFetch(editingScheduleId ? `/api/admin/schedules/${editingScheduleId}` : '/api/admin/schedules', {
                method: editingScheduleId ? 'PUT' : 'POST',
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${user?.token}` },
                body: JSON.stringify({ weekday: Number(scheduleForm.weekday), start_time: scheduleForm.start_time, end_time: scheduleForm.end_time })
            });
            const data = await response.json().catch(() => ({}));
            if (!response.ok) throw new Error(data.error || 'Could not save the schedule.');
            setAffectedAppointments(data.affected_appointments || []);
            setScheduleForm({ weekday: '1', start_time: '', end_time: '' });
            setEditingScheduleId(null);
            setMessage(editingScheduleId ? 'Weekly schedule updated successfully.' : 'Weekly schedule added. Students can now book slots on matching dates every week.');
            await loadMySchedules();
        } catch (failure) { setError(failure.message); }
        finally { setSaving(false); }
    };

    const beginEditSchedule = (schedule) => {
        setEditingScheduleId(schedule.id);
        setViewSchedule(null);
        setScheduleForm({
            weekday: String(weekdayOfSchedule(schedule)),
            start_time: String(schedule.start_time).slice(0, 5),
            end_time: String(schedule.end_time).slice(0, 5)
        });
        setError('');
        setMessage('');
        scheduleFormRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    };

    const toggleScheduleAvailability = async (schedule) => {
        if (schedule.is_available && !window.confirm('Disable this schedule? Students will no longer see these slots.')) return;
        setError('');
        setMessage('');
        setSaving(true);
        try {
            const response = await apiFetch(`/api/admin/schedules/${schedule.id}/availability`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${user?.token}` },
                body: JSON.stringify({ is_available: !schedule.is_available })
            });
            const data = await response.json().catch(() => ({}));
            if (!response.ok) {
                setAffectedAppointments(data.affected_appointments || []);
                throw new Error(data.error || 'Could not update schedule availability.');
            }
            setMessage(data.message || 'Schedule availability updated.');
            await loadMySchedules();
        } catch (failure) { setError(failure.message); }
        finally { setSaving(false); }
    };

    const loadRef = useRef(load);
    useEffect(() => { loadRef.current = load; });

    useEffect(() => {
        let active = true;
        Promise.resolve().then(() => loadRef.current()).catch(reason => { if (active) setError(reason.message); });
        return () => { active = false; };
    }, []);

    const saveClinicalPermissions = async staff => {
        setError('');
        setMessage('');
        setSaving(true);
        try {
            const response = await apiFetch(`/api/admin/clinical-permissions/${staff.user_id}`, {
                method: 'PUT', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${user?.token}` },
                body: JSON.stringify({ can_view_records: staff.can_view_records, can_document: staff.can_document,
                    can_finalize: staff.can_finalize, reason: staff.permission_reason || '' })
            });
            const data = await response.json();
            if (!response.ok) throw new Error(data.error || 'Could not save clinical permissions.');
            setMessage(`Clinical access updated for ${staff.first_name} ${staff.last_name}.`);
            await load();
        } catch (reason) { setError(reason.message); } finally { setSaving(false); }
    };

    return <div className="dashboard-container clinic-availability-page">
        <div className="ca-header">
            <div className="ca-title-row">
                <div className="ca-title-icon"><CalendarDays size={26} /></div>
                <div>
                    <h1>Clinic Availability</h1>
                    <p>Set and manage your available clinic schedules.</p>
                </div>
            </div>
            <span className="staff-date-badge">
                <CalendarDays size={16} />
                {new Date(now).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })} · {new Date(now).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}
            </span>
        </div>
        {error && <p className="alert alert-error" role="alert">{error}</p>}
        {message && <p className="alert alert-success" role="status">{message}</p>}
        {affectedAppointments.length > 0 && <section className="section-card" aria-label="Appointments affected by schedule change">
            <h2>Appointments to review</h2>
            <p>The schedule change does not move or cancel existing appointments. Contact each student and propose another time if needed.</p>
            <div className="table-responsive"><table className="clean-table">
                <thead><tr><th>Reference</th><th>Student</th><th>Date</th><th>Time</th><th>Status</th></tr></thead>
                <tbody>{affectedAppointments.map(appointment => <tr key={appointment.id}>
                    <td>{appointment.reference_number}</td>
                    <td>{[appointment.student_first_name, appointment.student_last_name].filter(Boolean).join(' ') || 'Student account unavailable'}</td>
                    <td>{appointment.appointment_date}</td><td>{formatTime12(appointment.appointment_time)}</td><td>{appointment.status}</td>
                </tr>)}</tbody>
            </table></div>
        </section>}
        <section className="ca-card" ref={scheduleFormRef} aria-label="Add schedule">
            <h2 className="ca-section-title"><CalendarPlus size={20} /> {editingScheduleId ? 'Edit Weekly Schedule' : 'Add Weekly Schedule'}</h2>
            <p style={{ margin: 0, color: '#6b7396', fontSize: '0.9rem' }}>Your weekly schedule repeats every week until you change or deactivate it. Students see slots on matching calendar dates automatically.</p>
            <form className="ca-add-form" onSubmit={submitSchedule}>
                <div className="ca-field">
                    <label htmlFor="schedule-weekday">Day of Week</label>
                    <select id="schedule-weekday" required value={scheduleForm.weekday} onChange={event => setScheduleForm(current => ({ ...current, weekday: event.target.value }))}>
                        {WEEKDAY_OPTIONS.map(option => <option key={option.day} value={option.day}>{option.label}</option>)}
                    </select>
                </div>
                <div className="ca-field">
                    <label htmlFor="schedule-start">Start Time</label>
                    <input id="schedule-start" type="time" lang="en-US" required value={scheduleForm.start_time} onChange={event => setScheduleForm(current => ({ ...current, start_time: event.target.value }))} />
                </div>
                <div className="ca-field">
                    <label htmlFor="schedule-end">End Time</label>
                    <input id="schedule-end" type="time" lang="en-US" required value={scheduleForm.end_time} onChange={event => setScheduleForm(current => ({ ...current, end_time: event.target.value }))} />
                </div>
                <button type="submit" className="ca-add-btn" disabled={saving}>
                    <CalendarPlus size={18} /> {saving ? 'Saving…' : editingScheduleId ? 'Save Changes' : 'Add Schedule'}
                </button>
                {editingScheduleId && (
                    <button type="button" className="ca-cancel-btn" disabled={saving} onClick={() => { setEditingScheduleId(null); setScheduleForm({ weekday: '1', start_time: '', end_time: '' }); }}><X size={16} /> Cancel edit</button>
                )}
            </form>
        </section>

        <section className="ca-card" aria-label="My available schedules">
            <div className="staff-panel-head">
                <h2 className="ca-section-title"><CalendarDays size={20} /> Available Schedules</h2>
                <select className="ca-filter-select" aria-label="Filter schedules by status" value={scheduleStatusFilter} onChange={event => { setScheduleStatusFilter(event.target.value); setSchedulePage(1); }}>
                    <option value="all">All Schedules</option>
                    <option value="available">Available</option>
                    <option value="unavailable">Unavailable</option>
                </select>
            </div>
            {(() => {
                const filtered = mySchedules
                    .filter(item => scheduleStatusFilter === 'all' || (scheduleStatusFilter === 'available' ? item.is_available : !item.is_available))
                    .sort((a, b) => dayDisplayOrder(weekdayOfSchedule(a)) - dayDisplayOrder(weekdayOfSchedule(b)) || String(a.start_time).localeCompare(String(b.start_time)));
                const totalPages = Math.max(1, Math.ceil(filtered.length / 5));
                const safePage = Math.min(schedulePage, totalPages);
                const pageRows = filtered.slice((safePage - 1) * 5, safePage * 5);
                return <>
                    <div className="ca-table-wrap">
                        <table className="ca-table">
                            <thead><tr><th>Day</th><th>Time Range</th><th>Status</th><th>Actions</th></tr></thead>
                            <tbody>
                                {pageRows.length === 0 ? <tr><td colSpan="4" className="pr-empty">No schedules found. Add your first weekly schedule above.</td></tr> : pageRows.map(item => (
                                    <tr key={item.id}>
                                        <td>
                                            <span className="ca-date-cell"><CalendarDays size={15} />{DAY_NAMES[weekdayOfSchedule(item)]}</span>
                                            <div className="ca-day-sub">{item.is_recurring ? 'Every week' : String(item.available_date).slice(0, 10)}</div>
                                        </td>
                                        <td>{formatTime12(item.start_time)} – {formatTime12(item.end_time)}</td>
                                        <td>{item.is_available ? <span className="ca-status ca-status-available">● Active</span> : <span className="ca-status ca-status-unavailable">● Inactive</span>}</td>
                                        <td>
                                            <span className="ca-actions">
                                                <button type="button" className="ca-icon-btn" aria-label={`View ${DAY_NAMES[weekdayOfSchedule(item)]} schedule`} title="View" onClick={() => setViewSchedule(item)}><Eye size={16} /></button>
                                                <button type="button" className="ca-icon-btn" aria-label={`Edit ${DAY_NAMES[weekdayOfSchedule(item)]} schedule`} title="Edit" disabled={saving} onClick={() => beginEditSchedule(item)}><Pencil size={16} /></button>
                                                <button type="button" className="ca-icon-btn ca-icon-btn-danger" aria-label={item.is_available ? `Deactivate ${DAY_NAMES[weekdayOfSchedule(item)]} schedule` : `Activate ${DAY_NAMES[weekdayOfSchedule(item)]} schedule`} title={item.is_available ? 'Deactivate (no slots)' : 'Activate (bookable)'} disabled={saving} onClick={() => toggleScheduleAvailability(item)}><Power size={16} /></button>
                                            </span>
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                    <div className="ca-pagination">
                        <span>Showing {filtered.length ? (safePage - 1) * 5 + 1 : 0}–{Math.min(safePage * 5, filtered.length)} of {filtered.length} schedules</span>
                        <span className="ca-page-controls">
                            <button type="button" className="ca-page-btn" aria-label="Previous page" disabled={safePage <= 1} onClick={() => setSchedulePage(p => Math.max(p - 1, 1))}>&lt;</button>
                            {Array.from({ length: totalPages }, (_, i) => i + 1).slice(0, 7).map(page => (
                                <button type="button" key={page} className={`ca-page-btn${page === safePage ? ' ca-page-btn-active' : ''}`} onClick={() => setSchedulePage(page)}>{page}</button>
                            ))}
                            {totalPages > 7 && <span>…</span>}
                            <button type="button" className="ca-page-btn" aria-label="Next page" disabled={safePage >= totalPages} onClick={() => setSchedulePage(p => Math.min(p + 1, totalPages))}>&gt;</button>
                        </span>
                    </div>
                </>;
            })()}
        </section>

        {viewSchedule && (
            <div className="ca-modal-overlay" onClick={event => { if (event.target === event.currentTarget) setViewSchedule(null); }}>
                <div className="ca-modal" role="dialog" aria-modal="true" aria-labelledby="view-schedule-title">
                    <div className="ca-modal-head">
                        <h2 id="view-schedule-title" style={{ margin: 0, fontSize: '1.15rem' }}>Schedule Details</h2>
                        <button type="button" className="ca-modal-close" aria-label="Close schedule details" onClick={() => setViewSchedule(null)}><X size={18} /></button>
                    </div>
                    <dl className="ca-fields">
                        <div><dt>Day</dt><dd>{DAY_NAMES[weekdayOfSchedule(viewSchedule)]}{viewSchedule.is_recurring ? '' : ` · ${String(viewSchedule.available_date).slice(0, 10)}`}</dd></div>
                        <div><dt>Repeats</dt><dd>{viewSchedule.is_recurring ? 'Every week' : 'Specific date only'}</dd></div>
                        <div><dt>Time</dt><dd>{formatTime12(viewSchedule.start_time)} – {formatTime12(viewSchedule.end_time)}</dd></div>
                        <div><dt>Status</dt><dd>{viewSchedule.is_available ? 'Active' : 'Inactive'}</dd></div>
                        <div><dt>Staff</dt><dd>{`${viewSchedule.admin_first_name || ''} ${viewSchedule.admin_last_name || ''}`.trim() || 'You'}</dd></div>
                    </dl>
                    <div className="ca-modal-actions">
                        <button type="button" className="ca-add-btn" onClick={() => beginEditSchedule(viewSchedule)}>Edit Schedule</button>
                        <button type="button" className="pr-btn-secondary" onClick={() => setViewSchedule(null)}>Close</button>
                    </div>
                </div>
            </div>
        )}

        {user?.role === 'super_admin' && <section className="section-card"><h2>Clinical record access</h2>
            <p>Administrative roles do not grant clinical access. Assign access only to staff authorized by clinic policy; every change is audited.</p>
            {clinicalPermissions.length === 0 ? <p>No active clinic staff accounts.</p> : clinicalPermissions.map(staff => <fieldset key={staff.user_id} style={{ margin: '14px 0', padding: 14, border: '1px solid #e0e4f0', borderRadius: 12 }}>
                <legend>{staff.first_name} {staff.last_name} {staff.position ? `· ${staff.position}` : ''}</legend>
                {[
                    ['can_view_records', 'View clinical records'],
                    ['can_document', 'Write consultation drafts'],
                    ['can_finalize', 'Finalize and amend records']
                ].map(([key, label]) => <label key={key} style={{ display: 'block', margin: '8px 0' }}><input type="checkbox" checked={staff[key]} disabled={(key === 'can_view_records' && staff.can_document) || (key === 'can_document' && staff.can_finalize)} onChange={event => setClinicalPermissions(items => items.map(item => item.user_id === staff.user_id ? {
                    ...item,
                    [key]: event.target.checked,
                    ...(key === 'can_view_records' && !event.target.checked ? { can_document: false, can_finalize: false } : {}),
                    ...(key === 'can_document' && !event.target.checked ? { can_finalize: false } : {})
                } : item))} /> {label}</label>)}
                <label style={{ display: 'block', margin: '8px 0' }}>Reason for permission change<input maxLength={1000} value={staff.permission_reason || ''} onChange={event => setClinicalPermissions(items => items.map(item => item.user_id === staff.user_id ? { ...item, permission_reason: event.target.value } : item))} required /></label>
                <button type="button" disabled={saving} onClick={() => saveClinicalPermissions(staff)}>Save access</button>
                <small style={{ display: 'block', marginTop: 6 }}>Last updated {staff.updated_at ? new Date(staff.updated_at).toLocaleString('en-US') : 'Never'}{staff.granted_by_first_name ? ` by ${staff.granted_by_first_name} ${staff.granted_by_last_name}` : ''}</small>
            </fieldset>)}
        </section>}
            </div>;
}
