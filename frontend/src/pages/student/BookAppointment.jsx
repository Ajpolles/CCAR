import { apiFetch } from '../../services/api';
import { formatTime12 } from '../../utils/timeFormat';
import { useState, useContext, useEffect, useCallback, useMemo, useRef } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { canonicalSpecialty } from '../../components/specialtyUtils';
import { AuthContext } from '../../context/AuthContext';
import { Calendar } from 'lucide-react';
import './Dashboard.css';

export default function BookAppointment({ embedded = false } = {}) {
    const { user } = useContext(AuthContext);
    const navigate = useNavigate();
    const [searchParams, setSearchParams] = useSearchParams();
    const waitlistPrefillApplied = useRef(false);

    const [formData, setFormData] = useState({
        date: /^\d{4}-\d{2}-\d{2}$/.test(searchParams.get('date') || '') ? searchParams.get('date') : '',
        time: '',
        reason: ''
    });

    const [feedback, setFeedback] = useState({ error: '', success: '' });
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [schedules, setSchedules] = useState([]);
    const [appointmentTypes, setAppointmentTypes] = useState([]);
    const [studentProfile, setStudentProfile] = useState(null);
    const [additionalInformation, setAdditionalInformation] = useState({});
    const [reviewing, setReviewing] = useState(false);
    const [loadingSchedules, setLoadingSchedules] = useState(Boolean(user?.token));
    const [slots, setSlots] = useState([]);
    const [loadingSlots, setLoadingSlots] = useState(false);
    const [supportingDocuments, setSupportingDocuments] = useState([]);
    const [documentUploading, setDocumentUploading] = useState(false);
    const [documentError, setDocumentError] = useState('');
    const [doctorFilter, setDoctorFilter] = useState(() => searchParams.get('doctor_id') || null);
    const [advanceRequested, setAdvanceRequested] = useState(false);
    const [flexibleTime, setFlexibleTime] = useState(false);
    const [advanceForm, setAdvanceForm] = useState({
        preferred_time: '',
        preferred_end_time: '',
        alternative_date: '',
        alternative_time: ''
    });
    const [consentPolicy, setConsentPolicy] = useState(null);
    const [professionTemplates, setProfessionTemplates] = useState([]);
    const [doctorsList, setDoctorsList] = useState([]);
    const [professionAcknowledged, setProfessionAcknowledged] = useState(false);
    const [showProfessionDisclaimer, setShowProfessionDisclaimer] = useState(false);
    const [professionLoadFailed, setProfessionLoadFailed] = useState(false);
    const [consentAcknowledged, setConsentAcknowledged] = useState(false);
    const [signatureName, setSignatureName] = useState('');

    // A schedule matching a concrete calendar date:
    // legacy rows match their exact date; recurring weekly templates match by weekday.
    const isScheduleOnDate = (schedule, dateKey) => Boolean(
        schedule &&
        dateKey &&
        (
            schedule.is_recurring
                ? Number(schedule.weekday) === new Date(`${dateKey}T00:00:00`).getDay()
                : String(schedule.available_date || '').slice(0, 10) === dateKey
        )
    );

    const WEEKDAY_NAMES = [
        'Sunday', 'Monday', 'Tuesday', 'Wednesday',
        'Thursday', 'Friday', 'Saturday'
    ];

    const waitlistTypeId = searchParams.get('appointment_type_id');
    const waitlistDate = searchParams.get('date');
    const waitlistTime = searchParams.get('time');

    // Load schedules with diagnostic logging.
    const loadSchedules = useCallback(async () => {
        console.log('[SCHEDULES] Requesting /api/schedules');

        try {
            const res = await apiFetch('/api/schedules', {
                headers: {
                    Authorization: `Bearer ${user?.token}`
                }
            });

            const data = await res.json();

            console.log('[SCHEDULES] HTTP status:', res.status);
            console.log('[SCHEDULES] API response:', data);

            if (!res.ok) {
                throw new Error(data.error || 'Could not load available schedules.');
            }

            if (!Array.isArray(data)) {
                console.error('[SCHEDULES] Invalid response: expected an array.', data);
                setSchedules([]);
                throw new Error('The schedule API returned an invalid response.');
            }

            console.log('[SCHEDULES] Total schedules:', data.length);
            setSchedules(data);
        } catch (error) {
            console.error('[SCHEDULES] Loading failed:', error);
            throw error;
        }
    }, [user?.token]);

    const loadAppointmentTypes = useCallback(async () => {
        const res = await apiFetch('/api/appointment-types', {
            headers: { Authorization: `Bearer ${user?.token}` }
        });

        const data = await res.json();

        if (!res.ok) {
            throw new Error(data.error || 'Could not load appointment types.');
        }

        setAppointmentTypes(Array.isArray(data) ? data : []);
    }, [user?.token]);

    const loadStudentProfile = useCallback(async () => {
        const res = await apiFetch('/api/student/profile', {
            headers: { Authorization: `Bearer ${user?.token}` }
        });

        const data = await res.json();

        if (!res.ok) {
            throw new Error(data.error || 'Could not load your profile.');
        }

        setStudentProfile(data);
    }, [user?.token]);

    const loadConsentPolicy = useCallback(async () => {
        const res = await apiFetch('/api/appointment-consent', {
            headers: { Authorization: `Bearer ${user?.token}` }
        });

        const data = await res.json();

        if (!res.ok) {
            throw new Error(data.error || 'Could not load the appointment disclaimer.');
        }

        setConsentPolicy(data);
    }, [user?.token]);

    // Profession disclaimers and doctor directory are supplementary.
    const loadProfessionData = useCallback(async () => {
        const headers = { Authorization: `Bearer ${user?.token}` };

        const [templatesRes, doctorsRes] = await Promise.all([
            apiFetch('/api/profession-disclaimers', { headers }).catch(() => null),
            apiFetch('/api/doctors', { headers }).catch(() => null)
        ]);

        if (templatesRes?.ok) {
            const data = await templatesRes.json().catch(() => []);

            if (Array.isArray(data)) {
                setProfessionTemplates(data);
            }
        } else {
            setProfessionLoadFailed(true);
        }

        if (doctorsRes?.ok) {
            const data = await doctorsRes.json().catch(() => []);

            if (Array.isArray(data)) {
                setDoctorsList(data);
            }
        }
    }, [user?.token]);

    useEffect(() => {
        let active = true;

        if (user?.token) {
            Promise.resolve()
                .then(() => Promise.all([
                    loadSchedules(),
                    loadAppointmentTypes(),
                    loadStudentProfile(),
                    loadConsentPolicy(),
                    loadProfessionData()
                ]))
                .catch(error => {
                    if (active) {
                        setFeedback({
                            error: error.message || 'Could not load available schedules.',
                            success: ''
                        });
                    }
                })
                .finally(() => {
                    if (active) setLoadingSchedules(false);
                });
        }

        return () => {
            active = false;
        };
    }, [
        loadAppointmentTypes,
        loadConsentPolicy,
        loadProfessionData,
        loadSchedules,
        loadStudentProfile,
        user?.token
    ]);

    const selectedSchedule = schedules.find(
        schedule => String(schedule.id) === String(formData.schedule_id)
    );

    const selectedAppointmentType = appointmentTypes.find(
        type => String(type.id) === String(formData.appointment_type_id)
    );

    // First filter schedules by date.
    const schedulesMatchingDate = formData.date
        ? schedules.filter(schedule => isScheduleOnDate(schedule, formData.date))
        : schedules;

    // Then filter by selected doctor, if applicable.
    const schedulesForDate = schedulesMatchingDate.filter(
        schedule =>
            !doctorFilter ||
            String(schedule.user_id) === String(doctorFilter)
    );

    const selectedDoctorSchedule = schedules.find(
        schedule => String(schedule.user_id) === String(doctorFilter)
    );

    const selectedDoctorName = doctorFilter
        ? (
            `${selectedDoctorSchedule?.admin_first_name || ''} ${selectedDoctorSchedule?.admin_last_name || ''}`.trim()
            || doctorsList.find(doctor => String(doctor.id) === String(doctorFilter))?.name
            || ''
        )
        : '';

    // Log filtering results only when relevant values change.
    useEffect(() => {
        console.log('[SCHEDULES] Selected date:', formData.date);
        console.log('[SCHEDULES] Doctor filter:', doctorFilter);
        console.log('[SCHEDULES] All schedules:', schedules);
        console.log('[SCHEDULES] Schedules matching date:', schedulesMatchingDate);
        console.log('[SCHEDULES] Final filtered schedules:', schedulesForDate);
        console.log('[SCHEDULES] Selected schedule:', selectedSchedule);
    }, [
        formData.date,
        doctorFilter,
        schedules,
        schedulesMatchingDate.length,
        schedulesForDate.length,
        selectedSchedule
    ]);

    // Resolve the applicable profession disclaimer.
    const professionTemplate = useMemo(() => {
        if (!professionTemplates.length) return null;

        const byKey = Object.fromEntries(
            professionTemplates.map(template => [
                template.profession_key,
                template
            ])
        );

        const doctorPosition = selectedSchedule?.admin_position
            || doctorsList.find(
                doctor => String(doctor.id) === String(doctorFilter)
            )?.position;

        const candidates = [
            canonicalSpecialty(doctorPosition),
            canonicalSpecialty(selectedAppointmentType?.name)
        ];

        for (const candidate of candidates) {
            if (candidate && byKey[candidate]) {
                return byKey[candidate];
            }
        }

        return byKey.general || null;
    }, [
        professionTemplates,
        selectedSchedule,
        doctorsList,
        doctorFilter,
        selectedAppointmentType
    ]);

    useEffect(() => {
        Promise.resolve().then(() => setProfessionAcknowledged(false));
    }, [
        professionTemplate?.profession_key,
        professionTemplate?.version,
        doctorFilter,
        formData.schedule_id,
        formData.appointment_type_id
    ]);

    useEffect(() => {
        let active = true;

        Promise.resolve().then(() => {
            if (
                !active ||
                loadingSchedules ||
                waitlistPrefillApplied.current ||
                !waitlistTypeId ||
                !waitlistDate ||
                !waitlistTime
            ) {
                return;
            }

            waitlistPrefillApplied.current = true;

            const type = appointmentTypes.find(
                item => String(item.id) === waitlistTypeId
            );

            const schedule = schedules.find(item => {
                const start = String(item.start_time).slice(0, 5);
                const end = String(item.end_time).slice(0, 5);
                const minutes = Number(type?.duration_minutes) || 0;

                const [hour, minute] = waitlistTime.split(':').map(Number);
                const offered = hour * 60 + minute;

                const [startHour, startMinute] = start.split(':').map(Number);
                const [endHour, endMinute] = end.split(':').map(Number);

                const startMinutes = startHour * 60 + startMinute;
                const endMinutes = endHour * 60 + endMinute;

                return isScheduleOnDate(item, waitlistDate) &&
                    type &&
                    offered >= startMinutes &&
                    offered + minutes <= endMinutes;
            });

            if (!type || !schedule) {
                setFeedback({
                    error: 'The offered time is no longer listed in an available schedule. Choose a current schedule and time.',
                    success: ''
                });
                return;
            }

            setAdditionalInformation(
                Object.fromEntries(
                    (type.required_information || []).map(field => [field, ''])
                )
            );

            setFormData(current => ({
                ...current,
                appointment_type_id: String(type.id),
                schedule_id: String(schedule.id),
                date: waitlistDate,
                time: ''
            }));
        });

        return () => {
            active = false;
        };
    }, [
        appointmentTypes,
        loadingSchedules,
        schedules,
        waitlistDate,
        waitlistTime,
        waitlistTypeId
    ]);

    // Calendar slot click: prefill schedule and date.
    useEffect(() => {
        let active = true;

        Promise.resolve().then(() => {
            if (
                !active ||
                loadingSchedules ||
                waitlistPrefillApplied.current
            ) {
                return;
            }

            const scheduleId = searchParams.get('schedule_id');
            const date = searchParams.get('date');

            if (!scheduleId || !date) return;

            const schedule = schedules.find(
                item => String(item.id) === scheduleId
            );

            if (!schedule || !isScheduleOnDate(schedule, date)) return;

            waitlistPrefillApplied.current = true;

            setFormData(current => ({
                ...current,
                schedule_id: String(schedule.id),
                date
            }));
        });

        return () => {
            active = false;
        };
    }, [loadingSchedules, schedules, searchParams]);

    // Doctor-selection page may carry an appointment type into booking.
    const typePrefillApplied = useRef(false);

    useEffect(() => {
        const carriedTypeId = searchParams.get('appointment_type_id');

        if (
            !carriedTypeId ||
            typePrefillApplied.current ||
            !appointmentTypes.length
        ) {
            return;
        }

        const type = appointmentTypes.find(
            item => String(item.id) === carriedTypeId
        );

        if (!type) return;

        typePrefillApplied.current = true;

        Promise.resolve().then(() => {
            setAdditionalInformation(
                Object.fromEntries(
                    (type.required_information || []).map(field => [field, ''])
                )
            );

            setFormData(current => ({
                ...current,
                appointment_type_id: String(type.id),
                time: ''
            }));
        });
    }, [appointmentTypes, searchParams]);

    // Load available slots for the selected schedule and appointment type.
    useEffect(() => {
        let active = true;

        if (user?.token && selectedSchedule && selectedAppointmentType) {
            Promise.resolve()
                .then(async () => {
                    setLoadingSlots(true);

                    const params = new URLSearchParams({
                        date: formData.date,
                        schedule_id: formData.schedule_id,
                        appointment_type_id: formData.appointment_type_id
                    });

                    console.log(
                        '[SLOTS] Requesting available slots:',
                        params.toString()
                    );

                    const response = await apiFetch(
                        `/api/available-slots?${params}`,
                        {
                            headers: {
                                Authorization: `Bearer ${user.token}`
                            }
                        }
                    );

                    const data = await response.json();

                    console.log('[SLOTS] HTTP status:', response.status);
                    console.log('[SLOTS] API response:', data);

                    if (!response.ok) {
                        throw new Error(
                            data.error || 'Could not load available time slots.'
                        );
                    }

                    if (active) {
                        setSlots(Array.isArray(data) ? data : []);
                    }
                })
                .catch(error => {
                    console.error('[SLOTS] Loading failed:', error);

                    if (active) {
                        setFeedback({
                            error: error.message || 'Could not load available time slots.',
                            success: ''
                        });
                    }
                })
                .finally(() => {
                    if (active) setLoadingSlots(false);
                });
        } else {
            setSlots([]);
            setLoadingSlots(false);
        }

        return () => {
            active = false;
        };
    }, [
        formData.appointment_type_id,
        formData.date,
        formData.schedule_id,
        selectedAppointmentType,
        selectedSchedule,
        user?.token
    ]);

    useEffect(() => {
        let active = true;

        Promise.resolve().then(() => {
            if (
                !active ||
                !waitlistPrefillApplied.current ||
                loadingSlots ||
                !slots.length ||
                !waitlistTime ||
                formData.time
            ) {
                return;
            }

            if (
                slots.some(
                    slot => String(slot.time).slice(0, 5) === waitlistTime.slice(0, 5)
                )
            ) {
                setFormData(current => ({
                    ...current,
                    time: waitlistTime.slice(0, 5)
                }));

                setSearchParams({}, { replace: true });
            } else if (selectedSchedule && selectedAppointmentType) {
                setFeedback({
                    error: 'The offered time has already been taken. Other available times are shown below.',
                    success: ''
                });

                setSearchParams({}, { replace: true });
            }
        });

        return () => {
            active = false;
        };
    }, [
        formData.time,
        loadingSlots,
        selectedAppointmentType,
        selectedSchedule,
        setSearchParams,
        slots,
        waitlistTime
    ]);

    const timeValue = value => formatTime12(value);

    const handleChange = e => {
        setReviewing(false);

        if (e.target.name === 'appointment_type_id') {
            setSlots([]);

            const type = appointmentTypes.find(
                item => String(item.id) === e.target.value
            );

            setAdditionalInformation(
                Object.fromEntries(
                    (type?.required_information || []).map(field => [field, ''])
                )
            );

            setFormData({
                ...formData,
                appointment_type_id: e.target.value,
                time: ''
            });

            return;
        }

        if (e.target.name === 'schedule_id') {
            const schedule = schedules.find(
                item => String(item.id) === e.target.value
            );

            setSlots([]);

            setFormData({
                ...formData,
                schedule_id: e.target.value,
                date: schedule
                    ? (
                        isScheduleOnDate(schedule, formData.date)
                            ? formData.date
                            : String(schedule.available_date || '').slice(0, 10)
                    )
                    : '',
                time: ''
            });

            return;
        }

        if (e.target.name === 'date') {
            setSlots([]);

            setFormData(current => {
                const schedule = schedules.find(
                    item => String(item.id) === current.schedule_id
                );

                const scheduleMatchesDate = isScheduleOnDate(
                    schedule,
                    e.target.value
                );

                return {
                    ...current,
                    date: e.target.value,
                    time: '',
                    ...(scheduleMatchesDate ? {} : { schedule_id: '' })
                };
            });

            return;
        }

        setFormData({
            ...formData,
            [e.target.name]: e.target.value
        });
    };

    const uploadSupportingDocument = async event => {
        const file = event.target.files?.[0];
        event.target.value = '';

        if (!file) return;

        setDocumentError('');
        setDocumentUploading(true);

        try {
            const response = await apiFetch('/api/student/documents', {
                method: 'POST',
                headers: {
                    Authorization: `Bearer ${user.token}`,
                    'Content-Type': file.type,
                    'X-Document-Name': encodeURIComponent(file.name)
                },
                body: file
            });

            const data = await response.json().catch(() => ({}));

            if (!response.ok) {
                throw new Error(data.error || 'Could not upload the document.');
            }

            setSupportingDocuments(items => [data, ...items]);
        } catch (error) {
            setDocumentError(
                error.message || 'Could not upload the document.'
            );
        } finally {
            setDocumentUploading(false);
        }
    };

    const acceptProfessionDisclaimer = () => {
        setProfessionAcknowledged(true);
        setShowProfessionDisclaimer(false);
        setConsentAcknowledged(false);
        setSignatureName('');
        setReviewing(true);
    };

    const declineProfessionDisclaimer = () => {
        setShowProfessionDisclaimer(false);
    };

    useEffect(() => {
        if (!showProfessionDisclaimer) return;

        const previousOverflow = document.body.style.overflow;

        document.body.style.overflow = 'hidden';

        const onKey = event => {
            if (event.key === 'Escape') {
                declineProfessionDisclaimer();
            }
        };

        window.addEventListener('keydown', onKey);

        return () => {
            document.body.style.overflow = previousOverflow;
            window.removeEventListener('keydown', onKey);
        };
    }, [showProfessionDisclaimer]);

    const handleSubmit = async e => {
        e.preventDefault();

        console.log('[BOOKING] Submit handler reached');
        console.log('[BOOKING] Form data:', formData);
        console.log('[BOOKING] Selected type:', selectedAppointmentType);
        console.log('[BOOKING] Selected schedule:', selectedSchedule);
        console.log('[BOOKING] Advance request:', advanceRequested);
        console.log('[BOOKING] Consent acknowledged:', consentAcknowledged);

        setFeedback({ error: '', success: '' });

        if (!reviewing) {
            if (professionTemplate && !professionAcknowledged) {
                setShowProfessionDisclaimer(true);
                return;
            }

            setConsentAcknowledged(false);
            setSignatureName('');
            setReviewing(true);
            return;
        }

        if (professionTemplate && !professionAcknowledged) {
            setShowProfessionDisclaimer(true);
            return;
        }

        if (!consentAcknowledged) {
            setFeedback({
                error: 'Acknowledge the appointment disclaimer before confirming.',
                success: ''
            });
            return;
        }

        if (advanceRequested) {
            if (!advanceForm.preferred_time) {
                setFeedback({
                    error: 'Choose a preferred time for your advance appointment request.',
                    success: ''
                });
                return;
            }

            if (
                advanceForm.preferred_end_time &&
                advanceForm.preferred_end_time <= advanceForm.preferred_time
            ) {
                setFeedback({
                    error: 'The preferred end time must be after the preferred start time.',
                    success: ''
                });
                return;
            }
        }

        setIsSubmitting(true);

        try {
            if (!selectedAppointmentType) {
                throw new Error('Choose an active appointment type.');
            }

            // Availability does not block submission: students may submit
            // without a schedule and/or without an available slot. The
            // backend saves such requests as pending clinic review instead
            // of rejecting them. An empty time is only acceptable with the
            // explicit flexible-time option — never submitted silently.
            if (!advanceRequested && !flexibleTime && !formData.time) {
                throw new Error('Choose a preferred time, or select flexible time if you have no preferred time.');
            }

            const consent = {
                version: consentPolicy?.version,
                acknowledged: consentAcknowledged,
                signature_name: signatureName
            };

            const professionAcknowledgment = professionTemplate
                ? {
                    version: professionTemplate.version,
                    acknowledged: professionAcknowledged
                }
                : undefined;

            console.log('[BOOKING] Sending appointment API request');

            const requestPayload = advanceRequested
                ? {
                    date: formData.date,
                    time: advanceForm.preferred_time,
                    ...(advanceForm.preferred_end_time
                        ? {
                            preferred_end_time: advanceForm.preferred_end_time
                        }
                        : {}),
                    ...(advanceForm.alternative_date
                        ? {
                            alternative_date: advanceForm.alternative_date
                        }
                        : {}),
                    ...(advanceForm.alternative_time
                        ? {
                            alternative_time: advanceForm.alternative_time
                        }
                        : {}),
                    reason: formData.reason,
                    appointment_type_id: formData.appointment_type_id,
                    additional_information: {
                        ...additionalInformation,
                        ...(doctorFilter
                            ? {
                                preferred_doctor_id: String(doctorFilter),
                                ...(selectedDoctorName
                                    ? {
                                        preferred_doctor_name: selectedDoctorName
                                    }
                                    : {})
                            }
                            : {})
                    },
                    consent,
                    profession_acknowledgment: professionAcknowledgment
                }
                : {
                    date: formData.date,
                    time: flexibleTime ? '' : formData.time,
                    ...(flexibleTime ? { flexible_time: true } : {}),
                    reason: formData.reason,
                    schedule_id: formData.schedule_id || null,
                    appointment_type_id: formData.appointment_type_id,
                    additional_information: {
                        ...additionalInformation,
                        ...(doctorFilter
                            ? { preferred_doctor_id: String(doctorFilter) }
                            : {})
                    },
                    consent,
                    profession_acknowledgment: professionAcknowledgment
                };

            console.log(
                '[BOOKING] Request endpoint:',
                advanceRequested
                    ? '/api/appointments/advance'
                    : '/api/appointments'
            );

            console.log('[BOOKING] Request payload:', requestPayload);

            const res = await apiFetch(
                advanceRequested
                    ? '/api/appointments/advance'
                    : '/api/appointments',
                {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        Authorization: `Bearer ${user.token}`
                    },
                    body: JSON.stringify(requestPayload)
                }
            );

            const data = await res.json();

            console.log('[BOOKING] HTTP status:', res.status);
            console.log('[BOOKING] API response:', data);

            if (
                !res.ok &&
                data.error?.includes('current appointment disclaimer')
            ) {
                await loadConsentPolicy();

                setConsentAcknowledged(false);
                setSignatureName('');

                throw new Error(
                    'The clinic updated its appointment disclaimer. Review the latest version before confirming.'
                );
            }

            if (!res.ok) {
                throw new Error(data.error || 'Failed to submit appointment.');
            }

            setFeedback({
                success: advanceRequested
                    ? `${data.message || 'Advance appointment request submitted successfully!'} Redirecting...`
                    : `${data.message || 'Appointment booked successfully!'} Redirecting...`,
                error: ''
            });

            setTimeout(() => {
                navigate('/student/dashboard');
            }, 2000);
        } catch (err) {
            console.error('[BOOKING] Submission failed:', err);

            setFeedback({
                error: err.message,
                success: ''
            });

            setIsSubmitting(false);
        }
    };

    return (
        <div className={embedded ? 'booking-embedded' : 'dashboard-container'}>
            {!embedded && (
                <div className="dashboard-header">
                    <h1>Book a Clinic Appointment</h1>
                    <p>Select your preferred date and time for a consultation.</p>
                </div>
            )}

            <div className={embedded ? undefined : 'section-card form-card'}>
                {!embedded && (
                    <div
                        className="section-header"
                        style={{
                            padding: '0 0 16px 0',
                            borderBottom: 'none'
                        }}
                    >
                        <h3>
                            <Calendar size={18} className="text-green" />
                            {' '}Appointment Form
                        </h3>
                    </div>
                )}

                {feedback.error && (
                    <div className="alert alert-error">{feedback.error}</div>
                )}

                {feedback.success && (
                    <div className="alert alert-success">{feedback.success}</div>
                )}

                <form onSubmit={handleSubmit} className="appointment-form">
                    <p role="status">
                        <strong>Booking steps:</strong> 1. Appointment type · 2. Date &amp; time · 3. Your details · 4. Review &amp; submit
                    </p>

                    <section
                        className={embedded ? 'booking-subcard' : 'section-card'}
                        aria-labelledby="student-booking-profile"
                    >
                        <h3 id="student-booking-profile">Your profile</h3>

                        <p>
                            {studentProfile
                                ? `${studentProfile.name} · ${studentProfile.student_number || 'Student number unavailable'}`
                                : 'Loading your profile…'}
                        </p>

                        {studentProfile && (
                            <p>
                                {[
                                    studentProfile.course,
                                    studentProfile.year_level,
                                    studentProfile.section
                                ].filter(Boolean).join(' · ')}
                            </p>
                        )}
                    </section>

                    <div className="form-group">
                        <label htmlFor="appointment_type_id">
                            Appointment type
                        </label>

                        <select
                            id="appointment_type_id"
                            name="appointment_type_id"
                            value={formData.appointment_type_id || ''}
                            onChange={handleChange}
                            required
                            disabled={loadingSchedules || appointmentTypes.length === 0}
                        >
                            <option value="">
                                {loadingSchedules
                                    ? 'Loading appointment types…'
                                    : 'Choose an appointment type'}
                            </option>

                            {appointmentTypes.map(type => (
                                <option key={type.id} value={type.id}>
                                    {type.name} ({type.duration_minutes} min)
                                    {type.requires_approval
                                        ? ' · Staff approval required'
                                        : ''}
                                </option>
                            ))}
                        </select>

                        {!loadingSchedules && appointmentTypes.length === 0 && (
                            <p role="status">
                                The clinic has not configured any bookable appointment types yet.
                            </p>
                        )}

                        {selectedAppointmentType?.description && (
                            <p>{selectedAppointmentType.description}</p>
                        )}
                    </div>

                    {(selectedAppointmentType?.required_information || []).map(field => (
                        <div className="form-group" key={field}>
                            <label htmlFor={`required-${field}`}>
                                {field.replace(/[_-]/g, ' ')} (required)
                            </label>

                            <input
                                id={`required-${field}`}
                                value={additionalInformation[field] || ''}
                                onChange={event =>
                                    setAdditionalInformation({
                                        ...additionalInformation,
                                        [field]: event.target.value
                                    })
                                }
                                onFocus={() => setReviewing(false)}
                                required
                                maxLength={1000}
                            />
                        </div>
                    ))}

                    <div className="form-group">
                        <label htmlFor="date">Date</label>

                        <input
                            type="date"
                            id="date"
                            name="date"
                            value={formData.date}
                            onChange={handleChange}
                            required
                        />

                        <p>
                            Pick your preferred date. You can choose a published clinic schedule for that date, or submit an advance appointment request below.
                        </p>
                    </div>

                    {doctorFilter && (
                        <p role="status">
                            Showing schedules for doctor:{' '}
                            <strong>{selectedDoctorName || 'Selected doctor'}</strong>{' '}

                            <button
                                type="button"
                                onClick={() => {
                                    setDoctorFilter(null);
                                    setSlots([]);

                                    setFormData(current => ({
                                        ...current,
                                        schedule_id: '',
                                        time: ''
                                    }));
                                }}
                            >
                                Show all doctors
                            </button>
                        </p>
                    )}

                    <div className="form-group">
                        <label htmlFor="schedule_id">
                            Clinic schedule (optional)
                        </label>

                        <select
                            id="schedule_id"
                            name="schedule_id"
                            value={formData.schedule_id || ''}
                            onChange={handleChange}
                            disabled={loadingSchedules || schedulesForDate.length === 0}
                        >
                            <option value="">
                                {loadingSchedules
                                    ? 'Loading schedules…'
                                    : 'No schedule preference — clinic will assign one'}
                            </option>

                            {schedulesForDate.map(schedule => (
                                <option key={schedule.id} value={schedule.id}>
                                    {schedule.is_recurring
                                        ? `${WEEKDAY_NAMES[Number(schedule.weekday)]}s (weekly)`
                                        : String(schedule.available_date).slice(0, 10)}
                                    {' · '}
                                    {schedule.admin_first_name} {schedule.admin_last_name}
                                    {' · '}
                                    {timeValue(schedule.start_time)}
                                    {'–'}
                                    {timeValue(schedule.end_time)}
                                </option>
                            ))}
                        </select>

                        {!loadingSchedules && schedules.length === 0 && (
                            <p role="status">
                                There are no available schedules right now. You can still submit an advance appointment request below.
                            </p>
                        )}

                        {!loadingSchedules &&
                            formData.date &&
                            schedulesForDate.length === 0 &&
                            schedules.length > 0 && (
                                <p role="status">
                                    There are no clinic schedules on {formData.date}. Choose another date, or submit an advance appointment request below.
                                </p>
                            )}
                    </div>

                    <div className="form-group">
                        <label htmlFor="time">Time</label>

                        {flexibleTime ? (
                            <p role="status">
                                Flexible time — no preferred time needed. Clinic staff will assign a time when reviewing your request.
                            </p>
                        ) : !loadingSlots &&
                        selectedAppointmentType &&
                        slots.length === 0 ? (
                            <>
                                <input
                                    type="time"
                                    id="time"
                                    name="time"
                                    value={formData.time}
                                    onChange={handleChange}
                                    required={!advanceRequested}
                                />

                                <p role="status">
                                    There are no open slots for this appointment type and schedule.
                                    You can still submit with your preferred time; clinic staff will review it.
                                </p>
                            </>
                        ) : (
                            <select
                                id="time"
                                name="time"
                                value={formData.time}
                                onChange={handleChange}
                                required={!advanceRequested}
                                disabled={
                                    !selectedSchedule ||
                                    !selectedAppointmentType ||
                                    loadingSlots ||
                                    slots.length === 0
                                }
                            >
                                <option value="">
                                    {loadingSlots
                                        ? 'Loading time slots…'
                                        : 'Choose an available time'}
                                </option>

                                {slots.map(slot => (
                                    <option
                                        key={`${slot.schedule_id}-${slot.time}`}
                                        value={slot.time}
                                    >
                                        {timeValue(slot.time)}
                                        {slot.remaining_capacity < selectedAppointmentType.capacity_per_slot
                                            ? ` (${slot.remaining_capacity} spaces left)`
                                            : ''}
                                    </option>
                                ))}
                            </select>
                        )}

                        <label>
                            <input
                                type="checkbox"
                                checked={flexibleTime}
                                disabled={advanceRequested}
                                onChange={event => {
                                    setFlexibleTime(event.target.checked);
                                    setReviewing(false);
                                    if (event.target.checked) {
                                        setFormData(current => ({ ...current, time: '' }));
                                    }
                                }}
                            />
                            {' '}I have no preferred time (flexible)
                        </label>
                    </div>

                    {/* Always available, even when schedules or slots are unavailable. */}
                    <section
                        className={embedded ? 'booking-subcard' : 'section-card'}
                        aria-label="Advance appointment request"
                    >
                        <h3>
                            Advance Appointment Request
                        </h3>

                        <p>
                            Cannot find a suitable clinic schedule or available time? You can still submit an advance appointment request.
                        </p>

                        <p>
                            An advance request does not reserve a time slot or confirm an appointment. Clinic staff will review your preferred date and time and follow up regarding availability.
                        </p>

                        <label>
                            <input
                                type="checkbox"
                                checked={advanceRequested}
                                onChange={event => {
                                    setAdvanceRequested(event.target.checked);
                                    setReviewing(false);
                                }}
                            />
                            {' '}Submit as an advance appointment request instead of a regular booking
                        </label>

                        {advanceRequested && (
                            <>
                                <p>
                                    <strong>Request status:</strong> Pending clinic review. No appointment slot will be reserved by submitting this request.
                                </p>

                                <p>
                                    Preferred date: {formData.date || 'Choose a date above'}.
                                </p>

                                <div className="form-group">
                                    <label htmlFor="preferred_time">
                                        Preferred time (required)
                                    </label>

                                    <input
                                        type="time"
                                        lang="en-US"
                                        id="preferred_time"
                                        name="preferred_time"
                                        value={advanceForm.preferred_time}
                                        onChange={event => {
                                            setReviewing(false);

                                            setAdvanceForm(current => ({
                                                ...current,
                                                preferred_time: event.target.value
                                            }));
                                        }}
                                        required
                                    />
                                </div>

                                <div className="form-group">
                                    <label htmlFor="preferred_end_time">
                                        Preferred end time (optional)
                                    </label>

                                    <input
                                        type="time"
                                        lang="en-US"
                                        id="preferred_end_time"
                                        name="preferred_end_time"
                                        value={advanceForm.preferred_end_time}
                                        onChange={event => {
                                            setReviewing(false);

                                            setAdvanceForm(current => ({
                                                ...current,
                                                preferred_end_time: event.target.value
                                            }));
                                        }}
                                    />
                                </div>

                                <div className="form-group">
                                    <label htmlFor="alternative_date">
                                        Alternative preferred date (optional)
                                    </label>

                                    <input
                                        type="date"
                                        id="alternative_date"
                                        name="alternative_date"
                                        value={advanceForm.alternative_date}
                                        onChange={event => {
                                            setReviewing(false);

                                            setAdvanceForm(current => ({
                                                ...current,
                                                alternative_date: event.target.value
                                            }));
                                        }}
                                    />
                                </div>

                                <div className="form-group">
                                    <label htmlFor="alternative_time">
                                        Alternative preferred time (optional)
                                    </label>

                                    <input
                                        type="time"
                                        lang="en-US"
                                        id="alternative_time"
                                        name="alternative_time"
                                        value={advanceForm.alternative_time}
                                        onChange={event => {
                                            setReviewing(false);

                                            setAdvanceForm(current => ({
                                                ...current,
                                                alternative_time: event.target.value
                                            }));
                                        }}
                                    />
                                </div>
                            </>
                        )}
                    </section>

                    <div className="form-group">
                        <label htmlFor="reason">
                            Reason for Visit / Symptoms (required)
                        </label>

                        <textarea
                            id="reason"
                            name="reason"
                            rows="4"
                            placeholder="Please briefly describe why you need an appointment…"
                            value={formData.reason}
                            onChange={handleChange}
                            required
                        />
                    </div>

                    {!(selectedAppointmentType?.required_information || []).includes('urgency') && (
                        <div className="form-group">
                            <label htmlFor="urgency">Urgency (optional)</label>

                            <select
                                id="urgency"
                                name="urgency"
                                value={additionalInformation.urgency || ''}
                                onChange={event =>
                                    setAdditionalInformation(current => ({
                                        ...current,
                                        urgency: event.target.value
                                    }))
                                }
                                onFocus={() => setReviewing(false)}
                            >
                                <option value="">Not urgent / routine</option>
                                <option value="urgent">Urgent concern</option>
                            </select>

                            <p>
                                If this is a medical emergency, contact local emergency services instead of booking online.
                            </p>
                        </div>
                    )}

                    <div className="form-group">
                        <label htmlFor="supporting-document">
                            Supporting documents (optional, PDF or image, up to 5 MB)
                        </label>

                        <input
                            type="file"
                            id="supporting-document"
                            name="supporting-document"
                            accept=".pdf,.png,.jpg,.jpeg,.webp"
                            onChange={uploadSupportingDocument}
                            disabled={documentUploading}
                        />

                        {documentUploading && (
                            <p role="status">Uploading document…</p>
                        )}

                        {documentError && (
                            <p role="alert" style={{ color: '#b91c1c' }}>
                                {documentError}
                            </p>
                        )}

                        {supportingDocuments.length > 0 && (
                            <ul>
                                {supportingDocuments.map(doc => (
                                    <li key={doc.id}>
                                        {doc.file_name} — uploaded
                                    </li>
                                ))}
                            </ul>
                        )}
                    </div>

                    {reviewing && (
                        <section
                            className={embedded ? 'booking-subcard' : 'section-card'}
                            aria-labelledby="booking-review-title"
                            style={{
                                maxHeight: '420px',
                                overflowY: 'auto',
                                overscrollBehavior: 'contain'
                            }}
                        >
                            <h3 id="booking-review-title">
                                Review your appointment
                            </h3>

                            <p>
                                {studentProfile?.name} · {selectedAppointmentType?.name}
                            </p>

                            {advanceRequested && (
                                <p>
                                    <strong>
                                        Advance Appointment Request — Pending Clinic Review
                                    </strong>
                                </p>
                            )}

                            <p>
                                {formData.date} at{' '}
                                {advanceRequested
                                    ? advanceForm.preferred_time
                                    : flexibleTime
                                        ? 'flexible time (clinic will assign)'
                                        : formData.time}
                                {advanceRequested || !selectedSchedule
                                    ? ''
                                    : ` with ${selectedSchedule.admin_first_name || ''} ${selectedSchedule.admin_last_name || ''}`}
                            </p>

                            {advanceRequested && advanceForm.preferred_end_time && (
                                <p>
                                    Preferred time range: {advanceForm.preferred_time}–{advanceForm.preferred_end_time}
                                </p>
                            )}

                            {advanceRequested && advanceForm.alternative_date && (
                                <p>
                                    Alternative preference: {advanceForm.alternative_date}
                                    {advanceForm.alternative_time
                                        ? ` at ${advanceForm.alternative_time}`
                                        : ''}
                                </p>
                            )}

                            <p>
                                Status after submission:{' '}
                                {advanceRequested
                                    ? 'Pending clinic review — not confirmed'
                                    : selectedAppointmentType?.requires_approval
                                        ? 'Pending staff approval'
                                        : 'Confirmed'}
                            </p>

                            <p>Reason: {formData.reason}</p>

                            {additionalInformation.urgency === 'urgent' && (
                                <p>Urgency: Urgent concern</p>
                            )}

                            <p>
                                Consent: {consentAcknowledged
                                    ? 'Acknowledged'
                                    : 'Not yet acknowledged'}
                            </p>

                            {(selectedAppointmentType?.required_information || []).map(field => (
                                <p key={field}>
                                    {field.replace(/[_-]/g, ' ')}: {additionalInformation[field]}
                                </p>
                            ))}

                            {professionTemplate && (
                                <p>
                                    Profession disclaimer: {professionTemplate.title}
                                    {' '}(version {professionTemplate.version}) —{' '}
                                    {professionAcknowledged
                                        ? 'acknowledged'
                                        : 'not yet acknowledged'}
                                </p>
                            )}

                            <section aria-labelledby="appointment-disclaimer-title">
                                <h4 id="appointment-disclaimer-title">
                                    Appointment disclaimer
                                </h4>

                                <p style={{ whiteSpace: 'pre-wrap' }}>
                                    {consentPolicy?.disclaimer_text}
                                </p>

                                <h4>Bring these required documents</h4>

                                {consentPolicy?.required_documents?.length ? (
                                    <ul>
                                        {consentPolicy.required_documents.map(document => (
                                            <li key={document}>{document}</li>
                                        ))}
                                    </ul>
                                ) : (
                                    <p>No additional documents are required.</p>
                                )}

                                <p>
                                    Bring the listed documents to the clinic, or upload copies in the supporting documents field above where possible.
                                    {consentPolicy?.require_signature
                                        ? ' A typed signature (your full name) is required below.'
                                        : ''}
                                </p>

                                {supportingDocuments.length > 0 && (
                                    <>
                                        <h4>Your uploaded supporting documents</h4>

                                        <ul>
                                            {supportingDocuments.map(doc => (
                                                <li key={doc.id}>{doc.file_name}</li>
                                            ))}
                                        </ul>
                                    </>
                                )}

                                <label>
                                    <input
                                        type="checkbox"
                                        checked={consentAcknowledged}
                                        onChange={event =>
                                            setConsentAcknowledged(event.target.checked)
                                        }
                                        required
                                    />
                                    {' '}I have read and acknowledge this disclaimer and the listed requirements.
                                </label>

                                {consentPolicy?.require_signature && (
                                    <div className="form-group">
                                        <label htmlFor="consent-signature">
                                            Type your full name as your electronic signature
                                        </label>

                                        <input
                                            id="consent-signature"
                                            value={signatureName}
                                            onChange={event =>
                                                setSignatureName(event.target.value)
                                            }
                                            autoComplete="name"
                                            maxLength={160}
                                            required
                                        />
                                    </div>
                                )}
                            </section>

                            <button
                                type="button"
                                onClick={() => setReviewing(false)}
                            >
                                Edit details
                            </button>
                        </section>
                    )}

                    {professionLoadFailed && (
                        <p role="alert">
                            The profession disclaimer could not be loaded right now. The clinic disclaimer below still applies; if this persists, please check your connection and reload.
                        </p>
                    )}

                    <button
                        type="submit"
                        className="submit-btn"
                        disabled={
                            isSubmitting ||
                            (
                                reviewing &&
                                (
                                    !consentAcknowledged ||
                                    (professionTemplate && !professionAcknowledged) ||
                                    (consentPolicy?.require_signature && !signatureName.trim())
                                )
                            )
                        }
                    >
                        {isSubmitting
                            ? advanceRequested
                                ? 'Submitting request…'
                                : 'Booking…'
                            : reviewing
                                ? advanceRequested
                                    ? 'Submit Advance Request'
                                    : 'Submit Appointment'
                                : 'Review appointment'}
                    </button>
                </form>
            </div>

            {showProfessionDisclaimer && professionTemplate && (
                <div
                    className="profession-disclaimer-overlay"
                    onClick={event => {
                        if (event.target === event.currentTarget) {
                            declineProfessionDisclaimer();
                        }
                    }}
                >
                    <div
                        className="profession-disclaimer-card"
                        role="dialog"
                        aria-modal="true"
                        aria-labelledby="profession-disclaimer-title"
                    >
                        <div className="profession-disclaimer-head">
                            <h2 id="profession-disclaimer-title">
                                Doctor's Professional Disclaimer
                            </h2>
                        </div>

                        <div className="profession-disclaimer-body">
                            <p className="profession-disclaimer-doctor">
                                {selectedDoctorName ||
                                    `${selectedSchedule?.admin_first_name || ''} ${selectedSchedule?.admin_last_name || ''}`.trim() ||
                                    'Clinic staff'}
                                {' · '}
                                {professionTemplate.profession_key === 'general'
                                    ? 'General Consultation'
                                    : professionTemplate.profession_key}
                            </p>

                            <h3 style={{ margin: '0 0 8px' }}>
                                {professionTemplate.title}
                            </h3>

                            <p style={{ whiteSpace: 'pre-wrap', margin: '0 0 10px' }}>
                                {professionTemplate.content}
                            </p>

                            <p className="profession-disclaimer-version">
                                Version {professionTemplate.version}
                            </p>
                        </div>

                        <div className="profession-disclaimer-actions">
                            <button
                                type="button"
                                className="action-view-btn"
                                onClick={declineProfessionDisclaimer}
                            >
                                Decline
                            </button>

                            <button
                                type="button"
                                className="submit-btn"
                                onClick={acceptProfessionDisclaimer}
                            >
                                Accept
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
}