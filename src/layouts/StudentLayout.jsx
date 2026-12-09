import { useContext, useEffect, useState } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { AuthContext } from '../context/AuthContext';
import { apiFetch } from '../services/api';
import { Bell, HeartPulse, LogOut, Mail } from 'lucide-react';
import './layout.css';
import './StudentTopNav.css';
import '../pages/student/Dashboard.css';

const initials = (name) => String(name || '?').split(/\s+/).map(part => part.charAt(0)).slice(0, 2).join('').toUpperCase();

export default function StudentLayout() {
    const { user, logout } = useContext(AuthContext);
    const navigate = useNavigate();
    const location = useLocation();
    const [unreadCount, setUnreadCount] = useState(0);

    useEffect(() => {
        let active = true;
        Promise.resolve().then(async () => {
            try {
                const res = await apiFetch('/api/notifications?limit=1&offset=0', { headers: { Authorization: `Bearer ${user?.token}` } });
                const data = await res.json().catch(() => ({}));
                if (active && res.ok) setUnreadCount(Number(data.unread_count) || 0);
            } catch { /* badge is supplementary */ }
        });
        return () => { active = false; };
    }, [user?.token, location.pathname]);

    const tabParam = new URLSearchParams(location.search).get('tab');
    const isSchedule = location.pathname === '/student/appointments' && tabParam === 'schedule';
    const isFindDoctors = location.pathname === '/student/appointments' && !isSchedule;

    return (
        <div className="student-shell">
            <nav className="student-topnav" aria-label="Student">
                <button type="button" className="student-logo" aria-label="CCAR — Student Overview" onClick={() => navigate('/student/dashboard')}>
                    <HeartPulse size={22} />
                </button>
                <NavLink
                    to="/student/dashboard"
                    className={({ isActive }) => `student-navlink${isActive ? ' student-navlink-active' : ''}`}
                >Overview</NavLink>
                <NavLink
                    to="/student/appointments"
                    className={`student-navlink${isFindDoctors ? ' student-navlink-active' : ''}`}
                >Find Doctors</NavLink>
                <NavLink
                    to="/student/records"
                    className={({ isActive }) => `student-navlink${isActive ? ' student-navlink-active' : ''}`}
                >My Health Records</NavLink>
                <NavLink
                    to="/student/appointments?tab=schedule"
                    className={`student-navlink${isSchedule ? ' student-navlink-active' : ''}`}
                >My Appointments</NavLink>
                <button type="button" className="student-iconbtn student-nav-push" aria-label="Messages" onClick={() => navigate('/student/notifications')}>
                    <Mail size={18} />
                </button>
                <button type="button" className="student-iconbtn" aria-label={unreadCount ? `Notifications, ${unreadCount} unread` : 'Notifications'} onClick={() => navigate('/student/notifications')}>
                    <Bell size={18} />
                    {unreadCount > 0 && <span className="student-unread-dot">{unreadCount > 9 ? '9+' : unreadCount}</span>}
                </button>
                <button type="button" className="student-userchip" onClick={() => navigate('/student/profile')}>
                    <span className="student-userchip-avatar">{initials(user?.name)}</span>
                    <span className="student-userchip-text"><strong>{user?.name || 'Student'}</strong><small>Patient</small></span>
                </button>
                <button type="button" className="student-iconbtn" aria-label="Sign out" onClick={logout}>
                    <LogOut size={18} />
                </button>
            </nav>

            <main className="student-main">
                <div className="student-page">
                    <Outlet />
                </div>
            </main>
        </div>
    );
}
