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

dotenv.config({ path: new URL('../backend/.env', import.meta.url) });
const { Pool } = pg;
const adminPool = new Pool({
    user: process.env.DB_USER,
    host: process.env.DB_HOST,
    database: process.env.DB_NAME,
    password: process.env.DB_PASSWORD,
    port: Number(process.env.DB_PORT) || 5432,
    connectionTimeoutMillis: 3000
});
const testDatabase = `ccars_test_otp_${randomUUID().replaceAll('-', '')}`;
const jwtSecret = 'otp-test-jwt-secret-that-is-long-enough';
let pool;
let server;
let baseUrl;
const sentCodes = [];

const createLegacyUnverifiedLoginChallenge = async ({ studentNumber, firstName, email }) => {
    const password = 'correct-horse-battery';
    const passwordHash = await bcrypt.hash(password, 10);
    await pool.query(
        `INSERT INTO users (student_number, first_name, last_name, email, password_hash, role, email_verified_at)
         VALUES ($1, $2, 'Student', $3, $4, 'student', NULL)`,
        [studentNumber, firstName, email, passwordHash]
    );
    const response = await fetch(`${baseUrl}/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email, password })
    });
    assert.equal(response.status, 200);
    const challenge = await response.json();
    assert.equal(challenge.verification_required, true);
    return challenge;
};

before(async () => {
    await adminPool.query(`CREATE DATABASE "${testDatabase}"`);
    pool = new Pool({
        user: process.env.DB_USER,
        host: process.env.DB_HOST,
        database: testDatabase,
        password: process.env.DB_PASSWORD,
        port: Number(process.env.DB_PORT) || 5432
    });
    await pool.query(await readFile(new URL('../backend/schema.sql', import.meta.url), 'utf8'));
    server = express();
    server.use(express.json());
    server.use('/api/auth', createAuthRouter({
        pool,
        jwtSecret,
        sendEmail: async ({ to, code }) => sentCodes.push({ to, code })
    }));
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

test('new registration is immediately verified and does not send an OTP', async () => {
    const register = await fetch(`${baseUrl}/register`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
            student_number: 'OTP-001', first_name: 'Test', last_name: 'Student',
            email: 'otp-student@example.test', password: 'correct-horse-battery'
        })
    });
    assert.equal(register.status, 201);
    const registered = await register.json();
    assert.equal(registered.verification_required, undefined);
    assert.ok(registered.token);
    assert.equal(registered.user.role, 'student');
    assert.equal(sentCodes.length, 0);
    const storedAccount = await pool.query('SELECT email_verified_at FROM users WHERE email=$1', ['otp-student@example.test']);
    assert.ok(storedAccount.rows[0].email_verified_at);

    const loginAfterRegister = await fetch(`${baseUrl}/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'otp-student@example.test', password: 'correct-horse-battery' })
    });
    assert.equal(loginAfterRegister.status, 200);
    const loggedIn = await loginAfterRegister.json();
    assert.equal(loggedIn.verification_required, undefined);
    assert.ok(loggedIn.token);
});

test('legacy unverified accounts can still complete OTP verification', async () => {
    const challenge = await createLegacyUnverifiedLoginChallenge({
        studentNumber: 'OTP-LEGACY', firstName: 'Legacy', email: 'otp-legacy@example.test'
    });
    const code = sentCodes.at(-1).code;
    const verified = await fetch(`${baseUrl}/verify`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ challenge_id: challenge.challenge_id, code })
    });
    assert.equal(verified.status, 200);
    assert.ok((await verified.json()).token);
    const replay = await fetch(`${baseUrl}/verify`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ challenge_id: challenge.challenge_id, code })
    });
    assert.equal(replay.status, 400);
});

test('wrong OTP attempts are limited and expired OTPs are rejected', async () => {
    const challenge = await createLegacyUnverifiedLoginChallenge({
        studentNumber: 'OTP-002', firstName: 'Expired', email: 'otp-expired@example.test'
    });
    const current = sentCodes.at(-1);
    const wrongValue = current.code === '999999' ? '000000' : '999999';

    for (let attempt = 0; attempt < 5; attempt += 1) {
        const wrongCode = await fetch(`${baseUrl}/verify`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ challenge_id: challenge.challenge_id, code: wrongValue })
        });
        assert.equal(wrongCode.status, attempt === 4 ? 429 : 400);
    }
    const locked = await fetch(`${baseUrl}/verify`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ challenge_id: challenge.challenge_id, code: current.code })
    });
    assert.equal(locked.status, 429);

    await pool.query("UPDATE account_verification_otps SET attempts=0, expires_at=CURRENT_TIMESTAMP - INTERVAL '1 second' WHERE challenge_id=$1", [challenge.challenge_id]);
    const expired = await fetch(`${baseUrl}/verify`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ challenge_id: challenge.challenge_id, code: current.code })
    });
    assert.equal(expired.status, 410);
});

test('resend rotates the code and enforces its cooldown', async () => {
    const challenge = await createLegacyUnverifiedLoginChallenge({
        studentNumber: 'OTP-003', firstName: 'Resend', email: 'otp-resend@example.test'
    });
    const oldCode = sentCodes.at(-1).code;
    await pool.query("UPDATE account_verification_otps SET last_sent_at=CURRENT_TIMESTAMP - INTERVAL '61 seconds' WHERE challenge_id=$1", [challenge.challenge_id]);

    const resend = await fetch(`${baseUrl}/resend`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ challenge_id: challenge.challenge_id })
    });
    assert.equal(resend.status, 200);
    assert.notEqual(sentCodes.at(-1).code, oldCode);

    const cooldown = await fetch(`${baseUrl}/resend`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ challenge_id: challenge.challenge_id })
    });
    assert.equal(cooldown.status, 429);
});
