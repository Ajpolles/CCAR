import { useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Search } from 'lucide-react';
import { AuthContext } from '../../context/AuthContext';
import { apiFetch } from '../../services/api';
import AppointmentCalendar from '../../components/AppointmentCalendar';
import { addDays, getMonday, toDateKey } from '../../components/calendarUtils';

const parseMinutes = (value) => {
    const [hours, minutes] = String(value || '').slice(0, 5).split(':').map(Number);
    return (hours || 0) * 60 + (minutes || 0);
};
const formatTime = (minutes) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
const initials = (name) => String(name || '?').split(/\s+/).map(part => part.charAt(0)).slice(0, 2).join('').toUpperCase();

export default function DoctorCalendar() {
    const { user } = useContext(AuthContext);
    const navigate = useNavigate();
    const [weekStart, setWeekStart] = useState(() => getMonday(new Date()));
    const [appointments, setAppointments] = useState([]);
    const [search, setSearch] = useState('');
    const [selectedId, setSelectedId] = useState(null);
    const [reason, setReason] = useState('');
    const [busy, setBusy] = useState(false);
    const [message, setMessage] = useState('');
    const [error, setError] = useState('');

    const fetchAppointments = useCallback(async () => {
        const res = await apiFetch('/api/admin/appointments', { headers: { Authorization: `Bearer ${user?.token}` } });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'Could not load appointments.');
        setAppointments(Array.isArray(data) ? data : []);
    }, [user?.token]);

    useEffect(() => {
        let active = true;
        Promise.resolve().then(async () => {
            try { await fetchAppointments(); }
            catch (err) { if (active) setError(err.message || 'Could not load appointments.'); }
        });
        return () => { active = false; };
    }, [fetchAppointments]);

    const weekKeys = useMemo(() => Array.from({ length: 7 }, (_, i) => toDateKey(addDays(weekStart, i))), [weekStart]);

    const { eventsByDate, hourStart, hourEnd } = useMemo(() => {
        const map = new Map(weekKeys.map(key => [key, []]));
        let minHour = 8;
        let maxHour = 17;
        for (const appt of appointments) {
            const key = String(appt.appointment_date).slice(0, 10);
            if (!map.has(key)) continue;
            const start = parseMinutes(appt.appointment_time);
            const duration = Number(appt.duration_minutes) || 30;
            minHour = Math.min(minHour, Math.floor(start / 60));
            maxHour = Math.max(maxHour, Math.ceil((start + duration) / 60));
            const urgent = appt.additional_information?.urgency === 'urgent';
            const isAdvance = appt.additional_information?.request_kind === 'advance';
            map.get(key).push({
                key: `appt-${appt.id}`,
                title: appt.student_name || 'Student',
                timeLabel: `${formatTime(start)}–${formatTime(start + duration)}`,
                subtitle: [appt.appointment_type_name, isAdvance ? 'Advance request' : null, urgent ? 'URGENT' : null].filter(Boolean).join(' · '),
                startMinutes: start, durationMinutes: duration,
                state: isAdvance ? 'advance' : String(appt.status || 'pending').toLowerCase(),
                urgent,
                onClick: () => { setSelectedId(appt.id); setReason(''); setMessage(''); setError(''); }
            });
        }
        return { eventsByDate: map, hourStart: Math.max(0, minHour), hourEnd: Math.min(24, Math.max(minHour + 4, maxHour)) };
    }, [appointments, weekKeys]);

    const visibleList = useMemo(() => {
        const q = search.trim().toLowerCase();
        return [...appointments]
            .filter(appt => !q || `${appt.student_name} ${appt.school_id} ${appt.reason} ${appt.appointment_type_name}`.toLowerCase().includes(q))
            .sort((a, b) => String(a.appointment_date).localeCompare(String(b.appointment_date)) || String(a.appointment_time).localeCompare(String(b.appointment_time)))
            .slice(0, 40);
    }, [appointments, search]);

    const selected = appointments.find(appt => appt.id === selectedId) || null;

    const act = async (status, actionReason) => {
        if (!selected) return;
        setBusy(true); setMessage(''); setError('');
        try {
            const res = await apiFetch(`/api/admin/appointments/${selected.id}/status`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${user?.token}` },
                body: JSON.stringify({ status, ...(actionReason ? { reason: actionReason } : {}) })
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data.error || 'Could not update the appointment.');
            setMessage(`Appointment ${status === 'confirmed' ? 'accepted' : 'refused'}. The student has been notified.`);
            setReason('');
            await fetchAppointments();
        } catch (err) {
            setError(err.message || 'Could not update the appointment.');
        } finally { setBusy(false); }
    };

    const leftPanel = (
        <div className="cc-panel">
            <div className="cc-search">
                <Search size={16} />
                <input aria-label="Search students or appointments" placeholder="Search students" value={search} onChange={event => setSearch(event.target.value)} />
            </div>
            {error && <p role="alert" style={{ color: '#b91c1c', padding: '0 10px' }}>{error}</p>}
            {message && <p role="status" style={{ color: '#166534', padding: '0 10px' }}>{message}</p>}
            {visibleList.length === 0 && !error && <p className="cc-empty">No appointments match your search.</p>}
            {visibleList.map(appt => (
                <button
                    type="button"
                    key={appt.id}
                    className={`cc-person${appt.id === selectedId ? ' cc-person-selected' : ''}`}
                    onClick={() => { setSelectedId(appt.id); setReason(''); setMessage(''); setError(''); }}
                >
                    <span className="cc-avatar">{initials(appt.student_name)}</span>
                    <span>
                        <span className="cc-person-name">{appt.student_name || 'Student'}{appt.additional_information?.urgency === 'urgent' ? ' · URGENT' : ''}</span>
                        <br />
                        <span className="cc-person-sub">{String(appt.appointment_date).slice(0, 10)} · {String(appt.appointment_time).slice(0, 5)} · {appt.appointment_type_name || 'Clinic appointment'}</span>
                    </span>
                </button>
            ))}
            {selected && (
                <div className="cc-detail">
                    <strong>{selected.student_name}</strong>
                    <span>{selected.appointment_type_name || 'Clinic appointment'} · {String(selected.appointment_date).slice(0, 10)} at {String(selected.appointment_time).slice(0, 5)}</span>
                    <span>Status: {String(selected.status || '').replace(/_/g, ' ')}{selected.additional_information?.request_kind === 'advance' ? ' · Advance request' : ''}</span>
                    {selected.reason && <span>Reason: {selected.reason}</span>}
                    <span>{selected.school_id || ''}{selected.course ? ` · ${selected.course}` : ''}</span>
                    {String(selected.status).toLowerCase() === 'pending' && <>
                        {selected.additional_information?.request_kind === 'advance' && <span>Advance request: assign a schedule from Appointments to accept directly, or propose an alternative there.</span>}
                        <label htmlFor="doctor-calendar-refusal-reason">Refusal reason
                            <textarea id="doctor-calendar-refusal-reason" value={reason} onChange={event => setReason(event.target.value)} maxLength={1000} rows={2} style={{ width: '100%', marginTop: 4 }} />
                        </label>
                        <div className="cc-detail-actions">
                            <button type="button" className="submit-btn" disabled={busy || selected.additional_information?.request_kind === 'advance'} onClick={() => act('confirmed')}>{busy ? 'Saving…' : 'Accept'}</button>
                            <button type="button" className="action-view-btn" disabled={busy || !reason.trim()} onClick={() => act('rejected', reason.trim())}>Refuse</button>
                        </div>
                    </>}
                    <button type="button" className="action-view-btn" onClick={() => navigate('/admin/appointments')}>Open full review in Appointments</button>
                </div>
            )}
        </div>
    );

    const legend = (
        <span className="cc-legend">
            <span><i className="cc-dot" style={{ background: '#f7e3ac' }} /> Pending</span>
            <span><i className="cc-dot" style={{ background: '#dbe7fd' }} /> Confirmed</span>
            <span><i className="cc-dot" style={{ background: '#e9d4fa' }} /> Advance</span>
            <span><i className="cc-dot" style={{ background: '#f8b4b4' }} /> Urgent</span>
        </span>
    );

    return (
        <AppointmentCalendar
            title="Appointments"
            weekStart={weekStart}
            onPrevWeek={() => setWeekStart(current => addDays(current, -7))}
            onNextWeek={() => setWeekStart(current => addDays(current, 7))}
            hourStart={hourStart}
            hourEnd={hourEnd}
            eventsByDate={eventsByDate}
            leftPanel={leftPanel}
            legend={legend}
        />
    );
}
