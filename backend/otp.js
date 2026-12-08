import { Buffer } from 'node:buffer';
import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';

export const OTP_TTL_MINUTES = 10;
export const OTP_RESEND_COOLDOWN_SECONDS = 60;
export const OTP_MAX_SENDS_PER_HOUR = 5;
export const OTP_MAX_ATTEMPTS = 5;

export const createOtp = () => String(randomInt(0, 1_000_000)).padStart(6, '0');

export const hashOtp = (code, userId, jwtSecret) => createHmac(
    'sha256',
    createHmac('sha256', jwtSecret).update('ccars:email-verification-otp:v1').digest()
).update(`${userId}:${code}`).digest('hex');

export const otpMatches = (expectedHash, code, userId, jwtSecret) => {
    if (typeof code !== 'string' || !/^\d{6}$/.test(code) || typeof expectedHash !== 'string' || !/^[a-f\d]{64}$/i.test(expectedHash)) {
        return false;
    }
    const actual = Buffer.from(hashOtp(code, userId, jwtSecret), 'hex');
    const expected = Buffer.from(expectedHash, 'hex');
    return timingSafeEqual(actual, expected);
};
