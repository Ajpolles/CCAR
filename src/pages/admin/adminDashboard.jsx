import { apiFetch } from '../../services/api';
import { formatStatusLabel } from '../../utils/statusLabel';
import { useEffect, useMemo, useState, useContext } from 'react';
import { useNavigate } from 'react-router-dom';
import { AuthContext } from '../../context/AuthContext';
import {
    Activity, CalendarCheck, CalendarDays, CheckCircle, Clock, Settings, Users
} from 'lucide-react';
import '../student/DashboardRefresh.css';
import './StaffOverview.css';

const getLocalDateString = (date = new Date()) => {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
};

const formatDate = (dateString) => {
    if (!dateString) return '—';
    const [year, month, day] = String(dateString).slice(0, 10).split('-').map(Number);
    if (!year || !month || !day) return '—';
    return new Date(year, month - 1, day).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
};

const formatTime = (timeString) => {
    if (!timeString) return '—';
    const [hours, minutes] = String(timeString).split(':').map(Number);
    if (Number.isNaN(hours)) return '—';
    const date = new Date();
    date.setHours(hours, minutes || 0, 0, 0);
    return date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
};

const getStatusBadge = (status) => {
    const lower = String(status || '').toLowerCase();
    if (lower === 'pending') return <span className="status-badge badge-pending">Pending</span>;
    if (lower === 'confirmed') return <span className="status-badge badge-confirmed">Confirmed</span>;
    if (lower === 'checked_in') return <span className="status-badge badge-confirmed">Checked In</span>;
    if (lower === 'in_consultation') return <span className="status-badge badge-pending">In Consultation</span>;
    if (lower === 'completed') return <span className="status-badge badge-completed">Completed</span>;
    if (lower === 'cancelled' || lower === 'rejected' || lower === 'no_show') return <span className="status-badge badge-cancelled">{formatStatusLabel(status)}</span>;
    return <span className="status-badge badge-default">{status || 'Unknown'}</span>;
};

