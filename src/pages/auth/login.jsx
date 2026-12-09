import { apiFetch } from '../../services/api';
import { useState, useContext } from 'react';
import { AuthContext } from '../../context/AuthContext';
import { Link, useNavigate } from 'react-router-dom';
import './auth.css';

export default function Login() {
    const { login } = useContext(AuthContext);
    const navigate = useNavigate();
    const [email, setEmail] = useState('');
    const [password, setPassword] = useState('');
    const [error, setError] = useState('');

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
            if (data.verification_required) {
                const devCode = data.dev_verification_code ? `&dev_code=${encodeURIComponent(data.dev_verification_code)}` : '';
                navigate(`/verify-email?challenge_id=${encodeURIComponent(data.challenge_id)}${devCode}`);
            }
            else login(data);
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
            </form>
        </div>
    );
}
