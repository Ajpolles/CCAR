import { apiFetch } from '../../services/api';
import { formatTime12 } from '../../utils/timeFormat';
import { formatStatusLabel } from '../../utils/statusLabel';
import { useEffect, useMemo, useState, useContext } from 'react';
import { useNavigate } from 'react-router-dom';
import { AuthContext } from '../../context/AuthContext';
import { ArrowUpRight, CalendarDays } from 'lucide-react';
import { canonicalSpecialty } from '../../components/specialtyUtils';
import './Dashboard.css';
import './DashboardRefresh.css';

const initials = (name) => String(name || '?').split(/\s+/).map(part => part.charAt(0)).slice(0, 2).join('').toUpperCase();

export default function Dashboard() {
    const { user } = useContext(AuthContext);
    const navigate = useNavigate();

    const [appointments, setAppointments] = useState([]);
    const [records, setRecords] = useState([]);
    const [doctors, setDoctors] = useState([]);
    const [notifications, setNotifications] = useState([]);
    const [unreadCount, setUnreadCount] = useState(0);
    const [loading, setLoading] = useState(true);
    const [dashboardError, setDashboardError] = useState('');
    const now = new Date();
    const appointmentDate = (appointment) => new Date(`${String(appointment.appointment_date || '').slice(0, 10)}T${String(appointment.appointment_time || '00:00').slice(0, 5)}:00`);
    const upcomingAppointments = appointments.filter(a => ['pending', 'confirmed'].includes(String(a.status).toLowerCase()) && appointmentDate(a) >= now);
    const totalAppointments = appointments.length;
    const pending = appointments.filter(a => String(a.status).toLowerCase() === 'pending').length;
    const completed = appointments.filter(a => String(a.status).toLowerCase() === 'completed').length;
    const upcomingAppt = [...upcomingAppointments].sort((a, b) => appointmentDate(a) - appointmentDate(b))[0] || null;
    const latestRecord = [...records].sort((a, b) => String(b.visit_date || '').localeCompare(String(a.visit_date || '')))[0] || null;

    useEffect(() => {
        let cancelledRequest = false;
        const fetchDashboardData = async () => {
            if (!user?.token) { setLoading(false); return; }
            setLoading(true);
            setDashboardError('');
            try {
                const headers = { Authorization: `Bearer ${user.token}` };
                const [apptRes, recRes, doctorsRes] = await Promise.all([
                    apiFetch('/api/appointments', { headers }),
                    apiFetch('/api/student/records', { headers }),
                    apiFetch('/api/doctors', { headers }).catch(() => null)
                ]);
                const appointmentData = await apptRes.json();
                if (!apptRes.ok) throw new Error(appointmentData?.error || 'Could not load appointments');
                if (!Array.isArray(appointmentData)) throw new Error('Appointment response was invalid');

                const recordData = await recRes.json();
                if (!recRes.ok) throw new Error(recordData?.error || 'Could not load medical history');
                if (!Array.isArray(recordData)) throw new Error('Medical record response was invalid');
                if (!cancelledRequest) { setAppointments(appointmentData); setRecords(recordData); }
                if (!cancelledRequest && doctorsRes?.ok) {
                    const doctorRows = await doctorsRes.json().catch(() => []);
                    if (Array.isArray(doctorRows)) {
                        setDoctors(doctorRows.map(doctor => ({ ...doctor, specialty: canonicalSpecialty(doctor.position) || 'Clinic Staff' })));
                    }
                }
                try {
                    const notifRes = await apiFetch('/api/notifications?limit=5&offset=0', { headers });
                    const notifData = await notifRes.json().catch(() => ({}));
                    if (!cancelledRequest && notifRes.ok) {
                        setNotifications(Array.isArray(notifData.notifications) ? notifData.notifications : []);
                        setUnreadCount(Number(notifData.unread_count) || 0);
                    }
                } catch { /* notifications are supplementary; dashboard still loads */ }
            } catch (err) {
                if (!cancelledRequest) setDashboardError(err.message || 'Failed to fetch dashboard data');
            } finally {
                if (!cancelledRequest) setLoading(false);
            }
        };
        fetchDashboardData();
        return () => { cancelledRequest = true; };
    }, [user?.token]);

    const specialtyShortcuts = useMemo(() => {
        const counts = new Map();
        for (const doctor of doctors) counts.set(doctor.specialty, (counts.get(doctor.specialty) || 0) + 1);
        return [...counts.entries()]
            .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
            .slice(0, 3)
            .map(([name, count]) => ({ name, count }));
    }, [doctors]);

    const visibleHistory = [...appointments]
        .sort((a, b) => appointmentDate(b) - appointmentDate(a))
        .slice(0, 4);
    const visibleNotifications = notifications;
    const visibleDoctors = doctors;

    const statusPill = (item) => {
        const status = String(item.status || 'pending').toLowerCase();
        const cls = status === 'confirmed' ? 'badge-confirmed' : status === 'checked_in' ? 'badge-checked_in' : status === 'completed' ? 'badge-completed' : 'badge-pending';
        return <span className={`status-badge ${cls}`}>{formatStatusLabel(status)}</span>;
    };

    return (
        <div className="dashboard-container dash-page">
            {dashboardError && <p role="alert" style={{ color: '#b91c1c' }}>{dashboardError}</p>}

            <div className="dash-hero">
                <div className="dash-greeting">
                    <h1>Hello {user?.name?.split(' ')[0] || 'Student'}!</h1>
                    <p>A peaceful glance at your health today. Track the little things that make you better.</p>
                </div>
                <div className="dash-specialties" aria-label="Specialty shortcuts">
                    {specialtyShortcuts.map(item => (
                        <button
                            type="button"
                            key={item.name}
                            className="dash-spec-card"
                            onClick={() => navigate(`/student/appointments?specialty=${encodeURIComponent(item.name)}`)}
                        >
                            <span className="dash-spec-name">{item.name}</span>
                            <span className="dash-spec-arrow"><ArrowUpRight size={16} /></span>
                            <div className="dash-spec-count">{item.count} Doctor{item.count === 1 ? '' : 's'} available</div>
                        </button>
                    ))}
                </div>
            </div>

            <div className="dash-grid">
                <section className="dash-card" aria-label="Health summary">
                    <div className="dash-card-head"><h3>Health Summary</h3></div>
                    <div className="dash-mini-stats">
                        <div><strong>{loading ? '—' : records.length}</strong><span>Medical Records</span></div>
                        <div><strong>{loading ? '—' : totalAppointments}</strong><span>Appointments</span></div>
                        <div><strong>{loading ? '—' : completed}</strong><span>Completed Visits</span></div>
                    </div>
                    {latestRecord ? (
                        <p style={{ margin: 0 }}>
                            Latest record · {String(latestRecord.visit_date || '').slice(0, 10)}
                            {(latestRecord.diagnosis || latestRecord.chief_complaint) && <><br />{latestRecord.diagnosis || latestRecord.chief_complaint}</>}
                        </p>
                    ) : <p className="dash-empty">No medical records yet.</p>}
                    <button type="button" className="view-all dash-center-link" onClick={() => navigate('/student/records')}>Open My Health Records →</button>
                </section>

                <section className="dash-card" aria-label="Next appointment">
                    <div className="dash-card-head"><h3>Next Appointment</h3></div>
                    {upcomingAppt ? <>
                        <div>
                            <div className="dash-next-name">{`${upcomingAppt.admin_first_name || ''} ${upcomingAppt.admin_last_name || ''}`.trim() || 'Clinic staff'}</div>
                            <div className="dash-next-sub">{upcomingAppt.appointment_type_name || 'Clinic appointment'}</div>
                        </div>
                        <div className="dash-next-when">
                            {new Date(upcomingAppt.appointment_date).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })} · {formatTime12(upcomingAppt.appointment_time)}
                        </div>
                        <div>{statusPill(upcomingAppt)}{upcomingAppt.additional_information?.request_kind === 'advance' && <span className="status-badge badge-pending" style={{ marginLeft: 6 }}>Advance request</span>}</div>
                        <p style={{ margin: 0 }}>
                            {String(upcomingAppt.status).toLowerCase() === 'pending'
                                ? 'Next step: wait for clinic staff to review this request. You will be notified of the decision.'
                                : 'Next step: please arrive a few minutes early and bring any required documents.'}
                        </p>
                        <button type="button" className="view-all" onClick={() => navigate('/student/appointments?tab=schedule')}>Open in My Schedule →</button>
                    </> : <>
                        <p className="dash-empty">No upcoming appointments. Find a doctor above to get started.</p>
                    </>}
                </section>

                <section className="dash-card" id="dashboard-notifications" aria-label="Notifications">
                    <div className="dash-card-head">
                        <h3>Notifications</h3>
                        <button type="button" className="view-all" onClick={() => navigate('/student/notifications')}>View All →</button>
                    </div>
                    {visibleNotifications.length === 0 ? <p className="dash-empty">No notifications yet.</p> : (
                        <button type="button" className="dash-notif-alert" onClick={() => navigate('/student/notifications')} aria-label={`Open notification: ${visibleNotifications[0].title}`}>
                            <span className="dash-list-main">
                                <span className="dash-list-title">{visibleNotifications[0].title}</span>
                                <br /><span className="dash-list-sub">{visibleNotifications[0].message}</span>
                            </span>
                            {!visibleNotifications[0].is_read && <span className="dash-new-badge">New</span>}
                        </button>
                    )}
                    <p className="dash-empty" style={{ margin: 0 }}>{pending} pending request{pending === 1 ? '' : 's'} · {unreadCount} unread notification{unreadCount === 1 ? '' : 's'}</p>
                </section>

                <section className="dash-card" aria-label="My appointments">
                    <div className="dash-card-head">
                        <h3>My Appointments</h3>
                        <button type="button" className="view-all" onClick={() => navigate('/student/appointments?tab=schedule')}>My Schedule →</button>
                    </div>
                    {visibleHistory.length === 0 ? <p className="dash-empty">No appointments yet.</p> : (
                        <div className="dash-list">
                            {visibleHistory.map(item => (
                                <button type="button" key={item.id} className="dash-list-item" onClick={() => navigate('/student/appointments?tab=schedule')}>
                                    <span className="dash-list-avatar">{initials(`${item.admin_first_name || ''} ${item.admin_last_name || ''}`.trim() || 'Clinic')}</span>
                                    <span className="dash-list-main">
                                        <span className="dash-list-title">{`${item.admin_first_name || ''} ${item.admin_last_name || ''}`.trim() || 'Clinic staff'}</span>
                                        <br /><span className="dash-list-sub">{item.appointment_type_name || 'Clinic appointment'} · {String(item.appointment_date).slice(0, 10)} · {formatTime12(item.appointment_time)}</span>
                                    </span>
                                    {statusPill(item)}
                                </button>
                            ))}
                        </div>
                    )}
                </section>

                <section className="dash-card" style={{ gridColumn: 'span 2' }} aria-label="Doctor shortcuts">
                    <div className="dash-card-head">
                        <h3><CalendarDays size={18} style={{ verticalAlign: -3, marginRight: 6 }} />Doctors You Can Book</h3>
                        <button type="button" className="view-all" onClick={() => navigate('/student/appointments')}>Find Doctors →</button>
                    </div>
                    {visibleDoctors.length === 0 ? <p className="dash-empty">No doctors are currently listed.</p> : (
                        <div className="dash-doctors-strip">
                            {visibleDoctors.slice(0, 8).map(doctor => (
                                <button type="button" key={doctor.id} className="dash-doctor-mini" onClick={() => navigate(`/student/appointments?doctor_id=${doctor.id}`)}>
                                    <span className="dash-list-avatar">{initials(doctor.name)}</span>
                                    <span>
                                        <span className="dash-list-title">{doctor.name}</span>
                                        <br /><span className="dash-list-sub">{doctor.specialty}</span>
                                    </span>
                                </button>
                            ))}
                        </div>
                    )}
                </section>
            </div>
        </div>
    );
}
