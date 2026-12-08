import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import process from 'node:process';
import dotenv from 'dotenv';
import pg from 'pg';
import jwt from 'jsonwebtoken';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '..');
dotenv.config({ path: resolve(repoRoot, 'backend/.env') });
const { Pool } = pg;
const adminPool = new Pool({ user: process.env.DB_USER, host: process.env.DB_HOST, database: process.env.DB_NAME,
    password: process.env.DB_PASSWORD, port: Number(process.env.DB_PORT) || 5432, connectionTimeoutMillis: 3000 });
const testDatabase = `ccars_test_staff_appt_${process.pid}_${Date.now()}`;
let testPool;
let appProcess;
let appUrl;
let jwtSecret;
let staffId;
let staffTwoId;
let superAdminId;
let studentOneId;
let studentTwoId;
let unverifiedStudentId;
let appointmentTypeId;
let alternateTypeId;
let scheduleId;
let alternateScheduleId;
let appointmentDate;

const createTestServer = async () => new Promise((resolvePromise, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
        const { port } = server.address();
        server.close(error => error ? reject(error) : resolvePromise(port));
    });
});

const api = async (path, role, userId, { method = 'GET', body } = {}) => {
    const token = jwt.sign({ user_id: userId, role }, jwtSecret, { expiresIn: '5m' });
    const response = await fetch(`${appUrl}${path}`, {
        method,
        headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {})
    });
    return { response, data: await response.json() };
};

const waitForApi = async () => {
    for (let attempt = 0; attempt < 100; attempt += 1) {
        if (appProcess.exitCode !== null) throw new Error('Test API server exited before becoming ready');
        try {
            const response = await fetch(`${appUrl}/api/admin/appointments`);
            if (response.status === 401) return;
        } catch { /* Server is still starting. */ }
        await new Promise(resolvePromise => setTimeout(resolvePromise, 150));
    }
    throw new Error('Test API server did not start in time');
};

