import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import pg from 'pg';
import dotenv from 'dotenv';
import bcrypt from 'bcrypt';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import process from 'node:process';
import { Buffer } from 'node:buffer';
import { fileURLToPath } from 'node:url';

dotenv.config({ path: new URL('../backend/.env', import.meta.url), quiet: true });
const { Pool } = pg;
const adminPool = new Pool({
    user: process.env.DB_USER, host: process.env.DB_HOST, database: process.env.DB_NAME,
    password: process.env.DB_PASSWORD, port: Number(process.env.DB_PORT) || 5432,
    connectionTimeoutMillis: 3000
});
const testDatabase = `ccars_test_review_${randomUUID().replaceAll('-', '')}`;
const PORT = 5500 + Math.floor(Math.random() * 400);
const base = `http://127.0.0.1:${PORT}`;
let pool;
let serverProcess;
let staffAId;
let staffBId;
let studentId;
let scheduleId;
let tokens = {};
let appointments = {};

const call = async (method, path, { token, body } = {}) => {
    const res = await fetch(`${base}${path}`, {
        method,
        headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {})
    });
    return { status: res.status, data: await res.json().catch(() => ({})) };
};
const patchStatus = (id, status, reason, token) =>
    call('PATCH', `/api/admin/appointments/${id}/status`, { token, body: { status, ...(reason ? { reason } : {}) } });

before(async () => {
    await adminPool.query(`CREATE DATABASE "${testDatabase}"`);
    pool = new Pool({
        user: process.env.DB_USER, host: process.env.DB_HOST, database: testDatabase,
        password: process.env.DB_PASSWORD, port: Number(process.env.DB_PORT) || 5432
    });
    await pool.query(await readFile(new URL('../backend/schema.sql', import.meta.url), 'utf8'));

    const hash = await bcrypt.hash('review-test-password', 10);
    const mkUser = async (sql, params) => (await pool.query(sql, params)).rows[0].user_id;
    staffAId = await mkUser(
        `INSERT INTO users (first_name,last_name,email,password_hash,role,position) VALUES ('Staff','Alpha','staff-a@example.test',$1,'admin','Doctor') RETURNING user_id`, [hash]);
    staffBId = await mkUser(
        `INSERT INTO users (first_name,last_name,email,password_hash,role,position) VALUES ('Staff','Beta','staff-b@example.test',$1,'admin','Nurse') RETURNING user_id`, [hash]);
    studentId = await mkUser(
        `INSERT INTO users (first_name,last_name,email,password_hash,role,student_number,course,year_level,section,contact_number)
         VALUES ('Review','Student','review-student@example.test',$1,'student','REV-001','BSIT','3','A','555-0199') RETURNING user_id`, [hash]);
    // Deliberately no staff_clinical_permissions rows for either staff account.

    const typeId = (await pool.query(
        `INSERT INTO appointment_types (name, description, duration_minutes, capacity_per_slot, requires_approval, is_active, created_by)
         VALUES ('General consultation','General clinic visit',30,1,TRUE,TRUE,$1) RETURNING id`, [staffAId])).rows[0].id;
    const day = (offset) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
    scheduleId = (await pool.query(
        `INSERT INTO staff_schedules (user_id, available_date, start_time, end_time, is_available)
         VALUES ($1, $2, '08:00', '12:00', TRUE) RETURNING id`, [staffAId, day(7)])).rows[0].id;
    const mkAppt = async (ref, time) => (await pool.query(
        `INSERT INTO appointments (reference_number, user_id, schedule_id, appointment_type_id, appointment_date, appointment_time, reason, status)
         VALUES ($1, $2, $3, $4, $5, $6, 'Needs review reason', 'pending') RETURNING id`,
        [ref, studentId, scheduleId, typeId, day(7), time])).rows[0].id;
    appointments.acceptByOther = await mkAppt('CCAR-REVIEW-001', '08:00');
    appointments.refuse = await mkAppt('CCAR-REVIEW-002', '08:30');
    appointments.race = await mkAppt('CCAR-REVIEW-003', '09:00');
    appointments.duplicate = await mkAppt('CCAR-REVIEW-004', '09:30');

    await pool.query(
        `INSERT INTO patient_documents (student_id, file_name, mime_type, file_data, uploaded_by)
         VALUES ($1, 'intake.pdf', 'application/pdf', $2, $3)`,
        [studentId, Buffer.from('%PDF-review'), staffAId]);

    serverProcess = spawn('node', ['backend/server.js'], {
        cwd: fileURLToPath(new URL('..', import.meta.url)),
        env: {
            ...process.env, PORT: String(PORT), DB_NAME: testDatabase,
            JWT_SECRET: 'staff-review-test-jwt-secret-long-enough',
            NOTIFICATION_EMAIL_ENABLED: 'false'
        },
        stdio: ['ignore', 'pipe', 'pipe']
    });
    for (let i = 0; i < 40; i++) {
        try { const r = await fetch(`${base}/api/health`); if (r.ok) break; } catch { /* starting */ }
        await new Promise(resolve => setTimeout(resolve, 500));
    }
    for (const [name, email] of [['staffA', 'staff-a@example.test'], ['staffB', 'staff-b@example.test'], ['student', 'review-student@example.test']]) {
        const login = await call('POST', '/api/auth/login', { body: { email, password: 'review-test-password' } });
        assert.equal(login.status, 200, `${name} login`);
        tokens[name] = login.data.token;
        assert.ok(tokens[name]);
    }
});

