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
import { Buffer } from 'node:buffer';

dotenv.config({ path: new URL('../backend/.env', import.meta.url), quiet: true });
const { Pool } = pg;
const adminPool = new Pool({
    user: process.env.DB_USER, host: process.env.DB_HOST, database: process.env.DB_NAME,
    password: process.env.DB_PASSWORD, port: Number(process.env.DB_PORT) || 5432,
    connectionTimeoutMillis: 3000
});
const testDatabase = `ccars_test_booking_${randomUUID().replaceAll('-', '')}`;
const PORT = 5900 + Math.floor(Math.random() * 300);
const base = `http://127.0.0.1:${PORT}`;
const day = (offset) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
const DATE_A = day(7);
const DATE_B = day(8);
const DATE_EMPTY = day(9);
let pool;
let serverProcess;
let studentToken;
let staffToken;
let studentId;
let staffId;
let typeId;
let scheduleA;
let scheduleB;

const call = async (method, path, { token, body } = {}) => {
    const res = await fetch(`${base}${path}`, {
        method,
        headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {})
    });
    return { status: res.status, data: await res.json().catch(() => ({})) };
};
const slotsFor = (date, scheduleId) => call('GET',
    `/api/available-slots?date=${date}&appointment_type_id=${typeId}&schedule_id=${scheduleId}`, { token: studentToken });
let fallbackAck;
let dentistId;
let dentistSchedule;
let templatesByKey = {};
const book = (overrides = {}) => call('POST', '/api/appointments', {
    token: studentToken,
    body: {
        date: DATE_B, time: '13:00', reason: 'Persistent headache',
        schedule_id: scheduleB, appointment_type_id: typeId,
        additional_information: { urgency: 'urgent' },
        consent: { version: 1, acknowledged: true },
        profession_acknowledgment: fallbackAck,
        ...overrides
    }
});

before(async () => {
    await adminPool.query(`CREATE DATABASE "${testDatabase}"`);
    pool = new Pool({
        user: process.env.DB_USER, host: process.env.DB_HOST, database: testDatabase,
        password: process.env.DB_PASSWORD, port: Number(process.env.DB_PORT) || 5432
    });
    await pool.query(await readFile(new URL('../backend/schema.sql', import.meta.url), 'utf8'));

    const hash = await bcrypt.hash('booking-test-password', 10);
    staffId = (await pool.query(
        `INSERT INTO users (first_name,last_name,email,password_hash,role,position)
         VALUES ('Clinic','Doctor','booking-staff@example.test',$1,'admin','Doctor') RETURNING user_id`, [hash])).rows[0].user_id;
    studentId = (await pool.query(
        `INSERT INTO users (first_name,last_name,email,password_hash,role,student_number,course,year_level,section)
         VALUES ('Book','Student','booking-student@example.test',$1,'student','BOOK-001','BSIT','2','B') RETURNING user_id`, [hash])).rows[0].user_id;
    typeId = (await pool.query(
        `INSERT INTO appointment_types (name, description, duration_minutes, capacity_per_slot, requires_approval, is_active, created_by)
         VALUES ('General consultation','General clinic visit',30,1,TRUE,TRUE,$1) RETURNING id`, [staffId])).rows[0].id;
    scheduleA = (await pool.query(
        `INSERT INTO staff_schedules (user_id, available_date, start_time, end_time, is_available)
         VALUES ($1,$2,'08:00','10:00',TRUE) RETURNING id`, [staffId, DATE_A])).rows[0].id;
    scheduleB = (await pool.query(
        `INSERT INTO staff_schedules (user_id, available_date, start_time, end_time, is_available)
         VALUES ($1,$2,'13:00','15:00',TRUE) RETURNING id`, [staffId, DATE_B])).rows[0].id;
    dentistId = (await pool.query(
        `INSERT INTO users (first_name,last_name,email,password_hash,role,position)
         VALUES ('Dana','Dentist','booking-dentist@example.test',$1,'admin','Dentist') RETURNING user_id`, [hash])).rows[0].user_id;
    dentistSchedule = (await pool.query(
        `INSERT INTO staff_schedules (user_id, available_date, start_time, end_time, is_available)
         VALUES ($1,$2,'08:00','10:00',TRUE) RETURNING id`, [dentistId, DATE_A])).rows[0].id;

    serverProcess = spawn('node', ['backend/server.js'], {
        cwd: fileURLToPath(new URL('..', import.meta.url)),
        env: {
            ...process.env, PORT: String(PORT), DB_NAME: testDatabase,
            JWT_SECRET: 'student-booking-test-jwt-secret-long-enough',
            NOTIFICATION_EMAIL_ENABLED: 'false'
        },
        stdio: ['ignore', 'pipe', 'pipe']
    });
    for (let i = 0; i < 40; i++) {
        try { const r = await fetch(`${base}/api/health`); if (r.ok) break; } catch { /* starting */ }
        await new Promise(resolve => setTimeout(resolve, 500));
    }
    const studentLogin = await call('POST', '/api/auth/login', { body: { email: 'booking-student@example.test', password: 'booking-test-password' } });
    assert.equal(studentLogin.status, 200);
    studentToken = studentLogin.data.token;
    const staffLogin = await call('POST', '/api/auth/login', { body: { email: 'booking-staff@example.test', password: 'booking-test-password' } });
    assert.equal(staffLogin.status, 200);
    staffToken = staffLogin.data.token;
    const templatesRes = await call('GET', '/api/profession-disclaimers', { token: studentToken });
    assert.equal(templatesRes.status, 200);
    templatesByKey = Object.fromEntries(templatesRes.data.map(template => [template.profession_key, template]));
    assert.ok(templatesByKey.general, 'seeded fallback disclaimer');
    assert.ok(templatesByKey.Dentistry, 'seeded Dentistry disclaimer');
    fallbackAck = { version: templatesByKey.general.version, acknowledged: true };
});

