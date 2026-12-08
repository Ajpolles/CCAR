import { useMemo, useState } from 'react';
import { CalendarDays, Clock, ChevronLeft, ChevronRight, CheckCircle2, AlertTriangle, Plus, Stethoscope } from 'lucide-react';

export const DEFAULT_TODAY = '2026-12-08'; // Tuesday, December 8, 2026

export const CLINIC_HOLIDAYS = {
    '2026-11-01': "All Saints' Day (Holiday)",
    '2026-11-30': 'Bonifacio Day (Holiday)',
    '2026-12-24': 'Christmas Eve (Clinic Closed)',
    '2026-12-25': 'Christmas Day (Holiday)',
    '2026-12-30': 'Rizal Day (Holiday)',
    '2026-12-31': "New Year's Eve (Clinic Closed)",
    '2027-01-01': "New Year's Day (Holiday)"
};

export const CLINIC_DOCTORS = [
    { id: 'dr-reynolds', name: 'Dr. Michael Reynolds', specialty: 'Cardiologist', room: 'Room 201', offDays: [3] },
    { id: 'dr-santos', name: 'Dr. Elena Santos', specialty: 'General Medicine', room: 'Room 104', offDays: [5] },
    { id: 'dr-patel', name: 'Dr. David Patel', specialty: 'Internal Medicine', room: 'Room 108', offDays: [1] }
];

export const CLINIC_TIME_SLOTS = [
    '08:00 AM',
    '09:00 AM',
    '10:00 AM',
    '11:00 AM',
    '01:00 PM',
    '02:00 PM',
    '03:00 PM'
]; // 04:00 PM is strictly Closing Time

export function getClinicDateStatus(dateStr) {
    if (!dateStr) return { closed: true, reason: 'Invalid date', type: 'closed', dayOfWeek: 0 };
    const [y, m, d] = dateStr.split('-').map(Number);
    const dt = new Date(y, m - 1, d);
    const dayOfWeek = dt.getDay(); // 0 = Sun, 6 = Sat
    if (CLINIC_HOLIDAYS[dateStr]) {
        return { closed: true, reason: CLINIC_HOLIDAYS[dateStr], type: 'holiday', dayOfWeek };
    }
    if (dayOfWeek === 0 || dayOfWeek === 6) {
        return { closed: true, reason: dayOfWeek === 6 ? 'Saturday (Weekend Closed)' : 'Sunday (Weekend Closed)', type: 'weekend', dayOfWeek };
    }
    return { closed: false, reason: 'Open (8:00 AM – 4:00 PM)', type: 'open', dayOfWeek };
}

function formatReadableDate(dateStr) {
    const [y, m, d] = dateStr.split('-').map(Number);
    return new Date(y, m - 1, d).toLocaleDateString('en-US', {
        weekday: 'long',
        month: 'long',
        day: 'numeric',
        year: 'numeric'
    });
}

function normalizeTimeTo12h(raw) {
    if (!raw) return '';
    if (raw.includes('AM') || raw.includes('PM')) return raw.trim();
    const [hStr, mStr = '00'] = String(raw).split(':');
    const h = Number(hStr);
    if (Number.isNaN(h)) return raw;
    const suffix = h >= 12 ? 'PM' : 'AM';
    const hour12 = h % 12 === 0 ? 12 : h % 12;
    return `${String(hour12).padStart(2, '0')}:${String(mStr).slice(0, 2)} ${suffix}`;
}

