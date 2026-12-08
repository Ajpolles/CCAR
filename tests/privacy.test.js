import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import dotenv from 'dotenv';
import { randomUUID } from 'node:crypto';
import process from 'node:process';
import * as clinicalPrivacy from '../backend/clinicalPrivacy.js';
const { auditClinicalRecordRead } = clinicalPrivacy;

dotenv.config({ path: new URL('../backend/.env', import.meta.url) });
const { Pool } = pg;
const adminPool = new Pool({
    user: process.env.DB_USER, host: process.env.DB_HOST, database: process.env.DB_NAME,
    password: process.env.DB_PASSWORD, port: Number(process.env.DB_PORT) || 5432,
    connectionTimeoutMillis: 3000
});
const testDatabase = `ccars_test_privacy_${randomUUID().replaceAll('-', '')}`;
let pool;
let clinicStaffId;

before(async () => {
    await adminPool.query(`CREATE DATABASE "${testDatabase}"`);
    pool = new Pool({
        user: process.env.DB_USER, host: process.env.DB_HOST, database: testDatabase,
        password: process.env.DB_PASSWORD, port: Number(process.env.DB_PORT) || 5432
    });
    await pool.query(await (await import('node:fs/promises')).readFile(new URL('../backend/schema.sql', import.meta.url), 'utf8'));
    const staff = await pool.query(
        `INSERT INTO users (first_name, last_name, email, password_hash, role, email_verified_at)
         VALUES ('Clinic', 'Staff', 'staff@example.test', 'unused', 'staff', CURRENT_TIMESTAMP) RETURNING user_id`
    );
    clinicStaffId = staff.rows[0].user_id;
    const student = await pool.query(
        `INSERT INTO users (first_name, last_name, email, password_hash, role, student_number, contact_number, email_verified_at)
         VALUES ('Private', 'Student', 'student@example.test', 'unused', 'student', 'PRIV-001', '555-0100', CURRENT_TIMESTAMP)
         RETURNING user_id`
    );
    await pool.query(
        `INSERT INTO appointments (reference_number, user_id, appointment_date, appointment_time, reason, additional_information)
         VALUES ('CCAR-PRIVACY-001', $1, CURRENT_DATE, '10:00', 'Sensitive consultation reason', '{"symptom":"private value"}')`,
        [student.rows[0].user_id]
    );
});

after(async () => {
    await pool?.end();
    await adminPool.query(`DROP DATABASE IF EXISTS "${testDatabase}" WITH (FORCE)`);
    await adminPool.end();
});

test('every clinic staff member can view unassigned appointment and student details without a per-user grant', async () => {
    assert.equal(typeof clinicalPrivacy.getStaffAppointments, 'function');
    const appointments = await clinicalPrivacy.getStaffAppointments(pool);
    assert.equal(appointments[0].can_view_sensitive_details, true);
    assert.equal(appointments[0].student_email, 'student@example.test');
    assert.equal(appointments[0].contact_number, '555-0100');
    assert.equal(appointments[0].reason, 'Sensitive consultation reason');
    assert.deepEqual(appointments[0].additional_information, { symptom: 'private value' });
});

test('clinical record reads create an audit entry without logging the record contents', async () => {
    await auditClinicalRecordRead(pool, {
        actorId: clinicStaffId,
        actorRole: 'staff',
        resource: 'patient_records.list',
        subjectType: 'patient_record',
        subjectIds: [14, 15]
    });
    const { rows } = await pool.query(
        `SELECT action, details FROM activity_logs WHERE actor_id=$1 AND action='clinical_record_read'`,
        [clinicStaffId]
    );
    assert.equal(rows.length, 1);
    assert.equal(rows[0].details.resource, 'patient_records.list');
    assert.deepEqual(rows[0].details.subject_ids, [14, 15]);
    assert.equal(JSON.stringify(rows[0].details).includes('Sensitive consultation reason'), false);
});
