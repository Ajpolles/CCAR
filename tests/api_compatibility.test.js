import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const reportsPage = await readFile(new URL('../src/pages/admin/AppointmentReports.jsx', import.meta.url), 'utf8');
const manageAppointments = await readFile(new URL('../src/pages/admin/ManageAppointments.jsx', import.meta.url), 'utf8');
const adminDashboard = await readFile(new URL('../src/pages/admin/adminDashboard.jsx', import.meta.url), 'utf8');
const bookAppointment = await readFile(new URL('../src/pages/student/BookAppointment.jsx', import.meta.url), 'utf8');
const apiService = await readFile(new URL('../src/services/api.js', import.meta.url), 'utf8');
const viteConfig = await readFile(new URL('../vite.config.js', import.meta.url), 'utf8');
const studentDashboard = await readFile(new URL('../src/pages/student/Dashboard.jsx', import.meta.url), 'utf8');
const server = await readFile(new URL('../backend/server.js', import.meta.url), 'utf8');
const backendEnvExample = await readFile(new URL('../backend/.env.example', import.meta.url), 'utf8');
const frontendEnvExample = await readFile(new URL('../.env.example', import.meta.url), 'utf8');
const schema = await readFile(new URL('../backend/schema.sql', import.meta.url), 'utf8');
const migration009 = await readFile(new URL('../backend/migrations/009_normalize_staff_role.sql', import.meta.url), 'utf8');
const migration010 = await readFile(new URL('../backend/migrations/010_password_reset_tokens.sql', import.meta.url), 'utf8');

test('appointment reports load filters through the staff-authorized endpoint', () => {
    assert.ok(reportsPage.includes("apiFetch('/api/admin/appointment-types'"));
    assert.equal(reportsPage.includes("apiFetch('/api/appointment-types'"), false,
        'staff pages must not call the student-only appointment-types endpoint');
});

test('staff appointment review shows Accept/Refuse without individual-permission gating', () => {
    // Details-modal review actions for pending appointments.
    assert.ok(manageAppointments.includes("aria-label=\"Review appointment request\""));
    assert.ok(manageAppointments.includes('Accept appointment'));
    assert.ok(manageAppointments.includes('Refuse appointment'));
    assert.ok(manageAppointments.includes("viewAppt.status === 'pending'"));
    // Row actions use the same Accept/Refuse wording.
    assert.ok(manageAppointments.includes('Accept'));
    assert.ok(manageAppointments.includes('Refuse'));
    // No staff-facing screen hides student details behind an individual grant.
    for (const [name, page] of [['ManageAppointments', manageAppointments], ['adminDashboard', adminDashboard]]) {
        assert.equal(page.includes('can_view_sensitive_details'), false, `${name} should not gate on can_view_sensitive_details`);
        assert.equal(page.includes('Restricted'), false, `${name} should not render Restricted placeholders for staff`);
    }
});

test('booking date is freely selectable and the review card scrolls internally', () => {
    assert.equal(bookAppointment.includes('readOnly'), false, 'booking date input must not be read-only');
    assert.ok(bookAppointment.includes("name=\"date\"") && bookAppointment.includes('onChange={handleChange}'));
    // Changing the date clears the stale time and any mismatched schedule,
    // and schedules are filtered to the chosen date before picking a time.
    assert.ok(bookAppointment.includes('scheduleMatchesDate'));
    assert.ok(bookAppointment.includes('schedulesForDate'));
    assert.ok(bookAppointment.includes('Submit Appointment'));
    assert.ok(bookAppointment.includes('aria-labelledby="booking-review-title"'));
    assert.ok(bookAppointment.includes("maxHeight: '420px'"));
    assert.ok(bookAppointment.includes("overflowY: 'auto'"));
});

test('student dashboard surfaces booking, next step, and notifications', async () => {
    assert.equal(studentDashboard.includes('>Book an Appointment</button>'), false, 'duplicate dashboard booking buttons removed; booking starts from a doctor profile');
    assert.ok(studentDashboard.includes('/student/appointments?tab=schedule'));
    assert.ok(studentDashboard.includes('/api/notifications?limit=5'));
    assert.ok(studentDashboard.includes('Notifications'));
    assert.ok(studentDashboard.includes('pending request'));
    assert.ok(studentDashboard.includes('specialtyShortcuts'));
    const studentLayout = await readFile(new URL('../src/layouts/StudentLayout.jsx', import.meta.url), 'utf8');
    assert.ok(studentLayout.includes('student-topnav'));
    assert.ok(studentLayout.includes('Find Doctors'));
    assert.ok(studentLayout.includes('My Health Records'));
    assert.equal(studentLayout.includes('sidebar'), false);
    assert.ok(studentDashboard.includes('specialtyShortcuts'));
});

