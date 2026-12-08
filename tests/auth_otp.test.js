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
import { authorizeRole, createAuthenticateToken } from '../backend/auth.js';

dotenv.config({ path: new URL('../backend/.env', import.meta.url), quiet: true });
const { Pool } = pg;
const adminPool = new Pool({
    user: process.env.DB_USER, host: process.env.DB_HOST, database: process.env.DB_NAME,
    password: process.env.DB_PASSWORD, port: Number(process.env.DB_PORT) || 5432,
    connectionTimeoutMillis: 3000
});
const testDatabase = `ccars_test_auth_${randomUUID().replaceAll('-', '')}`;
const jwtSecret = 'auth-test-jwt-secret-that-is-long-enough';
let pool;
let server;
let baseUrl;

before(async () => {
    await adminPool.query(`CREATE DATABASE "${testDatabase}"`);
    pool = new Pool({
        user: process.env.DB_USER, host: process.env.DB_HOST, database: testDatabase,
        password: process.env.DB_PASSWORD, port: Number(process.env.DB_PORT) || 5432
    });
    await pool.query(await readFile(new URL('../backend/schema.sql', import.meta.url), 'utf8'));
    server = express();
    server.use(express.json());
    server.use('/api/auth', createAuthRouter({ pool, jwtSecret }));
    server.get('/api/appointments', createAuthenticateToken(pool, jwtSecret), authorizeRole(['student']), (_req, res) => res.json({ booking_access: true }));
    await new Promise(resolve => {
        const listener = server.listen(0, '127.0.0.1', () => {
            baseUrl = `http://127.0.0.1:${listener.address().port}/api/auth`;
            resolve();
        });
        server.listener = listener;
    });
});

after(async () => {
    if (server?.listener) await new Promise(resolve => server.listener.close(resolve));
    await pool?.end();
    await adminPool.query(`DROP DATABASE IF EXISTS "${testDatabase}" WITH (FORCE)`);
    await adminPool.end();
});

test('registration immediately creates a usable student session without email verification', async () => {
    const register = await fetch(`${baseUrl}/register`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
            student_number: 'AUTH-001', first_name: 'Test', last_name: 'Student',
            email: 'auth-student@example.test', password: 'correct-horse-battery'
        })
    });
    assert.equal(register.status, 201);
    const registered = await register.json();
    assert.ok(registered.token);
    assert.equal(registered.user.role, 'student');
    assert.equal(registered.verification_required, undefined);

    const bookingAccess = await fetch(`${baseUrl.replace('/api/auth', '/api/appointments')}`, {
        headers: { authorization: `Bearer ${registered.token}` }
    });
    assert.equal(bookingAccess.status, 200);
    assert.equal((await bookingAccess.json()).booking_access, true);

    const login = await fetch(`${baseUrl}/login`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'auth-student@example.test', password: 'correct-horse-battery' })
    });
    assert.equal(login.status, 200);
    assert.ok((await login.json()).token);
});

test('legacy accounts log in without a verification flag and inactive accounts remain blocked', async () => {
    const passwordHash = await bcrypt.hash('correct-horse-battery', 10);
    await pool.query(
        `INSERT INTO users (student_number, first_name, last_name, email, password_hash, role, is_active)
         VALUES ('AUTH-LEGACY', 'Legacy', 'Student', 'legacy@example.test', $1, 'student', TRUE),
                ('AUTH-INACTIVE', 'Inactive', 'Student', 'inactive@example.test', $1, 'student', FALSE),
                (NULL, 'Clinic', 'Staff', 'staff@example.test', $1, 'admin', TRUE),
                (NULL, 'System', 'Manager', 'super@example.test', $1, 'super_admin', TRUE)`,
        [passwordHash]
    );
    const login = async email => fetch(`${baseUrl}/login`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email, password: 'correct-horse-battery' })
    });
    assert.equal((await login('legacy@example.test')).status, 200);
    assert.equal((await login('inactive@example.test')).status, 403);
    assert.equal((await login('staff@example.test')).status, 200);
    const superAdminResponse = await login('super@example.test');
    assert.equal(superAdminResponse.status, 200);
    assert.equal((await superAdminResponse.json()).user.role, 'super_admin');
});

test('verification and OTP endpoints are no longer registered', async () => {
    for (const endpoint of ['verify', 'resend']) {
        const response = await fetch(`${baseUrl}/${endpoint}`, {
            method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}'
        });
        assert.equal(response.status, 404);
    }
});
