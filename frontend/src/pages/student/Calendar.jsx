import { useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { CalendarDays, Clock3, HeartPulse, MapPin, X } from 'lucide-react';
import { AuthContext } from '../../context/AuthContext';
import { apiFetch } from '../../services/api';
import { formatStatusLabel } from '../../utils/statusLabel';
import { formatMinutes12, formatTime12 } from '../../utils/timeFormat';
import AppointmentCalendar from '../../components/AppointmentCalendar';
import AppointmentStepper from '../../components/AppointmentStepper';
import { addDays, getMonday, toDateKey } from '../../components/calendarUtils';

const parseMinutes = (value) => {
    const [hours, minutes] = String(value || '').slice(0, 5).split(':').map(Number);
    return (hours || 0) * 60 + (minutes || 0);
};
const initials = (first, last) => `${(first || '').charAt(0)}${(last || '').charAt(0)}`.toUpperCase() || '?';
const formatTime = (minutes) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

export default function StudentCalendar() {
    const { user } = useContext(AuthContext);
    const navigate = useNavigate();
    const [weekStart, setWeekStart] = useState(() => getMonday(new Date()));
    const [schedules, setSchedules] = useState([]);
    const [appointments, setAppointments] = useState([]);
    const [selectedDoctorId, setSelectedDoctorId] = useState(null);
    const [error, setError] = useState('');
    const [types, setTypes] = useState([]);
    const [selectedAppt, setSelectedAppt] = useState(null);
    const [details, setDetails] = useState(null);
    const [detailsLoading, setDetailsLoading] = useState(false);
    const [detailsError, setDetailsError] = useState('');
    const [actionMessage, setActionMessage] = useState('');
    const [busyAction, setBusyAction] = useState('');
    const [showReschedule, setShowReschedule] = useState(false);
    const [informationResponses, setInformationResponses] = useState({});
    const [rescheduleForm, setRescheduleForm] = useState({ schedule_id: '', appointment_date: '', appointment_time: '', reason: '' });

    useEffect(() => {
        let active = true;
        Promise.resolve().then(async () => {
            try {
                const headers = { Authorization: `Bearer ${user?.token}` };
                const [schedulesRes, appointmentsRes, typesRes] = await Promise.all([
                    apiFetch('/api/schedules', { headers }),
                    apiFetch('/api/appointments', { headers }),
                    apiFetch('/api/appointment-types', { headers })
                ]);
                const schedulesData = await schedulesRes.json().catch(() => ({}));
                const appointmentsData = await appointmentsRes.json().catch(() => ({}));
                const typesData = await typesRes.json().catch(() => ({}));
                if (!schedulesRes.ok) throw new Error(schedulesData.error || 'Could not load clinic schedules.');
                if (!appointmentsRes.ok) throw new Error(appointmentsData.error || 'Could not load your appointments.');
                if (!active) return;
                const scheduleRows = Array.isArray(schedulesData) ? schedulesData : [];
                setSchedules(scheduleRows);
                setAppointments(Array.isArray(appointmentsData) ? appointmentsData : []);
                setTypes(Array.isArray(typesData) ? typesData : []);
                setSelectedDoctorId(current => current ?? scheduleRows[0]?.user_id ?? null);
            } catch (err) {
                if (active) setError(err.message || 'Could not load the calendar.');
            }
        });
        return () => { active = false; };
    }, [user?.token]);

    const refreshAppointments = useCallback(async () => {
        const res = await apiFetch('/api/appointments', { headers: { Authorization: `Bearer ${user?.token}` } });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'Could not reload your appointments.');
        if (Array.isArray(data)) {
            setAppointments(data);
            setSelectedAppt(current => (current ? data.find(item => item.id === current.id) || current : current));
        }
    }, [user?.token]);

    const loadDetails = useCallback(async (appointmentId) => {
        const headers = { Authorization: `Bearer ${user?.token}` };
        const [historyRes, proposalsRes, consentRes, attendanceRes, policyRes, recordsRes, infoRes, rescheduleRes] = await Promise.all([
            apiFetch(`/api/appointments/${appointmentId}/history`, { headers }),
            apiFetch(`/api/appointments/${appointmentId}/schedule-proposals`, { headers }),
            apiFetch(`/api/appointments/${appointmentId}/consent`, { headers }),
            apiFetch(`/api/appointments/${appointmentId}/attendance`, { headers }),
            apiFetch('/api/attendance-policy', { headers }),
            apiFetch('/api/student/records', { headers }),
            apiFetch(`/api/appointments/${appointmentId}/information-requests`, { headers }),
            apiFetch(`/api/appointments/${appointmentId}/reschedule-requests`, { headers })
        ]);
        const read = async (res, fallback) => (res.ok ? res.json().catch(() => fallback) : fallback);
        const [history, proposals, consent, attendance, policy, records, informationRequests, rescheduleRequests] = await Promise.all([
            read(historyRes, []), read(proposalsRes, []), read(consentRes, null),
            read(attendanceRes, null), read(policyRes, { self_checkin_enabled: false }), read(recordsRes, []),
            read(infoRes, []), read(rescheduleRes, [])
        ]);
        return {
            history: Array.isArray(history) ? history : [],
            proposals: Array.isArray(proposals) ? proposals : [],
            informationRequests: Array.isArray(informationRequests) ? informationRequests : [],
            rescheduleRequests: Array.isArray(rescheduleRequests) ? rescheduleRequests : [],
            consent, attendance, policy,
            record: (Array.isArray(records) ? records : []).find(item => item.appointment_id === appointmentId) || null
        };
    }, [user?.token]);

    const selectedAppointmentId = selectedAppt?.id || null;
    useEffect(() => {
        let active = true;
        Promise.resolve().then(async () => {
            if (!selectedAppointmentId) { if (active) setDetails(null); return; }
            setDetailsLoading(true);
            setDetailsError('');
            setShowReschedule(false);
            try {
                const data = await loadDetails(selectedAppointmentId);
                if (active) setDetails(data);
            } catch (err) {
                if (active) setDetailsError(err.message || 'Could not load appointment details.');
            } finally {
                if (active) setDetailsLoading(false);
            }
        });
        return () => { active = false; };
    }, [selectedAppointmentId, loadDetails]);

    useEffect(() => {
        if (!selectedAppt) return;
        const onKey = (event) => { if (event.key === 'Escape') setSelectedAppt(null); };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [selectedAppt]);

    const doctors = useMemo(() => {
        const byId = new Map();
        for (const schedule of schedules) {
            if (!byId.has(schedule.user_id)) {
                byId.set(schedule.user_id, {
                    userId: schedule.user_id,
                    name: `${schedule.admin_first_name || ''} ${schedule.admin_last_name || ''}`.trim() || 'Clinic staff',
                    firstName: schedule.admin_first_name, lastName: schedule.admin_last_name,
                    specialization: schedule.admin_position || 'Clinic Staff'
                });
            }
        }
        return [...byId.values()];
    }, [schedules]);

    const visibleDoctors = doctors;

    const weekKeys = useMemo(() => Array.from({ length: 7 }, (_, i) => toDateKey(addDays(weekStart, i))), [weekStart]);

    const { eventsByDate, hourStart, hourEnd } = useMemo(() => {
        const map = new Map(weekKeys.map(key => [key, []]));
        let minHour = 8;
        let maxHour = 17;
        const consider = (minutes) => {
            minHour = Math.min(minHour, Math.floor(minutes / 60));
            maxHour = Math.max(maxHour, Math.ceil((minutes + 30) / 60));
        };
        // Available hourly blocks for the selected doctor (own appointments overlay individually below).
        for (const schedule of schedules) {
            if (selectedDoctorId !== null && schedule.user_id !== selectedDoctorId) continue;
            // Legacy rows land on their one date; recurring weekly templates
            // land on every visible date with a matching weekday.
            const keys = schedule.is_recurring
                ? weekKeys.filter(key => new Date(`${key}T00:00:00`).getDay() === Number(schedule.weekday))
                : [String(schedule.available_date || '').slice(0, 10)];
            const start = parseMinutes(schedule.start_time);
            const end = parseMinutes(schedule.end_time);
            for (const key of keys) {
                if (!map.has(key)) continue;
                consider(start); consider(Math.max(start, end - 30));
                for (let t = start; t + 60 <= end; t += 60) {
                    map.get(key).push({
                        key: `slot-${schedule.id}-${key}-${t}`,
                        title: 'Available',
                        timeLabel: `${formatMinutes12(t)}–${formatMinutes12(t + 60)}`,
                        subtitle: `${schedule.admin_first_name || ''} ${schedule.admin_last_name || ''}`.trim(),
                        startMinutes: t, durationMinutes: 60, state: 'available',
                        onClick: () => navigate(`/student/appointments?schedule_id=${schedule.id}&date=${key}&time=${formatTime(t)}&tab=book`)
                    });
                }
                if (end > start && (end - start) % 60 !== 0) {
                    const t = end - 30;
                    if (t >= start) map.get(key).push({
                        key: `slot-${schedule.id}-${key}-${t}`, title: 'Available', timeLabel: `${formatMinutes12(t)}–${formatMinutes12(end)}`,
                        subtitle: '', startMinutes: t, durationMinutes: 30, state: 'available',
                        onClick: () => navigate(`/student/appointments?schedule_id=${schedule.id}&date=${key}&time=${formatTime(t)}&tab=book`)
                    });
                }
            }
        }
        // The student's own appointments (never anyone else's).
        for (const appt of appointments) {
            const key = String(appt.appointment_date).slice(0, 10);
            if (!map.has(key)) continue;
            const start = parseMinutes(appt.appointment_time);
            const duration = Number(types.find(type => String(type.id) === String(appt.appointment_type_id))?.duration_minutes) || 30;
            consider(start);
            const isAdvance = appt.additional_information?.request_kind === 'advance';
            map.get(key).push({
                key: `own-${appt.id}`,
                title: appt.appointment_type_name || 'Clinic appointment',
                timeLabel: `${formatMinutes12(start)}–${formatMinutes12(start + duration)}`,
                subtitle: isAdvance ? `Advance request · ${appt.status}` : String(appt.status || ''),
                startMinutes: start, durationMinutes: duration,
                state: isAdvance ? 'advance' : (String(appt.status).toLowerCase() === 'pending' ? 'pending' : String(appt.status).toLowerCase()),
                onClick: () => setSelectedAppt(appt)
            });
        }
        return { eventsByDate: map, hourStart: Math.max(0, minHour), hourEnd: Math.min(24, Math.max(minHour + 4, maxHour)) };
    }, [schedules, appointments, types, selectedDoctorId, weekKeys, navigate]);

    const legend = (
        <span className="cc-legend">
            <span><i className="cc-dot" style={{ background: '#bfe6cd' }} /> Available</span>
            <span><i className="cc-dot" style={{ background: '#f7e3ac' }} /> Pending</span>
            <span><i className="cc-dot" style={{ background: '#dbe7fd' }} /> Confirmed / mine</span>
            <span><i className="cc-dot" style={{ background: '#e9d4fa' }} /> Advance request</span>
        </span>
    );

    const leftPanel = (
        <div className="cc-panel">
            {error && <p role="alert" style={{ color: '#b91c1c', padding: '0 10px' }}>{error}</p>}
            {visibleDoctors.length === 0 && !error && <p className="cc-empty">No clinic schedules are published yet. You can still submit an advance appointment request from the booking page.</p>}
            {visibleDoctors.map(doctor => (
                <button
                    type="button"
                    key={doctor.userId}
                    className={`cc-person${doctor.userId === selectedDoctorId ? ' cc-person-selected' : ''}`}
                    onClick={() => setSelectedDoctorId(doctor.userId)}
                >
                    <span className="cc-avatar">{initials(doctor.firstName, doctor.lastName)}</span>
                    <span>
                        <span className="cc-person-name">{doctor.name}</span>
                        <br />
                        <span className="cc-person-sub">{doctor.specialization}</span>
                    </span>
                </button>
            ))}

        </div>
    );

    const runAction = async (label, action) => {
        setBusyAction(label);
        setDetailsError('');
        setActionMessage('');
        try {
            const message = await action();
            if (message) setActionMessage(message);
            await refreshAppointments();
            if (selectedAppt) setDetails(await loadDetails(selectedAppt.id));
        } catch (err) {
            setDetailsError(err.message || 'Something went wrong. Please try again.');
        } finally {
            setBusyAction('');
        }
    };

    const cancelAppointment = () => runAction('cancel', async () => {
        if (!window.confirm('Cancel this appointment? This cannot be undone.')) return null;
        const res = await apiFetch(`/api/appointments/${selectedAppt.id}/cancel`, {
            method: 'PATCH', headers: { Authorization: `Bearer ${user?.token}` }
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'Could not cancel the appointment.');
        setSelectedAppt(null);
        return 'Appointment cancelled.';
    });

    const respondToProposal = (proposalId, decision) => runAction(`proposal-${proposalId}`, async () => {
        const res = await apiFetch(`/api/appointments/${selectedAppt.id}/schedule-proposals/${proposalId}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${user?.token}` },
            body: JSON.stringify({ decision })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'Could not respond to the proposed schedule.');
        return decision === 'accepted' ? 'Proposed schedule accepted. The clinic will confirm it next.' : 'Proposed schedule declined.';
    });

    const submitReschedule = (event) => {
        event.preventDefault();
        runAction('reschedule', async () => {
            const chosen = schedules.find(item => String(item.id) === rescheduleForm.schedule_id);
            const requestedDate = chosen?.is_recurring ? rescheduleForm.appointment_date : String(chosen?.available_date || '').slice(0, 10);
            if (!requestedDate) throw new Error('Choose a date for the weekly schedule.');
            const res = await apiFetch(`/api/appointments/${selectedAppt.id}/reschedule-requests`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${user?.token}` },
                body: JSON.stringify({ schedule_id: rescheduleForm.schedule_id, appointment_time: rescheduleForm.appointment_time, reason: rescheduleForm.reason, appointment_date: requestedDate })
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data.error || 'Could not submit the reschedule request.');
            setShowReschedule(false);
            return data.message || 'Reschedule request sent to the clinic.';
        });
    };

    const respondToInformationRequest = (requestId) => runAction(`info-${requestId}`, async () => {
        const responseText = informationResponses[requestId] || '';
        const res = await apiFetch(`/api/appointments/${selectedAppt.id}/information-requests/${requestId}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${user?.token}` },
            body: JSON.stringify({ response: responseText })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'Could not send your response.');
        return 'Your response was sent to the clinic.';
    });

    const withdrawRescheduleRequest = (requestId) => runAction(`withdraw-${requestId}`, async () => {
        const res = await apiFetch(`/api/appointments/${selectedAppt.id}/reschedule-requests/${requestId}/cancel`, {
            method: 'PATCH', headers: { Authorization: `Bearer ${user?.token}` }
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'Could not withdraw the reschedule request.');
        return 'Reschedule request withdrawn.';
    });

    const checkIn = () => runAction('check-in', async () => {
        const res = await apiFetch(`/api/appointments/${selectedAppt.id}/check-in`, {
            method: 'POST', headers: { Authorization: `Bearer ${user?.token}` }
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'Could not check in.');
        return 'You are checked in. Please wait for the clinic to call you.';
    });

    const status = String(selectedAppt?.status || '').toLowerCase();
    const selectedType = types.find(type => String(type.id) === String(selectedAppt?.appointment_type_id));
    const selectedDuration = Number(selectedType?.duration_minutes) || 30;
    const selectedStart = parseMinutes(selectedAppt?.appointment_time);
    const refusalEvent = [...(details?.history || [])].reverse().find(item => item.new_status === 'rejected');
    const cancellationEvent = [...(details?.history || [])].reverse().find(item => item.new_status === 'cancelled');
    const pendingProposal = details?.proposals?.find(item => item.status === 'pending') || null;
    const isAdvanceSelected = selectedAppt?.additional_information?.request_kind === 'advance';
    const extraFields = Object.entries(selectedAppt?.additional_information || {})
        .filter(([key]) => !['request_kind', 'preferred_time', 'preferred_end_time', 'alternative_date', 'alternative_time'].includes(key));

    return (
        <>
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
        {selectedAppt && (
            <div className="cc-modal-overlay" onClick={event => { if (event.target === event.currentTarget) setSelectedAppt(null); }}>
                <div className="cc-modal appt-details-modal" role="dialog" aria-modal="true" aria-labelledby="calendar-appt-title">
                    <div className="cc-modal-head appt-details-head">
                        <span className="appt-details-logo" aria-hidden="true"><HeartPulse size={22} /></span>
                        <h2 id="calendar-appt-title">Appointment Details</h2>
                        <button type="button" className="cc-navbtn" onClick={() => setSelectedAppt(null)} aria-label="Close appointment details"><X size={18} /></button>
                    </div>
                    <div className="cc-modal-body">
                        {actionMessage && <p role="status" className="cc-modal-success">{actionMessage}</p>}
                        {detailsError && <p role="alert" className="cc-modal-error">{detailsError}</p>}
                        {detailsLoading && <p role="status">Loading appointment details…</p>}
                        <div className="appt-chips">
                            <span className="appt-chip appt-chip-id">Appointment ID: #{selectedAppt.reference_number || '—'}</span>
                            <span className={`appt-chip appt-chip-status ${status === 'checked_in' || status === 'late' || status === 'pending' ? 'is-amber' : status === 'confirmed' ? 'is-blue' : status === 'completed' ? 'is-green' : status === 'in_consultation' ? 'is-purple' : 'is-red'}`}>{formatStatusLabel(selectedAppt.status)}</span>
                            <span className="appt-chip">{selectedAppt.appointment_type_name || 'Clinic appointment'}</span>
                            {isAdvanceSelected && <span className="appt-chip appt-chip-status is-amber">Advance request</span>}
                        </div>
                        <div className="appt-info-box">
                            <span><CalendarDays size={17} /> {new Date(`${String(selectedAppt.appointment_date).slice(0, 10)}T00:00:00`).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })}</span>
                            <span><Clock3 size={17} /> {formatMinutes12(selectedStart)} – {formatMinutes12(selectedStart + selectedDuration)} ({selectedDuration} minutes)</span>
                            <span><MapPin size={17} /> Campus Health Center{selectedAppt.admin_position ? ` · ${selectedAppt.admin_position}` : ''}</span>
                        </div>
                        <div className="appt-people">
                            <div>
                                <h3>Healthcare Provider</h3>
                                <div className="appt-person">
                                    <span className="appt-person-avatar">{initials(selectedAppt.admin_first_name, selectedAppt.admin_last_name)}</span>
                                    <span>
                                        <span className="appt-person-name">{`${selectedAppt.admin_first_name || ''} ${selectedAppt.admin_last_name || ''}`.trim() || 'Clinic staff to be assigned'}</span>
                                        <br /><span className="appt-person-sub">{selectedAppt.admin_position || selectedAppt.appointment_type_name || 'Campus Clinic'}</span>
                                    </span>
                                </div>
                            </div>
                            <div>
                                <h3>Patient Details</h3>
                                <div className="appt-person">
                                    <span className="appt-person-avatar">{initials(user?.name?.split(' ')[0], user?.name?.split(' ').slice(1).join(' '))}</span>
                                    <span>
                                        <span className="appt-person-name">{user?.name || 'Student'}</span>
                                        <br /><span className="appt-person-sub">Student ID: #{user?.student_number || '—'}</span>
                                    </span>
                                </div>
                            </div>
                        </div>
                        <div className="appt-reason">
                            <h3>Reason for Visit</h3>
                            <p>{selectedAppt.reason || '—'}</p>
                        </div>
                        <AppointmentStepper status={status} attendanceStatus={details?.attendance?.status} />
                        <dl className="cc-fields">
                            {extraFields.map(([key, value]) => (
                                <div key={key}><dt>{key.replace(/_/g, ' ')}</dt><dd>{String(value)}</dd></div>
                            ))}
                            {isAdvanceSelected && <>
                                {selectedAppt.additional_information.preferred_end_time && <div><dt>Preferred time range</dt><dd>{formatMinutes12(selectedStart)}–{formatTime12(selectedAppt.additional_information.preferred_end_time)}</dd></div>}
                                {selectedAppt.additional_information.alternative_date && <div><dt>Alternative preference</dt><dd>{selectedAppt.additional_information.alternative_date}{selectedAppt.additional_information.alternative_time ? ` at ${formatTime12(selectedAppt.additional_information.alternative_time)}` : ''}</dd></div>}
                            </>}
                            <div><dt>Consent</dt><dd>{details?.consent?.acknowledged
                                ? `Acknowledged (policy version ${details.consent.policy_version}${details.consent.has_signature ? ', signed' : ''})`
                                : 'No consent acknowledgment recorded.'}</dd></div>
                        </dl>

                        {status === 'pending' && <p className="cc-modal-note">This request is awaiting clinic staff review. It is not confirmed yet.</p>}
                        {status === 'confirmed' && <p className="cc-modal-note">Confirmed for {String(selectedAppt.appointment_date).slice(0, 10)} at {formatMinutes12(selectedStart)}.{selectedType?.description ? ` ${selectedType.description}` : ' Please arrive a few minutes early and bring any required documents.'}</p>}
                        {status === 'rejected' && <p className="cc-modal-error">This request was refused.{refusalEvent?.reason ? ` Reason: ${refusalEvent.reason}` : ''}</p>}
                        {status === 'cancelled' && <p className="cc-modal-note">This appointment was cancelled.{cancellationEvent?.reason ? ` Reason: ${cancellationEvent.reason}` : ''}</p>}
                        {['checked_in', 'late'].includes(String(details?.attendance?.status || '')) && <p className="cc-modal-note">You are checked in. Please wait for the clinic to call you.</p>}
                        {status === 'in_consultation' && <p className="cc-modal-note">Your consultation is in progress.</p>}
                        {status === 'completed' && details?.record && (
                            <div className="cc-modal-record">
                                <strong>Consultation summary</strong>
                                {details.record.diagnosis && <p>Diagnosis: {details.record.diagnosis}</p>}
                                {details.record.clinical_assessment && <p>Assessment: {details.record.clinical_assessment}</p>}
                                {details.record.instructions && <p>Instructions: {details.record.instructions}</p>}
                                {details.record.follow_up_recommendation && <p>Follow-up: {details.record.follow_up_recommendation}</p>}
                                <div className="cc-detail-actions">
                                    <button type="button" className="action-view-btn" onClick={() => navigate(`/student/records?appointment_id=${selectedAppt.id}`)}>View record</button>
                                </div>
                            </div>
                        )}

                        {pendingProposal && (
                            <div className="cc-modal-record">
                                <strong>Clinic proposed another time</strong>
                                <p>{String(pendingProposal.proposed_date).slice(0, 10)} at {formatTime12(pendingProposal.proposed_time)}{pendingProposal.message ? ` — ${pendingProposal.message}` : ''}</p>
                                <div className="cc-detail-actions">
                                    <button type="button" className="submit-btn" disabled={busyAction === `proposal-${pendingProposal.id}`} onClick={() => respondToProposal(pendingProposal.id, 'accepted')}>Accept proposed time</button>
                                    <button type="button" className="action-view-btn" disabled={busyAction === `proposal-${pendingProposal.id}`} onClick={() => respondToProposal(pendingProposal.id, 'rejected')}>Decline</button>
                                </div>
                            </div>
                        )}

                        {details?.informationRequests?.length > 0 && (
                            <div className="cc-modal-record">
                                <strong>Clinic information requests</strong>
                                {details.informationRequests.map(item => (
                                    <div key={item.id} style={{ borderTop: '1px solid #e2e8f0', paddingTop: 8, marginTop: 8 }}>
                                        <p style={{ margin: 0, whiteSpace: 'pre-wrap' }}><strong>Question:</strong> {item.question}</p>
                                        {item.response ? <p style={{ margin: '6px 0 0', whiteSpace: 'pre-wrap' }}><strong>Your response:</strong> {item.response}</p> : (
                                            <form onSubmit={event => { event.preventDefault(); respondToInformationRequest(item.id); }} style={{ display: 'grid', gap: 6, marginTop: 8 }}>
                                                <label htmlFor={`calendar-info-response-${item.id}`}>Your response</label>
                                                <textarea id={`calendar-info-response-${item.id}`} value={informationResponses[item.id] || ''} onChange={event => setInformationResponses(values => ({ ...values, [item.id]: event.target.value }))} maxLength={2000} rows={3} required />
                                                <button type="submit" className="submit-btn" disabled={busyAction === `info-${item.id}` || !(informationResponses[item.id] || '').trim()}>{busyAction === `info-${item.id}` ? 'Sending…' : 'Send response'}</button>
                                            </form>
                                        )}
                                    </div>
                                ))}
                            </div>
                        )}

                        {details?.rescheduleRequests?.filter(item => item.status === 'pending').map(item => (
                            <div key={item.id} className="cc-modal-record">
                                <strong>Pending reschedule request</strong>
                                <p style={{ margin: 0 }}>Requested: {String(item.requested_date).slice(0, 10)} at {formatTime12(item.requested_time)}{item.student_reason ? ` — ${item.student_reason}` : ''}</p>
                                <div className="cc-detail-actions">
                                    <button type="button" className="action-view-btn" disabled={busyAction === `withdraw-${item.id}`} onClick={() => withdrawRescheduleRequest(item.id)}>{busyAction === `withdraw-${item.id}` ? 'Withdrawing…' : 'Withdraw request'}</button>
                                </div>
                            </div>
                        ))}

                        {showReschedule ? (
                            <form onSubmit={submitReschedule} className="cc-modal-record">
                                <strong>Request a new appointment time</strong>
                                <p>Your current appointment stays in place until the clinic reviews this request. The new time is not reserved while it is pending.</p>
                                <label>Available clinic schedule
                                    <select required value={rescheduleForm.schedule_id} onChange={event => setRescheduleForm(current => ({ ...current, schedule_id: event.target.value }))}>
                                        <option value="">Choose a schedule</option>
                                        {schedules.map(item => <option key={item.id} value={item.id}>{item.is_recurring ? `${['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][Number(item.weekday)]}s (weekly)` : String(item.available_date).slice(0, 10)} · {formatTime12(item.start_time)}–{formatTime12(item.end_time)} · {item.admin_first_name} {item.admin_last_name}</option>)}
                                    </select>
                                </label>
                                {schedules.find(item => String(item.id) === rescheduleForm.schedule_id)?.is_recurring && (
                                    <label>Preferred date
                                        <input type="date" required value={rescheduleForm.appointment_date} onChange={event => setRescheduleForm(current => ({ ...current, appointment_date: event.target.value }))} />
                                    </label>
                                )}
                                <label>Preferred time
                                    <input type="time" lang="en-US" required value={rescheduleForm.appointment_time} onChange={event => setRescheduleForm(current => ({ ...current, appointment_time: event.target.value }))} />
                                </label>
                                <label>Reason for your request
                                    <textarea required maxLength={1000} rows={3} value={rescheduleForm.reason} onChange={event => setRescheduleForm(current => ({ ...current, reason: event.target.value }))} />
                                </label>
                                <div className="cc-detail-actions">
                                    <button type="submit" className="submit-btn" disabled={busyAction === 'reschedule'}>{busyAction === 'reschedule' ? 'Sending…' : 'Send request'}</button>
                                    <button type="button" className="action-view-btn" onClick={() => setShowReschedule(false)}>Keep current appointment</button>
                                </div>
                            </form>
                        ) : (
                            <div className="cc-detail-actions">
                                {status === 'confirmed' && details?.policy?.self_checkin_enabled && !details?.attendance && (
                                    <button type="button" className="submit-btn" disabled={busyAction === 'check-in'} onClick={checkIn}>{busyAction === 'check-in' ? 'Checking in…' : 'Check in'}</button>
                                )}
                                {['pending', 'confirmed'].includes(status) && (
                                    <button type="button" className="action-view-btn" onClick={() => { setShowReschedule(true); setRescheduleForm({ schedule_id: '', appointment_date: '', appointment_time: '', reason: '' }); }}>Request reschedule</button>
                                )}
                                {['pending', 'confirmed'].includes(status) && (
                                    <button type="button" className="action-view-btn" disabled={busyAction === 'cancel'} onClick={cancelAppointment} style={{ background: '#fee2e2', color: '#dc2626', borderColor: '#fecaca' }}>{busyAction === 'cancel' ? 'Cancelling…' : 'Cancel appointment'}</button>
                                )}
                            </div>
                        )}

                        {details?.history?.length > 0 && (
                            <div className="cc-modal-record">
                                <strong>Appointment history</strong>
                                {details.history.map(item => (
                                    <p key={item.id} style={{ margin: '6px 0 0' }}>
                                        {item.previous_status ? `${formatStatusLabel(item.previous_status)} → ` : ''}{formatStatusLabel(item.new_status)}
                                        {item.reason ? ` — ${item.reason}` : ''} <small>({item.created_at ? new Date(item.created_at).toLocaleString('en-US') : ''})</small>
                                    </p>
                                ))}
                            </div>
                        )}
                    </div>
                    <div className="appt-modal-footer">
                        <span />
                        <button type="button" className="appt-done-btn" onClick={() => setSelectedAppt(null)}>Done / Close</button>
                    </div>
                </div>
            </div>
        )}
        </>
    );
}
