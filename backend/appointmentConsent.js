export const validateConsentAcknowledgment = (policy, acknowledgment, studentName) => {
    if (!policy || typeof policy.disclaimer_text !== 'string' || !policy.disclaimer_text.trim()
        || !acknowledgment || Number(acknowledgment.version) !== Number(policy.version)
        || acknowledgment.acknowledged !== true) {
        return { valid: false, error: 'Review and acknowledge the current appointment disclaimer before booking' };
    }
    if (policy.require_signature) {
        const signature = typeof acknowledgment.signature_name === 'string' ? acknowledgment.signature_name.trim() : '';
        if (!signature || signature.length > 160 || signature.toLocaleLowerCase() !== String(studentName || '').trim().toLocaleLowerCase()) {
            return { valid: false, error: 'Enter your full name as your electronic signature' };
        }
    }
    return { valid: true };
};

export const persistConsentAcknowledgment = (queryable, { appointmentId, userId, policy, acknowledgment }) => queryable.query(
    `INSERT INTO appointment_consent_acknowledgments
        (appointment_id, user_id, policy_version, disclaimer_snapshot,
         required_documents_snapshot, signature_name)
     VALUES ($1, $2, $3, $4, $5::jsonb, $6)`,
    [appointmentId, userId, policy.version, policy.disclaimer_text,
        JSON.stringify(policy.required_documents), policy.require_signature ? acknowledgment.signature_name.trim() : null]
);