test('Staff appointment management API supports the complete clinic workflow and enforces roles', async t => {
    await adminPool.query(`CREATE DATABASE "${testDatabase}"`);
    t.after(async () => {
        if (appProcess && appProcess.exitCode === null) {
            await new Promise(resolvePromise => {
                appProcess.once('exit', resolvePromise);
                appProcess.kill();
            });
        }
        await testPool?.end();
        await adminPool.query(`DROP DATABASE IF EXISTS "${testDatabase}" WITH (FORCE)`);
        await adminPool.end();
    });
    testPool = new Pool({ user: process.env.DB_USER, host: process.env.DB_HOST, database: testDatabase,
        password: process.env.DB_PASSWORD, port: Number(process.env.DB_PORT) || 5432 });
    await testPool.query(await readFile(resolve(repoRoot, 'backend/schema.sql'), 'utf8'));
    const staff = await testPool.query(`INSERT INTO users(first_name,last_name,email,password_hash,role,email_verified_at)
        VALUES ('First','Staff','first.staff@example.test','test','staff',CURRENT_TIMESTAMP) RETURNING user_id`);
    staffId = staff.rows[0].user_id;
    const staffTwo = await testPool.query(`INSERT INTO users(first_name,last_name,email,password_hash,role,email_verified_at)
        VALUES ('Second','Staff','second.staff@example.test','test','staff',CURRENT_TIMESTAMP) RETURNING user_id`);
    staffTwoId = staffTwo.rows[0].user_id;
    const superAdmin = await testPool.query(`INSERT INTO users(first_name,last_name,email,password_hash,role,email_verified_at)
        VALUES ('System','Admin','root@example.test','test','super_admin',CURRENT_TIMESTAMP) RETURNING user_id`);
    superAdminId = superAdmin.rows[0].user_id;
    const studentOne = await testPool.query(`INSERT INTO users(first_name,last_name,email,password_hash,role,student_number,email_verified_at)
        VALUES ('Student','One','student.one@example.test','test','student','S-1001',CURRENT_TIMESTAMP) RETURNING user_id`);
    studentOneId = studentOne.rows[0].user_id;
    const studentTwo = await testPool.query(`INSERT INTO users(first_name,last_name,email,password_hash,role,student_number,email_verified_at)
        VALUES ('Student','Two','student.two@example.test','test','student','S-1002',CURRENT_TIMESTAMP) RETURNING user_id`);
    studentTwoId = studentTwo.rows[0].user_id;
    const unverifiedStudent = await testPool.query(`INSERT INTO users(first_name,last_name,email,password_hash,role,student_number)
        VALUES ('Student','Pending','student.pending@example.test','test','student','S-1003') RETURNING user_id`);
    unverifiedStudentId = unverifiedStudent.rows[0].user_id;
    await testPool.query(`UPDATE clinic_appointment_consent_policy SET require_signature=TRUE, required_documents='["Student ID"]'::jsonb WHERE id=1`);
    const type = await testPool.query(`INSERT INTO appointment_types(name,duration_minutes,requires_approval,required_information,is_active)
        VALUES ('Staff workflow 30',30,TRUE,'["visit details"]'::jsonb,TRUE) RETURNING id`);
    appointmentTypeId = type.rows[0].id;
    const type2 = await testPool.query(`INSERT INTO appointment_types(name,duration_minutes,requires_approval,required_information,is_active)
        VALUES ('Staff workflow 60',60,TRUE,'["care plan"]'::jsonb,TRUE) RETURNING id`);
    alternateTypeId = type2.rows[0].id;
    const date = new Date();
    date.setUTCDate(date.getUTCDate() + 7);
    appointmentDate = date.toISOString().slice(0, 10);
    const schedule = await testPool.query(`INSERT INTO staff_schedules(user_id,available_date,start_time,end_time)
        VALUES ($1,$3::date,'09:00','12:00'),($2,$3::date,'09:00','12:00') RETURNING id,user_id`, [staffId, staffTwoId, appointmentDate]);
    scheduleId = schedule.rows.find(row => row.user_id === staffId).id;
    alternateScheduleId = schedule.rows.find(row => row.user_id === staffTwoId).id;

    const port = await createTestServer();
    appUrl = `http://127.0.0.1:${port}`;
    jwtSecret = process.env.JWT_SECRET;
    assert.ok(jwtSecret, 'JWT_SECRET must be available to run the isolated API tests');
    appProcess = spawn(process.execPath, ['backend/server.js'], {
        cwd: repoRoot,
        env: { ...process.env, DB_NAME: testDatabase, PORT: String(port) },
        stdio: 'ignore'
    });
    await waitForApi();

    for (const [role, userId] of [['student', studentOneId], ['super_admin', superAdminId]]) {
        const forbidden = await api('/api/admin/appointments', role, userId);
        assert.equal(forbidden.response.status, 403, `${role} must not access Staff appointment management`);
        const cannotCreate = await api('/api/admin/appointments', role, userId, { method: 'POST', body: {} });
        assert.equal(cannotCreate.response.status, 403, `${role} must not create appointments through Staff API`);
    }

    const baseConsent = { version: 1, acknowledged: true, signature_name: 'Student One' };
    const booking = { user_id: studentOneId, date: appointmentDate, time: '09:00', reason: 'Student request',
        schedule_id: scheduleId, appointment_type_id: appointmentTypeId, additional_information: { 'visit details': 'Consultation' }, consent: baseConsent };
    const bypass = await api('/api/admin/appointments', 'staff', staffId, { method: 'POST', body: { ...booking, consent: { ...baseConsent, acknowledged: false } } });
    assert.equal(bypass.response.status, 400, 'missing consent must not create an appointment');
    const unverified = await api('/api/admin/appointments', 'staff', staffId, { method: 'POST', body: { ...booking, user_id: unverifiedStudentId, consent: { ...baseConsent, signature_name: 'Student Pending' } } });
    assert.equal(unverified.response.status, 409, 'an unverified student cannot be booked by Staff');
    const missingTypeInformation = await api('/api/admin/appointments', 'staff', staffId,
        { method: 'POST', body: { ...booking, additional_information: {} } });
    assert.equal(missingTypeInformation.response.status, 400, 'appointment type information is validated server-side');
    const created = await api('/api/admin/appointments', 'staff', staffId, { method: 'POST', body: booking });
    assert.equal(created.response.status, 201, created.data.error);
    const appointmentId = created.data.appointment.id;
    const creationHistory = await testPool.query('SELECT actor_id,actor_role FROM appointment_status_history WHERE appointment_id=$1', [appointmentId]);
    assert.equal(creationHistory.rows[0].actor_id, staffId);
    assert.equal(creationHistory.rows[0].actor_role, 'staff');
    const ack = await testPool.query('SELECT user_id,signature_name FROM appointment_consent_acknowledgments WHERE appointment_id=$1', [appointmentId]);
    assert.equal(ack.rows[0].user_id, studentOneId);
    assert.equal(ack.rows[0].signature_name, 'Student One');

    const crossStudentList = await api('/api/admin/appointments', 'staff', staffTwoId);
    assert.equal(crossStudentList.response.status, 200);
    assert.ok(crossStudentList.data.some(item => item.id === appointmentId), 'any Staff account can access clinic appointments');

    const confirmed = await api(`/api/admin/appointments/${appointmentId}/status`, 'staff', staffTwoId,
        { method: 'PATCH', body: { status: 'confirmed' } });
    assert.equal(confirmed.response.status, 200, confirmed.data.error);
    const checkedIn = await api(`/api/admin/appointments/${appointmentId}/attendance`, 'staff', staffTwoId,
        { method: 'PUT', body: { status: 'checked_in' } });
    assert.equal(checkedIn.response.status, 200, checkedIn.data.error);
    assert.ok(checkedIn.data.queue_entry, 'checking in adds the appointment to the waiting queue');
    const called = await api(`/api/admin/waiting-queue/${checkedIn.data.queue_entry.id}/status`, 'staff', staffTwoId,
        { method: 'PATCH', body: { status: 'called' } });
    assert.equal(called.response.status, 200, called.data.error);
    const consultation = await api(`/api/admin/appointments/${appointmentId}/status`, 'staff', staffTwoId,
        { method: 'PATCH', body: { status: 'in_consultation' } });
    assert.equal(consultation.response.status, 200, consultation.data.error);
    const record = await api('/api/admin/records', 'staff', staffTwoId, { method: 'POST', body: {
        user_id: studentOneId, appointment_id: appointmentId, visit_date: appointmentDate,
        consultation_notes: 'Consultation documented', instructions: 'Follow the care plan',
        follow_up_recommendation: 'Return if symptoms continue', vital_signs: {}, finalize: true
    } });
    assert.equal(record.response.status, 201, record.data.error);
    const history = await api(`/api/admin/appointments/${appointmentId}/history`, 'staff', staffId);
    assert.equal(history.response.status, 200);
    assert.ok(history.data.some(event => event.new_status === 'completed' && event.actor_id === staffTwoId), 'completion history must identify the Staff actor');

    const secondBooking = { ...booking, user_id: studentTwoId, time: '11:00', reason: 'Reschedule workflow',
        appointment_type_id: appointmentTypeId, consent: { ...baseConsent, signature_name: 'Student Two' } };
    const second = await api('/api/admin/appointments', 'staff', staffId, { method: 'POST', body: secondBooking });
    assert.equal(second.response.status, 201, second.data.error);
    const missingRescheduleInfo = await api(`/api/admin/appointments/${second.data.appointment.id}/reschedule`, 'staff', staffTwoId,
        { method: 'PATCH', body: { appointment_date: appointmentDate, appointment_time: '10:00',
            appointment_type_id: alternateTypeId, schedule_id: alternateScheduleId } });
    assert.equal(missingRescheduleInfo.response.status, 400, 'new type requirements must be validated during rescheduling');
    const moved = await api(`/api/admin/appointments/${second.data.appointment.id}/reschedule`, 'staff', staffTwoId,
        { method: 'PATCH', body: { appointment_date: appointmentDate, appointment_time: '10:00',
            appointment_type_id: alternateTypeId, schedule_id: alternateScheduleId, additional_information: { 'care plan': 'Student-provided details' } } });
    assert.equal(moved.response.status, 200, moved.data.error);
    assert.equal(moved.data.appointment.appointment_type_id, alternateTypeId);
    assert.equal(Number(moved.data.appointment.schedule_id), alternateScheduleId);
    const rescheduleHistory = await testPool.query(`SELECT actor_id,metadata FROM appointment_status_history
        WHERE appointment_id=$1 AND event_type='rescheduled'`, [second.data.appointment.id]);
    assert.equal(rescheduleHistory.rows[0].actor_id, staffTwoId);
    assert.equal(rescheduleHistory.rows[0].metadata.to_schedule_id, alternateScheduleId);
    assert.equal(rescheduleHistory.rows[0].metadata.to_appointment_type_id, alternateTypeId);
    const rescheduleNotification = await testPool.query(`SELECT type,message FROM notifications WHERE appointment_id=$1 AND type='appointment_rescheduled'`, [second.data.appointment.id]);
    assert.equal(rescheduleNotification.rows[0].type, 'appointment_rescheduled');
    assert.match(rescheduleNotification.rows[0].message, /Second Staff/);

    const rejected = await api(`/api/admin/appointments/${second.data.appointment.id}/status`, 'staff', staffId,
        { method: 'PATCH', body: { status: 'rejected' } });
    assert.equal(rejected.response.status, 400, 'rejecting requires a reason');
    const rejection = await api(`/api/admin/appointments/${second.data.appointment.id}/status`, 'staff', staffId,
        { method: 'PATCH', body: { status: 'rejected', reason: 'Clinic capacity changed' } });
    assert.equal(rejection.response.status, 200, rejection.data.error);

    const thirdBooking = { ...booking, user_id: studentTwoId, time: '09:00', reason: 'Cancellation workflow',
        consent: { ...baseConsent, signature_name: 'Student Two' } };
    const third = await api('/api/admin/appointments', 'staff', staffId, { method: 'POST', body: thirdBooking });
    assert.equal(third.response.status, 201, third.data.error);
    const cancelWithoutReason = await api(`/api/admin/appointments/${third.data.appointment.id}/status`, 'staff', staffId,
        { method: 'PATCH', body: { status: 'cancelled' } });
    assert.equal(cancelWithoutReason.response.status, 400, 'cancellation requires a reason');
    const cancelled = await api(`/api/admin/appointments/${third.data.appointment.id}/status`, 'staff', staffId,
        { method: 'PATCH', body: { status: 'cancelled', reason: 'Student asked the clinic to cancel' } });
    assert.equal(cancelled.response.status, 200, cancelled.data.error);
    const cancellationHistory = await api(`/api/admin/appointments/${third.data.appointment.id}/history`, 'staff', staffTwoId);
    assert.equal(cancellationHistory.data.at(-1).actor_id, staffId);
    assert.equal(cancellationHistory.data.at(-1).reason, 'Student asked the clinic to cancel');
});

