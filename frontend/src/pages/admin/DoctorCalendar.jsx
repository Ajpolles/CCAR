import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { CalendarDays, Clock3, HeartPulse, MapPin, Search, X } from 'lucide-react';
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
const formatTime = (minutes) => formatMinutes12(minutes);
const initials = (name) => String(name || '?').split(/\s+/).map(part => part.charAt(0)).slice(0, 2).join('').toUpperCase();

export default function DoctorCalendar() {
    const { user } = useContext(AuthContext);
    const navigate = useNavigate();
    const [searchParams] = useSearchParams();
    const statusFilter = searchParams.get('status') || '';
    const appointmentParam = searchParams.get('appointment') || '';
    const [weekStart, setWeekStart] = useState(() => {
        const carried = searchParams.get('date');
        const parsed = carried && /^\d{4}-\d{2}-\d{2}$/.test(carried) ? new Date(`${carried}T00:00:00`) : null;
        return parsed && !Number.isNaN(parsed.getTime()) ? getMonday(parsed) : getMonday(new Date());
    });
    const [students, setStudents] = useState([]);
    const [appointments, setAppointments] = useState([]);
    const [search, setSearch] = useState('');
    const [selectedStudentId, setSelectedStudentId] = useState('all');
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const [selectedAppt, setSelectedAppt] = useState(null);
    const [selectedHistoryItem, setSelectedHistoryItem] = useState(null);
    const [details, setDetails] = useState(null);
    const [detailsLoading, setDetailsLoading] = useState(false);
    const [detailsError, setDetailsError] = useState('');
    const [actionMessage, setActionMessage] = useState('');
    const [busyAction, setBusyAction] = useState('');
    const [refusalReason, setRefusalReason] = useState('');
    const [cancelReason, setCancelReason] = useState('');
    const [showPropose, setShowPropose] = useState(false);
    const [showReschedule, setShowReschedule] = useState(false);
    const [schedules, setSchedules] = useState([]);
    const [followUps, setFollowUps] = useState([]);
    const [followUpMessage, setFollowUpMessage] = useState('');
    const [busyFollowUpId, setBusyFollowUpId] = useState('');
    const [acceptingFollowUpId, setAcceptingFollowUpId] = useState('');
    const [showFollowUps, setShowFollowUps] = useState(false);
    const [followUpForm, setFollowUpForm] = useState({ schedule_id: '', appointment_date: '', appointment_time: '' });
    const [proposalForm, setProposalForm] = useState({ schedule_id: '', date: '', time: '', message: '' });
    const [rescheduleForm, setRescheduleForm] = useState({ appointment_date: '', appointment_time: '' });
    const [advanceScheduleId, setAdvanceScheduleId] = useState('');
    const [consultForm, setConsultForm] = useState({ diagnosis_notes: '', consultation_notes: '', instructions: '', follow_up_recommendation: '', finalize: false });
    const consultDirtyRef = useRef(false);

    const headers = useCallback(() => ({ Authorization: `Bearer ${user?.token}` }), [user?.token]);

    const loadStudents = useCallback(async () => {
        const res = await apiFetch('/api/admin/my-students', { headers: headers() });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'Could not load your assigned students.');
        const rows = Array.isArray(data) ? data : [];
        // One entry per student ID, regardless of appointment count.
        setStudents([...new Map(rows.map(row => [row.id, row])).values()]);
        setSelectedStudentId(current => (current === 'all' || rows.some(row => row.id === current) ? current : 'all'));
    }, [headers]);

    const loadFollowUps = useCallback(async () => {
        const res = await apiFetch('/api/admin/follow-ups?status=requested', { headers: headers() }).catch(() => null);
        if (res?.ok) {
            const data = await res.json().catch(() => []);
            setFollowUps(Array.isArray(data) ? data : []);
        }
    }, [headers]);

    const loadStudentAppointments = useCallback(async (studentId) => {
        if (!studentId) { setAppointments([]); return; }
        const path = studentId === 'all' ? '/api/admin/my-appointments' : `/api/admin/my-students/${studentId}/appointments`;
        const res = await apiFetch(path, { headers: headers() });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'Could not load this student\'s appointments.');
        // Keep every distinct appointment; never collapse a student's
        // multiple appointments into one.
        setAppointments([...new Map((Array.isArray(data) ? data : []).map(row => [row.id, row])).values()]);
    }, [headers]);

    useEffect(() => {
        let active = true;
        Promise.resolve().then(async () => {
            try {
                await loadStudents();
                const schedulesRes = await apiFetch('/api/admin/schedules', { headers: headers() }).catch(() => null);
                if (active && schedulesRes?.ok) {
                    const data = await schedulesRes.json().catch(() => []);
                    setSchedules((Array.isArray(data) ? data : []).filter(item => item.is_available));
                }
                if (active) await loadFollowUps();
            } catch (err) {
                if (active) setError(err.message || 'Could not load your assigned students.');
            } finally {
                if (active) setLoading(false);
            }
        });
        return () => { active = false; };
    }, [loadStudents, headers, loadFollowUps]);

    useEffect(() => {
        let active = true;
        Promise.resolve().then(async () => {
            try { await loadStudentAppointments(selectedStudentId); }
            catch (err) { if (active) setError(err.message || 'Could not load appointments.'); }
        });
        return () => { active = false; };
    }, [selectedStudentId, loadStudentAppointments]);

    const loadDetails = useCallback(async (appointment) => {
        const h = headers();
        const [historyRes, documentsRes, consentRes, visitsRes] = await Promise.all([
            apiFetch(`/api/admin/appointments/${appointment.id}/history`, { headers: h }),
            apiFetch(`/api/admin/patient-records/${appointment.user_id}/documents`, { headers: h }),
            apiFetch(`/api/admin/appointments/${appointment.id}/consent`, { headers: h }),
            apiFetch(`/api/admin/patient-records/${appointment.user_id}/history`, { headers: h })
        ]);
        const read = async (res, fallback) => (res.ok ? res.json().catch(() => fallback) : fallback);
        const [history, documents, consent, visits] = await Promise.all([
            read(historyRes, []), read(documentsRes, []), read(consentRes, null), read(visitsRes, [])
        ]);
        return {
            history: Array.isArray(history) ? history : [],
            documents: Array.isArray(documents) ? documents : [],
            consent,
            visits: Array.isArray(visits) ? visits : []
        };
    }, [headers]);

    const selectedAppointmentId = selectedAppt?.id || null;
    const selectedAppointmentUserId = selectedAppt?.user_id || null;
    const selectedAppointmentDate = selectedAppt ? String(selectedAppt.appointment_date).slice(0, 10) : '';
    const selectedAppointmentTime = selectedAppt ? String(selectedAppt.appointment_time).slice(0, 5) : '';
    useEffect(() => {
        let active = true;
        Promise.resolve().then(async () => {
            if (!selectedAppointmentId) { if (active) setDetails(null); return; }
            setDetailsLoading(true);
            setDetailsError('');
            setSelectedHistoryItem(null);
            setRefusalReason('');
            setCancelReason('');
            setShowPropose(false);
            setShowReschedule(false);
            setAdvanceScheduleId('');
            consultDirtyRef.current = false;
            setConsultForm({ diagnosis_notes: '', consultation_notes: '', instructions: '', follow_up_recommendation: '', finalize: false });
            setProposalForm({ schedule_id: '', date: selectedAppointmentDate, time: selectedAppointmentTime, message: '' });
            setRescheduleForm({ appointment_date: selectedAppointmentDate, appointment_time: selectedAppointmentTime });
            try {
                const data = await loadDetails({ id: selectedAppointmentId, user_id: selectedAppointmentUserId });
                if (active) setDetails(data);
            } catch (err) {
                if (active) setDetailsError(err.message || 'Could not load appointment details.');
            } finally {
                if (active) setDetailsLoading(false);
            }
        });
        return () => { active = false; };
    }, [selectedAppointmentId, selectedAppointmentUserId, selectedAppointmentDate, selectedAppointmentTime, loadDetails]);

    const closeModal = useCallback(() => {
        if (consultDirtyRef.current && !window.confirm('Discard the unsaved consultation information?')) return;
        consultDirtyRef.current = false;
        setSelectedHistoryItem(null);
        setSelectedAppt(null);
    }, []);

    useEffect(() => {
        if (!selectedAppt) return;
        const previousOverflow = document.body.style.overflow;
        document.body.style.overflow = 'hidden';
        const onKey = (event) => {
            if (event.key !== 'Escape') return;
            if (selectedHistoryItem) setSelectedHistoryItem(null);
            else closeModal();
        };
        window.addEventListener('keydown', onKey);
        return () => {
            document.body.style.overflow = previousOverflow;
            window.removeEventListener('keydown', onKey);
        };
    }, [selectedAppt, closeModal, selectedHistoryItem]);

    useEffect(() => {
        if (!showFollowUps) return;
        const previousOverflow = document.body.style.overflow;
        document.body.style.overflow = 'hidden';
        const onKey = (event) => {
            if (event.key === 'Escape') { setShowFollowUps(false); setAcceptingFollowUpId(''); }
        };
        window.addEventListener('keydown', onKey);
        return () => {
            document.body.style.overflow = previousOverflow;
            window.removeEventListener('keydown', onKey);
        };
    }, [showFollowUps]);

    const runAction = async (label, action) => {
        setBusyAction(label);
        setDetailsError('');
        setActionMessage('');
        try {
            const message = await action();
            if (message) setActionMessage(message);
            await loadStudentAppointments(selectedStudentId);
            await loadStudents();
            if (selectedAppt) {
                const fresh = await loadDetails(selectedAppt);
                setDetails(fresh);
                setAppointments(current => current.map(item => item.id === selectedAppt.id ? { ...item, status: String(item.status) } : item));
            }
            return true;
        } catch (err) {
            setDetailsError(err.message || 'Something went wrong. Please try again.');
            return false;
        } finally {
            setBusyAction('');
        }
    };

    const patchStatus = (status, reason, scheduleId) => runAction(status, async () => {
        const res = await apiFetch(`/api/admin/appointments/${selectedAppt.id}/status`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${user?.token}` },
            body: JSON.stringify({ status, ...(reason ? { reason } : {}), ...(scheduleId ? { schedule_id: scheduleId } : {}) })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'Could not update the appointment.');
        setSelectedAppt(current => (current ? { ...current, status, ...(scheduleId ? { schedule_id: Number(scheduleId) } : {}), ...(data.appointment ? { appointment_date: data.appointment.appointment_date, appointment_time: data.appointment.appointment_time } : {}) } : current));
        setRefusalReason('');
        setCancelReason('');
        if (status === 'confirmed') return 'Appointment accepted. The student has been notified.';
        if (status === 'rejected') return 'Appointment refused with the recorded reason.';
        if (status === 'cancelled') return 'Appointment cancelled with the recorded reason.';
        if (status === 'in_consultation') return 'Consultation started.';
        return 'Appointment updated.';
    });

    const checkIn = () => runAction('check-in', async () => {
        const res = await apiFetch(`/api/admin/appointments/${selectedAppt.id}/attendance`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${user?.token}` },
            body: JSON.stringify({ status: 'checked_in' })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'Could not record check-in.');
        setSelectedAppt(current => (current ? { ...current, attendance_status: 'checked_in' } : current));
        return 'Student checked in.';
    });

    // Follow-up review: opening Accept pre-fills the first available
    // schedule with its next date/time; staff can change all three.
    const followUpDefaultsFor = (schedule) => {
        if (!schedule) return { appointment_date: '', appointment_time: '' };
        const today = new Date();
        today.setHours(0, 0, 0, 0);
        let date = today;
        if (schedule.is_recurring) {
            date = new Date(today);
            while (date.getDay() !== Number(schedule.weekday)) date.setDate(date.getDate() + 1);
        } else if (schedule.available_date) {
            date = new Date(`${String(schedule.available_date).slice(0, 10)}T00:00:00`);
        }
        return {
            appointment_date: Number.isNaN(date.getTime()) ? '' : toDateKey(date),
            appointment_time: String(schedule.start_time || '').slice(0, 5)
        };
    };

    const openAcceptFollowUp = (followUp) => {
        const schedule = ownSchedules[0] || null;
        setAcceptingFollowUpId(followUp.id);
        setFollowUpForm({ schedule_id: schedule ? String(schedule.id) : '', ...followUpDefaultsFor(schedule) });
        setFollowUpMessage('');
    };

    const reviewFollowUp = async (followUp, body, successMessage) => {
        setBusyFollowUpId(String(followUp.id));
        setFollowUpMessage('');
        try {
            const res = await apiFetch(`/api/admin/follow-ups/${followUp.id}`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${user?.token}` },
                body: JSON.stringify(body)
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data.error || 'Could not review the follow-up request.');
            setFollowUpMessage(successMessage);
            setAcceptingFollowUpId('');
            await loadFollowUps();
            await loadStudentAppointments(selectedStudentId);
            await loadStudents();
            return true;
        } catch (err) {
            setFollowUpMessage(err.message || 'Could not review the follow-up request.');
            return false;
        } finally {
            setBusyFollowUpId('');
        }
    };

    const acceptFollowUp = (event, followUp) => {
        event.preventDefault();
        if (!followUpForm.schedule_id) {
            setFollowUpMessage('Choose a clinic schedule to assign to this follow-up.');
            return;
        }
        reviewFollowUp(followUp, {
            status: 'scheduled',
            schedule_id: Number(followUpForm.schedule_id),
            appointment_date: followUpForm.appointment_date || undefined,
            appointment_time: followUpForm.appointment_time || undefined
        }, `Follow-up for ${followUp.student_name || 'the student'} accepted and scheduled.`);
    };

    const declineFollowUp = (followUp) => {
        const reason = window.prompt('Reason for declining this follow-up request (shown to the student):');
        if (!reason?.trim()) return;
        reviewFollowUp(followUp, { status: 'declined', reason: reason.trim() }, `Follow-up for ${followUp.student_name || 'the student'} declined.`);
    };

    const submitConsultation = (event) => {
        event.preventDefault();
        runAction('consult', async () => {
            const res = await apiFetch('/api/admin/records', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${user?.token}` },
                body: JSON.stringify({
                    user_id: selectedAppt.user_id,
                    appointment_id: selectedAppt.id,
                    visit_date: String(selectedAppt.appointment_date).slice(0, 10),
                    chief_complaint: '', history_of_present_illness: '', relevant_medical_history: '', vital_signs: {},
                    clinical_assessment: '', diagnosis: '', treatment: '', medication_information: '',
                    ...consultForm
                })
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data.error || 'Could not save the consultation.');
            consultDirtyRef.current = false;
            if (consultForm.finalize) {
                const done = await apiFetch(`/api/admin/appointments/${selectedAppt.id}/status`, {
                    method: 'PATCH',
                    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${user?.token}` },
                    body: JSON.stringify({ status: 'completed' })
                });
                const doneData = await done.json().catch(() => ({}));
                if (!done.ok) throw new Error(doneData.error || 'Record saved, but the appointment could not be marked completed.');
                setSelectedAppt(current => (current ? { ...current, status: 'completed' } : current));
                return 'Consultation finalized and appointment completed.';
            }
            return 'Consultation draft saved.';
        });
    };

    const submitProposal = (event) => {
        event.preventDefault();
        runAction('propose', async () => {
            const res = await apiFetch(`/api/admin/appointments/${selectedAppt.id}/schedule-proposals`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${user?.token}` },
                body: JSON.stringify(proposalForm)
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data.error || 'Could not propose the alternative schedule.');
            setShowPropose(false);
            return 'Alternative schedule proposed. The student has been notified to respond.';
        });
    };

    const submitReschedule = (event) => {
        event.preventDefault();
        runAction('reschedule', async () => {
            const res = await apiFetch(`/api/admin/appointments/${selectedAppt.id}/reschedule`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${user?.token}` },
                body: JSON.stringify(rescheduleForm)
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data.error || 'Could not reschedule the appointment.');
            setShowReschedule(false);
            setSelectedAppt(current => (current ? { ...current, appointment_date: rescheduleForm.appointment_date, appointment_time: rescheduleForm.appointment_time } : current));
            return 'Appointment rescheduled.';
        });
    };

    const weekKeys = useMemo(() => Array.from({ length: 7 }, (_, i) => toDateKey(addDays(weekStart, i))), [weekStart]);

    const { eventsByDate, hourStart, hourEnd } = useMemo(() => {
        const map = new Map(weekKeys.map(key => [key, []]));
        let minHour = 8;
        let maxHour = 17;
        const sourceAppointments = appointments.filter(appt =>
            !statusFilter || String(appt.status || '').toLowerCase() === statusFilter.toLowerCase());
        for (const appt of sourceAppointments) {
            const key = String(appt.appointment_date).slice(0, 10);
            if (!map.has(key)) continue;
            const start = parseMinutes(appt.appointment_time);
            const duration = Number(appt.duration_minutes) || 30;
            minHour = Math.min(minHour, Math.floor(start / 60));
            maxHour = Math.max(maxHour, Math.ceil((start + duration) / 60));
            const urgent = appt.additional_information?.urgency === 'urgent';
            map.get(key).push({
                key: `appt-${appt.id}`,
                title: appt.student_name || 'Student',
                timeLabel: `${formatTime(start)}–${formatTime(start + duration)}`,
                subtitle: [appt.appointment_type_name, formatStatusLabel(appt.status),
                    appt.schedule_id == null ? 'Unassigned' : (appt.assigned_staff_id && String(appt.assigned_staff_id) !== String(user?.id) ? `${appt.admin_first_name || ''} ${appt.admin_last_name || ''}`.trim() || null : null),
                    urgent ? 'URGENT' : null].filter(Boolean).join(' · '),
                startMinutes: start, durationMinutes: duration,
                state: String(appt.status || 'pending').toLowerCase(),
                urgent,
                onClick: () => setSelectedAppt(appt)
            });
        }
        return { eventsByDate: map, hourStart: Math.max(0, minHour), hourEnd: Math.min(24, Math.max(minHour + 4, maxHour)) };
    }, [appointments, weekKeys, user?.id, statusFilter]);

    // Deep link from the Staff Overview: ?appointment={id} opens that modal.
    const openedAppointmentParam = useRef('');
    useEffect(() => {
        if (!appointmentParam || openedAppointmentParam.current === appointmentParam) return;
        const found = appointments.find(item => String(item.id) === appointmentParam);
        if (!found) return;
        openedAppointmentParam.current = appointmentParam;
        Promise.resolve().then(() => setSelectedAppt(found));
    }, [appointmentParam, appointments]);

    // Follow-up assignment: only the logged-in staff member's own schedules
    // are available (super_admin keeps the clinic-wide list).
    const ownSchedules = user?.role === 'super_admin'
        ? schedules
        : schedules.filter(item => String(item.user_id) === String(user?.id ?? user?.user_id ?? ''));

    const visibleStudents = students.filter(student =>
        `${student.name} ${student.student_number || ''} ${student.course || ''}`.toLowerCase().includes(search.trim().toLowerCase()));

    const status = String(selectedAppt?.status || '').toLowerCase();
    // Attendance is recorded separately from appointment status, so a
    // checked-in appointment still has status 'confirmed'. Show the
    // attendance state on the chip instead of only "confirmed".
    const attendanceStatus = String(selectedAppt?.attendance_status || '').toLowerCase();
    const displayStatus = status === 'confirmed' && ['checked_in', 'late'].includes(attendanceStatus)
        ? attendanceStatus
        : status;
    // The creation entry (-> pending) on its own is not history yet.
    const appointmentHistory = (details?.history || []).filter(item =>
        !(String(item.new_status || '').toLowerCase() === 'pending' && !item.previous_status));
    const refusalEvent = [...(details?.history || [])].reverse().find(item => item.new_status === 'rejected');
    const cancellationEvent = [...(details?.history || [])].reverse().find(item => item.new_status === 'cancelled');

    const leftPanel = (
        <div className="cc-panel">
            <div className="cc-search">
                <Search size={16} />
                <input aria-label="Search your assigned students" placeholder="Search students" value={search} onChange={event => setSearch(event.target.value)} />
            </div>
            {error && <p role="alert" style={{ color: '#b91c1c', padding: '0 10px' }}>{error}</p>}
            {loading && <p className="cc-empty" role="status">Loading your assigned students…</p>}
            {!loading && visibleStudents.length === 0 && (
                <p className="cc-empty">{students.length ? 'No students match your search.' : 'No students have appointments assigned to you yet. General appointment review remains available under Appointments.'}</p>
            )}
            {visibleStudents.map(student => (
                <button
                    type="button"
                    key={student.id}
                    className={`cc-person${student.id === selectedStudentId ? ' cc-person-selected' : ''}`}
                    onClick={() => { setSelectedStudentId(current => (current === student.id ? 'all' : student.id)); setSelectedAppt(null); setError(''); }}
                >
                    <span className="cc-avatar">{initials(student.name)}</span>
                    <span>
                        <span className="cc-person-name">{student.name}</span>
                        <br />
                        <span className="cc-person-sub">{student.student_number || 'Student'}{student.next_date ? ` · Next: ${String(student.next_date).slice(0, 10)}` : ''} · {student.appointment_count} appt{student.appointment_count === 1 ? '' : 's'}{student.assigned_to_me_count > 0 ? ` · Assigned to you (${student.assigned_to_me_count})` : student.unassigned_count > 0 ? ` · Unassigned (${student.unassigned_count})` : student.other_assigned_count > 0 ? ` · Other staff (${student.other_assigned_count})` : ' · No appointments yet'}</span>
                    </span>
                </button>
            ))}
            {followUps.length > 0 && (
                <button type="button" className="cc-followup-btn" onClick={() => { setShowFollowUps(true); setFollowUpMessage(''); }}>
                    Follow-up requests <span className="cc-followup-count">{followUps.length}</span>
                </button>
            )}
            {followUpMessage && <p role="status" className="cc-empty" style={{ padding: '0 10px' }}>{followUpMessage}</p>}
        </div>
    );

    const legend = (
        <span className="cc-legend">
            <span><i className="cc-dot" style={{ background: '#f7e3ac' }} /> Pending</span>
            <span><i className="cc-dot" style={{ background: '#dbe7fd' }} /> Confirmed</span>
            <span><i className="cc-dot" style={{ background: '#f8b4b4' }} /> Urgent</span>
        </span>
    );

    return (
        <>
        <AppointmentCalendar
            title={selectedStudentId === 'all'
                    ? 'Appointments — All Students'
                    : `Appointments — ${students.find(item => item.id === selectedStudentId)?.name || 'Student'}`}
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
            <div className="cc-modal-overlay" onClick={event => { if (event.target === event.currentTarget) closeModal(); }}>
                <div className="cc-modal appt-details-modal" role="dialog" aria-modal="true" aria-labelledby="doctor-appt-title">
                    <div className="cc-modal-head appt-details-head">
                        <span className="appt-details-logo" aria-hidden="true"><HeartPulse size={22} /></span>
                        <h2 id="doctor-appt-title">Appointment Details</h2>
                        <button type="button" className="cc-navbtn" onClick={closeModal} aria-label="Close appointment details"><X size={18} /></button>
                    </div>
                    <div className="cc-modal-body">
                        {actionMessage && <p role="status" className="cc-modal-success">{actionMessage}</p>}
                        {detailsError && <p role="alert" className="cc-modal-error">{detailsError}</p>}
                        {detailsLoading && <p role="status">Loading appointment details…</p>}
                        <div className="appt-chips">
                            <span className="appt-chip appt-chip-id">Appointment ID: #{selectedAppt.reference_number || '—'}</span>
                            <span className={`appt-chip appt-chip-status ${displayStatus === 'checked_in' || displayStatus === 'late' || displayStatus === 'pending' ? 'is-amber' : displayStatus === 'confirmed' ? 'is-blue' : displayStatus === 'completed' ? 'is-green' : displayStatus === 'in_consultation' ? 'is-purple' : 'is-red'}`}>{formatStatusLabel(displayStatus)}</span>
                            <span className="appt-chip">{selectedAppt.appointment_type_name || 'Clinic appointment'}</span>
                            {selectedAppt.additional_information?.request_kind === 'advance' && <span className="appt-chip appt-chip-status is-amber">Advance request</span>}
                        </div>
                        <div className="appt-info-box">
                            <span><CalendarDays size={17} /> {new Date(`${String(selectedAppt.appointment_date).slice(0, 10)}T00:00:00`).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })}</span>
                            <span><Clock3 size={17} /> {formatMinutes12(parseMinutes(selectedAppt.appointment_time))} – {formatMinutes12(parseMinutes(selectedAppt.appointment_time) + (Number(selectedAppt.duration_minutes) || 30))} ({Number(selectedAppt.duration_minutes) || 30} minutes)</span>
                            <span><MapPin size={17} /> Campus Health Center{selectedAppt.admin_position ? ` · ${selectedAppt.admin_position}` : ''}</span>
                        </div>
                        <div className="appt-people">
                            <div>
                                <h3>Healthcare Provider</h3>
                                <div className="appt-person">
                                    <span className="appt-person-avatar">{initials(`${selectedAppt.admin_first_name || ''} ${selectedAppt.admin_last_name || ''}`.trim() || 'Clinic staff')}</span>
                                    <span>
                                        <span className="appt-person-name">{selectedAppt.schedule_id == null ? 'Unassigned' : `${selectedAppt.admin_first_name || ''} ${selectedAppt.admin_last_name || ''}`.trim() || 'Clinic staff'}</span>
                                        <br /><span className="appt-person-sub">{selectedAppt.admin_position || selectedAppt.appointment_type_name || 'Campus Clinic'}</span>
                                    </span>
                                </div>
                            </div>
                            <div>
                                <h3>Patient Details</h3>
                                <div className="appt-person">
                                    <span className="appt-person-avatar">{initials(selectedAppt.student_name || 'Student')}</span>
                                    <span>
                                        <span className="appt-person-name">{selectedAppt.student_name || 'Student'}</span>
                                        <br /><span className="appt-person-sub">Student ID: #{selectedAppt.student_number || '—'}{selectedAppt.course ? ` · ${selectedAppt.course}` : ''}</span>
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
                            {selectedAppt.additional_information?.urgency === 'urgent' && <div><dt>Urgency</dt><dd>Urgent concern</dd></div>}
                            {selectedAppt.additional_information?.request_kind === 'advance' && <>
                                <div><dt>Request type</dt><dd>Advance request — not yet confirmed</dd></div>
                                {selectedAppt.additional_information.preferred_end_time && <div><dt>Preferred time range</dt><dd>{formatTime12(selectedAppt.appointment_time)}–{formatTime12(selectedAppt.additional_information.preferred_end_time)}</dd></div>}
                                {selectedAppt.additional_information.alternative_date && <div><dt>Alternative preference</dt><dd>{selectedAppt.additional_information.alternative_date}{selectedAppt.additional_information.alternative_time ? ` at ${formatTime12(selectedAppt.additional_information.alternative_time)}` : ''}</dd></div>}
                            </>}
                            <div><dt>Consent</dt><dd>{details?.consent?.acknowledged ? `Acknowledged (policy version ${details.consent.policy_version})` : 'No consent acknowledgment recorded.'}</dd></div>
                        </dl>

                        {status === 'rejected' && <p className="cc-modal-error">This request was refused.{refusalEvent?.reason ? ` Reason: ${refusalEvent.reason}` : ''}</p>}
                        {status === 'cancelled' && <p className="cc-modal-note">This appointment was cancelled.{cancellationEvent?.reason ? ` Reason: ${cancellationEvent.reason}` : ''}</p>}

                        {!detailsLoading && details && (
                            <div className="cc-modal-record">
                                <strong>Appointment history</strong>
                                {appointmentHistory.length > 0 ? appointmentHistory.map(item => (
                                    <button
                                        type="button"
                                        key={item.id}
                                        className="cc-history-item"
                                        onClick={() => setSelectedHistoryItem(item)}
                                        aria-label={`View history details: ${item.previous_status ? `${formatStatusLabel(item.previous_status)} to ` : ''}${formatStatusLabel(item.new_status)}`}
                                    >
                                        {item.previous_status ? `${formatStatusLabel(item.previous_status)} → ` : ''}{formatStatusLabel(item.new_status)}
                                        {item.reason ? ` — ${item.reason}` : ''} <small>({item.created_at ? new Date(item.created_at).toLocaleString('en-US') : ''})</small>
                                    </button>
                                )) : (
                                    <p style={{ margin: '6px 0 0' }}>No history</p>
                                )}
                            </div>
                        )}

                        {details?.visits?.length > 0 && (
                            <div className="cc-modal-record">
                                <strong>Previous consultations</strong>
                                {details.visits.slice(0, 5).map((item, index) => (
                                    <p key={`${item.id}-${index}`} style={{ margin: '6px 0 0' }}>
                                        {String(item.appointment_date).slice(0, 10)} · {formatStatusLabel(item.status)}
                                        {item.diagnosis_notes ? ` — ${item.diagnosis_notes}` : ''}
                                    </p>
                                ))}
                            </div>
                        )}

                        {details?.documents?.length > 0 && (
                            <div className="cc-modal-record">
                                <strong>Supporting documents</strong>
                                {details.documents.map(doc => (
                                    <p key={doc.id} style={{ margin: '6px 0 0' }}>{doc.file_name} · {String(doc.uploaded_at || '').slice(0, 10)}</p>
                                ))}
                            </div>
                        )}

                        {status === 'pending' && selectedAppt.additional_information?.request_kind === 'advance' && (
                            <div className="cc-modal-record">
                                <strong>Advance request — assign a clinic schedule to accept</strong>
                                <label>Clinic schedule
                                    <select value={advanceScheduleId} onChange={event => setAdvanceScheduleId(event.target.value)}>
                                        <option value="">Choose a schedule</option>
                                        {schedules.map(item => (
                                            <option key={item.id} value={item.id}>{item.is_recurring ? `${['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][Number(item.weekday)]}s (weekly)` : String(item.available_date).slice(0, 10)} · {formatTime12(item.start_time)}–{formatTime12(item.end_time)} · {item.admin_first_name} {item.admin_last_name}</option>
                                        ))}
                                    </select>
                                </label>
                                <p style={{ margin: 0 }}>Any schedule can be assigned: the appointment date automatically adjusts to the chosen schedule. Use “Propose alternative” instead if the student should approve a new time first.</p>
                            </div>
                        )}

                        {status === 'pending' && (
                            <div className="cc-modal-record">
                                <strong>Refuse this request</strong>
                                <label htmlFor="doctor-refusal-reason">Reason (required, shown to the student)
                                    <textarea id="doctor-refusal-reason" value={refusalReason} onChange={event => setRefusalReason(event.target.value)} maxLength={1000} rows={3} required />
                                </label>
                            </div>
                        )}

                        {showPropose ? (
                            <form className="cc-modal-record" onSubmit={submitProposal}>
                                <strong>Propose an alternative schedule</strong>
                                <label>Clinic schedule
                                    <select required value={proposalForm.schedule_id} onChange={event => setProposalForm(current => ({ ...current, schedule_id: event.target.value }))}>
                                        <option value="">Choose a schedule</option>
                                        {schedules.map(item => <option key={item.id} value={item.id}>{item.is_recurring ? `${['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][Number(item.weekday)]}s (weekly)` : String(item.available_date).slice(0, 10)} · {formatTime12(item.start_time)}–{formatTime12(item.end_time)} · {item.admin_first_name} {item.admin_last_name}</option>)}
                                    </select>
                                </label>
                                <label>Proposed date
                                    <input type="date" required value={proposalForm.date} onChange={event => setProposalForm(current => ({ ...current, date: event.target.value }))} />
                                </label>
                                <label>Proposed time
                                    <input type="time" lang="en-US" required value={proposalForm.time} onChange={event => setProposalForm(current => ({ ...current, time: event.target.value }))} />
                                </label>
                                <label>Message to the student (optional)
                                    <textarea maxLength={1000} rows={2} value={proposalForm.message} onChange={event => setProposalForm(current => ({ ...current, message: event.target.value }))} />
                                </label>
                                <div className="cc-detail-actions">
                                    <button type="submit" className="submit-btn" disabled={busyAction === 'propose'}>{busyAction === 'propose' ? 'Sending…' : 'Send proposal'}</button>
                                    <button type="button" className="action-view-btn" onClick={() => setShowPropose(false)}>Back</button>
                                </div>
                            </form>
                        ) : showReschedule ? (
                            <form className="cc-modal-record" onSubmit={submitReschedule}>
                                <strong>Reschedule appointment</strong>
                                <label>New date
                                    <input type="date" required value={rescheduleForm.appointment_date} onChange={event => setRescheduleForm(current => ({ ...current, appointment_date: event.target.value }))} />
                                </label>
                                <label>New time
                                    <input type="time" lang="en-US" required value={rescheduleForm.appointment_time} onChange={event => setRescheduleForm(current => ({ ...current, appointment_time: event.target.value }))} />
                                </label>
                                <div className="cc-detail-actions">
                                    <button type="submit" className="submit-btn" disabled={busyAction === 'reschedule'}>{busyAction === 'reschedule' ? 'Saving…' : 'Save new schedule'}</button>
                                    <button type="button" className="action-view-btn" onClick={() => setShowReschedule(false)}>Back</button>
                                </div>
                            </form>
                        ) : (
                            <div className="cc-detail-actions">
                                {status === 'pending' && <button type="button" className="submit-btn" disabled={busyAction === 'confirmed' || (selectedAppt.additional_information?.request_kind === 'advance' && !advanceScheduleId)} onClick={() => patchStatus('confirmed', undefined, selectedAppt.additional_information?.request_kind === 'advance' ? advanceScheduleId : undefined)}>{busyAction === 'confirmed' ? 'Saving…' : 'Accept'}</button>}
                                {status === 'confirmed' && !selectedAppt.attendance_status && <button type="button" className="submit-btn" disabled={busyAction === 'check-in'} onClick={checkIn}>{busyAction === 'check-in' ? 'Saving…' : 'Check in'}</button>}
                                {status === 'confirmed' && ['checked_in', 'late'].includes(String(selectedAppt.attendance_status || '')) && <button type="button" className="submit-btn" disabled={busyAction === 'in_consultation'} onClick={() => patchStatus('in_consultation')}>{busyAction === 'in_consultation' ? 'Saving…' : 'Start consultation'}</button>}
                                {status === 'pending' && <button type="button" className="action-view-btn" disabled={busyAction === 'rejected' || !refusalReason.trim()} onClick={() => patchStatus('rejected', refusalReason.trim())}>{busyAction === 'rejected' ? 'Saving…' : 'Refuse'}</button>}
                                {status === 'pending' && <button type="button" className="action-view-btn" onClick={() => setShowPropose(true)}>Propose alternative</button>}
                                {['pending', 'confirmed'].includes(status) && <button type="button" className="action-view-btn" onClick={() => setShowReschedule(true)}>Reschedule</button>}
                                {['pending', 'confirmed'].includes(status) && (
                                    <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
                                        <input aria-label="Cancellation reason" placeholder="Cancellation reason (required)" value={cancelReason} onChange={event => setCancelReason(event.target.value)} maxLength={1000} style={{ minWidth: 180 }} />
                                        <button type="button" className="action-view-btn" disabled={busyAction === 'cancelled' || !cancelReason.trim()} onClick={() => patchStatus('cancelled', cancelReason.trim())}>{busyAction === 'cancelled' ? 'Saving…' : 'Cancel'}</button>
                                    </span>
                                )}
                                <button type="button" className="action-view-btn" onClick={() => navigate('/admin/waiting-queue')}>Open Waiting Queue</button>
                            </div>
                        )}

                        {status === 'in_consultation' && (
                            <form className="cc-modal-record" onSubmit={submitConsultation}>
                                <strong>Consultation record</strong>
                                <label>Diagnosis notes
                                    <textarea maxLength={10000} rows={2} value={consultForm.diagnosis_notes} onChange={event => { consultDirtyRef.current = true; setConsultForm(current => ({ ...current, diagnosis_notes: event.target.value })); }} />
                                </label>
                                <label>Consultation notes
                                    <textarea maxLength={10000} rows={3} value={consultForm.consultation_notes} onChange={event => { consultDirtyRef.current = true; setConsultForm(current => ({ ...current, consultation_notes: event.target.value })); }} />
                                </label>
                                <label>Instructions for the student
                                    <textarea maxLength={10000} rows={2} value={consultForm.instructions} onChange={event => { consultDirtyRef.current = true; setConsultForm(current => ({ ...current, instructions: event.target.value })); }} />
                                </label>
                                <label>Follow-up recommendation
                                    <textarea maxLength={10000} rows={2} value={consultForm.follow_up_recommendation} onChange={event => { consultDirtyRef.current = true; setConsultForm(current => ({ ...current, follow_up_recommendation: event.target.value })); }} />
                                </label>
                                <label><input type="checkbox" checked={consultForm.finalize} onChange={event => { consultDirtyRef.current = true; setConsultForm(current => ({ ...current, finalize: event.target.checked })); }} /> Finalize record and complete the appointment</label>
                                <div className="cc-detail-actions">
                                    <button type="submit" className="submit-btn" disabled={busyAction === 'consult'}>{busyAction === 'consult' ? 'Saving…' : consultForm.finalize ? 'Finalize & complete' : 'Save consultation'}</button>
                                </div>
                            </form>
                        )}
                    </div>
                    <div className="appt-modal-footer">
                        <span />
                        <button type="button" className="appt-done-btn" onClick={closeModal}>Done / Close</button>
                    </div>
                </div>
            </div>
        )}
        {showFollowUps && (
            <div className="cc-modal-overlay" onClick={event => { if (event.target === event.currentTarget) { setShowFollowUps(false); setAcceptingFollowUpId(''); } }}>
                <div className="cc-modal" role="dialog" aria-modal="true" aria-labelledby="followup-title" style={{ width: 'min(560px, 100%)' }}>
                    <div className="cc-modal-head">
                        <h2 id="followup-title">Follow-up requests</h2>
                        <button type="button" className="cc-navbtn" onClick={() => { setShowFollowUps(false); setAcceptingFollowUpId(''); }} aria-label="Close follow-up requests"><X size={18} /></button>
                    </div>
                    <div className="cc-modal-body">
                        {followUpMessage && <p role="status" className="cc-modal-note" style={{ margin: 0 }}>{followUpMessage}</p>}
                        {followUps.length === 0 ? (
                            <p className="cc-empty" style={{ margin: 0 }}>No pending follow-up requests.</p>
                        ) : (
                            <div className="cc-followup-list">
                                {followUps.map(followUp => (
                                    <div key={followUp.id} className="cc-followup-entry">
                                        <strong>{followUp.student_name || 'Student'}</strong>
                                        <div className="cc-followup-meta">
                                            {followUp.student_number || ''} · Follow-up to {followUp.reference_number || `#${followUp.appointment_id}`}
                                            {followUp.original_appointment_date ? ` (${String(followUp.original_appointment_date).slice(0, 10)})` : ''}
                                            {followUp.appointment_type_name ? ` · ${followUp.appointment_type_name}` : ''}
                                        </div>
                                        {followUp.recommendation && <p>{followUp.recommendation}</p>}
                                        {followUp.requested_date && <p>Requested date: {String(followUp.requested_date).slice(0, 10)}</p>}
                                        {String(acceptingFollowUpId) === String(followUp.id) ? (
                                            <form className="cc-followup-form" onSubmit={event => acceptFollowUp(event, followUp)}>
                                                <label>Assign your clinic schedule
                                                    <select
                                                        required
                                                        value={followUpForm.schedule_id}
                                                        onChange={event => {
                                                            const schedule = ownSchedules.find(item => String(item.id) === event.target.value) || null;
                                                            setFollowUpForm({ schedule_id: event.target.value, ...followUpDefaultsFor(schedule) });
                                                        }}
                                                    >
                                                        <option value="">Choose your schedule</option>
                                                        {ownSchedules.map(item => <option key={item.id} value={item.id}>{item.is_recurring ? `${['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][Number(item.weekday)]}s (weekly)` : String(item.available_date).slice(0, 10)} · {formatTime12(item.start_time)}–{formatTime12(item.end_time)}</option>)}
                                                    </select>
                                                </label>
                                                {ownSchedules.length === 0 && <p style={{ margin: 0, fontSize: '0.82rem' }}>No schedules are available for your account yet. Add one under Clinic Availability.</p>}
                                                <span className="cc-followup-datetime">
                                                    <label>Date
                                                        <input type="date" required value={followUpForm.appointment_date} onChange={event => setFollowUpForm(current => ({ ...current, appointment_date: event.target.value }))} />
                                                    </label>
                                                    <label>Time
                                                        <input type="time" lang="en-US" required value={followUpForm.appointment_time} onChange={event => setFollowUpForm(current => ({ ...current, appointment_time: event.target.value }))} />
                                                    </label>
                                                </span>
                                                <span className="cc-followup-actions">
                                                    <button type="submit" className="submit-btn" disabled={busyFollowUpId === String(followUp.id)}>{busyFollowUpId === String(followUp.id) ? 'Saving…' : 'Accept & assign schedule'}</button>
                                                    <button type="button" className="action-view-btn" disabled={busyFollowUpId === String(followUp.id)} onClick={() => setAcceptingFollowUpId('')}>Back</button>
                                                </span>
                                            </form>
                                        ) : (
                                            <span className="cc-followup-actions">
                                                <button type="button" className="submit-btn" disabled={busyFollowUpId === String(followUp.id)} onClick={() => openAcceptFollowUp(followUp)}>Accept</button>
                                                <button type="button" className="action-view-btn" disabled={busyFollowUpId === String(followUp.id)} onClick={() => declineFollowUp(followUp)}>Decline</button>
                                            </span>
                                        )}
                                    </div>
                                ))}
                            </div>
                        )}
                    </div>
                </div>
            </div>
        )}
        {selectedHistoryItem && (
            <div className="cc-modal-overlay" style={{ zIndex: 1300 }} onClick={event => { if (event.target === event.currentTarget) setSelectedHistoryItem(null); }}>
                <div className="cc-modal" role="dialog" aria-modal="true" aria-labelledby="history-detail-title">
                    <div className="cc-modal-head">
                        <h2 id="history-detail-title">Appointment History Details</h2>
                        <button type="button" className="cc-navbtn" onClick={() => setSelectedHistoryItem(null)} aria-label="Close history details"><X size={18} /></button>
                    </div>
                    <div className="cc-modal-body">
                        <dl className="cc-fields">
                            <div><dt>Event</dt><dd>{selectedHistoryItem.event_type ? formatStatusLabel(selectedHistoryItem.event_type) : 'Status change'}</dd></div>
                            <div><dt>Previous Status</dt><dd>{selectedHistoryItem.previous_status ? formatStatusLabel(selectedHistoryItem.previous_status) : '—'}</dd></div>
                            <div><dt>New Status</dt><dd>{selectedHistoryItem.new_status ? formatStatusLabel(selectedHistoryItem.new_status) : '—'}</dd></div>
                            <div><dt>Date &amp; Time</dt><dd>{selectedHistoryItem.created_at ? new Date(selectedHistoryItem.created_at).toLocaleString('en-US') : '—'}</dd></div>
                            <div><dt>Actor</dt><dd>{selectedHistoryItem.actor_name || '—'}{selectedHistoryItem.actor_role ? ` (${formatStatusLabel(selectedHistoryItem.actor_role)})` : ''}</dd></div>
                            <div><dt>Reason</dt><dd>{selectedHistoryItem.reason || '—'}</dd></div>
                            {selectedHistoryItem.metadata && typeof selectedHistoryItem.metadata === 'object' && Object.keys(selectedHistoryItem.metadata).length > 0 && (
                                <div><dt>Additional Details</dt><dd>{Object.entries(selectedHistoryItem.metadata).map(([key, value]) => `${formatStatusLabel(key)}: ${typeof value === 'object' ? JSON.stringify(value) : value}`).join(' · ')}</dd></div>
                            )}
                        </dl>
                        <div className="cc-detail-actions">
                            <button type="button" className="action-view-btn" onClick={() => setSelectedHistoryItem(null)}>Close</button>
                        </div>
                    </div>
                </div>
            </div>
        )}
        </>
    );
}
