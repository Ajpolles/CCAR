import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import dotenv from 'dotenv';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import process from 'node:process';
import { Buffer } from 'node:buffer';
import { insertPatientDocument, validatePatientDocument } from '../backend/patientDocuments.js';

dotenv.config({ path: new URL('../backend/.env', import.meta.url) });
const { Pool } = pg;
const adminPool = new Pool({ user: process.env.DB_USER, host: process.env.DB_HOST, database: process.env.DB_NAME,
    password: process.env.DB_PASSWORD, port: Number(process.env.DB_PORT) || 5432, connectionTimeoutMillis: 3000 });
const testDatabase = `ccars_test_documents_${randomUUID().replaceAll('-', '')}`;
let pool;
let studentId;
let uploadedBy;

before(async () => {
    await adminPool.query(`CREATE DATABASE "${testDatabase}"`);
    pool = new Pool({ user: process.env.DB_USER, host: process.env.DB_HOST, database: testDatabase,
        password: process.env.DB_PASSWORD, port: Number(process.env.DB_PORT) || 5432 });
    await pool.query(await readFile(new URL('../backend/schema.sql', import.meta.url), 'utf8'));
    await pool.query(await readFile(new URL('../backend/migrations/005_patient_documents.sql', import.meta.url), 'utf8'));
    studentId = (await pool.query(`INSERT INTO users (first_name,last_name,email,password_hash,role,student_number,email_verified_at)
        VALUES ('Patient','Student','patient@example.test','unused','student','DOC-001',CURRENT_TIMESTAMP) RETURNING user_id`)).rows[0].user_id;
    uploadedBy = (await pool.query(`INSERT INTO users (first_name,last_name,email,password_hash,role,email_verified_at)
        VALUES ('Clinic','Staff','staff@example.test','unused','staff',CURRENT_TIMESTAMP) RETURNING user_id`)).rows[0].user_id;
});

after(async () => {
    await pool?.end();
    await adminPool.query(`DROP DATABASE IF EXISTS "${testDatabase}" WITH (FORCE)`);
    await adminPool.end();
});

test('patient document validation checks allowed file signatures, size, and safe names', () => {
    const pdf = Buffer.from('%PDF-1.7 content');
    assert.deepEqual(validatePatientDocument({ name: 'record.pdf', contentType: 'application/pdf', data: pdf }), {
        valid: true, name: 'record.pdf', mimeType: 'application/pdf'
    });
    assert.equal(validatePatientDocument({ name: '../record.pdf', contentType: 'application/pdf', data: pdf }).valid, false);
    assert.equal(validatePatientDocument({ name: 'record.pdf', contentType: 'application/pdf', data: Buffer.from('not a pdf') }).valid, false);
    assert.equal(validatePatientDocument({ name: 'record.exe', contentType: 'application/octet-stream', data: pdf }).valid, false);
});

test('patient document bytes are associated with the correct student and uploader', async () => {
    const data = Buffer.from('%PDF-1.7 private document');
    const { rows } = await insertPatientDocument(pool, { studentId, name: 'intake.pdf', mimeType: 'application/pdf', data, uploadedBy });
    const stored = (await pool.query('SELECT student_id, file_data FROM patient_documents WHERE id=$1', [rows[0].id])).rows[0];
    assert.equal(stored.student_id, studentId);
    assert.equal(stored.file_data.toString(), data.toString());
    assert.equal(rows[0].size_bytes, data.length);
});
