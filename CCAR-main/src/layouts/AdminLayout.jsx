import { useContext, useState } from 'react';
import { NavLink, Outlet } from 'react-router-dom';
import { AuthContext } from '../context/AuthContext';
import {
    LayoutDashboard, CalendarCheck, CalendarDays, Clock, FilePlus,
    ListChecks, LogOut, Bell, Users, ClipboardList, BarChart3, ShieldCheck
} from 'lucide-react';
import PrivacyConsentModal, { getSavedConsent } from '../components/PrivacyConsentModal';
import { apiFetch } from '../services/api';
import './layout.css';

export default function AdminLayout() {
    const { user, logout, updateUser } = useContext(AuthContext);
    const [profileOpen, setProfileOpen] = useState(false);
    const [profile, setProfile] = useState(null);
    const [profileForm, setProfileForm] = useState({});
    const [profileError, setProfileError] = useState('');
    const [profileMessage, setProfileMessage] = useState('');
    const [profileSaving, setProfileSaving] = useState(false);
    const [showPrivacy, setShowPrivacy] = useState(false);
    const [consentRecord, setConsentRecord] = useState(() => getSavedConsent());

    const openProfile = async () => {
        setProfileOpen(true);
        setProfileError('');
        try {
            const response = await apiFetch('/api/admin/profile', {
                headers: { Authorization: `Bearer ${user?.token}` }
            });
            const data = await response.json();
            if (!response.ok) throw new Error(data?.error || 'Could not load profile');
            setProfile(current => ({ ...current, ...data, creator_name: current?.creator_name ?? data.creator_name }));
            setProfileForm({
                first_name: data.first_name || '',
                last_name: data.last_name || '',
                email: data.email || '',
                contact_number: data.contact_number || '',
                position: data.position || ''
            });
        } catch (error) {
            setProfileError(error.message || 'Could not load profile');
        }
    };

    const saveProfile = async (event) => {
        event.preventDefault();
        setProfileSaving(true);
        setProfileError('');
        try {
            const response = await apiFetch('/api/admin/profile', {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${user?.token}` },
                body: JSON.stringify(profileForm)
            });
            const data = await response.json();
            if (!response.ok) throw new Error(data?.error || 'Could not save profile');
            setProfile(current => ({ ...current, ...data, creator_name: current?.creator_name ?? data.creator_name }));
            setProfileForm({
                first_name: data.first_name || '',
                last_name: data.last_name || '',
                email: data.email || '',
                contact_number: data.contact_number || '',
                position: data.position || ''
            });
            updateUser?.(data);
            setProfileMessage('Profile updated successfully.');
        } catch (error) {
            setProfileError(error.message || 'Could not save profile');
        } finally {
            setProfileSaving(false);
        }
    };

    const displayName = user?.last_name ? `Dr. ${user.last_name}` : (user?.name || 'Doctor Account');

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
                            <span>Doctor & Admin Portal</span>
                        </div>
                    </div>

                    <div className="sidebar-section-label">General</div>
                    <nav className="sidebar-nav">
                        <NavLink to="/admin/dashboard" className={({ isActive }) => isActive ? 'nav-item active' : 'nav-item'}>
                            <LayoutDashboard size={18} /> Dashboard
                        </NavLink>
                        <NavLink to="/admin/appointments" className={({ isActive }) => isActive ? 'nav-item active' : 'nav-item'}>
                            <CalendarCheck size={18} /> Appointments
                        </NavLink>
                        <NavLink to="/admin/waiting-queue" className={({ isActive }) => isActive ? 'nav-item active' : 'nav-item'}>
                            <Users size={18} /> Waiting Queue
                        </NavLink>
                        <NavLink to="/admin/records" className={({ isActive }) => isActive ? 'nav-item active' : 'nav-item'}>
                            <FilePlus size={18} /> Patient Records
                        </NavLink>

                        <div className="sidebar-section-label">Operations</div>
                        <NavLink to="/admin/schedules" className={({ isActive }) => isActive ? 'nav-item active' : 'nav-item'}>
                            <Clock size={18} /> Staff Schedules
                        </NavLink>
                        <NavLink to="/admin/clinic-availability" className={({ isActive }) => isActive ? 'nav-item active' : 'nav-item'}>
                            <CalendarDays size={18} /> Clinic Availability
                        </NavLink>
                        <NavLink to="/admin/appointment-types" className={({ isActive }) => isActive ? 'nav-item active' : 'nav-item'}>
                            <ListChecks size={18} /> Appointment Types
                        </NavLink>
                        <NavLink to="/admin/follow-ups" className={({ isActive }) => isActive ? 'nav-item active' : 'nav-item'}>
                            <ClipboardList size={18} /> Follow-ups
                        </NavLink>
                        <NavLink to="/admin/reports" className={({ isActive }) => isActive ? 'nav-item active' : 'nav-item'}>
                            <BarChart3 size={18} /> Reports
                        </NavLink>
                        <NavLink to="/admin/notifications" className={({ isActive }) => isActive ? 'nav-item active' : 'nav-item'}>
                            <Bell size={18} /> Notifications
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
                            Clinic Hours: 8:00 AM – 4:00 PM (Mon–Fri) • Today: Tue, Dec 8, 2026
                        </span>
                    </div>

                    <button type="button" className="header-profile" onClick={openProfile} aria-label="Open my profile">
                        <div className="avatar">
                            <span>{(user?.name || 'D').charAt(0).toUpperCase()}</span>
                        </div>
                        <div className="profile-info">
                            <span className="profile-name">{displayName}</span>
                            <span className="profile-role">{user?.position || 'Attending Physician'}</span>
                        </div>
                    </button>
                </header>

                <div className="page-content">
                    <Outlet />
                </div>
            </main>

            {profileOpen && (
                <div
                    role="presentation"
                    onClick={() => setProfileOpen(false)}
                    style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,.45)', display: 'grid', placeItems: 'center', zIndex: 1500, padding: 16 }}
                >
                    <section
                        role="dialog"
                        aria-modal="true"
                        aria-labelledby="admin-profile-title"
                        onClick={event => event.stopPropagation()}
                        style={{ background: '#fff', borderRadius: 18, width: '100%', maxWidth: 520, padding: 24, maxHeight: '90vh', overflow: 'auto' }}
                    >
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
                            <h2 id="admin-profile-title" style={{ fontSize: 18 }}>My Doctor / Admin Profile</h2>
                            <button type="button" onClick={() => setProfileOpen(false)} style={{ padding: '6px 12px', borderRadius: 999, border: '1px solid #eaedf1', background: '#fff', cursor: 'pointer' }}>Close</button>
                        </div>
                        {profileError && <p role="alert" style={{ color: '#dc2626', fontSize: 13 }}>{profileError}</p>}
                        {profileMessage && <p role="status" style={{ color: '#0f5132', fontSize: 13 }}>{profileMessage}</p>}
                        {profile ? (
                            <form onSubmit={saveProfile} style={{ display: 'grid', gap: 10 }}>
                                {['first_name', 'last_name', 'email', 'position', 'contact_number'].map(field => (
                                    <label key={field} style={{ display: 'grid', gap: 4, fontSize: 12, fontWeight: 600, textTransform: 'capitalize' }}>
                                        {field.replace('_', ' ')}
                                        <input
                                            required={field !== 'contact_number'}
                                            type={field === 'email' ? 'email' : 'text'}
                                            value={profileForm[field] ?? ''}
                                            onChange={event => setProfileForm({ ...profileForm, [field]: event.target.value })}
                                            style={{ padding: '9px 12px', borderRadius: 10, border: '1px solid #cbd5e1' }}
                                        />
                                    </label>
                                ))}
                                <button
                                    type="submit"
                                    disabled={profileSaving}
                                    style={{ marginTop: 6, background: '#0f5132', color: '#fff', border: 'none', borderRadius: 999, padding: '10px 16px', fontWeight: 700, cursor: 'pointer' }}
                                >
                                    {profileSaving ? 'Saving…' : 'Save Profile'}
                                </button>
                            </form>
                        ) : !profileError && <p style={{ fontSize: 13 }}>Loading profile…</p>}
                    </section>
                </div>
            )}
        </div>
    );
}
