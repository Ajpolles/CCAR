import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { apiFetch } from '../../services/api';
import './auth.css';

export default function ResetPassword() {
    const [searchParams] = useSearchParams();
    const token = searchParams.get('token') || '';
    const [password, setPassword] = useState('');
    const [confirmation, setConfirmation] = useState('');
    const [error, setError] = useState('');
    const [message, setMessage] = useState('');

    const handleSubmit = async (e) => {
        e.preventDefault();
        setError('');
        setMessage('');
        if (password !== confirmation) {
            setError('New passwords do not match');
            return;
        }
        try {
            const res = await apiFetch('/api/auth/reset-password', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ token, password })
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data.error || 'Could not reset your password');
            setMessage(data.message || 'Your password has been reset. You can now sign in.');
        } catch (err) {
            setError(err.message);
        }
    };

    return (
        <div className="auth-container">
            <form className="auth-form" onSubmit={handleSubmit}>
                <h2>Reset your password</h2>
                {error && <div className="error-alert">{error}</div>}
                {message ? <>
                    <p role="status">{message}</p>
                    <p><Link to="/login">Go to login</Link></p>
                </> : <>
                    <input type="password" placeholder="New password (at least 8 characters)" value={password} onChange={(e) => setPassword(e.target.value)} required minLength={8} />
                    <input type="password" placeholder="Confirm new password" value={confirmation} onChange={(e) => setConfirmation(e.target.value)} required minLength={8} />
                    <button type="submit">Set new password</button>
                    <p><Link to="/login">Back to login</Link></p>
                </>}
            </form>
        </div>
    );
}
