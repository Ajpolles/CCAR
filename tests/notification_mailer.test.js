import test from 'node:test';
import assert from 'node:assert/strict';
import { createNotificationMailer, isNotificationEmailEnabled } from '../backend/notificationMailer.js';

const config = { NOTIFICATION_EMAIL_ENABLED: 'true', SMTP_HOST: 'smtp.example.test', SMTP_PORT: '587', SMTP_USER: 'clinic', SMTP_PASSWORD: 'secret', EMAIL_FROM: 'clinic@example.test' };

test('notification email uses configured TLS transport and checks delivery configuration', async () => {
    let settings;
    let sent;
    const send = createNotificationMailer(config, options => {
        settings = options;
        return { sendMail: async message => { sent = message; return { accepted: [message.to], rejected: [] }; } };
    });
    assert.equal(isNotificationEmailEnabled(config), true);
    await send({ to: 'student@example.test', subject: 'Appointment confirmed', text: 'Date and preparation details' });
    assert.equal(settings.requireTLS, true);
    assert.equal(settings.tls.minVersion, 'TLSv1.2');
    assert.equal(sent.text, 'Date and preparation details');
    assert.equal(isNotificationEmailEnabled({ ...config, SMTP_PASSWORD: '' }), false);
});