export default function AdminDashboard() {
    const { user } = useContext(AuthContext);
    const navigate = useNavigate();
    const [appointments, setAppointments] = useState([]);
    const [recentActivity, setRecentActivity] = useState([]);
    const [notifications, setNotifications] = useState([]);
    const [unreadCount, setUnreadCount] = useState(0);
    const [loading, setLoading] = useState(true);
    const [dashboardError, setDashboardError] = useState('');
    const [now, setNow] = useState(() => new Date());
    const [calendarMonth, setCalendarMonth] = useState(() => {
        const today = new Date();
        return new Date(today.getFullYear(), today.getMonth(), 1);
    });

    useEffect(() => {
        const timer = setInterval(() => setNow(new Date()), 60000);
        return () => clearInterval(timer);
    }, []);

    useEffect(() => {
        let cancelledRequest = false;
        Promise.resolve().then(async () => {
            const headers = { Authorization: `Bearer ${user?.token}` };
            try {
                const [apptRes, activityRes] = await Promise.all([
                    apiFetch('/api/admin/appointments', { headers }).catch(() => null),
                    apiFetch('/api/admin/activity-logs', { headers }).catch(() => null)
                ]);
                if (apptRes?.ok) {
                    const data = await apptRes.json().catch(() => []);
                    if (!cancelledRequest && Array.isArray(data)) setAppointments(data);
                }
                if (activityRes?.ok) {
                    const data = await activityRes.json().catch(() => []);
                    if (!cancelledRequest && Array.isArray(data)) setRecentActivity(data.slice(0, 8));
                }
                try {
                    const notifRes = await apiFetch('/api/notifications?limit=5&offset=0', { headers });
                    const notifData = await notifRes.json().catch(() => ({}));
                    if (!cancelledRequest && notifRes.ok) {
                        setNotifications(Array.isArray(notifData.notifications) ? notifData.notifications : []);
                        setUnreadCount(Number(notifData.unread_count) || 0);
                    }
                } catch { /* notifications are supplementary */ }
                if (!apptRes?.ok) throw new Error('Could not load dashboard data.');
            } catch (err) {
                if (!cancelledRequest) setDashboardError(err.message || 'Failed to fetch dashboard data');
            } finally {
                if (!cancelledRequest) setLoading(false);
            }
        });
        return () => { cancelledRequest = true; };
    }, [user?.token]);

    const todayKey = getLocalDateString(now);
    const todayAppointments = appointments
        .filter(item => String(item.appointment_date || '').slice(0, 10) === todayKey)
        .sort((a, b) => String(a.appointment_time).localeCompare(String(b.appointment_time)));
    const upcomingAppointments = appointments
        .filter(item => ['pending', 'confirmed'].includes(String(item.status || '').toLowerCase())
            && String(item.appointment_date || '').slice(0, 10) >= todayKey)
        .sort((a, b) => String(a.appointment_date).localeCompare(String(b.appointment_date)) || String(a.appointment_time).localeCompare(String(b.appointment_time)));
    const pendingAll = appointments.filter(item => String(item.status || '').toLowerCase() === 'pending');
    const completedCount = appointments.filter(item => String(item.status || '').toLowerCase() === 'completed').length;

    const datesWithAppointments = useMemo(() => {
        const set = new Set(appointments.map(item => String(item.appointment_date || '').slice(0, 10)));
        return set;
    }, [appointments]);

    const calendarCells = useMemo(() => {
        const year = calendarMonth.getFullYear();
        const month = calendarMonth.getMonth();
        const firstWeekday = new Date(year, month, 1).getDay();
        const daysInMonth = new Date(year, month + 1, 0).getDate();
        const daysInPrevMonth = new Date(year, month, 0).getDate();
        const cells = [];
        for (let i = firstWeekday - 1; i >= 0; i -= 1) {
            const date = new Date(year, month - 1, daysInPrevMonth - i);
            cells.push({ date, outside: true });
        }
        for (let day = 1; day <= daysInMonth; day += 1) cells.push({ date: new Date(year, month, day), outside: false });
        while (cells.length % 7 !== 0) {
            const last = cells[cells.length - 1].date;
            cells.push({ date: new Date(last.getFullYear(), last.getMonth(), last.getDate() + 1), outside: true });
        }
        return cells;
    }, [calendarMonth]);

    const moveMonth = (delta) => setCalendarMonth(current => new Date(current.getFullYear(), current.getMonth() + delta, 1));
    const openAppointment = (item) => navigate(`/admin/appointments?appointment=${item.id}`);

    const statCards = [
        { title: 'Total Appointments', value: appointments.length, icon: <CalendarDays size={22} />, bg: '#e8f1fe', color: '#2f54d8', path: '/admin/appointments' },
        { title: "Today's Appointments", value: todayAppointments.length, icon: <Users size={22} />, bg: '#e8f1fe', color: '#2f54d8', path: '/admin/appointments' },
        { title: 'Completed', value: completedCount, icon: <CheckCircle size={22} />, bg: '#e3eefc', color: '#0b4fd6', path: '/admin/appointments?status=completed' },
        { title: 'Pending', value: pendingAll.length, icon: <Clock size={22} />, bg: '#fdf0c9', color: '#b97d10', path: '/admin/appointments?status=pending' }
    ];

    const quickActions = [
        { label: 'Appointments', icon: <CalendarCheck size={24} />, path: '/admin/appointments' },
        { label: 'Patient Records', icon: <Users size={24} />, path: '/admin/records' },
        { label: 'Clinic Settings', icon: <Settings size={24} />, path: '/admin/clinic-availability' },
        { label: 'Clinic Availability', icon: <CalendarDays size={24} />, path: '/admin/clinic-availability' }
    ];

    const activityIcon = (action) => {
        const text = String(action || '').toLowerCase();
        if (text.includes('cancel') || text.includes('reject')) return <span className="staff-activity-icon staff-activity-icon-red"><Activity size={16} /></span>;
        if (text.includes('confirm') || text.includes('complet') || text.includes('consult')) return <span className="staff-activity-icon staff-activity-icon-green"><CheckCircle size={16} /></span>;
        return <span className="staff-activity-icon"><CalendarDays size={16} /></span>;
    };

    return (
        <div className="dashboard-container dash-page staff-overview">
            <div className="staff-overview-head">
                <div>
                    <h1>Hello {user?.name?.split(' ')[0] || 'Staff'}!</h1>
                    <p>Here&rsquo;s an overview of your clinic today.</p>
                </div>
                <span className="staff-date-badge">
                    <CalendarDays size={16} />
                    {now.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })} · {now.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}
                </span>
            </div>

            {dashboardError && <p role="alert" style={{ color: '#b91c1c' }}>{dashboardError}</p>}

            <div className="staff-stats" aria-label="Appointment summary">
                {statCards.map(card => (
                    <button type="button" key={card.title} className="staff-stat-card" onClick={() => navigate(card.path)}>
                        <span className="staff-stat-icon" style={{ background: card.bg, color: card.color }}>{card.icon}</span>
                        <span>
                            <span className="staff-stat-value">{loading ? '—' : card.value}</span>
                            <div className="staff-stat-label">{card.title}</div>
                        </span>
                    </button>
                ))}
            </div>

            <div className="staff-overview-grid">
                <section className="staff-panel" aria-label="Upcoming appointments">
                    <div className="staff-panel-head">
                        <h2><CalendarDays size={19} /> Upcoming Appointments</h2>
                        <button type="button" className="view-all" onClick={() => navigate('/admin/appointments')}>View All →</button>
                    </div>
                    <div className="staff-table-wrap">
                        <table className="staff-table">
                            <thead><tr><th>Time</th><th>Patient</th><th>Service</th><th>Status</th><th>Actions</th></tr></thead>
                            <tbody>
                                {upcomingAppointments.length === 0 ? (
                                    <tr><td colSpan="5" className="dash-empty">{loading ? 'Loading…' : 'No upcoming appointments.'}</td></tr>
                                ) : upcomingAppointments.slice(0, 12).map(item => (
                                    <tr key={item.id}>
                                        <td>{formatTime(item.appointment_time)}</td>
                                        <td>{item.student_name || 'Student'}</td>
                                        <td>{item.appointment_type_name || 'Clinic appointment'}{item.schedule_id == null ? ' · Unassigned' : ''}</td>
                                        <td>{getStatusBadge(item.status)}</td>
                                        <td><button type="button" className="staff-view-btn" onClick={() => openAppointment(item)}>View</button></td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </section>

                <section className="staff-panel" aria-label="Clinic calendar">
                    <div className="staff-panel-head">
                        <h2><CalendarDays size={19} /> Clinic Calendar</h2>
                        <span className="staff-cal-nav">
                            <button type="button" aria-label="Previous month" onClick={() => moveMonth(-1)}>‹</button>
                            <span>{calendarMonth.toLocaleDateString('en-US', { month: 'long', year: 'numeric' })}</span>
                            <button type="button" aria-label="Next month" onClick={() => moveMonth(1)}>›</button>
                        </span>
                    </div>
                    <div className="staff-mini-cal">
                        {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map(day => <div key={day} className="staff-cal-dow">{day}</div>)}
                        {calendarCells.map(({ date, outside }) => {
                            const key = getLocalDateString(date);
                            const hasAppointments = datesWithAppointments.has(key);
                            return (
                                <button
                                    type="button"
                                    key={key}
                                    className={`staff-cal-day${outside ? ' staff-cal-day-outside' : ''}${key === todayKey ? ' staff-cal-day-today' : ''}`}
                                    aria-label={`${formatDate(key)}${hasAppointments ? ', has appointments' : ''}`}
                                    onClick={() => navigate(`/admin/appointments?date=${key}`)}
                                >
                                    {date.getDate()}
                                    {hasAppointments && <span className="staff-cal-dot" />}
                                </button>
                            );
                        })}
                    </div>
                </section>
            </div>

            <div className="staff-overview-grid">
                <section className="staff-panel" aria-label="Quick actions">
                    <div className="staff-panel-head"><h2>Quick Actions</h2></div>
                    <div className="staff-quick-grid">
                        {quickActions.map(action => (
                            <button type="button" key={action.label} className="staff-quick-tile" onClick={() => navigate(action.path)}>
                                {action.icon}<span>{action.label}</span>
                            </button>
                        ))}
                    </div>
                    {notifications.length > 0 && (
                        <p className="dash-empty" style={{ margin: 0 }}>
                            Latest notification: <strong>{notifications[0].title}</strong>{unreadCount ? ` · ${unreadCount} unread` : ''}{' '}
                            <button type="button" className="view-all" onClick={() => navigate('/admin/notifications')}>Open notifications →</button>
                        </p>
                    )}
                </section>

                <section className="staff-panel" aria-label="Recent activity">
                    <div className="staff-panel-head">
                        <h2><Activity size={19} /> Recent Activity</h2>
                        <button type="button" className="view-all" onClick={() => navigate('/admin/notifications')}>View All →</button>
                    </div>
                    {recentActivity.length === 0 ? <p className="dash-empty">{loading ? 'Loading…' : 'No recent activity.'}</p> : (
                        <div className="staff-activity">
                            {recentActivity.slice(0, 5).map(item => (
                                <div key={item.id} className="staff-activity-row">
                                    {activityIcon(item.action)}
                                    <span>
                                        <strong style={{ textTransform: 'capitalize' }}>{String(item.action || '').replace(/_/g, ' ')}</strong>
                                        <br /><span className="dash-list-sub">{item.actor_role || 'system'}</span>
                                    </span>
                                    <span className="staff-activity-time">{item.created_at ? `${formatDate(item.created_at)} · ${formatTime(String(item.created_at).slice(11, 19))}` : ''}</span>
                                </div>
                            ))}
                        </div>
                    )}
                </section>
            </div>
        </div>
    );
}
