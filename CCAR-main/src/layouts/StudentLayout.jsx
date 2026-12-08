import { useContext, useState } from 'react';
import { NavLink, Outlet } from 'react-router-dom';
import { AuthContext } from '../context/AuthContext';
import { LayoutDashboard, Calendar, Bell, Star, ShieldCheck, User, LogOut } from 'lucide-react';
import PrivacyConsentModal, { getSavedConsent } from '../components/PrivacyConsentModal';
import './layout.css';

export default function StudentLayout() {
    const { user, logout } = useContext(AuthContext);
    const [showPrivacy, setShowPrivacy] = useState(false);
    const [consentRecord, setConsentRecord] = useState(() => getSavedConsent());

    return (
        <div className="app-layout">
            <PrivacyConsentModal
                forceOpen={showPrivacy}
                onClose={() => setShowPrivacy(false)}
                onConsentChange={setConsentRecord}
            />

            <aside className="sidebar">
                <div>
                    <div className="sidebar-brand">
                        <div className="sidebar-brand-icon">C+</div>
                        <div>
                            <h2>CCARS Clinic</h2>
                            <span>Patient Portal</span>
                        </div>
                    </div>

                    <div className="sidebar-section-label">General</div>
                    <nav className="sidebar-nav">
                        <NavLink to="/student/dashboard" className={({ isActive }) => isActive ? 'nav-item active' : 'nav-item'}>
                            <LayoutDashboard size={18} /> Dashboard
                        </NavLink>
                        <NavLink to="/student/appointments" className={({ isActive }) => isActive ? 'nav-item active' : 'nav-item'}>
                            <Calendar size={18} /> My Appointments
                        </NavLink>

                        <div className="sidebar-section-label">Updates & Feedback</div>
                        <NavLink to="/student/notifications" className={({ isActive }) => isActive ? 'nav-item active' : 'nav-item'}>
                            <Bell size={18} /> Notifications
                        </NavLink>
                        <NavLink to="/student/reviews" className={({ isActive }) => isActive ? 'nav-item active' : 'nav-item'}>
                            <Star size={18} /> Reviews
                        </NavLink>

                        <div className="sidebar-section-label">Compliance</div>
                        <button type="button" onClick={() => setShowPrivacy(true)} className="nav-item">
                            <ShieldCheck size={18} /> Privacy & Disclaimer
                        </button>
                    </nav>
                </div>

                <div>
                    <div className="sidebar-consent-card">
                        <strong>RA 10173: {consentRecord?.accepted ? 'Consent Active' : 'Pending'}</strong>
                        <span>{consentRecord?.timestamp ? `Agreed ${new Date(consentRecord.timestamp).toLocaleDateString()}` : 'Action required'}</span>
                        <button type="button" className="sidebar-consent-btn" onClick={() => setShowPrivacy(true)}>
                            View Privacy Act & Disclaimer
                        </button>
                    </div>
                    <div className="sidebar-footer">
                        <button onClick={logout} className="logout-btn">
                            <LogOut size={18} /> Logout
                        </button>
                    </div>
                </div>
            </aside>

            <main className="main-content">
                <header className="top-header">
                    <div className="header-left-meta">
                        <span className="clinic-hours-pill">
                            <span className="clinic-hours-dot" />
                            Clinic Hours: 8:00 AM – 4:00 PM (Mon–Fri) • Closed Weekends & Holidays
                        </span>
                    </div>

                    <div className="header-profile" style={{ cursor: 'default' }}>
                        <div className="avatar">
                            <User size={18} color="#fff" />
                        </div>
                        <div className="profile-info">
                            <span className="profile-name">{user?.name || 'Patient Account'}</span>
                            <span className="profile-role">Patient / Student</span>
                        </div>
                    </div>
                </header>

                <div className="page-content">
                    <Outlet />
                </div>
            </main>
        </div>
    );
}
