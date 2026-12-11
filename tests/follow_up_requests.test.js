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
const testDatabase = `ccars_test_followup_${randomUUID().replaceAll('-', '')}`;
const PORT = 7500 + Math.floor(Math.random() * 200);
const base = `http://127.0.0.1:${PORT}`;
let pool;
let serverProcess;
let staffToken;
let studentToken;
let studentId;
let scheduleId;
let firstAppointmentId;
let secondAppointmentId;
let thirdAppointmentId;
let otherScheduleId;
let scheduleDate;

const call = async (method, path, { token, body } = {}) => {
    const res = await fetch(`${base}${path}`, {
        method, path,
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

    const hash = await bcrypt.hash('followup-test-password', 10);
    const staffId = (await pool.query(
        `INSERT INTO users (first_name,last_name,email,password_hash,role,position)
         VALUES ('Follow','Staff','followup-staff@example.test',$1,'admin','Clinic Physician') RETURNING user_id`, [hash])).rows[0].user_id;
    studentId = (await pool.query(
        `INSERT INTO users (first_name,last_name,email,password_hash,role,student_number)
         VALUES ('Follow','Student','followup-student@example.test',$1,'student','F-001') RETURNING user_id`, [hash])).rows[0].user_id;
    const typeId = (await pool.query(
        `INSERT INTO appointment_types (name, duration_minutes, capacity_per_slot, requires_approval, is_active, created_by)
         VALUES ('General consultation',30,10,TRUE,TRUE,$1) RETURNING id`, [staffId])).rows[0].id;
    scheduleDate = (await pool.query(`SELECT (CURRENT_DATE + 1)::text AS d`)).rows[0].d;
    const pastDate = (await pool.query(`SELECT (CURRENT_DATE - 1)::text AS d`)).rows[0].d;
    scheduleId = (await pool.query(
        `INSERT INTO staff_schedules (user_id, available_date, start_time, end_time, is_available)
         VALUES ($1,$2,'08:00','17:00',TRUE) RETURNING id`, [staffId, scheduleDate])).rows[0].id;

    const mkCompleted = async (ref) => {
        const id = (await pool.query(
            `INSERT INTO appointments (reference_number, user_id, schedule_id, appointment_type_id, appointment_date, appointment_time, reason, status)
             VALUES ($1,$2,NULL,$3,$4,'09:00','Checkup','completed') RETURNING id`,
            [ref, studentId, typeId, pastDate])).rows[0].id;
        await pool.query(
            `INSERT INTO patient_records (user_id, appointment_id, visit_date, diagnosis_notes, follow_up_recommendation, record_status, finalized_at)
             VALUES ($1,$2,$3,'Recovered well','Return for a follow-up visit','finalized',CURRENT_TIMESTAMP)`,
            [studentId, id, pastDate]);
        return id;
    };
    firstAppointmentId = await mkCompleted('CCAR-FOLLOW-001');
    secondAppointmentId = await mkCompleted('CCAR-FOLLOW-002');
    thirdAppointmentId = await mkCompleted('CCAR-FOLLOW-003');

    // Another staff member's schedule: must not be assignable by this staff.
    const otherStaffId = (await pool.query(
        `INSERT INTO users (first_name,last_name,email,password_hash,role,position)
         VALUES ('Other','Staff','followup-other@example.test',$1,'admin','Clinic Physician') RETURNING user_id`, [hash])).rows[0].user_id;
    otherScheduleId = (await pool.query(
        `INSERT INTO staff_schedules (user_id, available_date, start_time, end_time, is_available)
         VALUES ($1,$2,'08:00','17:00',TRUE) RETURNING id`, [otherStaffId, scheduleDate])).rows[0].id;

    serverProcess = spawn('node', ['backend/server.js'], {
        cwd: fileURLToPath(new URL('..', import.meta.url)),
        env: {
            ...process.env, PORT: String(PORT), DB_NAME: testDatabase,
            JWT_SECRET: 'followup-test-jwt-secret-long-enough',
            NOTIFICATION_EMAIL_ENABLED: 'false'
        },
        stdio: ['ignore', 'pipe', 'pipe']
    });
    for (let i = 0; i < 40; i++) {
        try { const r = await fetch(`${base}/api/health`); if (r.ok) break; } catch { /* starting */ }
        await new Promise(resolve => setTimeout(resolve, 500));
    }
    const staffLogin = await call('POST', '/api/auth/login', { body: { email: 'followup-staff@example.test', password: 'followup-test-password' } });
    assert.equal(staffLogin.status, 200);
    staffToken = staffLogin.data.token;
    const studentLogin = await call('POST', '/api/auth/login', { body: { email: 'followup-student@example.test', password: 'followup-test-password' } });
    assert.equal(studentLogin.status, 200);
    studentToken = studentLogin.data.token;
});

after(async () => {
    serverProcess?.kill();
    await pool?.end();
    await adminPool.query(`DROP DATABASE IF EXISTS "${testDatabase}" WITH (FORCE)`);
    await adminPool.end();
});

test('student follow-up request appears for staff; accept assigns the schedule and books the appointment', async () => {
    const requested = await call('POST', `/api/appointments/${firstAppointmentId}/follow-ups`, { token: studentToken, body: {} });
    assert.equal(requested.status, 201, JSON.stringify(requested.data));
    const followUpId = requested.data.follow_up.id;

    const listed = await call('GET', '/api/admin/follow-ups?status=requested', { token: staffToken });
    assert.equal(listed.status, 200);
    const item = listed.data.find(row => row.id === followUpId);
    assert.ok(item, 'staff follow-up list should include the request');
    assert.equal(item.student_name, 'Follow Student');
    assert.equal(item.recommendation, 'Return for a follow-up visit');

    const accepted = await call('PATCH', `/api/admin/follow-ups/${followUpId}`, {
        token: staffToken,
        body: { status: 'scheduled', schedule_id: scheduleId, appointment_date: scheduleDate, appointment_time: '09:00' }
    });
    assert.equal(accepted.status, 200, JSON.stringify(accepted.data));
    assert.equal(accepted.data.follow_up.status, 'scheduled');
    assert.ok(accepted.data.follow_up.related_appointment_id, 'follow-up links to the booked appointment');
    assert.equal(accepted.data.appointment.status, 'confirmed');
    assert.equal(accepted.data.appointment.schedule_id, scheduleId);
    assert.equal(accepted.data.appointment.appointment_date, scheduleDate);
    assert.equal(accepted.data.appointment.appointment_time.slice(0, 5), '09:00');

    const { rows } = await pool.query(
        `SELECT user_id, status, additional_information->>'request_kind' AS kind FROM appointments WHERE id=$1`,
        [accepted.data.follow_up.related_appointment_id]);
    assert.equal(rows[0].user_id, studentId);
    assert.equal(rows[0].kind, 'follow_up');

    const notifications = await call('GET', '/api/notifications?limit=20&offset=0', { token: studentToken });
    assert.equal(notifications.status, 200);
    assert.ok(notifications.data.notifications.some(item => item.type === 'follow_up_scheduled'),
        'student should be notified the follow-up was scheduled');
});

test('staff can decline a follow-up request with a reason; students cannot review follow-ups', async () => {
    const requested = await call('POST', `/api/appointments/${secondAppointmentId}/follow-ups`, { token: studentToken, body: {} });
    assert.equal(requested.status, 201, JSON.stringify(requested.data));
    const followUpId = requested.data.follow_up.id;

    const asStudent = await call('PATCH', `/api/admin/follow-ups/${followUpId}`, { token: studentToken, body: { status: 'declined', reason: 'Nope' } });
    assert.equal(asStudent.status, 403);

    const noReason = await call('PATCH', `/api/admin/follow-ups/${followUpId}`, { token: staffToken, body: { status: 'declined' } });
    assert.equal(noReason.status, 400);

    const declined = await call('PATCH', `/api/admin/follow-ups/${followUpId}`, { token: staffToken, body: { status: 'declined', reason: 'Book a regular appointment instead' } });
    assert.equal(declined.status, 200, JSON.stringify(declined.data));
    assert.equal(declined.data.follow_up.status, 'declined');
    assert.equal(declined.data.follow_up.related_appointment_id, null);

    const listed = await call('GET', '/api/admin/follow-ups?status=requested', { token: staffToken });
    assert.ok(!listed.data.some(row => row.id === followUpId), 'declined request leaves the pending list');
});

test('staff can only assign their own schedules when accepting a follow-up', async () => {
    const requested = await call('POST', `/api/appointments/${thirdAppointmentId}/follow-ups`, { token: studentToken, body: {} });
    assert.equal(requested.status, 201, JSON.stringify(requested.data));
    const followUpId = requested.data.follow_up.id;

    const wrongStaffSchedule = await call('PATCH', `/api/admin/follow-ups/${followUpId}`, {
        token: staffToken,
        body: { status: 'scheduled', schedule_id: otherScheduleId, appointment_date: scheduleDate, appointment_time: '10:00' }
    });
    assert.equal(wrongStaffSchedule.status, 403, JSON.stringify(wrongStaffSchedule.data));

    const ownSchedule = await call('PATCH', `/api/admin/follow-ups/${followUpId}`, {
        token: staffToken,
        body: { status: 'scheduled', schedule_id: scheduleId, appointment_date: scheduleDate, appointment_time: '10:00' }
    });
    assert.equal(ownSchedule.status, 200, JSON.stringify(ownSchedule.data));
    assert.equal(ownSchedule.data.appointment.schedule_id, scheduleId);
});