const serverSource = await readFile(new URL('../backend/server.js', import.meta.url), 'utf8');
const uiSource = await readFile(new URL('../src/pages/admin/ManageAppointments.jsx', import.meta.url), 'utf8');

test('Staff appointment APIs support clinic-wide create, reassignment, and reasoned cancellation', () => {
    assert.ok(/app\.post\('\/api\/admin\/appointments'/.test(serverSource), 'expected the Staff create appointment endpoint');
    assert.ok(/app\.patch\(\s*['"]\/api\/admin\/appointments\/:id\/reschedule['"]/.test(serverSource), 'expected Staff rescheduling endpoint');
    assert.ok(/appointment_type_id/.test(serverSource), 'expected appointment type support');
    assert.ok(/schedule_id/.test(serverSource), 'expected schedule reassignment support');
    assert.ok(/cancellation reason/i.test(serverSource), 'expected a required cancellation reason');
    assert.ok(/authorizeRole\(\['staff'\]\)/.test(serverSource), 'expected Staff-only authorization');
});

test('Staff appointment UI exposes creation, reassignment, and cancellation reason controls', () => {
    assert.ok(/Create Appointment/.test(uiSource), 'expected Staff create control');
    assert.ok(/appointment_type_id/.test(uiSource), 'expected appointment type control');
    assert.ok(/schedule_id/.test(uiSource), 'expected staff schedule control');
    assert.ok(/Cancellation reason/.test(uiSource), 'expected cancellation reason input');
    for (const control of ['Confirm', 'Reject', 'Check In', 'Consult', 'Finalize record', 'Save New Schedule']) {
        assert.ok(uiSource.includes(control), `expected Staff UI control: ${control}`);
    }
    for (const route of ['/api/admin/appointments/${id}/status', '/api/admin/appointments/${rescheduleAppt.id}/reschedule', '/api/admin/records']) {
        assert.ok(uiSource.includes(route), `expected Staff UI integration for ${route}`);
    }
});

test('pending appointment details expose Accept and Reject actions together', () => {
    assert.ok(/Accept appointment/.test(uiSource), 'expected Accept action in appointment details');
    assert.ok(uiSource.includes('aria-label={`Reject appointment request for ${viewAppt.student_name'), 'expected a clearly named Reject action in appointment details');
});

test('Staff appointment lifecycle remains clinic-wide and audited', () => {
    assert.match(serverSource, /app\.get\('\/api\/admin\/appointments', authenticateToken, authorizeRole\(\['staff'\]\)/);
    assert.match(serverSource, /recordAppointmentEvent\(client,\s*\{[\s\S]*?actorId:\s*req\.user\.id,[\s\S]*?actorRole:\s*req\.user\.role/);
    assert.match(serverSource, /appointment_status_updated/);
    assert.match(serverSource, /waiting_queue_status_updated/);
    assert.match(serverSource, /consultation_saved/);
});
