export const createNotification = async (queryable, {
    userId, appointmentId = null, type, title, message, emailMessage, dedupeKey
}, { emailEnabled = false } = {}) => {
    const { rows } = await queryable.query(
        `INSERT INTO notifications (user_id, appointment_id, type, title, message, dedupe_key)
         VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (dedupe_key) DO NOTHING RETURNING id`,
        [userId, appointmentId, type, title, message, dedupeKey]
    );
    if (rows[0] && emailEnabled) {
        await queryable.query(
            `INSERT INTO notification_email_outbox (notification_id, recipient_email, subject, body)
             SELECT $1, email, $2, $3 FROM users
             WHERE user_id=$4 AND email_verified_at IS NOT NULL AND is_active=TRUE
             ON CONFLICT (notification_id) DO NOTHING`,
            [rows[0].id, title, emailMessage ?? message, userId]
        );
    }
};
