import test from 'node:test';
import { before, after } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import dotenv from 'dotenv';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import process from 'node:process';
import { persistConsentAcknowledgment, validateConsentAcknowledgment } from '../backend/appointmentConsent.js';

dotenv.config({ path: new URL('../backend/.env', import.meta.url) });
const { Pool } = pg;
const adminPool = new Pool({
    user: process.env.DB_USER, host: process.env.DB_HOST, database: process.env.DB_NAME,
    password: process.env.DB_PASSWORD, port: Number(process.env.DB_PORT) || 5432, connectionTimeoutMillis: 3000
});
const testDatabase = `ccars_test_consent_${randomUUID().replaceAll('-', '')}`;
let pool;

const policy = {
    version: 3,
    disclaimer_text: 'Review the clinic appointment terms.',
    required_documents: ['Student ID', 'Health intake form'],
    require_signature: true
};

test('consent requires the current version, acknowledgment, and matching signature', () => {
    assert.deepEqual(validateConsentAcknowledgment(policy, {
        version: 3, acknowledged: true, signature_name: 'Alex Student'
    }, 'Alex Student'), { valid: true });
    assert.equal(validateConsentAcknowledgment(policy, {
        version: 2, acknowledged: true, signature_name: 'Alex Student'
    }, 'Alex Student').valid, false);
    assert.equal(validateConsentAcknowledgment(policy, {
        version: 3, acknowledged: false, signature_name: 'Alex Student'
    }, 'Alex Student').valid, false);
    assert.equal(validateConsentAcknowledgment(policy, {
        version: 3, acknowledged: true, signature_name: 'Someone Else'
    }, 'Alex Student').valid, false);
});

test('consent settings are required and signature can be optional by policy', () => {
    assert.equal(validateConsentAcknowledgment(null, {}, 'Alex Student').valid, false);
    assert.deepEqual(validateConsentAcknowledgment({ ...policy, require_signature: false }, {
        version: 3, acknowledged: true
    }, 'Alex Student'), { valid: true });
});

before(async () => {
    await adminPool.query(`CREATE DATABASE "${testDatabase}"`);
    pool = new Pool({
        user: process.env.DB_USER, host: process.env.DB_HOST, database: testDatabase,
        password: process.env.DB_PASSWORD, port: Number(process.env.DB_PORT) || 5432
    });
    await pool.query(await readFile(new URL('../backend/schema.sql', import.meta.url), 'utf8'));
    await pool.query(await readFile(new URL('../backend/migrations/002_appointment_consent.sql', import.meta.url), 'utf8'));
});

after(async () => {
    await pool?.end();
    await adminPool.query(`DROP DATABASE IF EXISTS "${testDatabase}" WITH (FORCE)`);
    await adminPool.end();
});

test('migration seeds consent policy and acknowledgment keeps an immutable appointment snapshot', async () => {
    const student = await pool.query(
        `INSERT INTO users (first_name, last_name, email, password_hash, role, student_number, email_verified_at)
         VALUES ('Alex', 'Student', 'alex@example.test', 'unused', 'student', 'CONSENT-001', CURRENT_TIMESTAMP) RETURNING user_id`
    );
    const appointment = await pool.query(
        `INSERT INTO appointments (reference_number, user_id, appointment_date, appointment_time, reason)
         VALUES ('CCAR-CONSENT-001', $1, CURRENT_DATE, '11:00', 'Consult') RETURNING id`, [student.rows[0].user_id]
    );
    await pool.query('UPDATE clinic_appointment_consent_policy SET require_signature=TRUE WHERE id=1');
    const current = (await pool.query('SELECT * FROM clinic_appointment_consent_policy WHERE id=1')).rows[0];
    await persistConsentAcknowledgment(pool, {
        appointmentId: appointment.rows[0].id, userId: student.rows[0].user_id, policy: current,
        acknowledgment: { signature_name: 'Alex Student' }
    });
    await pool.query("UPDATE clinic_appointment_consent_policy SET disclaimer_text='New version', version=version+1 WHERE id=1");
    const acknowledgment = (await pool.query('SELECT * FROM appointment_consent_acknowledgments WHERE appointment_id=$1', [appointment.rows[0].id])).rows[0];
    assert.equal(acknowledgment.disclaimer_snapshot, current.disclaimer_text);
    assert.equal(acknowledgment.policy_version, current.version);
    assert.equal(acknowledgment.signature_name, 'Alex Student');
});
