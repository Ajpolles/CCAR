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

dotenv.config({ path: new URL('../backend/.env', import.meta.url), quiet: true });
const { Pool } = pg;
const adminPool = new Pool({
    user: process.env.DB_USER, host: process.env.DB_HOST, database: process.env.DB_NAME,
    password: process.env.DB_PASSWORD, port: Number(process.env.DB_PORT) || 5432,
    connectionTimeoutMillis: 3000
});
const testDatabase = `ccars_test_queue_${randomUUID().replaceAll('-', '')}`;
const PORT = 7300 + Math.floor(Math.random() * 200);
const base = `http://127.0.0.1:${PORT}`;
let pool;
let serverProcess;
let staffToken;
let studentToken;
let appointmentId;
let todayKey;
let otherStaffToken;
let otherAppointmentId;

const call = async (method, path, { token, body } = {}) => {
    const res = await fetch(`${base}${path}`, {
        method,
        headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {})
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

    const hash = await bcrypt.hash('queue-test-password', 10);
    const staffId = (await pool.query(
        `INSERT INTO users (first_name,last_name,email,password_hash,role,position)
         VALUES ('Queue','Staff','queue-staff@example.test',$1,'admin','Clinic Physician') RETURNING user_id`, [hash])).rows[0].user_id;
    const studentId = (await pool.query(
        `INSERT INTO users (first_name,last_name,email,password_hash,role,student_number)
         VALUES ('Queue','Student','queue-student@example.test',$1,'student','Q-001') RETURNING user_id`, [hash])).rows[0].user_id;
    const typeId = (await pool.query(
        `INSERT INTO appointment_types (name, duration_minutes, capacity_per_slot, requires_approval, is_active, created_by)
         VALUES ('General consultation',30,1,TRUE,TRUE,$1) RETURNING id`, [staffId])).rows[0].id;
    const now = new Date();
    todayKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    const scheduleId = (await pool.query(
        `INSERT INTO staff_schedules (user_id, available_date, start_time, end_time, is_available)
         VALUES ($1,$2,'08:00','12:00',TRUE) RETURNING id`, [staffId, todayKey])).rows[0].id;
    appointmentId = (await pool.query(
        `INSERT INTO appointments (reference_number, user_id, schedule_id, appointment_type_id, appointment_date, appointment_time, reason, status)
         VALUES ('CCAR-QUEUE-001', $1, $2, $3, $4, '09:00', 'Checkup', 'confirmed') RETURNING id`,
        [studentId, scheduleId, typeId, todayKey])).rows[0].id;
    await pool.query(
        `INSERT INTO appointment_attendance (appointment_id, status, checked_in_at, recorded_by)
         VALUES ($1, 'checked_in', CURRENT_TIMESTAMP - INTERVAL '5 minutes', $2)`,
        [appointmentId, staffId]);
    // A second staff member ("Jane Doe") with her own student ("AJ Polles")
    // booked only to her, to prove queues are scoped per staff member.
    const otherStaffId = (await pool.query(
        `INSERT INTO users (first_name,last_name,email,password_hash,role,position)
         VALUES ('Jane','Doe','queue-other-staff@example.test',$1,'admin','Clinic Physician') RETURNING user_id`, [hash])).rows[0].user_id;
    const otherStudentId = (await pool.query(
        `INSERT INTO users (first_name,last_name,email,password_hash,role,student_number)
         VALUES ('AJ','Polles','queue-other-student@example.test',$1,'student','Q-002') RETURNING user_id`, [hash])).rows[0].user_id;
    const otherScheduleId = (await pool.query(
        `INSERT INTO staff_schedules (user_id, available_date, start_time, end_time, is_available)
         VALUES ($1,$2,'08:00','12:00',TRUE) RETURNING id`, [otherStaffId, todayKey])).rows[0].id;
    otherAppointmentId = (await pool.query(
        `INSERT INTO appointments (reference_number, user_id, schedule_id, appointment_type_id, appointment_date, appointment_time, reason, status)
         VALUES ('CCAR-QUEUE-002', $1, $2, $3, $4, '10:00', 'Checkup', 'confirmed') RETURNING id`,
        [otherStudentId, otherScheduleId, typeId, todayKey])).rows[0].id;
    await pool.query(
        `INSERT INTO appointment_attendance (appointment_id, status, checked_in_at, recorded_by)
         VALUES ($1, 'checked_in', CURRENT_TIMESTAMP - INTERVAL '3 minutes', $2)`,
        [otherAppointmentId, otherStaffId]);

    serverProcess = spawn('node', ['backend/server.js'], {
        cwd: fileURLToPath(new URL('..', import.meta.url)),
        env: {
            ...process.env, PORT: String(PORT), DB_NAME: testDatabase,
            JWT_SECRET: 'waiting-queue-test-jwt-secret-long-enough',
            NOTIFICATION_EMAIL_ENABLED: 'false'
        },
        stdio: ['ignore', 'pipe', 'pipe']
    });
    for (let i = 0; i < 40; i++) {
        try { const r = await fetch(`${base}/api/health`); if (r.ok) break; } catch { /* starting */ }
        await new Promise(resolve => setTimeout(resolve, 500));
    }
    const staffLogin = await call('POST', '/api/auth/login', { body: { email: 'queue-staff@example.test', password: 'queue-test-password' } });
    assert.equal(staffLogin.status, 200);
    staffToken = staffLogin.data.token;
    const studentLogin = await call('POST', '/api/auth/login', { body: { email: 'queue-student@example.test', password: 'queue-test-password' } });
    assert.equal(studentLogin.status, 200);
    studentToken = studentLogin.data.token;
    const otherStaffLogin = await call('POST', '/api/auth/login', { body: { email: 'queue-other-staff@example.test', password: 'queue-test-password' } });
    assert.equal(otherStaffLogin.status, 200);
    otherStaffToken = otherStaffLogin.data.token;
});

