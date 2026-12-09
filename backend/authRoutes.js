import { Router } from 'express';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import { createHash, randomBytes } from 'node:crypto';
import process from 'node:process';
import { createAuthenticateToken } from './auth.js';
import { isNotificationEmailEnabled, sendNotificationEmail } from './notificationMailer.js';

const RESET_TOKEN_TTL_MINUTES = 30;
const hashResetToken = (token) => createHash('sha256').update(token).digest('hex');

const hasText = value => typeof value === 'string' && Boolean(value.trim());
const validEmail = value => typeof value === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());
const fullName = account => [account.first_name, account.last_name].filter(Boolean).join(' ');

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

export const createAuthRouter = ({ pool, jwtSecret, sendResetEmail = sendNotificationEmail, emailEnabled = isNotificationEmailEnabled, appBaseUrl = process.env.APP_BASE_URL || 'http://localhost:5173' }) => {
    const router = Router();
    const authenticateToken = createAuthenticateToken(pool, jwtSecret);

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
                 RETURNING user_id AS id, first_name, last_name, email, role, student_number,
                           position, course, year_level, section`,
                [student_number.trim(), first_name.trim(), last_name.trim(), email.trim().toLowerCase(), passwordHash,
                    course?.trim() || null, year_level === undefined || year_level === null ? null : String(year_level).trim() || null,
                    section?.trim() || null, contact_number?.trim() || null]
            );
            const account = rows[0];
            await client.query(
                `INSERT INTO activity_logs (actor_id, actor_role, action, details)
                 VALUES ($1, 'student', 'student_registered', $2)`,
                [account.id, JSON.stringify({ student_number: student_number.trim() })]
            );
            await client.query('COMMIT');
            return res.status(201).json({ message: 'Registration complete. You can now continue to CCAR.', ...toLoginResponse(account, jwtSecret) });
        } catch (error) {
            await client.query('ROLLBACK').catch(() => {});
            if (error.code === '23505') return res.status(409).json({ error: 'Email or student number is already registered' });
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
                        student_number, position, contact_number, course, year_level, section, is_active
                 FROM users WHERE email=$1`, [email.trim().toLowerCase()]
            );
            const account = result.rows[0];
            if (!account) return res.status(401).json({ error: 'Invalid email or password' });
            if (!account.is_active) return res.status(403).json({ error: 'Account is inactive. Please contact administration.' });
            if (!await bcrypt.compare(password, account.password_hash)) return res.status(401).json({ error: 'Invalid email or password' });

            await pool.query(`INSERT INTO activity_logs (actor_id, actor_role, action, details) VALUES ($1, $2, 'login', $3)`,
                [account.id, account.role, JSON.stringify({ email: account.email })]);
            return res.json(toLoginResponse(account, jwtSecret));
        } catch (error) {
            console.error('Login failed:', error.message);
            return res.status(500).json({ error: 'Login failed' });
        }
    });

    router.post('/change-password', authenticateToken, async (req, res) => {
        const { current_password: currentPassword, new_password: newPassword } = req.body || {};
        if (typeof currentPassword !== 'string' || !currentPassword
            || typeof newPassword !== 'string' || newPassword.length < 8) {
            return res.status(400).json({ error: 'Provide your current password and a new password of at least 8 characters' });
        }
        try {
            const { rows } = await pool.query('SELECT password_hash FROM users WHERE user_id=$1', [req.user.id]);
            if (!rows[0] || !await bcrypt.compare(currentPassword, rows[0].password_hash)) {
                return res.status(401).json({ error: 'Current password is incorrect' });
            }
            const passwordHash = await bcrypt.hash(newPassword, 10);
            await pool.query('UPDATE users SET password_hash=$1, updated_at=CURRENT_TIMESTAMP WHERE user_id=$2',
                [passwordHash, req.user.id]);
            await pool.query(`INSERT INTO activity_logs (actor_id, actor_role, action, details) VALUES ($1, $2, 'password_changed', $3)`,
                [req.user.id, req.user.role, JSON.stringify({})]);
            return res.json({ message: 'Password changed. Use it the next time you sign in.' });
        } catch (error) {
            console.error('Password change failed:', error.message);
            return res.status(500).json({ error: 'Password change failed' });
        }
    });

    const genericResetResponse = (res) => res.json({ message: 'If an active account exists for that email, a password reset link has been sent.' });

    router.post('/forgot-password', async (req, res) => {
        const { email } = req.body || {};
        if (!validEmail(email)) return genericResetResponse(res);
        try {
            const { rows } = await pool.query('SELECT user_id AS id, email FROM users WHERE email=$1 AND is_active=TRUE',
                [email.trim().toLowerCase()]);
            const account = rows[0];
            if (!account) return genericResetResponse(res);
            const token = randomBytes(32).toString('hex');
            await pool.query('DELETE FROM password_reset_tokens WHERE user_id=$1 AND used_at IS NULL', [account.id]);
            await pool.query(
                `INSERT INTO password_reset_tokens (user_id, token_hash, expires_at)
                 VALUES ($1, $2, CURRENT_TIMESTAMP + ($3::int * INTERVAL '1 minute'))`,
                [account.id, hashResetToken(token), RESET_TOKEN_TTL_MINUTES]);
            if (emailEnabled()) {
                try {
                    await sendResetEmail({
                        to: account.email,
                        subject: 'CCAR password reset',
                        text: `Use this link within ${RESET_TOKEN_TTL_MINUTES} minutes to reset your CCAR password:\n${String(appBaseUrl).replace(/\/+$/, '')}/reset-password?token=${token}\nIf you did not request this, ignore this email; your password is unchanged.`
                    });
                } catch (error) {
                    console.error('Password reset email failed:', error.message);
                }
            }
            await pool.query(`INSERT INTO activity_logs (actor_id, actor_role, action, details) VALUES ($1, $2, 'password_reset_requested', $3)`,
                [account.id, 'system', JSON.stringify({})]).catch(() => {});
            return genericResetResponse(res);
        } catch (error) {
            console.error('Password reset request failed:', error.message);
            return genericResetResponse(res);
        }
    });

    router.post('/reset-password', async (req, res) => {
        const { token, password } = req.body || {};
        if (typeof password !== 'string' || password.length < 8) {
            return res.status(400).json({ error: 'Provide a new password of at least 8 characters' });
        }
        if (typeof token !== 'string' || !/^[a-f0-9]{64}$/i.test(token)) {
            return res.status(400).json({ error: 'This reset link is invalid or has expired. Request a new one.' });
        }
        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            const { rows } = await client.query(
                `SELECT t.id, t.user_id, u.is_active FROM password_reset_tokens t
                 JOIN users u ON u.user_id=t.user_id
                 WHERE t.token_hash=$1 AND t.used_at IS NULL AND t.expires_at > CURRENT_TIMESTAMP
                 FOR UPDATE OF t`, [hashResetToken(token)]);
            const reset = rows[0];
            if (!reset?.is_active) {
                await client.query('ROLLBACK');
                return res.status(400).json({ error: 'This reset link is invalid or has expired. Request a new one.' });
            }
            const passwordHash = await bcrypt.hash(password, 10);
            await client.query('UPDATE users SET password_hash=$1, updated_at=CURRENT_TIMESTAMP WHERE user_id=$2',
                [passwordHash, reset.user_id]);
            await client.query('UPDATE password_reset_tokens SET used_at=CURRENT_TIMESTAMP WHERE user_id=$1 AND used_at IS NULL',
                [reset.user_id]);
            await client.query(`INSERT INTO activity_logs (actor_id, actor_role, action, details) VALUES ($1, $2, 'password_reset_completed', $3)`,
                [reset.user_id, 'system', JSON.stringify({})]);
            await client.query('COMMIT');
            return res.json({ message: 'Your password has been reset. You can now sign in.' });
        } catch (error) {
            await client.query('ROLLBACK').catch(() => {});
            console.error('Password reset failed:', error.message);
            return res.status(500).json({ error: 'Password reset failed' });
        } finally {
            client.release();
        }
    });

    return router;
};
