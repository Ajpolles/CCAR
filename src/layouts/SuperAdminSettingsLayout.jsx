import { Link, Outlet } from 'react-router-dom';
import { useContext } from 'react';
import { AuthContext } from '../context/AuthContext';

export default function SuperAdminSettingsLayout() {
    const { logout } = useContext(AuthContext);
    return <div style={{ minHeight: '100vh', background: '#f8fafc' }}>
        <header style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16, flexWrap: 'wrap', padding: '14px 24px', background: '#0f172a', color: '#fff' }}>
            <div><strong>CCARS Super Admin</strong><nav aria-label="System settings" style={{ display: 'flex', gap: 16, marginTop: 8 }}>
                <Link to="/super-admin/dashboard" style={{ color: '#fff' }}>Account management</Link>
                <Link to="/super-admin/clinic-settings" style={{ color: '#fff' }}>Clinic settings</Link>
                <Link to="/super-admin/appointment-types" style={{ color: '#fff' }}>Appointment types</Link>
            </nav></div>
            <button type="button" onClick={logout}>Log out</button>
        </header>
        <main style={{ padding: 24 }}><Outlet /></main>
    </div>;
}