after(async () => {
    serverProcess?.kill();
    await pool?.end();
    await adminPool.query(`DROP DATABASE IF EXISTS "${testDatabase}" WITH (FORCE)`);
    await adminPool.end();
});

test('available times refresh when the selected date changes', async () => {
    const a = await slotsFor(DATE_A, scheduleA);
    assert.equal(a.status, 200);
    assert.deepEqual(a.data.map(slot => slot.time), ['08:00', '08:30', '09:00', '09:30']);

    const b = await slotsFor(DATE_B, scheduleB);
    assert.equal(b.status, 200);
    assert.deepEqual(b.data.map(slot => slot.time), ['13:00', '13:30', '14:00', '14:30']);

    // A stale schedule from another date yields no slots for the new date.
    const stale = await slotsFor(DATE_B, scheduleA);
    assert.equal(stale.status, 200);
    assert.deepEqual(stale.data, []);

    // A date with no clinic schedule has no bookable slots (no lock, just empty).
    const empty = await call('GET', `/api/available-slots?date=${DATE_EMPTY}&appointment_type_id=${typeId}`, { token: studentToken });
    assert.equal(empty.status, 200);
    assert.deepEqual(empty.data, []);
});

test('student submits the chosen date/time and it reaches the backend as pending review', async () => {
    const res = await book();
    assert.equal(res.status, 201);
    assert.equal(res.data.appointment.status, 'pending', 'student requests must not be auto-confirmed');
    assert.equal(String(res.data.appointment.appointment_time).slice(0, 5), '13:00');
    assert.equal(res.data.appointment.schedule_id, scheduleB);
    const { rows: booked } = await pool.query(
        `SELECT appointment_date::text AS d, appointment_time::text AS t FROM appointments WHERE id=$1`,
        [res.data.appointment.id]);
    assert.equal(booked[0].d, DATE_B);
    assert.equal(booked[0].t.slice(0, 5), '13:00');

    const { rows: acks } = await pool.query(
        `SELECT policy_version FROM appointment_consent_acknowledgments WHERE appointment_id=$1`, [res.data.appointment.id]);
    assert.equal(acks.length, 1);
    assert.equal(acks[0].policy_version, 1);
    return res.data.appointment.id;
});

