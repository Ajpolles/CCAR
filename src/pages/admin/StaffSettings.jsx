import { useCallback, useContext, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { AuthContext } from '../../context/AuthContext';
import { apiFetch } from '../../services/api';
import { canonicalSpecialty } from '../../components/specialtyUtils';
import { Bell, CalendarDays, FileText, KeyRound, LayoutGrid, Settings, Stethoscope, UserRound } from 'lucide-react';
import '../student/Dashboard.css';
import './StaffSettings.css';

const PROFILE_FIELDS = [
    { key: 'first_name', label: 'First name', required: true },
    { key: 'last_name', label: 'Last name', required: true },
    { key: 'email', label: 'Email', required: true, type: 'email' },
    { key: 'position', label: 'Position / Specialty', required: true },
    { key: 'contact_number', label: 'Contact number' }
];

const COMPACT_KEY = 'ccar_staff_compact';

export default function StaffSettings() {
    const { user, updateUser } = useContext(AuthContext);
    const navigate = useNavigate();
    const token = user?.token;

    const [profile, setProfile] = useState(null);
    const [form, setForm] = useState({});
    const [error, setError] = useState('');
    const [message, setMessage] = useState('');
    const [savingProfile, setSavingProfile] = useState(false);

    const [passwordForm, setPasswordForm] = useState({ current_password: '', new_password: '', confirm_password: '' });
    const [passwordError, setPasswordError] = useState('');
    const [passwordMessage, setPasswordMessage] = useState('');
    const [savingPassword, setSavingPassword] = useState(false);

    const [unreadCount, setUnreadCount] = useState(0);
    const [notificationMessage, setNotificationMessage] = useState('');
    const [markingRead, setMarkingRead] = useState(false);

    const [consentPolicy, setConsentPolicy] = useState({ version: 1, disclaimer_text: '', documents_text: '', require_signature: false });
    const [professionDisclaimers, setProfessionDisclaimers] = useState([]);
    const [professionDrafts, setProfessionDrafts] = useState({});
    const [savingPolicy, setSavingPolicy] = useState(false);
    const [policyError, setPolicyError] = useState('');
    const [policyMessage, setPolicyMessage] = useState('');

    const [compact, setCompact] = useState(() => {
        try { return localStorage.getItem(COMPACT_KEY) === '1'; } catch { return false; }
    });
    const [now, setNow] = useState(() => Date.now());

    useEffect(() => {
        const timer = setInterval(() => setNow(Date.now()), 60000);
        return () => clearInterval(timer);
    }, []);

    const loadProfile = useCallback(async () => {
        const response = await apiFetch('/api/admin/profile', { headers: { Authorization: `Bearer ${token}` } });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.error || 'Could not load your profile.');
        setProfile(current => ({ ...current, ...data, creator_name: current?.creator_name ?? data.creator_name }));
        setForm({ first_name: data.first_name || '', last_name: data.last_name || '', email: data.email || '', position: data.position || '', contact_number: data.contact_number || '' });
    }, [token]);

    const loadUnread = useCallback(async () => {
        const response = await apiFetch('/api/notifications?limit=1&offset=0', { headers: { Authorization: `Bearer ${token}` } }).catch(() => null);
        if (!response?.ok) return;
        const data = await response.json().catch(() => ({}));
        setUnreadCount(Number(data.unread_count) || 0);
    }, [token]);

    // The profile endpoint is staff-only; Super Admins land here for disclaimer/consent management.
    const isStaffAccount = user?.role === 'admin';

    const loadPolicies = useCallback(async () => {
        const headers = { Authorization: `Bearer ${token}` };
        const [consentResponse, professionResponse] = await Promise.all([
            apiFetch('/api/admin/appointment-consent', { headers }),
            apiFetch('/api/admin/profession-disclaimers', { headers })
        ]);
        const [consentData, professionData] = await Promise.all([consentResponse.json().catch(() => ({})), professionResponse.json().catch(() => [])]);
        if (!consentResponse.ok) throw new Error(consentData.error || 'Could not load the appointment disclaimer and consent.');
        setConsentPolicy({ ...consentData, documents_text: (consentData.required_documents || []).join('\n') });
        if (professionResponse.ok && Array.isArray(professionData)) {
            setProfessionDisclaimers(professionData);
            setProfessionDrafts(Object.fromEntries(professionData.map(template => [template.profession_key, template.content])));
        }
    }, [token]);

    useEffect(() => {
        let active = true;
        Promise.resolve().then(async () => {
            if (isStaffAccount) {
                try { await loadProfile(); } catch (reason) { if (active) setError(reason.message); }
            }
            try { await loadPolicies(); } catch (reason) { if (active) setPolicyError(reason.message); }
            if (active) await loadUnread();
        });
        return () => { active = false; };
    }, [loadProfile, loadUnread, loadPolicies, isStaffAccount]);

    const saveProfile = async (event) => {
        event.preventDefault();
        setSavingProfile(true);
        setError('');
        setMessage('');
        try {
            const response = await apiFetch('/api/admin/profile', {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
                body: JSON.stringify(form)
            });
            const data = await response.json().catch(() => ({}));
            if (!response.ok) throw new Error(data.error || 'Could not save your profile.');
            setProfile(current => ({ ...current, ...data, creator_name: current?.creator_name ?? data.creator_name }));
            setForm({ first_name: data.first_name || '', last_name: data.last_name || '', email: data.email || '', position: data.position || '', contact_number: data.contact_number || '' });
            updateUser?.(data);
            setMessage('Profile updated successfully.');
        } catch (reason) {
            setError(reason.message || 'Could not save your profile.');
        } finally {
            setSavingProfile(false);
        }
    };

    const changePassword = async (event) => {
        event.preventDefault();
        setPasswordError('');
        setPasswordMessage('');
        if (passwordForm.new_password !== passwordForm.confirm_password) {
            setPasswordError('New passwords do not match.');
            return;
        }
        setSavingPassword(true);
        try {
            const response = await apiFetch('/api/auth/change-password', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
                body: JSON.stringify({ current_password: passwordForm.current_password, new_password: passwordForm.new_password })
            });
            const data = await response.json().catch(() => ({}));
            if (!response.ok) throw new Error(data.error || 'Could not change your password.');
            setPasswordForm({ current_password: '', new_password: '', confirm_password: '' });
            setPasswordMessage(data.message || 'Password changed successfully.');
        } catch (reason) {
            setPasswordError(reason.message || 'Could not change your password.');
        } finally {
            setSavingPassword(false);
        }
    };

    const markAllRead = async () => {
        setNotificationMessage('');
        setMarkingRead(true);
        try {
            const response = await apiFetch('/api/notifications/read-all', {
                method: 'PATCH',
                headers: { Authorization: `Bearer ${token}` }
            });
            if (!response.ok) throw new Error('Could not mark notifications as read.');
            setUnreadCount(0);
            setNotificationMessage('All notifications marked as read.');
        } catch (reason) {
            setNotificationMessage(reason.message || 'Could not mark notifications as read.');
        } finally {
            setMarkingRead(false);
        }
    };

    const saveConsentPolicy = async (event) => {
        event.preventDefault();
        setPolicyError('');
        setPolicyMessage('');
        setSavingPolicy(true);
        const required_documents = consentPolicy.documents_text.split('\n').map(document => document.trim()).filter(Boolean);
        try {
            const response = await apiFetch('/api/admin/appointment-consent', {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
                body: JSON.stringify({ disclaimer_text: consentPolicy.disclaimer_text, required_documents, require_signature: consentPolicy.require_signature })
            });
            const data = await response.json().catch(() => ({}));
            if (!response.ok) throw new Error(data.error || 'Could not save appointment consent requirements.');
            setConsentPolicy({ ...data, documents_text: (data.required_documents || []).join('\n') });
            setPolicyMessage('Appointment disclaimer and consent requirements saved. New bookings will use version ' + data.version + '.');
        } catch (reason) {
            setPolicyError(reason.message || 'Could not save appointment consent requirements.');
        } finally {
            setSavingPolicy(false);
        }
    };

    const saveProfessionDisclaimer = async (professionKey) => {
        setPolicyError('');
        setPolicyMessage('');
        setSavingPolicy(true);
        try {
            const response = await apiFetch(`/api/admin/profession-disclaimers/${encodeURIComponent(professionKey)}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
                body: JSON.stringify({ content: professionDrafts[professionKey] || '' })
            });
            const data = await response.json().catch(() => ({}));
            if (!response.ok) throw new Error(data.error || 'Could not save the profession disclaimer.');
            setProfessionDisclaimers(items => items.map(item => item.profession_key === professionKey ? data : item));
            setPolicyMessage(`${data.title} updated to version ${data.version}. Previously acknowledged appointments keep their original snapshot.`);
        } catch (reason) {
            setPolicyError(reason.message || 'Could not save the profession disclaimer.');
        } finally {
            setSavingPolicy(false);
        }
    };

    const visibleProfessionTemplates = user?.role === 'super_admin'
        ? professionDisclaimers
        : professionDisclaimers.filter(template => template.profession_key === canonicalSpecialty(user?.position));

    const toggleCompact = (event) => {
        const next = event.target.checked;
        setCompact(next);
        try { localStorage.setItem(COMPACT_KEY, next ? '1' : '0'); } catch { /* preference is best-effort */ }
        window.dispatchEvent(new CustomEvent('ccar-display-pref'));
        setMessage(next ? 'Compact spacing on — applied to all staff pages.' : 'Compact spacing off — standard spacing restored.');
    };

    return (
        <div className="dashboard-container st-page">
            <div className="st-header">
                <div className="st-title-row">
                    <div className="st-title-icon"><Settings size={26} /></div>
                    <div>
                        <h1>Settings</h1>
                        <p>Manage your account, notifications, disclaimers, and display preferences.</p>
                    </div>
                </div>
                <span className="staff-date-badge">
                    <CalendarDays size={16} />
                    {new Date(now).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })} · {new Date(now).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}
                </span>
            </div>

            {error && <p className="alert alert-error" role="alert">{error}</p>}
            {message && <p className="alert alert-success" role="status">{message}</p>}

            {isStaffAccount && <section className="st-card" aria-labelledby="account-settings-title">
                <h2 id="account-settings-title" className="st-section-title"><UserRound size={19} /> Account Settings</h2>
                {profile ? <p className="st-meta">
                    <span><strong>Status:</strong> {profile.is_active ? 'Active' : 'Inactive'}</span>
                    <span><strong>Registered:</strong> {profile.created_at ? new Date(profile.created_at).toLocaleDateString() : 'Unavailable'}</span>
                    <span><strong>Created by:</strong> {profile.creator_name || 'Unavailable'}</span>
                    <span><strong>Last updated:</strong> {profile.updated_at ? new Date(profile.updated_at).toLocaleDateString() : 'Unavailable'}</span>
                </p> : <p className="st-meta">Loading profile…</p>}
                <form className="st-form" onSubmit={saveProfile}>
                    <div className="st-fields">
                        {PROFILE_FIELDS.map(field => (
                            <div className="st-field" key={field.key}>
                                <label htmlFor={`settings-${field.key}`}>{field.label}{field.required ? ' *' : ''}</label>
                                <input
                                    id={`settings-${field.key}`}
                                    type={field.type || 'text'}
                                    required={field.required}
                                    value={form[field.key] ?? ''}
                                    onChange={event => setForm(current => ({ ...current, [field.key]: event.target.value }))}
                                />
                            </div>
                        ))}
                    </div>
                    <div className="st-actions">
                        <button type="submit" className="st-primary-btn" disabled={savingProfile}>{savingProfile ? 'Saving…' : 'Save profile'}</button>
                    </div>
                </form>

                <h3 className="st-section-title" style={{ fontSize: '0.98rem' }}><KeyRound size={17} /> Change password</h3>
                {passwordError && <p className="alert alert-error" role="alert">{passwordError}</p>}
                {passwordMessage && <p className="alert alert-success" role="status">{passwordMessage}</p>}
                <form className="st-form" onSubmit={changePassword}>
                    <div className="st-fields">
                        <div className="st-field">
                            <label htmlFor="settings-current-password">Current password</label>
                            <input id="settings-current-password" type="password" autoComplete="current-password" required value={passwordForm.current_password} onChange={e => setPasswordForm(f => ({ ...f, current_password: e.target.value }))} />
                        </div>
                        <div className="st-field">
                            <label htmlFor="settings-new-password">New password</label>
                            <input id="settings-new-password" type="password" autoComplete="new-password" required minLength={8} value={passwordForm.new_password} onChange={e => setPasswordForm(f => ({ ...f, new_password: e.target.value }))} />
                        </div>
                        <div className="st-field">
                            <label htmlFor="settings-confirm-password">Confirm new password</label>
                            <input id="settings-confirm-password" type="password" autoComplete="new-password" required minLength={8} value={passwordForm.confirm_password} onChange={e => setPasswordForm(f => ({ ...f, confirm_password: e.target.value }))} />
                        </div>
                    </div>
                    <div className="st-actions">
                        <button type="submit" className="st-primary-btn" disabled={savingPassword}>{savingPassword ? 'Changing…' : 'Change password'}</button>
                    </div>
                </form>
            </section>}

            <section className="st-card" aria-labelledby="notification-settings-title">
                <h2 id="notification-settings-title" className="st-section-title">
                    <Bell size={19} /> Notification Settings
                    <span className="st-unread-badge">{unreadCount} unread</span>
                </h2>
                <p className="st-meta">Appointment, queue, and clinic updates appear in your notifications and the top-navigation badge.</p>
                {notificationMessage && <p className="alert alert-success" role="status">{notificationMessage}</p>}
                <div className="st-actions">
                    <button type="button" className="st-primary-btn" disabled={markingRead || unreadCount === 0} onClick={markAllRead}>{markingRead ? 'Marking…' : 'Mark all as read'}</button>
                    <button type="button" className="st-secondary-btn" onClick={() => navigate('/admin/notifications')}>View all notifications</button>
                </div>
            </section>

            <section className="st-card" aria-labelledby="consent-settings-title">
                <h2 id="consent-settings-title" className="st-section-title"><FileText size={19} /> Appointment Disclaimer and Consent</h2>
                <p className="st-meta">Every new booking displays this version before confirmation. Previous acknowledgment snapshots remain attached to their appointments.</p>
                {policyError && <p className="alert alert-error" role="alert">{policyError}</p>}
                {policyMessage && <p className="alert alert-success" role="status">{policyMessage}</p>}
                <form className="st-form" onSubmit={saveConsentPolicy}>
                    <div className="st-field">
                        <label htmlFor="appointment-disclaimer">Disclaimer</label>
                        <textarea id="appointment-disclaimer" value={consentPolicy.disclaimer_text} onChange={event => setConsentPolicy(policy => ({ ...policy, disclaimer_text: event.target.value }))} maxLength={10000} rows={6} required />
                    </div>
                    <div className="st-field">
                        <label htmlFor="appointment-required-documents">Required documents (one per line)</label>
                        <textarea id="appointment-required-documents" value={consentPolicy.documents_text || ''} onChange={event => setConsentPolicy(policy => ({ ...policy, documents_text: event.target.value }))} maxLength={4000} rows={4} placeholder="Student ID" />
                    </div>
                    <label className="st-toggle" style={{ alignSelf: 'flex-start' }}>
                        <input type="checkbox" checked={consentPolicy.require_signature} onChange={event => setConsentPolicy(policy => ({ ...policy, require_signature: event.target.checked }))} /> Require the student to type their full name as a signature
                    </label>
                    <p className="st-meta"><span><strong>Current version:</strong> {consentPolicy.version}</span></p>
                    <div className="st-actions">
                        <button type="submit" className="st-primary-btn" disabled={savingPolicy}>{savingPolicy ? 'Saving…' : 'Save disclaimer and documents'}</button>
                    </div>
                </form>
            </section>

            <section className="st-card" aria-labelledby="profession-disclaimer-settings-title">
                <h2 id="profession-disclaimer-settings-title" className="st-section-title"><Stethoscope size={19} /> Profession-Specific Disclaimers</h2>
                <p className="st-meta">Shown in booking based on the selected doctor&rsquo;s profession (falling back to the general template). Saving creates a new version; earlier appointments keep the exact version they acknowledged.</p>
                {visibleProfessionTemplates.length === 0 ? <p className="st-meta">{user?.role === 'super_admin' ? 'No profession disclaimer templates are configured yet.' : 'Your profession uses the general clinic disclaimer, which is managed by the Super Admin.'}</p> : visibleProfessionTemplates.map(template => (
                    <fieldset key={template.profession_key} className="st-template">
                        <legend>{template.title} · {template.profession_key} · version {template.version}</legend>
                        <div className="st-field">
                            <label htmlFor={`profession-disclaimer-${template.profession_key}`}>Disclaimer content</label>
                            <textarea id={`profession-disclaimer-${template.profession_key}`} value={professionDrafts[template.profession_key] || ''} onChange={event => setProfessionDrafts(drafts => ({ ...drafts, [template.profession_key]: event.target.value }))} maxLength={10000} rows={5} required />
                        </div>
                        <div className="st-actions" style={{ marginTop: 10 }}>
                            <button type="button" className="st-primary-btn" disabled={savingPolicy || !(professionDrafts[template.profession_key] || '').trim()} onClick={() => saveProfessionDisclaimer(template.profession_key)}>Save new version</button>
                        </div>
                    </fieldset>
                ))}
            </section>

            <section className="st-card" aria-labelledby="display-settings-title">
                <h2 id="display-settings-title" className="st-section-title"><LayoutGrid size={19} /> Display Preferences</h2>
                <div className="st-pref-row">
                    <div>
                        <strong style={{ color: '#232946' }}>Compact spacing</strong>
                        <p>Tighter page padding and card spacing across all staff pages on this device. Saved automatically.</p>
                    </div>
                    <label className="st-toggle">
                        <input type="checkbox" checked={compact} onChange={toggleCompact} /> Compact
                    </label>
                </div>
            </section>
        </div>
    );
}