test('advance appointment request is offered in booking and labelled for staff', async () => {
    const server = await readFile(new URL('../backend/server.js', import.meta.url), 'utf8');
    const manageAppointments = await readFile(new URL('../src/pages/admin/ManageAppointments.jsx', import.meta.url), 'utf8');
    assert.ok(bookAppointment.includes('Advance Appointment Request — Not Yet Confirmed'));
    assert.ok(bookAppointment.includes("'/api/appointments/advance'") || bookAppointment.includes('"/api/appointments/advance"') || bookAppointment.includes('/api/appointments/advance'));
    assert.ok(bookAppointment.includes('noSlotsForDate'));
    assert.ok(manageAppointments.includes("request_kind === 'advance'"));
    assert.ok(manageAppointments.includes('Advance request'));
    assert.ok(server.includes("'/api/appointments/advance'"));
});

test('derived booking values are declared before first use (TDZ regression)', () => {
    const typeDecl = bookAppointment.indexOf('const selectedAppointmentType =');
    assert.ok(typeDecl > -1);
    assert.ok(bookAppointment.indexOf('const noSlotsForDate =') > typeDecl,
        'noSlotsForDate must be declared after selectedAppointmentType');
    assert.ok(bookAppointment.indexOf('const schedulesForDate =') > typeDecl,
        'schedulesForDate must be declared after selectedAppointmentType');
});

test('API base URL normalization and Vite proxy prevent /api 404s', () => {
    // A VITE_API_URL ending in '/api' must not produce '//api/api/...' paths.
    assert.ok(apiService.includes(".replace(/\\/api$/, '')"));
    // Relative '/api' requests are proxied to the backend in dev/preview.
    assert.ok(viteConfig.includes('proxy'));
    assert.ok(viteConfig.includes("'/api': 'http://localhost:5000'"));
});

test('complete workflow surfaces: upload, filters, dashboard stats, history, cancel reason', async () => {
    const server = await readFile(new URL('../backend/server.js', import.meta.url), 'utf8');
    const manageAppointments = await readFile(new URL('../src/pages/admin/ManageAppointments.jsx', import.meta.url), 'utf8');
    const adminDashboard = await readFile(new URL('../src/pages/admin/adminDashboard.jsx', import.meta.url), 'utf8');
    assert.ok(server.includes("'/api/student/documents'"));
    assert.ok(server.includes("'/api/admin/appointments/:id/consent'"));
    assert.ok(bookAppointment.includes('/api/student/documents'));
    assert.ok(bookAppointment.includes('Supporting documents (optional'));
    assert.ok(manageAppointments.includes('Filter by request kind'));
    assert.ok(manageAppointments.includes('Filter by urgency'));
    assert.ok(manageAppointments.includes('Medical history &amp; supporting documents') || manageAppointments.includes('Medical history & supporting documents'));
    assert.ok(manageAppointments.includes('Cancellation reason (required'));
    assert.ok(adminDashboard.includes('Pending Advance Requests'));
    assert.ok(adminDashboard.includes('In Consultation'));
    assert.ok(studentDashboard.includes('My Appointments'));
});