after(async () => {
    serverProcess?.kill();
    await pool?.end();
    await adminPool.query(`DROP DATABASE IF EXISTS "${testDatabase}" WITH (FORCE)`);
    await adminPool.end();
});

test('queue add, list, call, and consultation start follow the existing workflow', async () => {
    const added = await call('POST', `/api/admin/waiting-queue/${appointmentId}`, { token: staffToken, body: {} });
    assert.equal(added.status, 201);
    const entryId = added.data.entry.id;

    const listed = await call('GET', `/api/admin/waiting-queue?date=${todayKey}`, { token: staffToken });
    assert.equal(listed.status, 200);
    assert.equal(listed.data.length, 1);
    assert.equal(listed.data[0].queue_status, 'waiting');
    assert.equal(listed.data[0].position, 1);
    assert.equal(listed.data[0].student_name, 'Queue Student');
    assert.ok(listed.data[0].waiting_seconds >= 0);

    const called = await call('PATCH', `/api/admin/waiting-queue/${entryId}/status`, { token: staffToken, body: { status: 'called' } });
    assert.equal(called.status, 200);
    assert.equal(called.data.entry.status, 'called');

    const started = await call('PATCH', `/api/admin/appointments/${appointmentId}/status`, { token: staffToken, body: { status: 'in_consultation' } });
    assert.equal(started.status, 200);
    assert.equal(started.data.appointment.status, 'in_consultation');

    const after = await call('GET', `/api/admin/waiting-queue?date=${todayKey}`, { token: staffToken });
    assert.equal(after.data[0].queue_status, 'in_consultation');
});

test('each staff member only sees their own booked students in the queue', async () => {
    const added = await call('POST', `/api/admin/waiting-queue/${otherAppointmentId}`, { token: otherStaffToken, body: {} });
    assert.equal(added.status, 201);
    const otherEntryId = added.data.entry.id;

    // Jane Doe sees AJ Polles (booked to her) but not the first staff member's student.
    const hers = await call('GET', `/api/admin/waiting-queue?date=${todayKey}`, { token: otherStaffToken });
    assert.equal(hers.status, 200);
    assert.ok(hers.data.some(item => item.appointment_id === otherAppointmentId && item.student_name === 'AJ Polles'));
    assert.ok(!hers.data.some(item => item.appointment_id === appointmentId));

    // ...and vice versa: the first staff member does not see Jane Doe's student.
    const his = await call('GET', `/api/admin/waiting-queue?date=${todayKey}`, { token: staffToken });
    assert.equal(his.status, 200);
    assert.ok(his.data.some(item => item.appointment_id === appointmentId));
    assert.ok(!his.data.some(item => item.appointment_id === otherAppointmentId));

    // Nor can he queue or act on her student's entry.
    const queuedByWrongStaff = await call('POST', `/api/admin/waiting-queue/${otherAppointmentId}`, { token: staffToken, body: {} });
    assert.equal(queuedByWrongStaff.status, 404);
    const patchedByWrongStaff = await call('PATCH', `/api/admin/waiting-queue/${otherEntryId}/status`, { token: staffToken, body: { status: 'called' } });
    assert.equal(patchedByWrongStaff.status, 404);
});

test('students cannot access the staff waiting queue', async () => {
    const res = await call('GET', `/api/admin/waiting-queue?date=${todayKey}`, { token: studentToken });
    assert.equal(res.status, 403);
    const unauthenticated = await fetch(`${base}/api/admin/waiting-queue`);
    assert.equal(unauthenticated.status, 401);
});
