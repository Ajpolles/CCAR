import { apiFetch } from '../../services/api';
import { useState, useContext } from 'react';
import { AuthContext } from '../../context/AuthContext';
import { Link } from 'react-router-dom';
import './auth.css';

export default function Login() {
    const { login } = useContext(AuthContext);
    const [email, setEmail] = useState('');
    const [password, setPassword] = useState('');
    const [error, setError] = useState('');
    const [showForgot, setShowForgot] = useState(false);
    const [forgotMessage, setForgotMessage] = useState('');
    const [forgotError, setForgotError] = useState('');

    const handleForgot = async (e) => {
        e.preventDefault();
        setForgotError('');
        setForgotMessage('');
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
        }
    };

    const handleSubmit = async (e) => {
        e.preventDefault();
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
        }
    };

    return (
        <div className="auth-container">
            <form className="auth-form" onSubmit={handleSubmit}>
                <h2>CCARS Login</h2>
                {error && <div className="error-alert">{error}</div>}
                <input type="email" placeholder="Email" value={email} onChange={(e) => setEmail(e.target.value)} required />
                <input type="password" placeholder="Password" value={password} onChange={(e) => setPassword(e.target.value)} required />
                <button type="submit">Login</button>
                <p>New student? <Link to="/register">Register here</Link></p>
                <p><button type="button" onClick={() => setShowForgot(current => !current)}>Forgot your password?</button></p>
                {showForgot && <form onSubmit={handleForgot}>
                    {forgotError && <div className="error-alert">{forgotError}</div>}
                    {forgotMessage && <p role="status">{forgotMessage}</p>}
                    <input type="email" placeholder="Email used for your account" value={email} onChange={(e) => setEmail(e.target.value)} required />
                    <button type="submit">Send reset link</button>
                </form>}
            </form>
        </div>
    );
}