export default function ClinicCalendarWidget({
    mode = 'patient',
    defaultPatientName = '',
    existingAppointments = [],
    selectedDate: controlledDate,
    onSelectDate,
    onAppointmentBooked
}) {
    const [viewYear, setViewYear] = useState(2026);
    const [viewMonth, setViewMonth] = useState(11); // 0-indexed -> 11 = December 2026
    const [internalDate, setInternalDate] = useState(DEFAULT_TODAY);
    const selectedDate = controlledDate || internalDate;

    const [patientName, setPatientName] = useState(defaultPatientName || 'Thompson Carter');
    const [selectedDoctor, setSelectedDoctor] = useState(CLINIC_DOCTORS[0].name);
    const [selectedSlot, setSelectedSlot] = useState('10:00 AM');
    const [reason, setReason] = useState('');
    const [localBookings, setLocalBookings] = useState([
        { id: 'seed-1', patient: 'Thompson Carter', doctor: 'Dr. Michael Reynolds', date: '2026-12-08', time: '09:00 AM', reason: 'Follow-up Consultation', status: 'Confirmed' },
        { id: 'seed-2', patient: 'Harris Reynolds', doctor: 'Dr. Michael Reynolds', date: '2026-12-08', time: '11:00 AM', reason: 'Routine Check-up', status: 'Confirmed' },
        { id: 'seed-3', patient: 'Laura Mitchell', doctor: 'Dr. Elena Santos', date: '2026-12-08', time: '02:00 PM', reason: 'Annual Physical', status: 'Confirmed' }
    ]);
    const [lastConfirmed, setLastConfirmed] = useState(null);

    const handleDatePick = (dateStr) => {
        setInternalDate(dateStr);
        onSelectDate?.(dateStr);
        setLastConfirmed(null);
    };

    const allCombinedBookings = useMemo(() => {
        const mappedExternal = (existingAppointments || []).map((a, idx) => ({
            id: a.id || `ext-${idx}`,
            patient: a.student_name || a.patient_name || a.patient || 'Clinic Patient',
            doctor: a.staff_name || a.doctor_name || a.doctor || CLINIC_DOCTORS[0].name,
            date: String(a.appointment_date || a.date || '').slice(0, 10),
            time: normalizeTimeTo12h(a.appointment_time || a.time || ''),
            reason: a.reason || 'Consultation',
            status: a.status || 'Confirmed'
        }));
        return [...localBookings, ...mappedExternal];
    }, [localBookings, existingAppointments]);

    const dateStatus = getClinicDateStatus(selectedDate);
    const activeDocObj = CLINIC_DOCTORS.find(d => d.name === selectedDoctor) || CLINIC_DOCTORS[0];
    const isDoctorOff = activeDocObj.offDays.includes(dateStatus.dayOfWeek);

    const bookedTimesForDoctor = useMemo(() => {
        return new Set(
            allCombinedBookings
                .filter(b => b.date === selectedDate && b.doctor === selectedDoctor && !['cancelled', 'rejected'].includes(String(b.status).toLowerCase()))
                .map(b => b.time)
        );
    }, [allCombinedBookings, selectedDate, selectedDoctor]);

    const monthLabel = new Date(viewYear, viewMonth, 1).toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
    const firstWeekday = new Date(viewYear, viewMonth, 1).getDay();
    const daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate();

    const changeMonth = (delta) => {
        const next = new Date(viewYear, viewMonth + delta, 1);
        setViewYear(next.getFullYear());
        setViewMonth(next.getMonth());
    };

    const handleConfirmBooking = (e) => {
        e.preventDefault();
        if (dateStatus.closed || isDoctorOff || !selectedSlot || bookedTimesForDoctor.has(selectedSlot)) return;

        const newBooking = {
            id: `local-${Date.now()}`,
            patient: (mode === 'patient' ? (defaultPatientName || patientName) : patientName).trim() || 'Clinic Patient',
            doctor: selectedDoctor,
            date: selectedDate,
            time: selectedSlot,
            reason: reason.trim() || 'Clinic Consultation',
            status: 'Confirmed'
        };

        setLocalBookings(prev => [newBooking, ...prev]);
        setLastConfirmed(newBooking);
        onAppointmentBooked?.(newBooking);

        // Automatically advance selectedSlot to next open slot for multi-booking convenience
        const nextOpen = CLINIC_TIME_SLOTS.find(s => s !== selectedSlot && !bookedTimesForDoctor.has(s));
        setSelectedSlot(nextOpen || '');
    };

    return (
        <div className="ccars-calendar-booking-grid">
            {/* LEFT: MONTHLY CALENDAR */}
            <div className="ccars-rev-card">
                <div className="ccars-cal-topbar">
                    <div>
                        <h3 className="ccars-card-heading">
                            <CalendarDays size={18} color="#0f5132" /> {monthLabel}
                        </h3>
                        <p className="ccars-card-sub">
                            Today: <strong>Tuesday, Dec 8, 2026</strong> • Sat, Sun & Holidays Closed
                        </p>
                    </div>
                    <div className="ccars-cal-nav">
                        <button type="button" className="ccars-icon-btn" onClick={() => changeMonth(-1)} aria-label="Previous month">
                            <ChevronLeft size={16} />
                        </button>
                        <button
                            type="button"
                            className="ccars-today-pill"
                            onClick={() => { setViewYear(2026); setViewMonth(11); handleDatePick(DEFAULT_TODAY); }}
                        >
                            Dec 8 (Today)
                        </button>
                        <button type="button" className="ccars-icon-btn" onClick={() => changeMonth(1)} aria-label="Next month">
                            <ChevronRight size={16} />
                        </button>
                    </div>
                </div>

                <div className="ccars-cal-weekdays">
                    {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map(day => (
                        <span key={day}>{day}</span>
                    ))}
                </div>

                <div className="ccars-cal-days">
                    {Array.from({ length: firstWeekday }).map((_, idx) => (
                        <div key={`empty-${idx}`} className="ccars-cal-day empty" />
                    ))}

                    {Array.from({ length: daysInMonth }, (_, idx) => {
                        const dayNum = idx + 1;
                        const dateStr = `${viewYear}-${String(viewMonth + 1).padStart(2, '0')}-${String(dayNum).padStart(2, '0')}`;
                        const st = getClinicDateStatus(dateStr);
                        const isToday = dateStr === DEFAULT_TODAY;
                        const isSelected = dateStr === selectedDate;
                        const count = allCombinedBookings.filter(b => b.date === dateStr).length;

                        const classes = [
                            'ccars-cal-day',
                            isToday ? 'is-today' : '',
                            isSelected && !st.closed ? 'is-selected' : '',
                            st.type === 'holiday' ? 'is-holiday' : '',
                            st.type === 'weekend' ? 'is-closed' : ''
                        ].filter(Boolean).join(' ');

                        return (
                            <button
                                key={dateStr}
                                type="button"
                                className={classes}
                                title={st.reason}
                                onClick={() => handleDatePick(dateStr)}
                            >
                                <span className="ccars-cal-num">{dayNum}</span>
                                <span className="ccars-cal-tag">
                                    {st.type === 'holiday' ? 'Holiday' : st.closed ? 'Closed' : isToday ? 'Today' : count > 0 ? `${count} appt` : 'Open'}
                                </span>
                            </button>
                        );
                    })}
                </div>

                <div className="ccars-cal-legend">
                    <span><i className="dot today" /> Today (Tue Dec 8)</span>
                    <span><i className="dot open" /> Open (8AM–4PM)</span>
                    <span><i className="dot closed" /> Sat/Sun Closed</span>
                    <span><i className="dot holiday" /> Holiday (e.g. Dec 25)</span>
                </div>
            </div>

            {/* RIGHT: DOCTOR AVAILABILITY CHECKER & MULTI-BOOKING FORM */}
            <div className="ccars-rev-card">
                <div className="ccars-cal-topbar" style={{ marginBottom: 12 }}>
                    <div>
                        <h3 className="ccars-card-heading">
                            <Stethoscope size={18} color="#0f5132" /> Doctor Availability & Booking
                        </h3>
                        <p className="ccars-card-sub">{formatReadableDate(selectedDate)}</p>
                    </div>
                    <span className="ccars-hours-tag">
                        <Clock size={12} /> 8:00 AM – 4:00 PM
                    </span>
                </div>

                {lastConfirmed ? (
                    <div className="ccars-booking-confirmed">
                        <div className="ccars-confirmed-icon">
                            <CheckCircle2 size={28} />
                        </div>
                        <h4>Appointment Booked!</h4>
                        <p>
                            <strong>{lastConfirmed.patient}</strong> with <strong>{lastConfirmed.doctor}</strong><br />
                            {formatReadableDate(lastConfirmed.date)} at <strong>{lastConfirmed.time}</strong>
                        </p>
                        <div className="ccars-confirmed-actions">
                            <button
                                type="button"
                                className="ccars-btn-emerald"
                                onClick={() => { setLastConfirmed(null); setReason(''); }}
                            >
                                <Plus size={15} /> Book Another Appointment
                            </button>
                        </div>
                    </div>
                ) : (
                    <form onSubmit={handleConfirmBooking} className="ccars-booking-form">
                        {dateStatus.closed && (
                            <div className="ccars-closed-alert" role="alert">
                                <AlertTriangle size={16} />
                                <div>
                                    <strong>Clinic Closed — Booking Disabled</strong>
                                    <p>{dateStatus.reason}. Please pick an open weekday (Mon–Fri) excluding holidays.</p>
                                </div>
                            </div>
                        )}

                        {mode === 'doctor' && (
                            <div className="ccars-form-field">
                                <label>Patient Name</label>
                                <input
                                    type="text"
                                    value={patientName}
                                    onChange={(e) => setPatientName(e.target.value)}
                                    placeholder="Enter patient full name"
                                    required
                                />
                            </div>
                        )}

                        {/* Live Availability Summary for All Doctors */}
                        <div className="ccars-form-field">
                            <label>Select Physician (Live Slot Availability)</label>
                            <div className="ccars-doctor-pills">
                                {CLINIC_DOCTORS.map(doc => {
                                    const off = doc.offDays.includes(dateStatus.dayOfWeek);
                                    const taken = allCombinedBookings.filter(b => b.date === selectedDate && b.doctor === doc.name).length;
                                    const openCount = dateStatus.closed || off ? 0 : Math.max(0, CLINIC_TIME_SLOTS.length - taken);
                                    const active = selectedDoctor === doc.name;
                                    return (
                                        <button
                                            key={doc.id}
                                            type="button"
                                            className={`ccars-doc-pill ${active ? 'active' : ''}`}
                                            onClick={() => setSelectedDoctor(doc.name)}
                                        >
                                            <div>
                                                <strong>{doc.name}</strong>
                                                <span>{doc.specialty} • {doc.room}</span>
                                            </div>
                                            <em className={openCount > 0 ? 'avail' : 'unavail'}>
                                                {dateStatus.closed ? 'Closed' : off ? 'Off Duty' : `${openCount} open`}
                                            </em>
                                        </button>
                                    );
                                })}
                            </div>
                        </div>

                        {!dateStatus.closed && isDoctorOff && (
                            <div className="ccars-warn-banner">
                                {selectedDoctor} is off duty on {formatReadableDate(selectedDate)}. Choose another physician or date.
                            </div>
                        )}

                        {/* 8:00 AM - 4:00 PM Slot Selector */}
                        <div className="ccars-form-field">
                            <label>Select Time Slot (Clinic Closing Time: 4:00 PM)</label>
                            <div className="ccars-slot-grid">
                                {CLINIC_TIME_SLOTS.map(slot => {
                                    const taken = bookedTimesForDoctor.has(slot);
                                    const disabled = dateStatus.closed || isDoctorOff || taken;
                                    const isChosen = !disabled && selectedSlot === slot;
                                    return (
                                        <button
                                            key={slot}
                                            type="button"
                                            disabled={disabled}
                                            className={`ccars-slot-btn ${isChosen ? 'selected' : ''} ${disabled ? 'disabled' : ''}`}
                                            onClick={() => setSelectedSlot(slot)}
                                        >
                                            <span>{slot}</span>
                                            <small>{taken ? 'Booked' : isDoctorOff || dateStatus.closed ? 'Closed' : 'Open'}</small>
                                        </button>
                                    );
                                })}
                                <button type="button" disabled className="ccars-slot-btn closing">
                                    <span>04:00 PM</span>
                                    <small>Closing Time</small>
                                </button>
                            </div>
                        </div>

                        <div className="ccars-form-field">
                            <label>Reason for Consultation</label>
                            <input
                                type="text"
                                value={reason}
                                onChange={(e) => setReason(e.target.value)}
                                placeholder="e.g., Follow-up checkup, fever consultation, medical clearance..."
                                disabled={dateStatus.closed || isDoctorOff}
                            />
                        </div>

                        <button
                            type="submit"
                            className="ccars-btn-emerald full"
                            disabled={dateStatus.closed || isDoctorOff || !selectedSlot || bookedTimesForDoctor.has(selectedSlot)}
                        >
                            Confirm Appointment ({selectedSlot || 'Select Slot'})
                        </button>
                    </form>
                )}
            </div>
        </div>
    );
}
