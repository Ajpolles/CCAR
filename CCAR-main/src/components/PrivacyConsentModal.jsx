import { useState, useEffect } from 'react';
import { ShieldCheck, FileWarning, CheckCircle2 } from 'lucide-react';

export const CONSENT_STORAGE_KEY = 'ccars_ra10173_consent_v1';

export function getSavedConsent() {
    try {
        const raw = localStorage.getItem(CONSENT_STORAGE_KEY);
        return raw ? JSON.parse(raw) : null;
    } catch {
        return null;
    }
}

export default function PrivacyConsentModal({ forceOpen = false, onClose, onConsentChange }) {
    const [open, setOpen] = useState(false);
    const [agreePrivacy, setAgreePrivacy] = useState(false);
    const [agreeDisclaimer, setAgreeDisclaimer] = useState(false);
    const [error, setError] = useState('');

    useEffect(() => {
        const saved = getSavedConsent();
        if (!saved || forceOpen) {
            setOpen(true);
            if (saved?.accepted) {
                setAgreePrivacy(true);
                setAgreeDisclaimer(true);
            }
        }
    }, [forceOpen]);

    if (!open) return null;

    const saved = getSavedConsent();

    const handleAccept = () => {
        if (!agreePrivacy || !agreeDisclaimer) {
            setError('Please check both acknowledgment boxes to continue.');
            return;
        }
        const record = {
            accepted: true,
            timestamp: new Date().toISOString()
        };
        localStorage.setItem(CONSENT_STORAGE_KEY, JSON.stringify(record));
        setError('');
        setOpen(false);
        onConsentChange?.(record);
        onClose?.();
    };

    const handleRevoke = () => {
        localStorage.removeItem(CONSENT_STORAGE_KEY);
        setAgreePrivacy(false);
        setAgreeDisclaimer(false);
        onConsentChange?.(null);
    };

    return (
        <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="ccars-privacy-title"
            style={{
                position: 'fixed',
                inset: 0,
                background: 'rgba(15, 23, 42, 0.62)',
                backdropFilter: 'blur(4px)',
                display: 'grid',
                placeItems: 'center',
                zIndex: 3000,
                padding: 16
            }}
        >
            <div style={{
                background: '#ffffff',
                borderRadius: 22,
                maxWidth: 620,
                width: '100%',
                padding: 26,
                maxHeight: '90vh',
                overflowY: 'auto',
                boxShadow: '0 24px 60px rgba(0, 0, 0, 0.28)',
                border: '1px solid #eaedf1'
            }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
                    <span style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 6,
                        background: '#e7f4ee',
                        color: '#0f5132',
                        fontSize: 11,
                        fontWeight: 700,
                        padding: '5px 12px',
                        borderRadius: 999
                    }}>
                        <ShieldCheck size={14} /> RA 10173 & CLINICAL DISCLAIMER
                    </span>
                    {saved?.accepted && (
                        <button
                            type="button"
                            onClick={() => { setOpen(false); onClose?.(); }}
                            style={{
                                border: '1px solid #eaedf1',
                                background: '#fff',
                                borderRadius: 999,
                                padding: '6px 14px',
                                fontSize: 12,
                                fontWeight: 600,
                                cursor: 'pointer',
                                color: '#181a1f'
                            }}
                        >
                            Close
                        </button>
                    )}
                </div>

                <h2 id="ccars-privacy-title" style={{ margin: '0 0 6px', fontSize: 21, fontWeight: 800, color: '#181a1f' }}>
                    Data Privacy Consent & Medical Disclaimer
                </h2>
                <p style={{ margin: '0 0 16px', fontSize: 13, color: '#68707d', lineHeight: 1.5 }}>
                    Review and accept the Data Privacy Act of 2012 notice and clinic disclaimer to access CCARS.
                </p>

                <h4 style={{ margin: '0 0 6px', fontSize: 13, fontWeight: 700, color: '#181a1f' }}>
                    1. Republic Act No. 10173 (Philippine Data Privacy Act of 2012)
                </h4>
                <div style={{
                    background: '#f8fafc',
                    border: '1px solid #eaedf1',
                    borderRadius: 12,
                    padding: 13,
                    fontSize: 12,
                    lineHeight: 1.6,
                    color: '#475569',
                    maxHeight: 145,
                    overflowY: 'auto',
                    marginBottom: 14
                }}>
                    In compliance with <strong>Republic Act No. 10173 (Data Privacy Act of 2012)</strong>, CCARS collects
                    and processes your Personal and Sensitive Personal Information (SPI)—including full name, student/patient ID,
                    contact details, appointment schedules, and clinical consultation records—strictly for healthcare delivery,
                    appointment scheduling, and medical record management. Records are safeguarded against unauthorized access
                    and disclosed only to authorized physicians and clinic staff. Under Section 16 of RA 10173, you retain the
                    right to be informed, access, rectify, or withdraw consent regarding your personal health data.
                </div>

                <h4 style={{ margin: '0 0 6px', fontSize: 13, fontWeight: 700, color: '#181a1f', display: 'flex', alignItems: 'center', gap: 6 }}>
                    <FileWarning size={15} color="#d97706" /> 2. Clinic Schedule & Medical Disclaimer
                </h4>
                <div style={{
                    background: '#fffbeb',
                    border: '1px solid #fde68a',
                    borderRadius: 12,
                    padding: 13,
                    fontSize: 12,
                    lineHeight: 1.6,
                    color: '#78350f',
                    maxHeight: 130,
                    overflowY: 'auto',
                    marginBottom: 16
                }}>
                    Regular clinic consultations operate strictly from <strong>8:00 AM to 4:00 PM</strong> (Monday to Friday,
                    closing at 4:00 PM). The clinic is closed on <strong>Saturdays, Sundays, and declared holidays</strong>
                    (including Dec 24, Dec 25 — Christmas Day, Dec 30 — Rizal Day, and Dec 31). Online appointment booking is
                    intended for non-emergency consultations only. For urgent or life-threatening emergencies, proceed
                    immediately to the nearest hospital emergency room.
                </div>

                {error && (
                    <p role="alert" style={{ color: '#dc2626', fontSize: 12, fontWeight: 600, marginBottom: 10 }}>
                        {error}
                    </p>
                )}

                <label style={{ display: 'flex', gap: 10, alignItems: 'flex-start', fontSize: 12.5, marginBottom: 10, cursor: 'pointer', color: '#181a1f' }}>
                    <input
                        type="checkbox"
                        checked={agreePrivacy}
                        onChange={(e) => setAgreePrivacy(e.target.checked)}
                        style={{ marginTop: 2, accentColor: '#0f5132' }}
                    />
                    <span>I have read and agree to the processing of my health records under <strong>Republic Act No. 10173 (Data Privacy Act of 2012)</strong>.</span>
                </label>

                <label style={{ display: 'flex', gap: 10, alignItems: 'flex-start', fontSize: 12.5, marginBottom: 18, cursor: 'pointer', color: '#181a1f' }}>
                    <input
                        type="checkbox"
                        checked={agreeDisclaimer}
                        onChange={(e) => setAgreeDisclaimer(e.target.checked)}
                        style={{ marginTop: 2, accentColor: '#0f5132' }}
                    />
                    <span>I understand and accept the <strong>8:00 AM – 4:00 PM Clinic Operating Hours</strong> and <strong>Medical Disclaimer</strong>.</span>
                </label>

                <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                    <button
                        type="button"
                        onClick={handleAccept}
                        style={{
                            flex: 1,
                            display: 'inline-flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            gap: 8,
                            background: '#0f5132',
                            color: '#ffffff',
                            border: 'none',
                            borderRadius: 999,
                            padding: '12px 18px',
                            fontSize: 13,
                            fontWeight: 700,
                            cursor: 'pointer'
                        }}
                    >
                        <CheckCircle2 size={16} /> I Agree & Continue to CCARS
                    </button>
                    {saved?.accepted && (
                        <button
                            type="button"
                            onClick={handleRevoke}
                            style={{
                                background: '#fef2f2',
                                color: '#dc2626',
                                border: '1px solid #fecaca',
                                borderRadius: 999,
                                padding: '12px 16px',
                                fontSize: 12,
                                fontWeight: 600,
                                cursor: 'pointer'
                            }}
                        >
                            Revoke
                        </button>
                    )}
                </div>
            </div>
        </div>
    );
}
