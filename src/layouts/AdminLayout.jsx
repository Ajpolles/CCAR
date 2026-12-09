import { useContext, useEffect, useState } from 'react';
import { Outlet, useLocation, useNavigate } from 'react-router-dom';
import { AuthContext } from '../context/AuthContext';
import TopNavigation from './TopNavigation';
import './layout.css';
import './StaffDesign.css';
import '../pages/student/Dashboard.css';
import '../pages/admin/AdminDashboard.css';
import { apiFetch } from '../services/api';

const COMPACT_KEY = 'ccar_staff_compact';
const readCompact = () => {
    try { return localStorage.getItem(COMPACT_KEY) === '1'; } catch { return false; }
};

export default function AdminLayout() {
    const { user, logout } = useContext(AuthContext);
    const navigate = useNavigate();
    const location = useLocation();
    const [unreadCount, setUnreadCount] = useState(0);
    const [compact, setCompact] = useState(readCompact);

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

    useEffect(() => {
        const sync = () => setCompact(readCompact());
        window.addEventListener('ccar-display-pref', sync);
        window.addEventListener('storage', sync);
        return () => {
            window.removeEventListener('ccar-display-pref', sync);
            window.removeEventListener('storage', sync);
        };
    }, []);

    return (
        <div className={`topnav-shell staff-shell${compact ? ' staff-compact' : ''}`}>
            <TopNavigation
                logoLabel="CCAR Admin — Staff Overview"
                onLogo={() => navigate('/admin/dashboard')}
                items={[
                    { label: 'Overview', to: '/admin/dashboard' },
                    { label: 'Appointments', to: '/admin/appointments' },
                    { label: 'Patient Records', to: '/admin/records' },
                    { label: 'Waiting Queue', to: '/admin/waiting-queue' },
                    { label: 'Reports', to: '/admin/reports' },
                    { label: 'Appointment Types', to: '/admin/appointment-types' },
                    { label: 'Clinic Availability', to: '/admin/clinic-availability' },
                    { label: 'Settings', to: '/admin/settings' }
                ]}
                unreadCount={unreadCount}
                onMessages={() => navigate('/admin/notifications')}
                onNotifications={() => navigate('/admin/notifications')}
                userName={user?.name}
                userSubtitle={user?.position || 'Staff'}
                onProfile={() => navigate('/admin/settings')}
                onLogout={logout}
            />
            <main className="topnav-main">
                <div className="topnav-page page-content">
                    <Outlet />
                </div>
            </main>
        </div>
    );
}