after(async () => {
    serverProcess?.kill();
    await pool?.end();
    await adminPool.query(`DROP DATABASE IF EXISTS "${testDatabase}" WITH (FORCE)`);
    await adminPool.end();
});

test('both staff accounts see full student details without individual grants, including unassigned appointments', async () => {
    for (const name of ['staffA', 'staffB']) {
        const list = await call('GET', '/api/admin/appointments', { token: tokens[name] });
        assert.equal(list.status, 200, name);
        const target = list.data.find(item => item.id === appointments.acceptByOther);
        assert.ok(target, `${name} should list the appointment assigned to Staff A's schedule`);
        assert.equal(target.student_email, 'review-student@example.test');
        assert.equal(target.contact_number, '555-0199');
        assert.equal(target.course, 'BSIT');
        assert.equal(target.reason, 'Needs review reason');
        assert.equal(target.can_view_sensitive_details, true);
    }
    // Medical history + documents readable by the non-assigned staff member, with audit entries.
    const history = await call('GET', `/api/admin/patient-records/${studentId}/history`, { token: tokens.staffB });
    assert.equal(history.status, 200);
    const docs = await call('GET', `/api/admin/patient-records/${studentId}/documents`, { token: tokens.staffB });
    assert.equal(docs.status, 200);
    assert.equal(docs.data.length, 1);
    const download = await fetch(`${base}/api/admin/patient-documents/${docs.data[0].id}/download`, {
        headers: { authorization: `Bearer ${tokens.staffB}` }
    });
    assert.equal(download.status, 200);
    assert.match(await download.text(), /^%PDF-review/);
    const { rows: audits } = await pool.query(
        `SELECT details FROM activity_logs WHERE actor_id=$1 AND action='clinical_record_read'`, [staffBId]);
    assert.ok(audits.length >= 2, 'staff medical-record reads should be audit-logged');
});

test('staff B can accept an unassigned pending appointment; status, history, and student notification are correct', async () => {
    const res = await patchStatus(appointments.acceptByOther, 'confirmed', undefined, tokens.staffB);
    assert.equal(res.status, 200);
    assert.equal(res.data.appointment.status, 'confirmed');

    const { rows: appt } = await pool.query('SELECT status FROM appointments WHERE id=$1', [appointments.acceptByOther]);
    assert.equal(appt[0].status, 'confirmed');
    const { rows: history } = await pool.query(
        `SELECT previous_status, new_status, actor_id, actor_role FROM appointment_status_history
         WHERE appointment_id=$1 AND new_status='confirmed'`, [appointments.acceptByOther]);
    assert.equal(history.length, 1);
    assert.equal(history[0].previous_status, 'pending');
    assert.equal(history[0].actor_id, staffBId);
    assert.equal(history[0].actor_role, 'admin');
    const { rows: notes } = await pool.query(
        `SELECT type, title FROM notifications WHERE appointment_id=$1 AND user_id=$2 ORDER BY id DESC LIMIT 1`,
        [appointments.acceptByOther, studentId]);
    assert.equal(notes[0].type, 'appointment_confirmed');
});

test('staff A can refuse with a required reason; history and student notification carry the reason', async () => {
    const noReason = await patchStatus(appointments.refuse, 'rejected', undefined, tokens.staffA);
    assert.equal(noReason.status, 400);

    const res = await patchStatus(appointments.refuse, 'rejected', 'Clinic is fully booked that day', tokens.staffA);
    assert.equal(res.status, 200);

    const { rows: appt } = await pool.query('SELECT status FROM appointments WHERE id=$1', [appointments.refuse]);
    assert.equal(appt[0].status, 'rejected');
    const { rows: history } = await pool.query(
        `SELECT actor_id, reason FROM appointment_status_history WHERE appointment_id=$1 AND new_status='rejected'`,
        [appointments.refuse]);
    assert.equal(history.length, 1);
    assert.equal(history[0].actor_id, staffAId);
    assert.equal(history[0].reason, 'Clinic is fully booked that day');
    const { rows: notes } = await pool.query(
        `SELECT message FROM notifications WHERE appointment_id=$1 AND type='appointment_rejected'`,
        [appointments.refuse]);
    assert.equal(notes.length, 1);
    assert.match(notes[0].message, /fully booked/);
});

test('duplicate and invalid transitions are rejected safely', async () => {
    const first = await patchStatus(appointments.duplicate, 'confirmed', undefined, tokens.staffA);
    assert.equal(first.status, 200);
    const again = await patchStatus(appointments.duplicate, 'confirmed', undefined, tokens.staffB);
    assert.equal(again.status, 409);
    const refuseConfirmed = await patchStatus(appointments.duplicate, 'rejected', 'Too late to refuse', tokens.staffB);
    assert.equal(refuseConfirmed.status, 409);
});

test('simultaneous accept attempts produce exactly one success', async () => {
    const [a, b] = await Promise.all([
        patchStatus(appointments.race, 'confirmed', undefined, tokens.staffA),
        patchStatus(appointments.race, 'confirmed', undefined, tokens.staffB)
    ]);
    assert.deepEqual([a.status, b.status].sort(), [200, 409]);
    const { rows } = await pool.query(
        `SELECT status FROM appointments WHERE id=$1`, [appointments.race]);
    assert.equal(rows[0].status, 'confirmed');
});

test('students cannot perform staff review actions', async () => {
    const list = await call('GET', '/api/admin/appointments', { token: tokens.student });
    assert.equal(list.status, 403);
    const action = await patchStatus(appointments.race, 'rejected', 'student attempt', tokens.student);
    assert.equal(action.status, 403);
});
