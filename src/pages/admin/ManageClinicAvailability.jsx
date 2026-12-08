import { useCallback, useContext, useEffect, useState } from 'react';
import { AuthContext } from '../../context/AuthContext';
import { apiFetch } from '../../services/api';

const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const blankException = { kind: 'break', staff_id: 'self', start_date: '', end_date: '', all_day: false, start_time: '', end_time: '', reason: '' };

export default function ManageClinicAvailability() {
    const { user } = useContext(AuthContext);
    const [hours, setHours] = useState([]);
    const [exceptions, setExceptions] = useState([]);
    const [exceptionForm, setExceptionForm] = useState(() => ({ ...blankException, staff_id: user?.role === 'super_admin' ? 'all' : 'self' }));
    const [error, setError] = useState('');
    const [message, setMessage] = useState('');
    const [affectedAppointments, setAffectedAppointments] = useState([]);
    const [attendancePolicy, setAttendancePolicy] = useState({ self_checkin_enabled: false, timezone: '', opens_minutes_before: '', closes_minutes_after: '' });
    const [consentPolicy, setConsentPolicy] = useState({ version: 1, disclaimer_text: '', required_documents: [], require_signature: false });
    const [appointmentPolicy, setAppointmentPolicy] = useState({
        pending_requests_reserve_capacity: true, pending_expiration_minutes: '',
        max_active_appointments_per_student: '', student_cancellation_deadline_hours: '',
        clinic_timezone: '', reminder_offsets_text: '', reason: ''
    });

    const load = useCallback(async () => {
        const headers = { Authorization: `Bearer ${user?.token}` };
        const [hoursResponse, exceptionResponse, attendanceResponse, policyResponse, consentResponse] = await Promise.all([
            apiFetch('/api/admin/clinic-hours', { headers }),
            apiFetch('/api/admin/schedule-exceptions', { headers }),
            apiFetch('/api/admin/attendance-policy', { headers }),
            apiFetch('/api/admin/appointment-policy', { headers }),
            apiFetch('/api/admin/appointment-consent', { headers })
        ]);
        const [hoursData, exceptionData, attendanceData, policyData, consentData] = await Promise.all([hoursResponse.json(), exceptionResponse.json(), attendanceResponse.json(), policyResponse.json(), consentResponse.json()]);
        if (!hoursResponse.ok || !exceptionResponse.ok || !attendanceResponse.ok || !policyResponse.ok || !consentResponse.ok) throw new Error(hoursData.error || exceptionData.error || attendanceData.error || policyData.error || consentData.error || 'Could not load clinic availability.');
        setHours(hoursData);
        setExceptions(exceptionData);
        setAttendancePolicy({ ...attendanceData, timezone: attendanceData.timezone || '',
            opens_minutes_before: attendanceData.opens_minutes_before ?? '', closes_minutes_after: attendanceData.closes_minutes_after ?? '' });
        setAppointmentPolicy({ ...policyData,
            pending_expiration_minutes: policyData.pending_expiration_minutes ?? '',
            max_active_appointments_per_student: policyData.max_active_appointments_per_student ?? '',
            student_cancellation_deadline_hours: policyData.student_cancellation_deadline_hours ?? '',
            clinic_timezone: policyData.clinic_timezone || '', reminder_offsets_text: (policyData.reminder_offsets_minutes || []).join(', '), reason: '' });
        setConsentPolicy({ ...consentData, documents_text: (consentData.required_documents || []).join('\n') });
    }, [user?.token]);

    useEffect(() => {
        let active = true;
        Promise.resolve().then(load).catch(reason => { if (active) setError(reason.message); });
        return () => { active = false; };
    }, [load]);

    const saveHours = async (weekday, event) => {
        const form = new FormData(event.currentTarget);
        const is_closed = form.get('is_closed') === 'on';
        setError('');
        setMessage('');
        try {
            const response = await apiFetch(`/api/admin/clinic-hours/${weekday}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${user?.token}` },
                body: JSON.stringify({ open_time: form.get('open_time') || null, close_time: form.get('close_time') || null, is_closed })
            });
            const data = await response.json();
            if (!response.ok) throw new Error(data.error || 'Could not save clinic hours.');
            setAffectedAppointments(data.affected_appointments || []);
            const affectedCount = data.affected_appointments_count ?? data.affected_appointments?.length ?? 0;
            setMessage(affectedCount
                ? `${days[weekday]} hours saved. ${affectedCount} appointment${affectedCount === 1 ? ' may' : 's may'} be affected.${user.role === 'staff' ? ' Review the list below.' : ''}`
                : `${days[weekday]} hours saved. No current appointments fall outside them.`);
            await load();
        } catch (reason) { setError(reason.message); }
    };

    const createException = async event => {
        event.preventDefault();
        setError('');
        setMessage('');
        try {
            const body = {
                ...exceptionForm,
                staff_id: user.role === 'super_admin' || exceptionForm.staff_id === 'all' ? null : user.user_id,
                end_date: exceptionForm.end_date || exceptionForm.start_date,
                start_time: exceptionForm.all_day ? null : exceptionForm.start_time,
                end_time: exceptionForm.all_day ? null : exceptionForm.end_time
            };
            delete body.all_day;
            const response = await apiFetch('/api/admin/schedule-exceptions', {
                method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${user?.token}` }, body: JSON.stringify(body)
            });
            const data = await response.json();
            if (!response.ok) throw new Error(data.error || 'Could not add schedule exception.');
            setExceptionForm({ ...blankException, staff_id: user.role === 'super_admin' ? 'all' : 'self' });
            setAffectedAppointments(data.affected_appointments || []);
            const affectedCount = data.affected_appointments_count ?? data.affected_appointments?.length ?? 0;
            setMessage(affectedCount
                ? `Schedule exception saved. ${affectedCount} appointment${affectedCount === 1 ? ' may' : 's may'} be affected.${user.role === 'staff' ? ' Review the list below.' : ''}`
                : 'Schedule exception saved. No current appointments overlap it.');
            await load();
        } catch (reason) { setError(reason.message); }
    };

    const toggleException = async exception => {
        setError('');
        try {
            const response = await apiFetch(`/api/admin/schedule-exceptions/${exception.id}`, {
                method: 'PATCH', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${user?.token}` },
                body: JSON.stringify({ is_active: !exception.is_active })
            });
            const data = await response.json();
            if (!response.ok) throw new Error(data.error || 'Could not update schedule exception.');
            await load();
        } catch (reason) { setError(reason.message); }
    };

    const saveAttendancePolicy = async event => {
        event.preventDefault();
        setError('');
        setMessage('');
        try {
            const response = await apiFetch('/api/admin/attendance-policy', {
                method: 'PUT', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${user?.token}` },
                body: JSON.stringify({
                    self_checkin_enabled: attendancePolicy.self_checkin_enabled,
                    timezone: attendancePolicy.timezone,
                    opens_minutes_before: attendancePolicy.opens_minutes_before === '' ? null : Number(attendancePolicy.opens_minutes_before),
                    closes_minutes_after: attendancePolicy.closes_minutes_after === '' ? null : Number(attendancePolicy.closes_minutes_after)
                })
            });
            const data = await response.json();
            if (!response.ok) throw new Error(data.error || 'Could not save attendance policy.');
            setAttendancePolicy({ ...data.policy, timezone: data.policy.timezone || '',
                opens_minutes_before: data.policy.opens_minutes_before ?? '', closes_minutes_after: data.policy.closes_minutes_after ?? '' });
            setMessage('Attendance policy saved and audited.');
        } catch (reason) { setError(reason.message); }
    };

    const saveAppointmentPolicy = async event => {
        event.preventDefault();
        setError('');
        setMessage('');
        const offsets = appointmentPolicy.reminder_offsets_text.split(',').map(value => value.trim()).filter(Boolean).map(Number);
        try {
            const response = await apiFetch('/api/admin/appointment-policy', {
                method: 'PUT', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${user?.token}` },
                body: JSON.stringify({
                    pending_requests_reserve_capacity: appointmentPolicy.pending_requests_reserve_capacity,
                    pending_expiration_minutes: appointmentPolicy.pending_expiration_minutes === '' ? null : Number(appointmentPolicy.pending_expiration_minutes),
                    max_active_appointments_per_student: appointmentPolicy.max_active_appointments_per_student === '' ? null : Number(appointmentPolicy.max_active_appointments_per_student),
                    student_cancellation_deadline_hours: appointmentPolicy.student_cancellation_deadline_hours === '' ? null : Number(appointmentPolicy.student_cancellation_deadline_hours),
                    clinic_timezone: appointmentPolicy.clinic_timezone || null, reminder_offsets_minutes: offsets,
                    reason: appointmentPolicy.reason
                })
            });
            const data = await response.json();
            if (!response.ok) throw new Error(data.error || 'Could not save appointment policy.');
            setMessage('Appointment policy saved and audited.');
            await load();
        } catch (reason) { setError(reason.message); }
    };

    const saveConsentPolicy = async event => {
        event.preventDefault();
        setError('');
        setMessage('');
        const required_documents = consentPolicy.documents_text.split('\n').map(document => document.trim()).filter(Boolean);
        try {
            const response = await apiFetch('/api/admin/appointment-consent', {
                method: 'PUT', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${user?.token}` },
                body: JSON.stringify({ disclaimer_text: consentPolicy.disclaimer_text, required_documents, require_signature: consentPolicy.require_signature })
            });
            const data = await response.json();
            if (!response.ok) throw new Error(data.error || 'Could not save appointment consent requirements.');
            setConsentPolicy({ ...data, documents_text: (data.required_documents || []).join('\n') });
            setMessage('Appointment disclaimer and consent requirements saved. New bookings will use version ' + data.version + '.');
        } catch (reason) { setError(reason.message); }
    };

    return <div className="dashboard-container">
        <div className="dashboard-header"><h1>Clinic Availability</h1><p>Set weekly hours and record breaks, leave, closures, or other unavailable periods.</p></div>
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
                    <td>{appointment.appointment_date}</td><td>{String(appointment.appointment_time).slice(0, 5)}</td><td>{appointment.status}</td>
                </tr>)}</tbody>
            </table></div>
        </section>}
        <section className="section-card"><h2>Weekly clinic hours</h2><p>Unconfigured weekdays do not restrict existing staff schedules.</p>
            {days.map((day, weekday) => {
                const current = hours.find(item => item.weekday === weekday) || {};
                return <form key={`${day}-${current.updated_at || 'unconfigured'}`} onSubmit={event => { event.preventDefault(); saveHours(weekday, event); }} style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'end', gap: 12, padding: '12px 0', borderBottom: '1px solid #e2e8f0' }}>
                    <strong style={{ minWidth: 110 }}>{day}</strong>
                    <label>Opens<input name="open_time" type="time" defaultValue={String(current.open_time || '').slice(0, 5)} disabled={current.is_closed} /></label>
                    <label>Closes<input name="close_time" type="time" defaultValue={String(current.close_time || '').slice(0, 5)} disabled={current.is_closed} /></label>
                    <label><input name="is_closed" type="checkbox" defaultChecked={current.is_closed || false} /> Closed</label>
                    <button type="submit">Save</button>
                </form>;
            })}
        </section>
        <section className="section-card form-card"><h2>Student self check-in policy</h2>
            <p>Self check-in stays off until the clinic approves a timezone and before/after window. Staff-assisted attendance recording remains available.</p>
            <form className="appointment-form" onSubmit={saveAttendancePolicy}>
                <label><input type="checkbox" checked={attendancePolicy.self_checkin_enabled} onChange={event => setAttendancePolicy(policy => ({ ...policy, self_checkin_enabled: event.target.checked }))} /> Enable student self check-in</label>
                {attendancePolicy.self_checkin_enabled && <>
                    <div className="form-group"><label htmlFor="attendance-timezone">Clinic timezone (IANA)</label><input id="attendance-timezone" value={attendancePolicy.timezone} onChange={event => setAttendancePolicy(policy => ({ ...policy, timezone: event.target.value }))} placeholder="e.g. Asia/Manila" required /></div>
                    <div className="form-group"><label htmlFor="checkin-before">Opens before appointment (minutes)</label><input id="checkin-before" type="number" min="0" max="1440" value={attendancePolicy.opens_minutes_before} onChange={event => setAttendancePolicy(policy => ({ ...policy, opens_minutes_before: event.target.value }))} required /></div>
                    <div className="form-group"><label htmlFor="checkin-after">Closes after appointment (minutes)</label><input id="checkin-after" type="number" min="0" max="1440" value={attendancePolicy.closes_minutes_after} onChange={event => setAttendancePolicy(policy => ({ ...policy, closes_minutes_after: event.target.value }))} required /></div>
                </>}
                <button type="submit">Save attendance policy</button>
            </form>
        </section>
        <section className="section-card form-card"><h2>Appointment disclaimer and consent</h2>
            <p>Every new booking displays this version before confirmation. Previous acknowledgment snapshots remain attached to their appointments.</p>
            <form className="appointment-form" onSubmit={saveConsentPolicy}>
                <div className="form-group"><label htmlFor="appointment-disclaimer">Disclaimer</label><textarea id="appointment-disclaimer" value={consentPolicy.disclaimer_text} onChange={event => setConsentPolicy(policy => ({ ...policy, disclaimer_text: event.target.value }))} maxLength={10000} rows={6} required /></div>
                <div className="form-group"><label htmlFor="appointment-required-documents">Required documents (one per line)</label><textarea id="appointment-required-documents" value={consentPolicy.documents_text || ''} onChange={event => setConsentPolicy(policy => ({ ...policy, documents_text: event.target.value }))} maxLength={4000} rows={4} placeholder="Student ID" /></div>
                <label><input type="checkbox" checked={consentPolicy.require_signature} onChange={event => setConsentPolicy(policy => ({ ...policy, require_signature: event.target.checked }))} /> Require the student to type their full name as a signature</label>
                <p>Current version: {consentPolicy.version}</p>
                <button type="submit">Save disclaimer and documents</button>
            </form>
        </section>
        <section className="section-card form-card"><h2>Appointment booking and reminder policy</h2>
            <p>Pending requests reserve capacity by default, matching current booking checks. Optional limits, expiration, cancellation deadlines, and in-app reminders remain unset until the clinic approves them.</p>
            <form className="appointment-form" onSubmit={saveAppointmentPolicy}>
                <label><input type="checkbox" checked={appointmentPolicy.pending_requests_reserve_capacity} onChange={event => setAppointmentPolicy(policy => ({ ...policy, pending_requests_reserve_capacity: event.target.checked }))} /> Pending requests reserve slot capacity</label>
                <div className="form-group"><label htmlFor="pending-expiration">Expire pending requests after minutes (blank disables)</label><input id="pending-expiration" type="number" min="5" max="43200" value={appointmentPolicy.pending_expiration_minutes} onChange={event => setAppointmentPolicy(policy => ({ ...policy, pending_expiration_minutes: event.target.value }))} /></div>
                <div className="form-group"><label htmlFor="student-booking-limit">Maximum active appointments per student (blank disables)</label><input id="student-booking-limit" type="number" min="1" max="100" value={appointmentPolicy.max_active_appointments_per_student} onChange={event => setAppointmentPolicy(policy => ({ ...policy, max_active_appointments_per_student: event.target.value }))} /></div>
                <div className="form-group"><label htmlFor="cancellation-deadline">Student cancellation deadline in hours (blank disables)</label><input id="cancellation-deadline" type="number" min="0" max="720" value={appointmentPolicy.student_cancellation_deadline_hours} onChange={event => setAppointmentPolicy(policy => ({ ...policy, student_cancellation_deadline_hours: event.target.value }))} /></div>
                <div className="form-group"><label htmlFor="appointment-policy-timezone">Clinic timezone for cancellation and reminder rules</label><input id="appointment-policy-timezone" value={appointmentPolicy.clinic_timezone} onChange={event => setAppointmentPolicy(policy => ({ ...policy, clinic_timezone: event.target.value }))} placeholder="e.g. Asia/Manila" /></div>
                <div className="form-group"><label htmlFor="reminder-offsets">In-app reminder offsets in minutes, comma separated (blank disables)</label><input id="reminder-offsets" value={appointmentPolicy.reminder_offsets_text} onChange={event => setAppointmentPolicy(policy => ({ ...policy, reminder_offsets_text: event.target.value }))} placeholder="e.g. 1440, 60" /></div>
                <div className="form-group"><label htmlFor="appointment-policy-reason">Reason for policy change</label><input id="appointment-policy-reason" required maxLength={1000} value={appointmentPolicy.reason} onChange={event => setAppointmentPolicy(policy => ({ ...policy, reason: event.target.value }))} /></div>
                <button type="submit">Save appointment policy</button>
            </form>
        </section>
        <section className="section-card form-card"><h2>Schedule exception</h2>
            <form className="appointment-form" onSubmit={createException}>
                <div className="form-group"><label htmlFor="exception-kind">Type</label><select id="exception-kind" value={exceptionForm.kind} onChange={event => setExceptionForm({ ...exceptionForm, kind: event.target.value })}>{['break', 'leave', 'closure', 'unavailable'].map(kind => <option key={kind} value={kind}>{kind}</option>)}</select></div>
                <div className="form-group"><label htmlFor="exception-scope">Applies to</label><select id="exception-scope" value={exceptionForm.staff_id} onChange={event => setExceptionForm({ ...exceptionForm, staff_id: event.target.value })}>{user?.role === 'staff' && <option value="self">My schedule</option>}<option value="all">Entire clinic</option></select></div>
                <div className="form-group"><label htmlFor="exception-start-date">Start date</label><input id="exception-start-date" type="date" required value={exceptionForm.start_date} onChange={event => setExceptionForm({ ...exceptionForm, start_date: event.target.value })} /></div>
                <div className="form-group"><label htmlFor="exception-end-date">End date</label><input id="exception-end-date" type="date" min={exceptionForm.start_date} value={exceptionForm.end_date} onChange={event => setExceptionForm({ ...exceptionForm, end_date: event.target.value })} /></div>
                <label><input type="checkbox" checked={exceptionForm.all_day} onChange={event => setExceptionForm({ ...exceptionForm, all_day: event.target.checked })} /> All day</label>
                {!exceptionForm.all_day && <><div className="form-group"><label htmlFor="exception-start-time">From</label><input id="exception-start-time" type="time" required value={exceptionForm.start_time} onChange={event => setExceptionForm({ ...exceptionForm, start_time: event.target.value })} /></div><div className="form-group"><label htmlFor="exception-end-time">To</label><input id="exception-end-time" type="time" required value={exceptionForm.end_time} onChange={event => setExceptionForm({ ...exceptionForm, end_time: event.target.value })} /></div></>}
                <div className="form-group"><label htmlFor="exception-reason">Reason</label><input id="exception-reason" required maxLength={500} value={exceptionForm.reason} onChange={event => setExceptionForm({ ...exceptionForm, reason: event.target.value })} /></div>
                <button type="submit">Save exception</button>
            </form>
        </section>
        <section className="section-card"><h2>Recorded exceptions</h2>{exceptions.length === 0 ? <p>No exceptions recorded.</p> : exceptions.map(exception => <article key={exception.id} style={{ display: 'flex', justifyContent: 'space-between', gap: 16, padding: '12px 0', borderBottom: '1px solid #e2e8f0' }}><div><strong>{exception.kind}</strong> · {exception.start_date}{exception.end_date !== exception.start_date ? ` – ${exception.end_date}` : ''}<p>{exception.staff_id === null ? 'Entire clinic' : `${exception.staff_first_name || ''} ${exception.staff_last_name || ''}`}: {exception.reason}</p></div><button type="button" onClick={() => toggleException(exception)}>{exception.is_active ? 'Deactivate' : 'Reactivate'}</button></article>)}</section>
    </div>;
}
