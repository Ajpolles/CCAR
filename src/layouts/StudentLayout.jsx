import { useContext, useEffect, useState } from 'react';
import { Outlet, useLocation, useNavigate } from 'react-router-dom';
import { AuthContext } from '../context/AuthContext';
import { apiFetch } from '../services/api';
import TopNavigation from './TopNavigation';
import './layout.css';
import '../pages/student/Dashboard.css';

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
        <div className="topnav-shell">
            <TopNavigation
                logoLabel="CCAR — Student Overview"
                onLogo={() => navigate('/student/dashboard')}
                items={[
                    { label: 'Overview', to: '/student/dashboard' },
                    { label: 'Find Doctors', to: '/student/appointments', active: isFindDoctors },
                    { label: 'My Health Records', to: '/student/records' },
                    { label: 'My Appointments', to: '/student/appointments?tab=schedule', active: isSchedule }
                ]}
                unreadCount={unreadCount}
                onMessages={() => navigate('/student/notifications')}
                onNotifications={() => navigate('/student/notifications')}
                userName={user?.name}
                userSubtitle="Patient"
                onProfile={() => navigate('/student/profile')}
                onLogout={logout}
            />
            <main className="topnav-main">
                <div className="topnav-page">
                    <Outlet />
                </div>
            </main>
        </div>
    );
}
