import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Bell, ChevronLeft, ChevronRight, Search, X } from 'lucide-react';
import { AuthContext } from '../../context/AuthContext';
import { apiFetch } from '../../services/api';
import { formatTime12 } from '../../utils/timeFormat';
import { canonicalSpecialty, suggestSpecialties } from '../../components/specialtyUtils';
import BookAppointment from './BookAppointment';
import StudentCalendarPage from './Calendar';
import WaitlistSection from './Waitlist';
import './Appointments.css';

const initials = (name) => String(name || '?').split(/\s+/).map(part => part.charAt(0)).slice(0, 2).join('').toUpperCase();
const weekdayOf = (dateKey) => new Date(`${dateKey}T00:00:00`).toLocaleDateString('en-US', { weekday: 'short' });
const prettyDate = (dateKey) => new Date(`${dateKey}T00:00:00`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });

export default function StudentAppointmentsPage() {
    const { user } = useContext(AuthContext);
    const [searchParams, setSearchParams] = useSearchParams();
    const navigate = useNavigate();
    const chipsRef = useRef(null);
    const bookingDirtyRef = useRef(false);
    const [activeTab, setActiveTab] = useState(() => searchParams.get('tab') || 'find');
    const [doctors, setDoctors] = useState([]);
    const [schedules, setSchedules] = useState([]);
    const [types, setTypes] = useState([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const [search, setSearch] = useState(() => searchParams.get('search') || '');

    useEffect(() => {
        Promise.resolve().then(() => setSearch(searchParams.get('search') || ''));
    }, [searchParams]);
    const [concern, setConcern] = useState('');
    const [category, setCategory] = useState(() => searchParams.get('specialty') || 'All');
    const [selectedDoctorId, setSelectedDoctorId] = useState(() => {
        const carried = Number(searchParams.get('doctor_id'));
        return Number.isInteger(carried) && carried > 0 ? carried : null;
    });
    const [selectedTypeId, setSelectedTypeId] = useState('');

    useEffect(() => {
        let active = true;
        Promise.resolve().then(async () => {
            try {
                const headers = { Authorization: `Bearer ${user?.token}` };
                const [doctorsRes, typesRes, schedulesRes] = await Promise.all([
                    apiFetch('/api/doctors', { headers }),
                    apiFetch('/api/appointment-types', { headers }),
                    apiFetch('/api/schedules', { headers }).catch(() => null)
                ]);
                const doctorsData = await doctorsRes.json().catch(() => ({}));
                const typesData = await typesRes.json().catch(() => ({}));
                const schedulesData = schedulesRes?.ok ? await schedulesRes.json().catch(() => []) : [];
                if (!doctorsRes.ok) throw new Error(doctorsData.error || 'Could not load doctors.');
                if (!typesRes.ok) throw new Error(typesData.error || 'Could not load appointment types.');
                if (!active) return;
                const doctorRows = (Array.isArray(doctorsData) ? doctorsData : []).map(doctor => ({
                    ...doctor,
                    specialty: canonicalSpecialty(doctor.position) || 'Clinic Staff'
                }));
                setDoctors(doctorRows);
                setSchedules(Array.isArray(schedulesData) ? schedulesData : []);
                setTypes(Array.isArray(typesData) ? typesData : []);
                setSelectedDoctorId(current => current ?? doctorRows[0]?.id ?? null);
            } catch (err) {
                if (active) setError(err.message || 'Could not load doctors.');
            } finally {
                if (active) setLoading(false);
            }
        });
        return () => { active = false; };
    }, [user?.token]);

    const categories = useMemo(() => {
        const present = [...new Set(doctors.map(doctor => doctor.specialty))].sort();
        return ['All', ...present, 'Other / Not Sure'];
    }, [doctors]);

    const suggestions = useMemo(() => suggestSpecialties(concern), [concern]);

    const visibleDoctors = useMemo(() => {
        const q = search.trim().toLowerCase();
        const canonical = new Set(['General Medicine', 'Dentistry', 'Psychology', 'Pediatrics', 'Dermatology', 'Ophthalmology', 'Orthopedics', 'Traumatology', 'Anesthesiology', 'Cardiology', 'Pulmonology', 'Obstetrics and Gynecology']);
        return doctors.filter(doctor => {
            const matchesSearch = !q || `${doctor.name} ${doctor.specialty} ${doctor.position || ''}`.toLowerCase().includes(q);
            const matchesCategory = category === 'All'
                || (category === 'Other / Not Sure' ? !canonical.has(doctor.specialty) : doctor.specialty === category);
            return matchesSearch && matchesCategory;
        });
    }, [doctors, search, category]);

    const selectedDoctor = visibleDoctors.find(doctor => doctor.id === selectedDoctorId) || visibleDoctors[0] || null;

    const selectedDoctorSchedule = useMemo(() => {
        if (!selectedDoctor) return null;
        const own = schedules.filter(schedule => String(schedule.user_id) === String(selectedDoctor.id));
        if (!own.length) return null;
        const dayOrder = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
        const weekdays = [...new Set(own.map(schedule => schedule.is_recurring ? ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][Number(schedule.weekday)] : weekdayOf(schedule.available_date)))].sort((a, b) => dayOrder.indexOf(a) - dayOrder.indexOf(b));
        const starts = own.map(schedule => String(schedule.start_time).slice(0, 5)).sort();
        const ends = own.map(schedule => String(schedule.end_time).slice(0, 5)).sort();
        return `${weekdays.join(', ')} · ${formatTime12(starts[0])}–${formatTime12(ends[ends.length - 1])}`;
    }, [schedules, selectedDoctor]);

    const bookWithDoctor = () => {
        const params = new URLSearchParams();
        if (selectedDoctor?.id) params.set('doctor_id', String(selectedDoctor.id));
        if (selectedTypeId) params.set('appointment_type_id', selectedTypeId);
        params.set('tab', 'book');
        bookingDirtyRef.current = false;
        setSearchParams(params);
        setActiveTab('book');
    };

    const closeBooking = useCallback(() => {
        if (bookingDirtyRef.current && !window.confirm('Discard the booking details you entered?')) return;
        bookingDirtyRef.current = false;
        setActiveTab('find');
        setSearchParams({}, { replace: true });
    }, [setSearchParams]);

    useEffect(() => {
        if (activeTab !== 'book') return;
        const previousOverflow = document.body.style.overflow;
        document.body.style.overflow = 'hidden';
        const onKey = (event) => { if (event.key === 'Escape') closeBooking(); };
        window.addEventListener('keydown', onKey);
        return () => {
            document.body.style.overflow = previousOverflow;
            window.removeEventListener('keydown', onKey);
        };
    }, [activeTab, closeBooking]);

    return (
        <div className="doc-page">
            <div className="doc-header">
                <h1 className="doc-title">Book Appointment</h1>
                <label className="doc-topsearch">
                    <Search size={16} />
                    <input aria-label="Search doctors or specialists" placeholder="Search doctors or specialist…" value={search} onChange={event => setSearch(event.target.value)} />
                </label>
                <button type="button" className="doc-iconbtn" aria-label="Notifications" onClick={() => navigate('/student/notifications')}><Bell size={18} /></button>
                <button type="button" className="doc-userchip" onClick={() => navigate('/student/profile')}>
                    <span className="doc-userchip-avatar">{initials(user?.name)}</span>
                    <span className="doc-userchip-text"><strong>{user?.name || 'Student'}</strong><small>Patient</small></span>
                </button>
            </div>

            <p className="doc-category-label">Category</p>
            <div className="doc-chips-row">
            <div className="doc-chips" ref={chipsRef} role="group" aria-label="Specialty categories">
                {categories.map(item => (
                    <button
                        type="button"
                        key={item}
                        className={`doc-chip${category === item ? ' doc-chip-active' : ''}${suggestions.includes(item) && concern.trim() ? ' doc-chip-suggested' : ''}`}
                        onClick={() => setCategory(item)}
                    >{item}</button>
                ))}
            </div>
            <span className="doc-chips-arrows">
                <button type="button" aria-label="Scroll categories left" onClick={() => chipsRef.current?.scrollBy({ left: -220, behavior: 'smooth' })}><ChevronLeft size={16} /></button>
                <button type="button" aria-label="Scroll categories right" onClick={() => chipsRef.current?.scrollBy({ left: 220, behavior: 'smooth' })}><ChevronRight size={16} /></button>
            </span>
            </div>

            <div className="doc-layout">
                <aside className="doc-list-panel">
                    <p className="doc-list-title">Choose Doctor</p>
                    {error && <p role="alert" style={{ color: '#b91c1c', padding: '0 8px' }}>{error}</p>}
                    {loading && <p className="doc-empty" role="status">Loading doctors…</p>}
                    {!loading && visibleDoctors.length === 0 && (
                        <p className="doc-empty">No doctors match this search. Try another category or clear the search.</p>
                    )}
                    {visibleDoctors.map(doctor => (
                        <button
                            type="button"
                            key={doctor.id}
                            className={`doc-card${doctor.id === selectedDoctor?.id ? ' doc-card-selected' : ''}`}
                            onClick={() => setSelectedDoctorId(doctor.id)}
                        >
                            <span className="doc-card-head">
                                <span className="doc-avatar">{initials(doctor.name)}</span>
                                <span>
                                    <span className="doc-card-name">{doctor.name}</span>
                                    <br />
                                    <span className="doc-card-spec">{doctor.specialty}</span>
                                </span>
                            </span>
                            {doctor.next_available_date
                                ? <span className="doc-card-avail">Next available: {weekdayOf(doctor.next_available_date)}, {prettyDate(doctor.next_available_date).split(', ').slice(1).join(', ')}</span>
                                : <span className="doc-card-none">No published schedules yet — advance requests welcome</span>}
                        </button>
                    ))}
                </aside>

                <section className="doc-profile" aria-label="Selected doctor profile">
                    {selectedDoctor ? <>
                        <div className="doc-profile-head">
                            <span className="doc-profile-avatar">{initials(selectedDoctor.name)}</span>
                            <span>
                                <h2 className="doc-profile-name">{selectedDoctor.name}</h2>
                                <div className="doc-profile-spec">{selectedDoctor.specialty}</div>
                            </span>
                            <button type="button" className="doc-book-btn" onClick={bookWithDoctor}>Book an Appointment</button>
                        </div>

                        <div className="doc-concern">
                            <label htmlFor="health-concern" className="doc-field-label">Describe your concern (optional)</label>
                            <input
                                id="health-concern"
                                placeholder="e.g. toothache, skin rash, anxiety, fever…"
                                value={concern}
                                onChange={event => setConcern(event.target.value)}
                            />
                            {concern.trim() && (
                                <span className="doc-concern-hint" role="status">
                                    {suggestions.length
                                        ? <>Suggested specialties: <strong>{suggestions.join(' or ')}</strong>. This is only a suggestion to help you choose — not a diagnosis. You can pick any doctor or category.</>
                                        : 'No specific specialty matches that description yet — browsing all doctors may help.'}
                                </span>
                            )}
                        </div>

                        <div>
                            <div className="doc-field-label">Availability</div>
                            <div className="doc-field-value">
                                {selectedDoctor.next_available_date
                                    ? `Next published availability: ${prettyDate(selectedDoctor.next_available_date)}`
                                    : 'No published schedules yet — you can submit an advance appointment request instead.'}
                            </div>
                            {selectedDoctor.upcoming_schedules > 0 && <div>{selectedDoctor.upcoming_schedules} upcoming scheduled day{selectedDoctor.upcoming_schedules === 1 ? '' : 's'} at the clinic</div>}
                        </div>

                        {selectedDoctorSchedule && (
                            <div>
                                <div className="doc-field-label">Schedule</div>
                                <div className="doc-field-value">{selectedDoctorSchedule}</div>
                            </div>
                        )}

                        <div>
                            <div className="doc-field-label">Clinic appointment types</div>
                            <div className="doc-service-chips">
                                {types.length === 0 && <span className="doc-concern-hint">No appointment types are configured yet.</span>}
                                {types.map(type => (
                                    <button
                                        type="button"
                                        key={type.id}
                                        className={`doc-service-chip${String(selectedTypeId) === String(type.id) ? ' doc-service-chip-active' : ''}`}
                                        onClick={() => setSelectedTypeId(current => (String(current) === String(type.id) ? '' : type.id))}
                                    >{type.name}</button>
                                ))}
                            </div>
                            <div className="doc-concern-hint">Tap a type to carry it into booking. Types are clinic-wide services; the doctor above is carried into scheduling.</div>
                        </div>
                    </> : (
                        <p className="doc-empty">{loading ? 'Loading doctors…' : 'No doctors are currently listed. Please check back later or submit an advance request from the booking page.'}</p>
                    )}
                </section>
            </div>

            <div className="doc-tabs" role="tablist" aria-label="Appointment sections">
                <button type="button" role="tab" aria-selected={activeTab === 'find'} className={`doc-tab${activeTab === 'find' ? ' doc-tab-active' : ''}`} onClick={() => setActiveTab('find')}>Doctors</button>
                <button type="button" role="tab" aria-selected={activeTab === 'schedule'} className={`doc-tab${activeTab === 'schedule' ? ' doc-tab-active' : ''}`} onClick={() => setActiveTab('schedule')}>My Schedule</button>
            </div>

            {activeTab === 'book' && (
                <div
                    className="doc-modal-overlay"
                    onClick={event => { if (event.target === event.currentTarget) closeBooking(); }}
                >
                    <div
                        className="doc-modal"
                        role="dialog"
                        aria-modal="true"
                        aria-labelledby="booking-modal-title"
                        onChangeCapture={() => { bookingDirtyRef.current = true; }}
                        onInputCapture={() => { bookingDirtyRef.current = true; }}
                    >
                        <div className="doc-modal-head">
                            <div>
                                <h2 id="booking-modal-title" style={{ margin: 0, fontSize: '1.15rem' }}>Book an Appointment</h2>
                                {selectedDoctor && <div className="doc-profile-spec">with {selectedDoctor.name} · {selectedDoctor.specialty}</div>}
                            </div>
                            <button type="button" className="doc-iconbtn" onClick={closeBooking} aria-label="Close booking"><X size={18} /></button>
                        </div>
                        <div className="doc-modal-body">
                            <BookAppointment />
                        </div>
                    </div>
                </div>
            )}
            {activeTab === 'schedule' && (
                <section aria-label="My schedule calendar">
                    <StudentCalendarPage />
                    <WaitlistSection />
                </section>
            )}
        </div>
    );
}
