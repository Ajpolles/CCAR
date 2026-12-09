import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import bcrypt from 'bcrypt';
import pg from 'pg';
import dotenv from 'dotenv';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import process from 'node:process';
import { createAuthRouter } from '../backend/authRoutes.js';

dotenv.config({ path: new URL('../backend/.env', import.meta.url), quiet: true });
const { Pool } = pg;
const adminPool = new Pool({
    user: process.env.DB_USER, host: process.env.DB_HOST, database: process.env.DB_NAME,
    password: process.env.DB_PASSWORD, port: Number(process.env.DB_PORT) || 5432,
    connectionTimeoutMillis: 3000
});
const testDatabase = `ccars_test_pwreset_${randomUUID().replaceAll('-', '')}`;
const jwtSecret = 'password-reset-test-jwt-secret-long-enough';
let pool;
let server;
let baseUrl;
let studentId;
let resetMails;

const post = async (path, body, token) => {
    const res = await fetch(`${baseUrl}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify(body)
    });
    return { status: res.status, data: await res.json().catch(() => ({})) };
};

before(async () => {
    await adminPool.query(`CREATE DATABASE "${testDatabase}"`);
    pool = new Pool({
        user: process.env.DB_USER, host: process.env.DB_HOST, database: testDatabase,
        password: process.env.DB_PASSWORD, port: Number(process.env.DB_PORT) || 5432
    });
    await pool.query(await readFile(new URL('../backend/schema.sql', import.meta.url), 'utf8'));
    const passwordHash = await bcrypt.hash('initial-password-1', 10);
    const { rows } = await pool.query(
        `INSERT INTO users (student_number, first_name, last_name, email, password_hash, role, is_active)
         VALUES ('PW-001', 'Reset', 'Student', 'reset-student@example.test', $1, 'student', TRUE)
         RETURNING user_id`, [passwordHash]);
    studentId = rows[0].user_id;
    await pool.query(
        `INSERT INTO users (student_number, first_name, last_name, email, password_hash, role, is_active)
         VALUES ('PW-002', 'Inactive', 'Student', 'inactive-student@example.test', $1, 'student', FALSE)`,
        [passwordHash]);
    resetMails = [];
    const app = express();
    app.use(express.json());
    app.use('/api/auth', createAuthRouter({
        pool, jwtSecret,
        emailEnabled: () => true,
        sendResetEmail: async message => { resetMails.push(message); },
        appBaseUrl: 'http://app.example.test'
    }));
    server = app.listen(0, '127.0.0.1', () => {
        baseUrl = `http://127.0.0.1:${server.address().port}/api/auth`;
    });
    await new Promise(resolve => server.once('listening', resolve));
});

after(async () => {
    if (server) await new Promise(resolve => server.close(resolve));
    await pool?.end();
    await adminPool.query(`DROP DATABASE IF EXISTS "${testDatabase}" WITH (FORCE)`);
    await adminPool.end();
});

test('authenticated user can change password with the current password', async () => {
    const login = await post('/login', { email: 'reset-student@example.test', password: 'initial-password-1' });
    assert.equal(login.status, 200);
    const token = login.data.token;
    assert.ok(token);

    const withoutAuth = await post('/change-password', { current_password: 'initial-password-1', new_password: 'changed-password-2' });
    assert.equal(withoutAuth.status, 401);

    const wrongCurrent = await post('/change-password', { current_password: 'not-the-password', new_password: 'changed-password-2' }, token);
    assert.equal(wrongCurrent.status, 401);

    const changed = await post('/change-password', { current_password: 'initial-password-1', new_password: 'changed-password-2' }, token);
    assert.equal(changed.status, 200);

    const oldLogin = await post('/login', { email: 'reset-student@example.test', password: 'initial-password-1' });
    assert.equal(oldLogin.status, 401);
    const newLogin = await post('/login', { email: 'reset-student@example.test', password: 'changed-password-2' });
    assert.equal(newLogin.status, 200);
});

test('forgot-password is generic, stores only a token hash, and reset tokens are single-use', async () => {
    const unknown = await post('/forgot-password', { email: 'nobody@example.test' });
    assert.equal(unknown.status, 200);
    assert.equal(resetMails.length, 0);

    const inactive = await post('/forgot-password', { email: 'inactive-student@example.test' });
    assert.equal(inactive.status, 200);
    assert.deepEqual(inactive.data, unknown.data);
    assert.equal(resetMails.length, 0);

    const known = await post('/forgot-password', { email: 'reset-student@example.test' });
    assert.equal(known.status, 200);
    assert.deepEqual(known.data, unknown.data);
    assert.equal(resetMails.length, 1);
    assert.equal(resetMails[0].to, 'reset-student@example.test');

    const match = resetMails[0].text.match(/token=([a-f0-9]{64})/);
    assert.ok(match, 'reset email should contain a token link');
    const token = match[1];
    const { rows } = await pool.query(
        'SELECT token_hash FROM password_reset_tokens WHERE user_id=$1 ORDER BY id DESC LIMIT 1', [studentId]);
    assert.equal(rows.length, 1);
    assert.notEqual(rows[0].token_hash, token);
    assert.equal(rows[0].token_hash.length, 64);

    const wrong = await post('/reset-password', { token: '0'.repeat(64), password: 'reset-password-3' });
    assert.equal(wrong.status, 400);

    const reset = await post('/reset-password', { token, password: 'reset-password-3' });
    assert.equal(reset.status, 200);

    const reuse = await post('/reset-password', { token, password: 'another-password-4' });
    assert.equal(reuse.status, 400);

    const login = await post('/login', { email: 'reset-student@example.test', password: 'reset-password-3' });
    assert.equal(login.status, 200);
});

test('a new forgot-password request invalidates earlier unused tokens', async () => {
    await post('/forgot-password', { email: 'reset-student@example.test' });
    const first = resetMails.at(-1).text.match(/token=([a-f0-9]{64})/)[1];
    await post('/forgot-password', { email: 'reset-student@example.test' });
    const second = resetMails.at(-1).text.match(/token=([a-f0-9]{64})/)[1];
    assert.notEqual(first, second);

    const stale = await post('/reset-password', { token: first, password: 'final-password-5' });
    assert.equal(stale.status, 400);
    const fresh = await post('/reset-password', { token: second, password: 'final-password-5' });
    assert.equal(fresh.status, 200);
});
