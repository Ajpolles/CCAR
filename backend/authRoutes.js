import { Router } from 'express';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import { randomUUID } from 'node:crypto';
import {
    createOtp,
    hashOtp,
    otpMatches,
    OTP_MAX_ATTEMPTS,
    OTP_MAX_SENDS_PER_HOUR,
    OTP_RESEND_COOLDOWN_SECONDS,
    OTP_TTL_MINUTES
} from './otp.js';
import { sendVerificationEmail } from './otpMailer.js';

const hasText = value => typeof value === 'string' && Boolean(value.trim());
const validEmail = value => typeof value === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());
const validChallengeId = value => typeof value === 'string' && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(value);
const fullName = account => [account.first_name, account.last_name].filter(Boolean).join(' ');

const emailOtp = async (sendEmail, email, code) => {
    try {
        return await sendEmail({ to: email, code });
    } catch (cause) {
        const error = new Error('OTP email delivery failed', { cause });
        error.code = 'OTP_EMAIL_UNAVAILABLE';
        throw error;
    }
};

export const issueOrReuseOtp = async (client, { userId, email, jwtSecret, sendEmail, forceCooldownError = false }) => {
    const existing = await client.query(
        `SELECT challenge_id,
                last_sent_at > CURRENT_TIMESTAMP - ($2::int * INTERVAL '1 second') AS cooling_down,
                sent_window_started_at > CURRENT_TIMESTAMP - INTERVAL '1 hour' AS in_send_window,
                sent_count
         FROM account_verification_otps WHERE user_id=$1 FOR UPDATE`,
        [userId, OTP_RESEND_COOLDOWN_SECONDS]
    );
    const current = existing.rows[0];
    if (current?.cooling_down) {
        if (forceCooldownError) {
            const error = new Error('Please wait before requesting another code');
            error.status = 429;
            throw error;
        }
        return { challenge_id: current.challenge_id, email_sent: false };
    }
    if (current?.in_send_window && current.sent_count >= OTP_MAX_SENDS_PER_HOUR) {
        const error = new Error('Too many verification emails. Try again later.');
        error.status = 429;
        throw error;
    }

    const code = createOtp();
    const challengeId = current?.challenge_id || randomUUID();
    const codeHash = hashOtp(code, userId, jwtSecret);
    if (current) {
        await client.query(
            `UPDATE account_verification_otps
             SET code_hash=$1, expires_at=CURRENT_TIMESTAMP + ($2::int * INTERVAL '1 minute'),
                 attempts=0,
                 sent_count=CASE WHEN $3::boolean THEN sent_count + 1 ELSE 1 END,
                 sent_window_started_at=CASE WHEN $3::boolean THEN sent_window_started_at ELSE CURRENT_TIMESTAMP END,
                 last_sent_at=CURRENT_TIMESTAMP
             WHERE user_id=$4`,
            [codeHash, OTP_TTL_MINUTES, current.in_send_window, userId]
        );
    } else {
        await client.query(
            `INSERT INTO account_verification_otps
                (user_id, challenge_id, code_hash, expires_at, sent_window_started_at, last_sent_at)
             VALUES ($1, $2, $3, CURRENT_TIMESTAMP + ($4::int * INTERVAL '1 minute'), CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
            [userId, challengeId, codeHash, OTP_TTL_MINUTES]
        );
    }
    const delivery = await emailOtp(sendEmail, email, code);
    return {
        challenge_id: challengeId,
        email_sent: true,
        dev_verification_code: delivery?.devCode || null
    };
};

const toLoginResponse = (account, jwtSecret) => {
    const name = fullName(account);
    const token = jwt.sign({ user_id: account.id, role: account.role, name, email: account.email }, jwtSecret, { expiresIn: '8h' });
    return {
        token,
        role: account.role,
        name,
        userId: account.id,
        user: {
            id: account.id,
            user_id: account.id,
            role: account.role,
            name,
            email: account.email,
            position: account.position,
            student_number: account.student_number,
            course: account.course,
            year_level: account.year_level,
            section: account.section
        }
    };
};

const verificationRequired = (res, challenge) => res.json({
    verification_required: true,
    challenge_id: challenge.challenge_id,
    ...(challenge.dev_verification_code ? { dev_verification_code: challenge.dev_verification_code } : {})
});

export const createAuthRouter = ({ pool, jwtSecret, sendEmail = sendVerificationEmail }) => {
    const router = Router();

    router.post('/register', async (req, res) => {
        const { student_number, first_name, last_name, email, password, course, year_level, section, contact_number } = req.body || {};
        if (!hasText(student_number) || !hasText(first_name) || !hasText(last_name) || !validEmail(email)
            || typeof password !== 'string' || password.length < 8) {
            return res.status(400).json({ error: 'Student number, first name, last name, valid email, and a password of at least 8 characters are required' });
        }

        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            const passwordHash = await bcrypt.hash(password, 10);
            const { rows } = await client.query(
                `INSERT INTO users (student_number, first_name, last_name, email, password_hash, role,
                                    course, year_level, section, contact_number, is_active)
                 VALUES ($1, $2, $3, $4, $5, 'student', $6, $7, $8, $9, TRUE)
                 RETURNING user_id, email`,
                [student_number.trim(), first_name.trim(), last_name.trim(), email.trim().toLowerCase(), passwordHash,
                    course?.trim() || null, year_level === undefined || year_level === null ? null : String(year_level).trim() || null,
                    section?.trim() || null, contact_number?.trim() || null]
            );
            const account = rows[0];
            const challenge = await issueOrReuseOtp(client, { userId: account.user_id, email: account.email, jwtSecret, sendEmail });
            await client.query(
                `INSERT INTO activity_logs (actor_id, actor_role, action, details)
                 VALUES ($1, 'student', 'student_registered', $2)`,
                [account.user_id, JSON.stringify({ student_number: student_number.trim() })]
            );
            await client.query('COMMIT');
            return res.status(201).json({
                message: 'Registration received. Verify your email to continue.',
                verification_required: true,
                challenge_id: challenge.challenge_id,
                ...(challenge.dev_verification_code ? { dev_verification_code: challenge.dev_verification_code } : {})
            });
        } catch (error) {
            await client.query('ROLLBACK').catch(() => {});
            if (error.code === '23505') return res.status(409).json({ error: 'Email or student number is already registered' });
            if (error.status) return res.status(error.status).json({ error: error.message });
            if (error.code === 'OTP_EMAIL_UNAVAILABLE') return res.status(503).json({ error: 'Email verification is temporarily unavailable. Please try again later.' });
            console.error('Registration failed:', error.message);
            return res.status(500).json({ error: 'Registration failed' });
        } finally {
            client.release();
        }
    });

    router.post('/login', async (req, res) => {
        const { email, password } = req.body || {};
        if (!validEmail(email) || typeof password !== 'string' || !password) {
            return res.status(400).json({ error: 'Email and password are required' });
        }
        try {
            const result = await pool.query(
                `SELECT user_id AS id, first_name, last_name, email, password_hash, role,
                        student_number, position, contact_number, course, year_level, section,
                        is_active, email_verified_at
                 FROM users WHERE email=$1`, [email.trim().toLowerCase()]
            );
            const account = result.rows[0];
            if (!account) return res.status(401).json({ error: 'Invalid email or password' });
            if (!account.is_active) return res.status(403).json({ error: 'Account is inactive. Please contact administration.' });
            if (!await bcrypt.compare(password, account.password_hash)) return res.status(401).json({ error: 'Invalid email or password' });

            if (!account.email_verified_at) {
                const client = await pool.connect();
                try {
                    await client.query('BEGIN');
                    const challenge = await issueOrReuseOtp(client, { userId: account.id, email: account.email, jwtSecret, sendEmail });
                    await client.query('COMMIT');
                    return verificationRequired(res, challenge);
                } catch (error) {
                    await client.query('ROLLBACK').catch(() => {});
                    if (error.status) return res.status(error.status).json({ error: error.message });
                    if (error.code === 'OTP_EMAIL_UNAVAILABLE') return res.status(503).json({ error: 'Email verification is temporarily unavailable. Please try again later.' });
                    throw error;
                } finally {
                    client.release();
                }
            }

            await pool.query(`INSERT INTO activity_logs (actor_id, actor_role, action, details) VALUES ($1, $2, 'login', $3)`,
                [account.id, account.role, JSON.stringify({ email: account.email })]);
            return res.json(toLoginResponse(account, jwtSecret));
        } catch (error) {
            console.error('Login failed:', error.message);
            return res.status(500).json({ error: 'Login failed' });
        }
    });

    router.post('/verify', async (req, res) => {
        const { challenge_id, code } = req.body || {};
        if (!validChallengeId(challenge_id) || typeof code !== 'string' || !/^\d{6}$/.test(code)) {
            return res.status(400).json({ error: 'Enter the six-digit code from your email' });
        }
        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            const { rows } = await client.query(
                `SELECT o.user_id, o.code_hash, o.expires_at <= CURRENT_TIMESTAMP AS expired, o.attempts,
                        u.user_id AS id, u.first_name, u.last_name, u.email, u.role, u.student_number,
                        u.position, u.course, u.year_level, u.section, u.is_active
                 FROM account_verification_otps o JOIN users u ON u.user_id=o.user_id
                 WHERE o.challenge_id=$1 FOR UPDATE OF o, u`, [challenge_id]
            );
            const account = rows[0];
            if (!account || !account.is_active) {
                await client.query('ROLLBACK');
                return res.status(400).json({ error: 'Verification code is invalid or expired' });
            }
            if (account.attempts >= OTP_MAX_ATTEMPTS) {
                await client.query('ROLLBACK');
                return res.status(429).json({ error: 'Too many incorrect codes. Request a new code.' });
            }
            if (account.expired) {
                await client.query('COMMIT');
                return res.status(410).json({ error: 'Verification code expired. Request a new code.' });
            }
            if (!otpMatches(account.code_hash.trim(), code, account.user_id, jwtSecret)) {
                const attempts = account.attempts + 1;
                await client.query('UPDATE account_verification_otps SET attempts=$1 WHERE user_id=$2', [attempts, account.user_id]);
                await client.query('COMMIT');
                return res.status(attempts >= OTP_MAX_ATTEMPTS ? 429 : 400).json({
                    error: attempts >= OTP_MAX_ATTEMPTS ? 'Too many incorrect codes. Request a new code.' : 'Verification code is invalid or expired'
                });
            }
            await client.query('UPDATE users SET email_verified_at=CURRENT_TIMESTAMP, updated_at=CURRENT_TIMESTAMP WHERE user_id=$1', [account.user_id]);
            await client.query('DELETE FROM account_verification_otps WHERE user_id=$1', [account.user_id]);
            await client.query(
                `INSERT INTO activity_logs (actor_id, actor_role, action, details) VALUES ($1, $2, 'email_verified', $3)`,
                [account.user_id, account.role, JSON.stringify({ method: 'email_otp' })]
            );
            await client.query('COMMIT');
            return res.json(toLoginResponse(account, jwtSecret));
        } catch (error) {
            await client.query('ROLLBACK').catch(() => {});
            console.error('Email verification failed:', error.message);
            return res.status(500).json({ error: 'Email verification failed' });
        } finally {
            client.release();
        }
    });

    router.post('/resend', async (req, res) => {
        const { challenge_id } = req.body || {};
        if (!validChallengeId(challenge_id)) {
            return res.status(400).json({ error: 'Verification challenge is invalid' });
        }
        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            const { rows } = await client.query(
                `SELECT o.user_id, u.email, u.is_active FROM account_verification_otps o
                 JOIN users u ON u.user_id=o.user_id WHERE o.challenge_id=$1 FOR UPDATE OF o, u`, [challenge_id]
            );
            if (!rows[0] || !rows[0].is_active) {
                await client.query('ROLLBACK');
                return res.status(400).json({ error: 'Verification challenge is invalid' });
            }
            const challenge = await issueOrReuseOtp(client, {
                userId: rows[0].user_id, email: rows[0].email, jwtSecret, sendEmail, forceCooldownError: true
            });
            await client.query('COMMIT');
            return res.json({
                verification_required: true,
                challenge_id: challenge.challenge_id,
                ...(challenge.dev_verification_code ? { dev_verification_code: challenge.dev_verification_code } : {})
            });
        } catch (error) {
            await client.query('ROLLBACK').catch(() => {});
            if (error.status) return res.status(error.status).json({ error: error.message });
            if (error.code === 'OTP_EMAIL_UNAVAILABLE') return res.status(503).json({ error: 'Email verification is temporarily unavailable. Please try again later.' });
            console.error('OTP resend failed:', error.message);
            return res.status(500).json({ error: 'Could not resend verification code' });
        } finally {
            client.release();
        }
    });

    return router;
};