test('invalid and conflicting selections are rejected', async () => {
    const unaligned = await book({ time: '13:15' });
    assert.equal(unaligned.status, 400);

    const duplicate = await book();
    assert.equal(duplicate.status, 409);
});

test('staff acceptance confirms the appointment and notifies the student', async () => {
    const { rows } = await pool.query(
        `SELECT id FROM appointments WHERE user_id=$1 AND status='pending' ORDER BY id DESC LIMIT 1`, [studentId]);
    const appointmentId = rows[0].id;
    const accept = await call('PATCH', `/api/admin/appointments/${appointmentId}/status`, {
        token: staffToken, body: { status: 'confirmed' }
    });
    assert.equal(accept.status, 200);

    const mine = await call('GET', '/api/appointments', { token: studentToken });
    assert.equal(mine.status, 200);
    assert.equal(mine.data.find(item => item.id === appointmentId)?.status, 'confirmed');

    const notes = await call('GET', '/api/notifications?limit=10&offset=0', { token: studentToken });
    assert.equal(notes.status, 200);
    assert.ok(notes.data.notifications.some(item => item.type === 'appointment_confirmed' && item.appointment_id === appointmentId));
});

test('student can cancel a pending appointment', async () => {
    const booked = await book({ date: DATE_A, time: '08:00', schedule_id: scheduleA });
    assert.equal(booked.status, 201);
    const cancelled = await call('PATCH', `/api/appointments/${booked.data.appointment.id}/cancel`, { token: studentToken });
    assert.equal(cancelled.status, 200);
    const { rows } = await pool.query('SELECT status FROM appointments WHERE id=$1', [booked.data.appointment.id]);
    assert.equal(rows[0].status, 'cancelled');
});

test('student can upload a supporting document and staff can list/download it', async () => {
    const upload = await fetch(`${base}/api/student/documents`, {
        method: 'POST',
        headers: { authorization: `Bearer ${studentToken}`, 'content-type': 'application/pdf', 'x-document-name': encodeURIComponent('intake-form.pdf') },
        body: Buffer.from('%PDF-student-intake')
    });
    assert.equal(upload.status, 201);
    const doc = await upload.json();
    assert.equal(doc.file_name, 'intake-form.pdf');
    assert.equal(doc.student_id, studentId);

    const invalid = await fetch(`${base}/api/student/documents`, {
        method: 'POST',
        headers: { authorization: `Bearer ${studentToken}`, 'content-type': 'text/plain', 'x-document-name': encodeURIComponent('notes.txt') },
        body: Buffer.from('not a document')
    });
    assert.equal(invalid.status, 400);

    const listed = await call('GET', `/api/admin/patient-records/${studentId}/documents`, { token: staffToken });
    assert.equal(listed.status, 200);
    assert.ok(listed.data.some(item => item.id === doc.id));

    const download = await fetch(`${base}/api/admin/patient-documents/${doc.id}/download`, {
        headers: { authorization: `Bearer ${staffToken}` }
    });
    assert.equal(download.status, 200);
    assert.match(await download.text(), /^%PDF-student-intake/);

    // Students cannot use the staff document endpoints.
    const asStudent = await call('GET', `/api/admin/patient-records/${studentId}/documents`, { token: studentToken });
    assert.equal(asStudent.status, 403);
});

test('staff can view the consent snapshot; students cannot', async () => {
    const { rows } = await pool.query('SELECT id FROM appointments WHERE user_id=$1 ORDER BY id LIMIT 1', [studentId]);
    const appointmentId = rows[0].id;
    const asStaff = await call('GET', `/api/admin/appointments/${appointmentId}/consent`, { token: staffToken });
    assert.equal(asStaff.status, 200);
    assert.equal(asStaff.data.acknowledged, true);
    assert.equal(asStaff.data.policy_version, 1);
    const asStudent = await call('GET', `/api/admin/appointments/${appointmentId}/consent`, { token: studentToken });
    assert.equal(asStudent.status, 403);
});

