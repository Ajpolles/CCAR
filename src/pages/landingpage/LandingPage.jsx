import { useState } from 'react';
import { Link } from 'react-router-dom';
import {
    Award, Building2, Calendar, Check, ChevronDown, ChevronUp, Clock3, FileText,
    HeartPulse, Lock, Menu, ShieldCheck, Star, Stethoscope, Timer, UserCheck, X, Zap
} from 'lucide-react';
import './LandingPage.css';

function DentalIcon({ className = '' }) {
    return (
        <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M12 2C8.5 2 6 4.5 6 7.5C6 9.5 7 11 7 13.5C7 16.5 5.5 18 5.5 20.5C5.5 21.9 6.6 22 8 22C9.8 22 10.5 20 12 20C13.5 20 14.2 22 16 22C17.4 22 18.5 21.9 18.5 20.5C18.5 18 17 16.5 17 13.5C17 11 18 9.5 18 7.5C18 4.5 15.5 2 12 2Z" />
        </svg>
    );
}

const SERVICES = [
    { icon: <Stethoscope size={22} />, title: 'Medical Consultation', text: 'General medical checkups, prescriptions, and follow-ups.' },
    { icon: <DentalIcon className="lp-service-svg" />, title: 'Dental Examination', text: 'Routine dental checkups, cleanings, and emergency oral care.' },
    { icon: <FileText size={22} />, title: 'Laboratory Requests', text: 'Blood tests, screenings, and diagnostic lab orders.' },
    { icon: <Award size={22} />, title: 'Medical Clearance', text: 'Student health clearances, athletic forms, and certifications.' }
];

const STEPS = [
    { title: 'Create your account', text: 'Register as a student with your school details, or sign in with your clinic account.' },
    { title: 'Book an available slot', text: 'Choose a service and a real-time open slot from your campus clinic calendar.' },
    { title: 'Visit the clinic', text: 'Arrive a few minutes early with your student ID and get checked in by staff.' }
];

const FAQS = [
    { q: 'What items should I bring to my consultation?', a: 'Please present your physical Student ID card.' },
    { q: 'Are walk-in consultations allowed?', a: 'Emergency medical cases only. Routine visits require an online appointment.' },
    { q: 'How do I know my slot is confirmed?', a: 'After booking, your appointment appears in your dashboard and schedule with its status. Watch your notifications for any clinic updates.' },
    { q: 'Can I cancel or reschedule?', a: 'Yes. Open your appointment from your schedule to request a cancellation or a new time, subject to the clinic booking policy.' }
];

const STATS = [
    { icon: <Building2 size={20} />, text: '24k+ Students Served' },
    { icon: <Timer size={20} />, text: '3-Min Fast Booking' },
    { icon: <UserCheck size={20} />, text: '15+ Certified Physicians' },
    { icon: <Star size={20} />, text: '98% Patient Satisfaction' }
];

