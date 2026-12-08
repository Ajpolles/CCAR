import { Router } from 'express';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';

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

export const createAuthRouter = ({ pool, jwtSecret }) => {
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

    return router;
};
