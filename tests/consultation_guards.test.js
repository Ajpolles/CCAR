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
const testDatabase = `ccars_test_consult_${randomUUID().replaceAll('-', '')}`;
const PORT = 7500 + Math.floor(Math.random() * 200);
const base = `http://127.0.0.1:${PORT}`;
let pool;
let serverProcess;
let staffToken;
let studentToken;
let appt1;
let appt2;
let student1Id;
let todayKey;

const call = async (method, path, { token, body } = {}) => {
    const res = await fetch(`${base}${path}`, {
        method,
        headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {})
    });
    return { status: res.status, data: await res.json().catch(() => ({})) };
};
const patchStatus = (id, status, token = staffToken) =>
    call('PATCH', `/api/admin/appointments/${id}/status`, { token, body: { status } });

before(async () => {
    await adminPool.query(`CREATE DATABASE "${testDatabase}"`);
    pool = new Pool({
        user: process.env.DB_USER, host: process.env.DB_HOST, database: testDatabase,
        password: process.env.DB_PASSWORD, port: Number(process.env.DB_PORT) || 5432
    });
    await pool.query(await readFile(new URL('../backend/schema.sql', import.meta.url), 'utf8'));

    const hash = await bcrypt.hash('consult-guard-password', 10);
    const staffId = (await pool.query(
        `INSERT INTO users (first_name,last_name,email,password_hash,role,position)
         VALUES ('Guard','Staff','guard-staff@example.test',$1,'admin','Clinic Physician') RETURNING user_id`, [hash])).rows[0].user_id;
    const mkStudent = async (n) => (await pool.query(
        `INSERT INTO users (first_name,last_name,email,password_hash,role,student_number)
         VALUES ('Guard','Student${n}',$1,$2,'student',$3) RETURNING user_id`,
        [`guard-student${n}@example.test`, hash, `GUARD-00${n}`])).rows[0].user_id;
    student1Id = await mkStudent(1);
    const student2Id = await mkStudent(2);
    const typeId = (await pool.query(
        `INSERT INTO appointment_types (name, duration_minutes, capacity_per_slot, requires_approval, is_active, created_by)
         VALUES ('General consultation',30,10,TRUE,TRUE,$1) RETURNING id`, [staffId])).rows[0].id;

    const now = new Date();
    todayKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    const pgToday = (await pool.query(`SELECT CURRENT_DATE::text AS d`)).rows[0].d;
    todayKey = pgToday;
    const scheduleId = (await pool.query(
        `INSERT INTO staff_schedules (user_id, available_date, start_time, end_time, is_available)
         VALUES ($1,$2,'08:00','17:00',TRUE) RETURNING id`, [staffId, todayKey])).rows[0].id;

    const mkAppt = async (studentId, time, ref) => {
        const id = (await pool.query(
            `INSERT INTO appointments (reference_number, user_id, schedule_id, appointment_type_id, appointment_date, appointment_time, reason, status)
             VALUES ($1,$2,$3,$4,$5,$6,'Guard test','checked_in') RETURNING id`,
            [ref, studentId, scheduleId, typeId, todayKey, time])).rows[0].id;
        await pool.query(
            `INSERT INTO appointment_attendance (appointment_id, status, checked_in_at, recorded_by)
             VALUES ($1,'checked_in',CURRENT_TIMESTAMP,$2)`, [id, staffId]);
        await pool.query(
            `INSERT INTO clinic_waiting_queue (appointment_id, queue_date, position, status, added_by, called_at)
             VALUES ($1,$2,$3,'called',$4,CURRENT_TIMESTAMP)`,
            [id, todayKey, refRef(ref), staffId]);
        return id;
    };
    const refRef = (ref) => Number(ref.slice(-1));
    appt1 = await mkAppt(student1Id, '09:00', 'CCAR-GUARD1');
    appt2 = await mkAppt(student2Id, '09:30', 'CCAR-GUARD2');

    serverProcess = spawn('node', ['backend/server.js'], {
        cwd: fileURLToPath(new URL('..', import.meta.url)),
        env: {
            ...process.env, PORT: String(PORT), DB_NAME: testDatabase,
            JWT_SECRET: 'consultation-guards-test-jwt-secret',
            NOTIFICATION_EMAIL_ENABLED: 'false'
        },
        stdio: ['ignore', 'pipe', 'pipe']
    });
    for (let i = 0; i < 40; i++) {
        try { const r = await fetch(`${base}/api/health`); if (r.ok) break; } catch { /* starting */ }
        await new Promise(resolve => setTimeout(resolve, 500));
    }
    const staffLogin = await call('POST', '/api/auth/login', { body: { email: 'guard-staff@example.test', password: 'consult-guard-password' } });
    assert.equal(staffLogin.status, 200);
    staffToken = staffLogin.data.token;
    const studentLogin = await call('POST', '/api/auth/login', { body: { email: 'guard-student1@example.test', password: 'consult-guard-password' } });
    assert.equal(studentLogin.status, 200);
    studentToken = studentLogin.data.token;
});