export default function CCARSLandingPage() {
    const [mobileNavOpen, setMobileNavOpen] = useState(false);
    const [openFaq, setOpenFaq] = useState(null);

    return (
        <div className="lp-page">
            <header className="lp-header">
                <div className="lp-header-inner">
                    <Link to="/" className="lp-brand" aria-label="CCARS home">
                        <span className="lp-logo"><Stethoscope size={24} /></span>
                        <span className="lp-brand-text">
                            <strong>CCARS</strong>
                            <small>Campus Clinic Appointments and Records</small>
                        </span>
                    </Link>

                    <nav className="lp-nav" aria-label="Primary">
                        <a href="#home" className="lp-nav-link lp-nav-active">Home</a>
                        <a href="#services" className="lp-nav-link">Services</a>
                        <a href="#how-it-works" className="lp-nav-link">How It Works</a>
                        <a href="#faq" className="lp-nav-link">FAQ</a>
                    </nav>

                    <div className="lp-header-actions">
                        <Link to="/login" className="lp-btn lp-btn-signin">Sign In</Link>
                        <Link to="/register" className="lp-btn lp-btn-register">Register</Link>
                    </div>

                    <button
                        type="button"
                        className="lp-menu-btn"
                        aria-label={mobileNavOpen ? 'Close menu' : 'Open menu'}
                        aria-expanded={mobileNavOpen}
                        onClick={() => setMobileNavOpen(open => !open)}
                    >
                        {mobileNavOpen ? <X size={24} /> : <Menu size={24} />}
                    </button>
                </div>
                {mobileNavOpen && (
                    <nav className="lp-mobile-nav" aria-label="Mobile">
                        <a href="#home" onClick={() => setMobileNavOpen(false)}>Home</a>
                        <a href="#services" onClick={() => setMobileNavOpen(false)}>Services</a>
                        <a href="#how-it-works" onClick={() => setMobileNavOpen(false)}>How It Works</a>
                        <a href="#faq" onClick={() => setMobileNavOpen(false)}>FAQ</a>
                        <Link to="/login" className="lp-btn lp-btn-signin lp-mobile-btn">Sign In</Link>
                        <Link to="/register" className="lp-btn lp-btn-register lp-mobile-btn">Register</Link>
                    </nav>
                )}
            </header>

            <main>
                <section className="lp-hero" id="home">
                    <svg className="lp-hero-waves" viewBox="0 0 800 500" preserveAspectRatio="none" aria-hidden="true">
                        {Array.from({ length: 9 }, (_, i) => (
                            <path key={i} d={`M ${-40 + i * 26} 520 C 260 ${300 + i * 22}, 480 ${430 - i * 14}, 840 ${120 + i * 30}`} fill="none" stroke="rgba(147,197,253,0.20)" strokeWidth="1.4" />
                        ))}
                    </svg>
                    <div className="lp-hero-inner">
                        <div className="lp-hero-copy">
                            <span className="lp-hero-pill"><span className="lp-pill-dot" /> Official Student Health Services Portal</span>
                            <h1>Book your campus clinic appointment in minutes.</h1>
                            <p>Skip long queue lines at the health center. Reserve available time slots for general medical consultations, dental checkups, and official health clearances online.</p>
                            <div className="lp-hero-chips">
                                <span><Stethoscope size={15} /> Licensed Physicians</span>
                                <span><HeartPulse size={15} /> Free Consultations</span>
                                <span><Zap size={15} /> Instant Digital Slots</span>
                            </div>
                            <div className="lp-hero-checks">
                                <span><Check size={14} /> 24,000+ Students Served</span>
                                <span className="lp-check-sep" aria-hidden="true">•</span>
                                <span><Check size={14} /> 15+ Active Specialists</span>
                                <span className="lp-check-sep" aria-hidden="true">•</span>
                                <span><Check size={14} /> 100% Confidential</span>
                            </div>
                        </div>

                        <div className="lp-widget">
                            <div className="lp-widget-head">
                                <div>
                                    <h2><Calendar size={17} /> Quick Appointment Check</h2>
                                    <p>Sign in to view real-time availability</p>
                                </div>
                                <span className="lp-live-pill"><span className="lp-live-dot" /> Real-Time Open Slots</span>
                            </div>
                            <div className="lp-widget-body">
                                <span className="lp-widget-icon"><Stethoscope size={24} /></span>
                                <h3>Secure Portal</h3>
                                <p>You must have an active student or staff account to book an appointment or view medical records.</p>
                                <Link to="/login" className="lp-widget-btn">Sign In to Book Appointment <span aria-hidden="true">→</span></Link>
                                <small><Lock size={12} /> Single Sign-On (SSO) Protected for Students &amp; Staff</small>
                            </div>
                        </div>
                    </div>
                </section>

                <section className="lp-stats" aria-label="Clinic highlights">
                    {STATS.map(stat => (
                        <span key={stat.text}>{stat.icon} {stat.text}</span>
                    ))}
                </section>

                <section className="lp-section" id="services">
                    <div className="lp-container">
                        <p className="lp-eyebrow">Health &amp; Wellness</p>
                        <h2 className="lp-section-title">Available Campus Services</h2>
                        <div className="lp-services-grid">
                            {SERVICES.map(service => (
                                <article key={service.title} className="lp-service-card">
                                    <span className="lp-service-icon">{service.icon}</span>
                                    <h3>{service.title}</h3>
                                    <p>{service.text}</p>
                                </article>
                            ))}
                        </div>
                    </div>
                </section>

                <section className="lp-section lp-how" id="how-it-works">
                    <div className="lp-container">
                        <p className="lp-eyebrow">Simple Process</p>
                        <h2 className="lp-section-title">How It Works</h2>
                        <div className="lp-steps-grid">
                            {STEPS.map((step, index) => (
                                <article key={step.title} className="lp-step-card">
                                    <span className="lp-step-number">{index + 1}</span>
                                    <h3>{step.title}</h3>
                                    <p>{step.text}</p>
                                </article>
                            ))}
                        </div>
                    </div>
                </section>

                <section className="lp-section" id="faq">
                    <div className="lp-container lp-faq-wrap">
                        <p className="lp-eyebrow">Information</p>
                        <h2 className="lp-section-title">Frequently Asked Questions</h2>
                        <div className="lp-faq-list">
                            {FAQS.map((faq, idx) => (
                                <div key={faq.q} className="lp-faq-item">
                                    <button
                                        type="button"
                                        className="lp-faq-btn"
                                        aria-expanded={openFaq === idx}
                                        onClick={() => setOpenFaq(openFaq === idx ? null : idx)}
                                    >
                                        <span>{faq.q}</span>
                                        {openFaq === idx ? <ChevronUp size={18} /> : <ChevronDown size={18} />}
                                    </button>
                                    {openFaq === idx && <p className="lp-faq-answer">{faq.a}</p>}
                                </div>
                            ))}
                        </div>
                    </div>
                </section>

                <section className="lp-cta">
                    <div className="lp-container lp-cta-inner">
                        <div>
                            <h2>Ready to book your visit?</h2>
                            <p>Sign in to see available slots, or create a free student account in under a minute.</p>
                        </div>
                        <div className="lp-cta-actions">
                            <Link to="/login" className="lp-btn lp-btn-light">Sign In</Link>
                            <Link to="/register" className="lp-btn lp-btn-register lp-btn-cta-register">Register</Link>
                        </div>
                    </div>
                </section>
            </main>

            <footer className="lp-footer">
                <div className="lp-container lp-footer-grid">
                    <div>
                        <span className="lp-brand lp-brand-footer">
                            <span className="lp-logo"><Stethoscope size={22} /></span>
                            <span className="lp-brand-text"><strong>CCARS</strong><small>Campus Clinic Appointments and Records</small></span>
                        </span>
                        <p>Online appointments and health records for the campus clinic community.</p>
                    </div>
                    <nav aria-label="Footer">
                        <h3>Explore</h3>
                        <a href="#home">Home</a>
                        <a href="#services">Services</a>
                        <a href="#how-it-works">How It Works</a>
                        <a href="#faq">FAQ</a>
                    </nav>
                    <nav aria-label="Account">
                        <h3>Account</h3>
                        <Link to="/login">Sign In</Link>
                        <Link to="/register">Register</Link>
                    </nav>
                    <div>
                        <h3><ShieldCheck size={15} /> Protected Portal</h3>
                        <p>Student and staff portals are protected by single sign-on. Your records stay confidential.</p>
                    </div>
                </div>
                <div className="lp-footer-bottom">
                    <span>© {new Date().getFullYear()} CCARS — Campus Clinic Appointments and Records</span>
                    <span><Clock3 size={13} /> Book on your schedule, any time.</span>
                </div>
            </footer>
        </div>
    );
}