test('staff cancellation requires a recorded reason', async () => {
    const booked = await book({ date: DATE_A, time: '08:30', schedule_id: scheduleA });
    assert.equal(booked.status, 201);
    const id = booked.data.appointment.id;

    const noReason = await call('PATCH', `/api/admin/appointments/${id}/status`, { token: staffToken, body: { status: 'cancelled' } });
    assert.equal(noReason.status, 400);

    const cancelled = await call('PATCH', `/api/admin/appointments/${id}/status`, {
        token: staffToken, body: { status: 'cancelled', reason: 'Clinic closed that afternoon' }
    });
    assert.equal(cancelled.status, 200);
    const { rows } = await pool.query(
        `SELECT reason FROM appointment_status_history WHERE appointment_id=$1 AND new_status='cancelled'`, [id]);
    assert.equal(rows[0].reason, 'Clinic closed that afternoon');
    const { rows: notes } = await pool.query(
        `SELECT message FROM notifications WHERE appointment_id=$1 AND type='appointment_cancelled'`, [id]);
    assert.ok(notes.length >= 1 && /Clinic closed/.test(notes[0].message));
});

test('dentist booking requires the dental disclaimer and snapshots it', async () => {
    const withoutAck = await book({ date: DATE_A, time: '09:00', schedule_id: dentistSchedule, profession_acknowledgment: undefined });
    assert.equal(withoutAck.status, 400);
    assert.match(withoutAck.data.error, /Dental Consultation Disclaimer/);

    const dentalAck = { version: templatesByKey.Dentistry.version, acknowledged: true };
    const booked = await book({ date: DATE_A, time: '09:00', schedule_id: dentistSchedule, profession_acknowledgment: dentalAck });
    assert.equal(booked.status, 201);
    const { rows } = await pool.query(
        `SELECT additional_information FROM appointments WHERE id=$1`, [booked.data.appointment.id]);
    assert.equal(rows[0].additional_information.profession_key, 'Dentistry');
    assert.equal(rows[0].additional_information.profession_disclaimer_title, 'Dental Consultation Disclaimer');
    assert.match(rows[0].additional_information.profession_disclaimer_text, /oral health/);

    // Only the dentist (own profession) or a Super Admin may edit Dentistry.
    const dentistLogin = await call('POST', '/api/auth/login', { body: { email: 'booking-dentist@example.test', password: 'booking-test-password' } });
    assert.equal(dentistLogin.status, 200);
    const dentistToken = dentistLogin.data.token;

    const wrongProfession = await call('PUT', '/api/admin/profession-disclaimers/General Medicine', {
        token: dentistToken, body: { content: 'Dentist should not edit this.' }
    });
    assert.equal(wrongProfession.status, 403);

    const otherStaff = await call('PUT', '/api/admin/profession-disclaimers/Dentistry', {
        token: staffToken, body: { content: 'Unrelated staff attempt.' }
    });
    assert.equal(otherStaff.status, 403);

    const updated = await call('PUT', '/api/admin/profession-disclaimers/Dentistry', {
        token: dentistToken, body: { content: 'Updated dental disclaimer text for version two.' }
    });
    assert.equal(updated.status, 200);
    assert.equal(updated.data.version, templatesByKey.Dentistry.version + 1);
    const { rows: after } = await pool.query(
        `SELECT additional_information FROM appointments WHERE id=$1`, [booked.data.appointment.id]);
    assert.match(after[0].additional_information.profession_disclaimer_text, /oral health/);
    assert.equal(after[0].additional_information.profession_disclaimer_version, String(templatesByKey.Dentistry.version));

    // Students cannot manage disclaimer templates.
    const asStudent = await call('PUT', '/api/admin/profession-disclaimers/Dentistry', {
        token: studentToken, body: { content: 'Student attempt' }
    });
    assert.equal(asStudent.status, 403);
});
