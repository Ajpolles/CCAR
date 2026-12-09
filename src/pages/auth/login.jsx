import { apiFetch } from '../../services/api';
import { useState, useContext } from 'react';
import { AuthContext } from '../../context/AuthContext';
import { Link } from 'react-router-dom';
import { AlertCircle, ArrowLeft, Eye, EyeOff, Lock, Mail, ShieldCheck, Stethoscope } from 'lucide-react';
import './auth.css';

export default function Login() {
    const { login } = useContext(AuthContext);
    const [email, setEmail] = useState('');
    const [password, setPassword] = useState('');
    const [showPassword, setShowPassword] = useState(false);
    const [error, setError] = useState('');
    const [submitting, setSubmitting] = useState(false);
    const [showForgot, setShowForgot] = useState(false);
    const [forgotMessage, setForgotMessage] = useState('');
    const [forgotError, setForgotError] = useState('');
    const [sendingReset, setSendingReset] = useState(false);

    const handleForgot = async (e) => {
        e.preventDefault();
        setForgotError('');
        setForgotMessage('');
        setSendingReset(true);
        try {
            const res = await apiFetch('/api/auth/forgot-password', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ email })
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data.error || 'Could not request a password reset');
            setForgotMessage(data.message || 'If an active account exists for that email, a password reset link has been sent.');
        } catch (err) {
            setForgotError(err.message);
        } finally {
            setSendingReset(false);
        }
    };

    const handleSubmit = async (e) => {
        e.preventDefault();
        setError('');
        setSubmitting(true);
        try {
            const res = await apiFetch('/api/auth/login', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ email, password })
            });
            const data = await res.json();

            if (!res.ok) throw new Error(data.error);
            login(data);
        } catch (err) {
            setError(err.message);
        } finally {
            setSubmitting(false);
        }
    };

    return (
        <div className="auth-page">
            <div className="auth-topbar">
                <Link to="/" className="auth-brand" aria-label="CCARS home">
                    <span className="auth-logo"><Stethoscope size={22} /></span>
                    <span className="auth-brand-text">
                        <strong>CCARS</strong>
                        <small>Campus Clinic Appointments and Records</small>
                    </span>
                </Link>
                <Link to="/" className="auth-back"><ArrowLeft size={15} /> Back to home</Link>
            </div>

            <main className="auth-shell">
                <section className="auth-card" aria-labelledby="login-title">
                    <div className="auth-card-head">
                        <span className="auth-card-icon"><Stethoscope size={26} /></span>
                        <h1 id="login-title">Welcome back</h1>
                        <p>Sign in to your CCARS account to book appointments and view your records.</p>
                    </div>

                    <form className="auth-form" onSubmit={handleSubmit} noValidate={false}>
                        {error && <div className="auth-error" role="alert"><AlertCircle size={17} /> <span>{error}</span></div>}

                        <div className="auth-field">
                            <label htmlFor="login-email">Email Address <span>*</span></label>
                            <div className="auth-input-wrap">
                                <Mail size={17} className="auth-input-icon" />
                                <input id="login-email" type="email" autoComplete="email" placeholder="student@university.edu" value={email} onChange={(e) => setEmail(e.target.value)} required />
                            </div>
                        </div>

                        <div className="auth-field">
                            <label htmlFor="login-password">Password <span>*</span></label>
                            <div className="auth-input-wrap has-eye">
                                <Lock size={17} className="auth-input-icon" />
                                <input id="login-password" type={showPassword ? 'text' : 'password'} autoComplete="current-password" placeholder="Enter your password" value={password} onChange={(e) => setPassword(e.target.value)} required />
                                <button
                                    type="button"
                                    className="auth-eye-btn"
                                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                                    aria-pressed={showPassword}
                                    onClick={() => setShowPassword(current => !current)}
                                >
                                    {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                                </button>
                            </div>
                        </div>

                        <div className="auth-row-between">
                            <span />
                            <button type="button" className="auth-link-btn" onClick={() => { setShowForgot(current => !current); setForgotError(''); setForgotMessage(''); }}>
                                Forgot your password?
                            </button>
                        </div>

                        <button type="submit" className="auth-submit" disabled={submitting}>
                            {submitting ? 'Signing in…' : 'Sign In'}
                        </button>
                    </form>

                    {showForgot && (
                        <form className="auth-form" onSubmit={handleForgot} style={{ marginTop: 16 }}>
                            {forgotError && <div className="auth-error" role="alert"><AlertCircle size={17} /> <span>{forgotError}</span></div>}
                            {forgotMessage && <div className="auth-success" role="status"><ShieldCheck size={17} /> <span>{forgotMessage}</span></div>}
                            <div className="auth-field">
                                <label htmlFor="forgot-email">Email used for your account</label>
                                <div className="auth-input-wrap">
                                    <Mail size={17} className="auth-input-icon" />
                                    <input id="forgot-email" type="email" autoComplete="email" placeholder="student@university.edu" value={email} onChange={(e) => setEmail(e.target.value)} required />
                                </div>
                            </div>
                            <button type="submit" className="auth-submit" disabled={sendingReset}>{sendingReset ? 'Sending…' : 'Send reset link'}</button>
                        </form>
                    )}

                    <div className="auth-divider" style={{ marginTop: 22 }}>New to CCARS?</div>
                    <p className="auth-switch">New student? <Link to="/register">Create an account</Link></p>
                    <p className="auth-note"><Lock size={12} /> Protected for students &amp; staff</p>
                </section>
            </main>
        </div>
    );
}
