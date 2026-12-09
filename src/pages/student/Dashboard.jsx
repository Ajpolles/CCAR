import { apiFetch } from '../../services/api';
import { useEffect, useState, useContext } from 'react';
import { useNavigate } from 'react-router-dom';
import { AuthContext } from '../../context/AuthContext';
import { Calendar, FileText, CheckCircle, Clock, PlusSquare, XCircle } from 'lucide-react';
import './Dashboard.css';

const StatCard = ({ className = '', icon: Icon, title, value, detail }) => (
    <article className={`stat-card-modern ${className}`.trim()}>
        <div className="stat-card-heading">
            <Icon size={18} aria-hidden="true" />
            <span className="stat-title">{title}</span>
        </div>
        <div className="stat-value">{value}</div>
        {detail && <div className="stat-detail">{detail}</div>}
    </article>
);

const localDateString = date => [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0')
].join('-');

const formatAppointmentDate = value => {
    const [year, month, day] = String(value || '').slice(0, 10).split('-').map(Number);
    if (!year || !month || !day) return 'Date unavailable';
    return new Date(year, month - 1, day).toLocaleDateString('en-US', {
        weekday: 'short',
        month: 'short',
        day: 'numeric',
        year: 'numeric'
    });
};

const formatAppointmentTime = value => {
    const [hours, minutes] = String(value || '').slice(0, 5).split(':').map(Number);
    if (!Number.isInteger(hours) || !Number.isInteger(minutes)) return 'Time unavailable';
    return new Date(2000, 0, 1, hours, minutes).toLocaleTimeString('en-US', {
        hour: 'numeric',
        minute: '2-digit'
    });
};

export default function Dashboard() {
    const { user } = useContext(AuthContext);
    const navigate = useNavigate();
    
    const [appointments, setAppointments] = useState([]);
    const [recordsCount, setRecordsCount] = useState(0);
    const [loading, setLoading] = useState(true);
    const [dashboardError, setDashboardError] = useState('');
    const now = new Date();
    const appointmentDate = (appointment) => new Date(`${String(appointment.appointment_date || '').slice(0, 10)}T${String(appointment.appointment_time || '00:00').slice(0, 5)}:00`);
    const upcomingAppointments = appointments.filter(a => ['pending', 'confirmed'].includes(String(a.status).toLowerCase()) && appointmentDate(a) >= now);
    const upcoming = upcomingAppointments.length;
    const totalAppointments = appointments.length;
    const pending = appointments.filter(a => String(a.status).toLowerCase() === 'pending').length;
    const confirmed = appointments.filter(a => String(a.status).toLowerCase() === 'confirmed').length;
    const completed = appointments.filter(a => String(a.status).toLowerCase() === 'completed').length;
    const cancelled = appointments.filter(a => ['cancelled', 'rejected'].includes(String(a.status).toLowerCase())).length;
    const upcomingAppt = [...upcomingAppointments].sort((a, b) => appointmentDate(a) - appointmentDate(b))[0] || null;

    useEffect(() => {
        let cancelledRequest = false;
        const fetchDashboardData = async () => {
            if (!user?.token) { setLoading(false); return; }
            setLoading(true);
            setDashboardError('');
            try {
                const apptRes = await apiFetch('/api/appointments', {
                    headers: { 'Authorization': `Bearer ${user.token}` }
                });
                const appointmentData = await apptRes.json();
                if (!apptRes.ok) throw new Error(appointmentData?.error || 'Could not load appointments');
                if (!Array.isArray(appointmentData)) throw new Error('Appointment response was invalid');

                const recRes = await apiFetch('/api/student/records', {
                    headers: { 'Authorization': `Bearer ${user.token}` }
                });
                const recordData = await recRes.json();
                if (!recRes.ok) throw new Error(recordData?.error || 'Could not load medical history');
                if (!Array.isArray(recordData)) throw new Error('Medical record response was invalid');
                if (!cancelledRequest) { setAppointments(appointmentData); setRecordsCount(recordData.length); }
            } catch (err) {
                if (!cancelledRequest) setDashboardError(err.message || 'Failed to fetch dashboard data');
            } finally {
                if (!cancelledRequest) setLoading(false);
            }
        };
        fetchDashboardData();
        return () => { cancelledRequest = true; };
    }, [user?.token]);

    return (
        <div className="dashboard-container">
            <div className="dashboard-header">
                <h1>Welcome, {user?.name?.split(' ')[0] || 'Student'}!</h1>
                <p>Here's your health center overview.</p>
            </div>

            {dashboardError && <p role="alert" style={{ color: '#b91c1c' }}>{dashboardError}</p>}

            <div className="stats-grid">
                <article className="stat-card-modern stat-card-large">
                    <div className="stat-card-heading">
                        <Calendar size={19} aria-hidden="true" />
                        <span className="stat-title">Upcoming Appointment</span>
                    </div>
                    <div className="upcoming-card-content">
                        <div className="upcoming-count">
                            <span className="stat-value">{loading ? '—' : upcoming}</span>
                            <span>{upcoming === 1 ? 'appointment scheduled' : 'appointments scheduled'}</span>
                        </div>
                        <div className="upcoming-next">
                            {upcomingAppt ? (
                                <>
                                    <span className="upcoming-next-label">
                                        {localDateString(appointmentDate(upcomingAppt)) === localDateString(now) ? 'Today' : 'Next visit'}
                                    </span>
                                    <strong>{formatAppointmentDate(upcomingAppt.appointment_date)}</strong>
                                    <span className="appointment-time">{formatAppointmentTime(upcomingAppt.appointment_time)}</span>
                                    <span className={`status-badge ${String(upcomingAppt.status).toLowerCase() === 'confirmed' ? 'badge-confirmed' : 'badge-pending'}`}>
                                        {String(upcomingAppt.status || 'pending').replace(/_/g, ' ')}
                                    </span>
                                </>
                            ) : (
                                <span className="upcoming-empty">{loading ? 'Loading your schedule…' : 'No upcoming appointments scheduled.'}</span>
                            )}
                        </div>
                        <button className="view-all" onClick={() => navigate('/student/appointments')}>
                            View appointments
                        </button>
                    </div>
                </article>

                <StatCard className="stat-card-medium" icon={Calendar} title="Total" value={loading ? '—' : totalAppointments} detail="All appointments" />
                <StatCard className="stat-card-medium" icon={CheckCircle} title="Confirmed" value={loading ? '—' : confirmed} detail="Scheduled visits" />
                <StatCard className="stat-card-medium" icon={CheckCircle} title="Completed" value={loading ? '—' : completed} detail="Completed visits" />
                <StatCard className="stat-card-small" icon={Clock} title="Pending" value={loading ? '—' : pending} />
                <StatCard className="stat-card-small" icon={FileText} title="Medical Records" value={loading ? '—' : recordsCount} />
                <StatCard className="stat-card-small" icon={XCircle} title="Cancelled / Rejected" value={loading ? '—' : cancelled} />
            </div>

            <div className="dashboard-sections">
                <div className="section-card">
                    <div className="section-header">
                        <h3><PlusSquare size={18} aria-hidden="true" /> Quick Actions</h3>
                    </div>
                    <div className="quick-actions-list">
                        <button className="quick-action-btn" onClick={() => navigate('/student/book-appointment')}>
                            <Calendar size={18} aria-hidden="true" />
                            Book New Appointment
                        </button>
                        <button className="quick-action-btn" onClick={() => navigate('/student/appointments')}>
                            <FileText size={18} aria-hidden="true" />
                            View My Appointments
                        </button>
                    </div>
                </div>
            </div>
        </div>
    );
}
