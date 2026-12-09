import { apiFetch } from '../../services/api';
import { useContext, useState } from 'react';
import { Link } from 'react-router-dom';
import { AuthContext } from '../../context/AuthContext';
import { AlertCircle, ArrowLeft, Eye, EyeOff, Lock, Stethoscope } from 'lucide-react';
import './auth.css';

export default function Register() {
    const { login } = useContext(AuthContext);
    const [formData, setFormData] = useState({
        student_number: '', first_name: '', last_name: '',
        email: '', password: '', confirmPassword: '',
        course: '', year_level: '1st Year', section: '', contact_number: ''
    });
    const [error, setError] = useState('');
    const [submitting, setSubmitting] = useState(false);
    const [showPassword, setShowPassword] = useState(false);
    const [showConfirmPassword, setShowConfirmPassword] = useState(false);

    const handleChange = (e) => setFormData({ ...formData, [e.target.name]: e.target.value });

    const handleSubmit = async (e) => {
        e.preventDefault();
        setError('');
        if (formData.password !== formData.confirmPassword) {
            return setError('Passwords do not match. Please re-enter your password.');
        }
        setSubmitting(true);
        try {
            const res = await apiFetch('/api/auth/register', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(formData)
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

    const passwordField = (id, name, label, placeholder, visible, setVisible) => (
        <div className="auth-field">
            <label htmlFor={id}>{label} <span>*</span></label>
            <div className="auth-input-wrap has-eye">
                <Lock size={17} className="auth-input-icon" />
                <input
                    id={id}
                    type={visible ? 'text' : 'password'}
                    name={name}
                    autoComplete={name === 'password' ? 'new-password' : 'new-password'}
                    placeholder={placeholder}
                    value={formData[name]}
                    onChange={handleChange}
                    required
                />
                <button
                    type="button"
                    className="auth-eye-btn"
                    aria-label={visible ? `Hide ${label.toLowerCase()}` : `Show ${label.toLowerCase()}`}
                    aria-pressed={visible}
                    onClick={() => setVisible(current => !current)}
                >
                    {visible ? <EyeOff size={18} /> : <Eye size={18} />}
                </button>
            </div>
        </div>
    );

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
                <section className="auth-card auth-card-wide" aria-labelledby="register-title">
                    <div className="auth-card-head">
                        <span className="auth-card-icon"><Stethoscope size={26} /></span>
                        <h1 id="register-title">Create your student account</h1>
                        <p>Fill out your academic and personal information to get started.</p>
                    </div>

                    <form className="auth-form" onSubmit={handleSubmit}>
                        {error && <div className="auth-error" role="alert"><AlertCircle size={17} /> <span>{error}</span></div>}

                        <div className="auth-grid2">
                            <div className="auth-field">
                                <label htmlFor="reg-student-number">Student Number <span>*</span></label>
                                <input id="reg-student-number" className="no-icon" type="text" name="student_number" autoComplete="off" placeholder="2024-01234" value={formData.student_number} onChange={handleChange} required />
                            </div>
                            <div className="auth-field">
                                <label htmlFor="reg-email">Email Address <span>*</span></label>
                                <input id="reg-email" className="no-icon" type="email" name="email" autoComplete="email" placeholder="student@university.edu" value={formData.email} onChange={handleChange} required />
                            </div>
                            <div className="auth-field">
                                <label htmlFor="reg-first-name">First Name <span>*</span></label>
                                <input id="reg-first-name" className="no-icon" type="text" name="first_name" autoComplete="given-name" placeholder="Juan" value={formData.first_name} onChange={handleChange} required />
                            </div>
                            <div className="auth-field">
                                <label htmlFor="reg-last-name">Last Name <span>*</span></label>
                                <input id="reg-last-name" className="no-icon" type="text" name="last_name" autoComplete="family-name" placeholder="Dela Cruz" value={formData.last_name} onChange={handleChange} required />
                            </div>
                            <div className="auth-field">
                                <label htmlFor="reg-course">Course / Degree <span>*</span></label>
                                <input id="reg-course" className="no-icon" type="text" name="course" placeholder="BS Computer Science" value={formData.course} onChange={handleChange} required />
                            </div>
                            <div className="auth-field">
                                <label htmlFor="reg-year-level">Year Level <span>*</span></label>
                                <select id="reg-year-level" name="year_level" value={formData.year_level} onChange={handleChange} required>
                                    <option value="1st Year">1st Year</option>
                                    <option value="2nd Year">2nd Year</option>
                                    <option value="3rd Year">3rd Year</option>
                                    <option value="4th Year">4th Year</option>
                                </select>
                            </div>
                            <div className="auth-field">
                                <label htmlFor="reg-section">Section <span>*</span></label>
                                <input id="reg-section" className="no-icon" type="text" name="section" placeholder="Section A" value={formData.section} onChange={handleChange} required />
                            </div>
                            <div className="auth-field">
                                <label htmlFor="reg-contact">Contact Number <span>*</span></label>
                                <input id="reg-contact" className="no-icon" type="tel" name="contact_number" autoComplete="tel" placeholder="0917 123 4567" value={formData.contact_number} onChange={handleChange} required />
                            </div>
                            {passwordField('reg-password', 'password', 'Password', 'Minimum 8 characters', showPassword, setShowPassword)}
                            {passwordField('reg-confirm-password', 'confirmPassword', 'Confirm Password', 'Re-enter your password', showConfirmPassword, setShowConfirmPassword)}
                        </div>

                        <button type="submit" className="auth-submit" disabled={submitting}>
                            {submitting ? 'Creating account…' : 'Register Account'}
                        </button>
                    </form>

                    <p className="auth-switch" style={{ marginTop: 18 }}>Already have an account? <Link to="/login">Sign in here</Link></p>
                    <p className="auth-note"><Lock size={12} /> Your information stays confidential to the campus clinic.</p>
                </section>
            </main>
        </div>
    );
}
