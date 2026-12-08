import { useEffect, useState, useContext } from 'react';
import { useNavigate } from 'react-router-dom';
import { AuthContext } from '../../context/AuthContext';
import { apiFetch } from '../../services/api';
import { Calendar, Bell, Star, ArrowRight } from 'lucide-react';
import ClinicCalendarWidget, { DEFAULT_TODAY } from '../../components/ClinicCalendarWidget';
import '../../components/RevisedClinic.css';

export default function Dashboard() {
    const { user } = useContext(AuthContext);
    const navigate = useNavigate();

    const [appointments, setAppointments] = useState([]);
    const [selectedDate, setSelectedDate] = useState(DEFAULT_TODAY);
    const [loading, setLoading] = useState(true);

    useEffect(() => {
        let cancelled = false;
        const fetchDashboardData = async () => {
            if (!user?.token) {
                setLoading(false);
                return;
            }
            setLoading(true);
            try {
                const apptRes = await apiFetch('/api/appointments', {
                    headers: { Authorization: `Bearer ${user.token}` }
                });
                const data = await apptRes.json();
                if (!cancelled && apptRes.ok && Array.isArray(data)) {
                    setAppointments(data);
                }
            } catch (err) {
                console.error('Patient dashboard fetch error:', err);
            } finally {
                if (!cancelled) setLoading(false);
            }
        };
        fetchDashboardData();
        return () => { cancelled = true; };
    }, [user?.token]);

    const firstName = user?.name?.split(' ')[0] || 'Patient';
    const upcomingCount = appointments.filter(a => ['pending', 'confirmed', 'upcoming'].includes(String(a.status).toLowerCase())).length;

    return (
        <div className="ccars-rev-dashboard">
            {/* PATIENT PORTAL BANNER (NO VITAL SIGN CARDS, NO MESSAGING) */}
            <div className="ccars-rev-hero">
                <div>
                    <span className="ccars-hero-badge">PATIENT PORTAL</span>
                    <h1>Welcome back, {firstName}!</h1>
                    <p>
                        Clinic Hours: <strong>8:00 AM – 4:00 PM</strong> (Mon–Fri, Closing Time: 4:00 PM) • Closed Weekends & Holidays (Dec 24–25, Dec 30–31)
                    </p>
                </div>
                <div className="ccars-hero-actions">
                    <button type="button" className="ccars-btn-emerald" onClick={() => navigate('/student/appointments')}>
                        <Calendar size={16} /> My Appointments ({upcomingCount})
                    </button>
                    <button type="button" className="ccars-btn-outline" onClick={() => navigate('/student/notifications')}>
                        <Bell size={16} /> Notifications
                    </button>
                    <button type="button" className="ccars-btn-outline" onClick={() => navigate('/student/reviews')}>
                        <Star size={16} /> Reviews
                    </button>
                </div>
            </div>

            {/* INTERACTIVE DECEMBER 2026 CALENDAR + 8AM-4PM DOCTOR AVAILABILITY + BOOK ANOTHER APPOINTMENT */}
            <ClinicCalendarWidget
                mode="patient"
                defaultPatientName={user?.name || 'Patient Account'}
                existingAppointments={appointments}
                selectedDate={selectedDate}
                onSelectDate={setSelectedDate}
                onAppointmentBooked={(newBooking) => {
                    setAppointments(prev => [
                        {
                            id: newBooking.id,
                            appointment_date: newBooking.date,
                            appointment_time: newBooking.time,
                            staff_name: newBooking.doctor,
                            reason: newBooking.reason,
                            status: 'confirmed'
                        },
                        ...prev
                    ]);
                }}
            />

            {/* UPCOMING APPOINTMENTS PREVIEW */}
            <div className="ccars-rev-card">
                <div className="ccars-cal-topbar">
                    <div>
                        <h3 className="ccars-card-heading">My Upcoming Appointments</h3>
                        <p className="ccars-card-sub">View and manage your scheduled clinic visits</p>
                    </div>
                    <button type="button" className="ccars-btn-outline" onClick={() => navigate('/student/appointments')}>
                        Open My Appointments <ArrowRight size={15} />
                    </button>
                </div>

                {loading ? (
                    <p style={{ fontSize: 13, color: '#68707d' }}>Loading appointments…</p>
                ) : appointments.length === 0 ? (
                    <p style={{ fontSize: 13, color: '#68707d' }}>
                        No appointments booked yet. Select an open weekday on the December 2026 calendar above to book a slot between 8:00 AM and 4:00 PM.
                    </p>
                ) : (
                    <div style={{ overflowX: 'auto' }}>
                        <table className="ccars-table">
                            <thead>
                                <tr>
                                    <th>Date</th>
                                    <th>Time</th>
                                    <th>Physician</th>
                                    <th>Reason</th>
                                    <th>Status</th>
                                </tr>
                            </thead>
                            <tbody>
                                {appointments.slice(0, 6).map((appt, idx) => (
                                    <tr key={appt.id || idx}>
                                        <td><strong>{String(appt.appointment_date || '').slice(0, 10)}</strong></td>
                                        <td>{appt.appointment_time}</td>
                                        <td>{appt.staff_name || appt.doctor_name || 'Assigned Clinic Physician'}</td>
                                        <td>{appt.reason || 'Consultation'}</td>
                                        <td>
                                            <span className="ccars-status-chip">
                                                {String(appt.status || 'confirmed').replace(/_/g, ' ')}
                                            </span>
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                )}
            </div>
        </div>
    );
}
