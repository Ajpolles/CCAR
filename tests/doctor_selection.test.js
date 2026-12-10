import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import pg from 'pg';
import dotenv from 'dotenv';
import bcrypt from 'bcrypt';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { canonicalSpecialty, suggestSpecialties } from '../frontend/src/components/specialtyUtils.js';

test('staff positions map to canonical specialties', () => {
    assert.equal(canonicalSpecialty('Dentist'), 'Dentistry');
    assert.equal(canonicalSpecialty('Clinic Physician'), 'General Medicine');
    assert.equal(canonicalSpecialty('Cardiologist / Surgeon'), 'Cardiology');
    assert.equal(canonicalSpecialty('Pediatrician'), 'Pediatrics');
    assert.equal(canonicalSpecialty('Operating-3'), 'Operating-3');
    assert.equal(canonicalSpecialty(''), null);
    assert.equal(canonicalSpecialty(null), null);
});

test('health concerns suggest relevant configured specialties', () => {
    assert.deepEqual(suggestSpecialties('I have a toothache and need a tooth extraction'), ['Dentistry']);
    assert.ok(suggestSpecialties('skin rash and acne').includes('Dermatology'));
    assert.ok(suggestSpecialties('blurry vision and eye irritation').includes('Ophthalmology'));
    assert.ok(suggestSpecialties('anxiety and depression').includes('Psychology'));
    assert.ok(suggestSpecialties('chest discomfort and heart palpitations').includes('Cardiology'));
    assert.ok(suggestSpecialties('breathing difficulties and asthma').includes('Pulmonology'));
    assert.ok(suggestSpecialties('bone pain after a joint injury').length >= 1);
    assert.deepEqual(suggestSpecialties('fever and general illness'), ['General Medicine']);
    assert.deepEqual(suggestSpecialties('something vague'), ['General Medicine']);
    assert.deepEqual(suggestSpecialties(''), []);
});

dotenv.config({ path: new URL('../backend/.env', import.meta.url), quiet: true });
const { Pool } = pg;
const adminPool = new Pool({
    user: process.env.DB_USER, host: process.env.DB_HOST, database: process.env.DB_NAME,
    password: process.env.DB_PASSWORD, port: Number(process.env.DB_PORT) || 5432,
    connectionTimeoutMillis: 3000
});
const testDatabase = `ccars_test_doctors_${randomUUID().replaceAll('-', '')}`;
const PORT = 6400 + Math.floor(Math.random() * 200);
const base = `http://127.0.0.1:${PORT}`;
let pool;
let serverProcess;
let studentToken;
let dentistId;
let physicianId;

before(async () => {
    await adminPool.query(`CREATE DATABASE "${testDatabase}"`);
    pool = new Pool({
        user: process.env.DB_USER, host: process.env.DB_HOST, database: testDatabase,
        password: process.env.DB_PASSWORD, port: Number(process.env.DB_PORT) || 5432
    });
    await pool.query(await readFile(new URL('../backend/schema.sql', import.meta.url), 'utf8'));
    const hash = await bcrypt.hash('doctor-test-password', 10);
    dentistId = (await pool.query(
        `INSERT INTO users (first_name,last_name,email,password_hash,role,position) VALUES ('Dana','Dentist','dentist@example.test',$1,'admin','Dentist') RETURNING user_id`, [hash])).rows[0].user_id;
    physicianId = (await pool.query(
        `INSERT INTO users (first_name,last_name,email,password_hash,role,position) VALUES ('Paul','Physician','physician@example.test',$1,'admin','Clinic Physician') RETURNING user_id`, [hash])).rows[0].user_id;
    const studentId = (await pool.query(
        `INSERT INTO users (first_name,last_name,email,password_hash,role,student_number) VALUES ('Doc','Student','doc-student@example.test',$1,'student','DOC-001') RETURNING user_id`, [hash])).rows[0].user_id;
    assert.ok(studentId);
    const future = new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10);
    await pool.query(
        `INSERT INTO staff_schedules (user_id, available_date, start_time, end_time, is_available) VALUES ($1,$2,'09:00','12:00',TRUE)`,
        [dentistId, future]);

    serverProcess = spawn('node', ['backend/server.js'], {
        cwd: fileURLToPath(new URL('..', import.meta.url)),
        env: {
            ...process.env, PORT: String(PORT), DB_NAME: testDatabase,
            JWT_SECRET: 'doctor-selection-test-jwt-secret-long-enough',
            NOTIFICATION_EMAIL_ENABLED: 'false'
        },
        stdio: ['ignore', 'pipe', 'pipe']
    });
    for (let i = 0; i < 40; i++) {
        try { const r = await fetch(`${base}/api/health`); if (r.ok) break; } catch { /* starting */ }
        await new Promise(resolve => setTimeout(resolve, 500));
    }
    const login = await fetch(`${base}/api/auth/login`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'doc-student@example.test', password: 'doctor-test-password' })
    });
    assert.equal(login.status, 200);
    studentToken = (await login.json()).token;
});

after(async () => {
    serverProcess?.kill();
    await pool?.end();
    await adminPool.query(`DROP DATABASE IF EXISTS "${testDatabase}" WITH (FORCE)`);
    await adminPool.end();
});

test('GET /api/doctors lists real staff with specialty and next availability', async () => {
    const res = await fetch(`${base}/api/doctors`, { headers: { authorization: `Bearer ${studentToken}` } });
    assert.equal(res.status, 200);
    const doctors = await res.json();
    const dentist = doctors.find(doctor => doctor.id === dentistId);
    const physician = doctors.find(doctor => doctor.id === physicianId);
    assert.ok(dentist && physician);
    assert.equal(dentist.position, 'Dentist');
    assert.ok(dentist.next_available_date, 'dentist has a published schedule');
    assert.equal(dentist.upcoming_schedules, 1);
    assert.equal(physician.next_available_date, null, 'physician has no published schedules');
    assert.ok(doctors.every(doctor => doctor.name && !doctor.password_hash));

    const unauthenticated = await fetch(`${base}/api/doctors`);
    assert.equal(unauthenticated.status, 401);
});
