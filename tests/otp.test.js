import test from 'node:test';
import assert from 'node:assert/strict';
import { createOtp, hashOtp, otpMatches } from '../backend/otp.js';
import { createOtpMailer } from '../backend/otpMailer.js';

test('OTP generation returns a six digit code including leading zeroes', () => {
    for (let index = 0; index < 100; index += 1) {
        assert.match(createOtp(), /^\d{6}$/);
    }
});

test('OTP hashes are stable only for the matching account and secret', () => {
    const hash = hashOtp('001234', 7, 'test-secret');

    assert.equal(otpMatches(hash, '001234', 7, 'test-secret'), true);
    assert.equal(otpMatches(hash, '001235', 7, 'test-secret'), false);
    assert.equal(otpMatches(hash, '001234', 8, 'test-secret'), false);
    assert.equal(otpMatches(hash, '001234', 7, 'other-secret'), false);
});

test('OTP validation rejects malformed and missing codes', () => {
    const hash = hashOtp('001234', 7, 'test-secret');

    assert.equal(otpMatches(hash, '1234', 7, 'test-secret'), false);
    assert.equal(otpMatches(hash, 'abcdef', 7, 'test-secret'), false);
    assert.equal(otpMatches(hash, '', 7, 'test-secret'), false);
});

test('OTP mailer sends the code through configured TLS SMTP and fails closed without config', async () => {
    let transportOptions;
    let sentMessage;
    const mailer = createOtpMailer({
        SMTP_HOST: 'smtp.example.test', SMTP_PORT: '587', SMTP_USER: 'ccar',
        SMTP_PASSWORD: 'test-password', SMTP_SECURE: 'false', EMAIL_FROM: 'clinic@example.test'
    }, options => {
        transportOptions = options;
        return { sendMail: async message => { sentMessage = message; return { accepted: [message.to], rejected: [] }; } };
    });

    await mailer({ to: 'student@example.test', code: '004201' });
    assert.equal(transportOptions.host, 'smtp.example.test');
    assert.equal(transportOptions.tls.minVersion, 'TLSv1.2');
    assert.equal(transportOptions.requireTLS, true);
    assert.equal(sentMessage.to, 'student@example.test');
    assert.match(sentMessage.text, /004201/);
    assert.match(sentMessage.html, /004201/);

    await assert.rejects(createOtpMailer({})({ to: 'student@example.test', code: '004201' }), /not configured/);
});

test('OTP mailer has an explicit local development mode', async () => {
    const messages = [];
    const originalInfo = console.info;
    console.info = message => messages.push(message);
    try {
        const mailer = createOtpMailer({ OTP_DEV_MODE: 'true' });
        const delivery = await mailer({ to: 'student@example.test', code: '123456' });
        assert.equal(delivery.devCode, '123456');
        assert.match(messages[0], /123456/);
    } finally {
        console.info = originalInfo;
    }
});