test('appointment calendars use real endpoints and are routed for both roles', async () => {
    const appJsx = await readFile(new URL('../src/App.jsx', import.meta.url), 'utf8');
    const studentCalendar = await readFile(new URL('../src/pages/student/Calendar.jsx', import.meta.url), 'utf8');
    const doctorCalendar = await readFile(new URL('../src/pages/admin/DoctorCalendar.jsx', import.meta.url), 'utf8');
    const calendarCss = await readFile(new URL('../src/components/AppointmentCalendar.css', import.meta.url), 'utf8');
    const clinicalPrivacy = await readFile(new URL('../backend/clinicalPrivacy.js', import.meta.url), 'utf8');
    assert.ok(appJsx.includes('/student/calendar'));
    assert.ok(appJsx.includes('/admin/calendar'));
    const studentLayout = await readFile(new URL('../src/layouts/StudentLayout.jsx', import.meta.url), 'utf8');
    const adminLayout = await readFile(new URL('../src/layouts/AdminLayout.jsx', import.meta.url), 'utf8');
    assert.ok(studentLayout.includes('to="/student/appointments"'), 'student sidebar Appointments link must match the registered route');
    assert.ok(adminLayout.includes('to="/admin/calendar"'), 'staff sidebar Calendar link must match the registered route');
    assert.ok(studentCalendar.includes("apiFetch('/api/schedules'"));
    assert.ok(studentCalendar.includes("apiFetch('/api/appointments'"));
    assert.ok(studentCalendar.includes('schedule_id='));
    // Own-appointment clicks open the in-calendar details popup (no redirect
    // to My Appointments) using the existing student endpoints.
    assert.ok(studentCalendar.includes('setSelectedAppt(appt)'));
    assert.equal(studentCalendar.includes("navigate('/student/appointments')"), false);
    assert.ok(studentCalendar.includes('/schedule-proposals/'));
    assert.ok(studentCalendar.includes('/reschedule-requests'));
    assert.ok(studentCalendar.includes('/consent'));
    // The old standalone My Appointments page was replaced by the unified
    // appointments page at the same path; its information-request +
    // reschedule-withdraw actions live in the calendar popup.
    assert.ok(appJsx.includes('path="/student/appointments" element={<StudentAppointmentsPage />}'));
    assert.ok(studentLayout.includes('My Appointments'));
    assert.ok(studentCalendar.includes('/information-requests/'));
    assert.ok(studentCalendar.includes('Withdraw request'));
    assert.ok(doctorCalendar.includes("apiFetch('/api/admin/appointments'"));
    assert.ok(doctorCalendar.includes('additional_information?.request_kind'));
    assert.ok(calendarCss.includes('.cc-event--available'));
    assert.ok(calendarCss.includes('.cc-event--advance'));
    assert.ok(clinicalPrivacy.includes('duration_minutes AS duration_minutes'));
    // No hardcoded sample people from the reference screenshot.
    for (const sample of ['Dr. Sarah Johnson', 'Emma Collins', 'Darlene Robertson']) {
        assert.equal(studentCalendar.includes(sample), false);
        assert.equal(doctorCalendar.includes(sample), false);
    }
});

test('unified appointments page embeds doctors, booking, and calendar; old routes redirect', async () => {
    const unified = await readFile(new URL('../src/pages/student/Appointments.jsx', import.meta.url), 'utf8');
    const server = await readFile(new URL('../backend/server.js', import.meta.url), 'utf8');
    const appJsx = await readFile(new URL('../src/App.jsx', import.meta.url), 'utf8');
    const studentLayout = await readFile(new URL('../src/layouts/StudentLayout.jsx', import.meta.url), 'utf8');
    assert.ok(unified.includes("apiFetch('/api/doctors'"));
    assert.ok(unified.includes('Book Appointment'));
    assert.ok(unified.includes('Describe your concern'));
    assert.ok(unified.includes("params.set('doctor_id'"));
    assert.ok(unified.includes('BookAppointment'));
    assert.ok(unified.includes('StudentCalendarPage'));
    assert.ok(unified.includes('My Schedule'));
    assert.ok(unified.includes('>Doctors</button>'));
    assert.equal(unified.includes('>Book Appointment</button>'), false, 'redundant bottom Book Appointment tab must be removed (booking lives on the doctor profile button)');
    assert.ok(unified.includes('doc-book-btn'), 'profile Book an Appointment button must remain');
    assert.ok(unified.includes("apiFetch('/api/schedules'"));
    assert.ok(unified.includes('selectedDoctorSchedule'));
    assert.ok(unified.includes('doc-iconbtn'));
    // Booking opens as a modal popup over the doctor page, not inline below it.
    assert.ok(unified.includes('doc-modal-overlay'));
    const appointmentsCss = await readFile(new URL('../src/pages/student/Appointments.css', import.meta.url), 'utf8');
    assert.ok(appointmentsCss.includes('scrollbar-gutter: stable'));
    assert.ok(appointmentsCss.includes('.doc-modal-body .submit-btn'));
    assert.ok(appointmentsCss.includes('justify-content: center'));
    assert.ok(unified.includes("aria-modal=\"true\""));
    assert.ok(unified.includes("event.key === 'Escape'"));
    assert.ok(unified.includes('Discard the booking details'));
    assert.ok(bookAppointment.includes("searchParams.get('doctor_id')"));
    assert.ok(bookAppointment.includes('preferred_doctor_id'));
    // Profession disclaimer is a confirmation modal opened from Review, not
    // an inline review-section checkbox; Accept proceeds to review without
    // submitting, Decline returns to the preserved form.
    assert.ok(bookAppointment.includes("Doctor's Professional Disclaimer"));
    assert.ok(bookAppointment.includes('profession-disclaimer-overlay'));
    assert.ok(bookAppointment.includes('acceptProfessionDisclaimer'));
    assert.ok(bookAppointment.includes('declineProfessionDisclaimer'));
    assert.equal(bookAppointment.includes('I have read and understood the {professionTemplate.title'), false);
    assert.ok(server.includes("'/api/doctors'"));
    assert.ok(appJsx.includes('path="/student/appointments" element={<StudentAppointmentsPage />}'));
    assert.ok(appJsx.includes('path="/student/doctors" element={<Navigate to="/student/appointments"'));
    assert.ok(appJsx.includes('path="/student/calendar" element={<Navigate to="/student/appointments?tab=schedule"'));
    assert.equal(studentLayout.includes('to="/student/doctors"'), false);
    assert.ok(studentLayout.includes('to="/student/appointments"'));
    for (const sample of ['Cris Jhonsan', 'Dr. Sarah Johnson', 'Emma Collins']) {
        assert.equal(unified.includes(sample), false);
    }
});