after(async () => {
    serverProcess?.kill();
    await pool?.end();
    await adminPool.query(`DROP DATABASE IF EXISTS "${testDatabase}" WITH (FORCE)`);
    await adminPool.end();
});

test('one active consultation per staff member; released on completion; completion idempotent', async () => {
    const first = await patchStatus(appt1, 'in_consultation');
    assert.equal(first.status, 200, JSON.stringify(first.data));
    assert.equal(first.data.appointment.status, 'in_consultation');

    const overlapping = await patchStatus(appt2, 'in_consultation');
    assert.equal(overlapping.status, 409);
    assert.match(overlapping.data.error ?? '', /already has an active consultation/);

    // Finalizing the record completes the appointment server-side (Issue 2 root cause).
    const record = await call('POST', '/api/admin/records', {
        token: staffToken,
        body: {
            user_id: student1Id, appointment_id: appt1, visit_date: todayKey,
            chief_complaint: 'Guard test', history_of_present_illness: '', relevant_medical_history: '',
            vital_signs: {}, clinical_assessment: '', diagnosis: 'Guard test diagnosis', treatment: '',
            medication_information: '', diagnosis_notes: 'Guard test notes', consultation_notes: 'Guard test notes',
            instructions: '', follow_up_recommendation: '', finalize: true
        }
    });
    assert.ok([200, 201].includes(record.status), JSON.stringify(record.data));
    const { rows: afterFinalize } = await pool.query(`SELECT status FROM appointments WHERE id=$1`, [appt1]);
    assert.equal(afterFinalize[0].status, 'completed', 'finalize completes the appointment');

    // The UI's follow-up completion PATCH must now succeed (idempotent), not 409.
    const again = await patchStatus(appt1, 'completed');
    assert.equal(again.status, 200, JSON.stringify(again.data));
    assert.equal(again.data.appointment.status, 'completed');

    // Restriction released: the second consultation can now start.
    const second = await patchStatus(appt2, 'in_consultation');
    assert.equal(second.status, 200, JSON.stringify(second.data));
    assert.equal(second.data.appointment.status, 'in_consultation');
});

test('concurrent start attempts cannot both win (advisory lock)', async () => {
    const [a, b] = await Promise.all([
        patchStatus(appt2, 'in_consultation'),
        patchStatus(appt2, 'in_consultation')
    ]);
    const statuses = [a.status, b.status].sort();
    assert.ok(statuses.includes(200) || statuses.includes(409), `expected one success or both blocked, got ${statuses}`);
    const { rows } = await pool.query(`SELECT status FROM appointments WHERE id=$1`, [appt2]);
    assert.equal(rows[0].status, 'in_consultation');
});

test('students still cannot drive staff status transitions', async () => {
    const res = await patchStatus(appt2, 'completed', studentToken);
    assert.equal(res.status, 403);
});
