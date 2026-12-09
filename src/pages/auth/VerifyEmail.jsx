import { apiFetch } from '../../services/api';
import { useContext, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { AuthContext } from '../../context/AuthContext';
import './auth.css';

export default function VerifyEmail() {
    const { login } = useContext(AuthContext);
    const [searchParams] = useSearchParams();
    const challengeId = searchParams.get('challenge_id') || '';
    const [code, setCode] = useState(searchParams.get('dev_code') || '');
    const [error, setError] = useState('');
    const [message, setMessage] = useState('');
    const [busy, setBusy] = useState(false);

    const submit = async event => {
        event.preventDefault();
        setBusy(true);
        setError('');
        setMessage('');
        try {
            const response = await apiFetch('/api/auth/verify', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ challenge_id: challengeId, code })
            });
            const data = await response.json();
            if (!response.ok) throw new Error(data.error || 'Could not verify your email.');
            login(data);
        } catch (requestError) {
            setError(requestError.message);
        } finally {
            setBusy(false);
        }
    };

    const resend = async () => {
        setBusy(true);
        setError('');
        setMessage('');
        try {
            const response = await apiFetch('/api/auth/resend', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ challenge_id: challengeId })
            });
            const data = await response.json();
            if (!response.ok) throw new Error(data.error || 'Could not resend your code.');
            setMessage('A new verification code was sent to your email.');
            setCode(data.dev_verification_code || '');
        } catch (requestError) {
            setError(requestError.message);
        } finally {
            setBusy(false);
        }
    };

    return (
        <div className="auth-container">
            <form className="auth-form" onSubmit={submit}>
                <h2>Verify your email</h2>
                <p>Enter the six-digit code we sent to your email. The code expires after 10 minutes.</p>
                {error && <div className="error-alert" role="alert">{error}</div>}
                {message && <p role="status">{message}</p>}
                <label htmlFor="verification-code">Verification code</label>
                <input id="verification-code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} value={code} onChange={event => setCode(event.target.value.replace(/\D/g, '').slice(0, 6))} required />
                <button type="submit" disabled={busy || !challengeId}>{busy ? 'Verifying…' : 'Verify email'}</button>
                <button type="button" disabled={busy || !challengeId} onClick={resend}>Resend code</button>
                {!challengeId && <p role="alert">This verification link is incomplete. <Link to="/login">Sign in again</Link> to request a new code.</p>}
                <p><Link to="/login">Back to login</Link></p>
            </form>
        </div>
    );
}