test('standalone Book Appointments page is retired in favour of the unified page', async () => {
    const appJsx = await readFile(new URL('../src/App.jsx', import.meta.url), 'utf8');
    const studentLayout = await readFile(new URL('../src/layouts/StudentLayout.jsx', import.meta.url), 'utf8');
    assert.equal(appJsx.includes('element={<BookAppointment />}'), false);
    assert.ok(appJsx.includes('path="/student/book-appointment" element={<BookAppointmentRedirect />}'));
    assert.equal(studentLayout.includes('to="/student/book-appointment"'), false);
    assert.equal(studentLayout.includes('Book Appointment'), false);
    assert.ok(studentLayout.includes('to="/student/appointments"'));
});

test('standalone Waitlists page retired; waitlist lives inside My Schedule', async () => {
    const appJsx = await readFile(new URL('../src/App.jsx', import.meta.url), 'utf8');
    const studentLayout = await readFile(new URL('../src/layouts/StudentLayout.jsx', import.meta.url), 'utf8');
    const unified = await readFile(new URL('../src/pages/student/Appointments.jsx', import.meta.url), 'utf8');
    const waitlistSection = await readFile(new URL('../src/pages/student/Waitlist.jsx', import.meta.url), 'utf8');
    assert.equal(appJsx.includes('element={<Waitlist />}'), false);
    assert.ok(appJsx.includes('path="/student/waitlist" element={<Navigate to="/student/appointments?tab=schedule"'));
    assert.equal(studentLayout.includes('to="/student/waitlist"'), false);
    assert.ok(unified.includes('WaitlistSection'));
    assert.ok(waitlistSection.includes("apiFetch('/api/waitlist'"));
    assert.ok(waitlistSection.includes('/waitlist-offers/'));
});

test('no duplicate student search bars: only the Appointments doctor search remains', async () => {
    const layout = await readFile(new URL('../src/layouts/StudentLayout.jsx', import.meta.url), 'utf8');
    const unified = await readFile(new URL('../src/pages/student/Appointments.jsx', import.meta.url), 'utf8');
    const calendar = await readFile(new URL('../src/pages/student/Calendar.jsx', import.meta.url), 'utf8');
    assert.equal(layout.includes('student-topsearch'), false);
    assert.equal(layout.includes('submitSearch'), false);
    assert.ok(unified.includes('aria-label="Search doctors or specialists"'));
    assert.equal(calendar.includes('aria-label="Search doctors"'), false);
});

test('environment templates document every connector variable and secrets stay ignored', async () => {
    for (const name of ['DB_USER', 'DB_HOST', 'DB_NAME', 'DB_PASSWORD', 'DB_PORT', 'JWT_SECRET', 'PORT', 'CORS_ORIGIN', 'APP_BASE_URL', 'NOTIFICATION_EMAIL_ENABLED', 'SMTP_HOST', 'SMTP_PORT', 'SMTP_SECURE', 'SMTP_USER', 'SMTP_PASSWORD', 'EMAIL_FROM']) {
        assert.ok(backendEnvExample.includes(`${name}=`), `backend/.env.example should document ${name}`);
    }
    assert.ok(frontendEnvExample.includes('VITE_API_URL='));
    assert.ok(server.includes('CORS_ORIGIN'));
    assert.ok(server.includes("pool.on('error'"));
});

test('staff-role normalization and password reset migrations match the canonical schema', () => {
    assert.ok(migration009.includes("UPDATE users SET role = 'admin' WHERE role = 'staff'"));
    assert.ok(migration009.includes("role IN ('student', 'admin', 'super_admin')"));
    assert.ok(schema.includes('password_reset_tokens'));
    assert.ok(migration010.includes('CREATE TABLE IF NOT EXISTS password_reset_tokens'));
});
