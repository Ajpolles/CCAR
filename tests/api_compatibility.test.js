import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const superAdminPage = await readFile(new URL('../frontend/src/pages/superadmin/SuperAdminDashboard.jsx', import.meta.url), 'utf8');
const manageAppointments = await readFile(new URL('../frontend/src/pages/admin/DoctorCalendar.jsx', import.meta.url), 'utf8');
const adminDashboard = await readFile(new URL('../frontend/src/pages/admin/adminDashboard.jsx', import.meta.url), 'utf8');
const bookAppointment = await readFile(new URL('../frontend/src/pages/student/BookAppointment.jsx', import.meta.url), 'utf8');
const apiService = await readFile(new URL('../frontend/src/services/api.js', import.meta.url), 'utf8');
const viteConfig = await readFile(new URL('../frontend/vite.config.js', import.meta.url), 'utf8');
const studentDashboard = await readFile(new URL('../frontend/src/pages/student/Dashboard.jsx', import.meta.url), 'utf8');
const server = await readFile(new URL('../backend/server.js', import.meta.url), 'utf8');
const backendEnvExample = await readFile(new URL('../backend/.env.example', import.meta.url), 'utf8');
const frontendEnvExample = await readFile(new URL('../.env.example', import.meta.url), 'utf8');
const schema = await readFile(new URL('../backend/schema.sql', import.meta.url), 'utf8');
const migration009 = await readFile(new URL('../backend/migrations/009_normalize_staff_role.sql', import.meta.url), 'utf8');
const migration010 = await readFile(new URL('../backend/migrations/010_password_reset_tokens.sql', import.meta.url), 'utf8');

test('reporting lives on the Super Admin dashboard analytics', () => {
    assert.ok(superAdminPage.includes('/api/super-admin/dashboard/analytics'));
    assert.ok(superAdminPage.includes('/api/super-admin/dashboard'));
});

test('staff appointment review shows Accept/Refuse without individual-permission gating', () => {
    // Calendar appointment modal review actions for pending appointments.
    assert.ok(manageAppointments.includes('aria-modal="true"'));
    assert.ok(manageAppointments.includes('Refuse this request'));
    assert.ok(manageAppointments.includes("status === 'pending'"));
    // Row actions use the same Accept/Refuse wording.
    assert.ok(manageAppointments.includes('Accept'));
    assert.ok(manageAppointments.includes('Refuse'));
    // No staff-facing screen hides student details behind an individual grant.
    for (const [name, page] of [['DoctorCalendar', manageAppointments], ['adminDashboard', adminDashboard]]) {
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
    const studentLayout = await readFile(new URL('../frontend/src/layouts/StudentLayout.jsx', import.meta.url), 'utf8');
    assert.ok(studentLayout.includes('TopNavigation'));
    assert.ok(studentLayout.includes('Find Doctors'));
    assert.ok(studentLayout.includes('My Health Records'));
    assert.equal(studentLayout.includes('sidebar'), false);
    assert.ok(studentDashboard.includes('specialtyShortcuts'));
});

test('advance appointment request is offered in booking and labelled for staff', async () => {
    const server = await readFile(new URL('../backend/server.js', import.meta.url), 'utf8');
    const manageAppointments = await readFile(new URL('../frontend/src/pages/admin/DoctorCalendar.jsx', import.meta.url), 'utf8');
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
    const manageAppointments = await readFile(new URL('../frontend/src/pages/admin/DoctorCalendar.jsx', import.meta.url), 'utf8');
    const adminDashboard = await readFile(new URL('../frontend/src/pages/admin/adminDashboard.jsx', import.meta.url), 'utf8');
    assert.ok(server.includes("'/api/student/documents'"));
    assert.ok(server.includes("'/api/admin/appointments/:id/consent'"));
    assert.ok(bookAppointment.includes('/api/student/documents'));
    assert.ok(bookAppointment.includes('Supporting documents (optional'));
    assert.equal(manageAppointments.includes('Advance requests (unassigned)'), false, 'no duplicate per-appointment advance entries in the student list');
    assert.ok(manageAppointments.includes('Consultation record'));
    assert.ok(manageAppointments.includes('Previous consultations'));
    assert.ok(manageAppointments.includes('Cancellation reason (required'));
    assert.ok(adminDashboard.includes('Clinic Calendar'));
    assert.ok(adminDashboard.includes('Quick Actions'));
    assert.ok(adminDashboard.includes('Upcoming Appointments'));
    assert.ok(adminDashboard.includes('/admin/appointments?status=pending'));
    assert.ok(studentDashboard.includes('My Appointments'));
});

test('appointment calendars use real endpoints and are routed for both roles', async () => {
    const appJsx = await readFile(new URL('../frontend/src/App.jsx', import.meta.url), 'utf8');
    const studentCalendar = await readFile(new URL('../frontend/src/pages/student/Calendar.jsx', import.meta.url), 'utf8');
    const doctorCalendar = await readFile(new URL('../frontend/src/pages/admin/DoctorCalendar.jsx', import.meta.url), 'utf8');
    const calendarCss = await readFile(new URL('../frontend/src/components/AppointmentCalendar.css', import.meta.url), 'utf8');
    const clinicalPrivacy = await readFile(new URL('../backend/clinicalPrivacy.js', import.meta.url), 'utf8');
    assert.ok(appJsx.includes('/student/calendar'));
    assert.ok(appJsx.includes('/admin/calendar'));
    const studentLayout = await readFile(new URL('../frontend/src/layouts/StudentLayout.jsx', import.meta.url), 'utf8');
    const adminLayout = await readFile(new URL('../frontend/src/layouts/AdminLayout.jsx', import.meta.url), 'utf8');
    assert.ok(studentLayout.includes("to: '/student/appointments'"), 'student TopNavigation Appointments item must match the registered route');
    assert.equal(adminLayout.includes('My Schedule'), false, 'My Schedule nav item renamed to Appointments');
    assert.ok(adminLayout.includes("to: '/admin/appointments'"), 'staff TopNavigation Appointments item must match the unified route');
    assert.ok(adminLayout.includes('TopNavigation'));
    assert.equal(adminLayout.includes('sidebar'), false);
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
    assert.ok(doctorCalendar.includes("apiFetch('/api/admin/my-students'"));
    assert.ok(doctorCalendar.includes('/appointments`'));
    assert.equal(doctorCalendar.includes("apiFetch('/api/admin/appointments',"), false);
    assert.ok(doctorCalendar.includes('/api/admin/my-students/${studentId}/appointments'));
    assert.ok(doctorCalendar.includes("'/api/admin/my-appointments'"));
    assert.ok(doctorCalendar.includes('All Students'));
    assert.ok(doctorCalendar.includes("current === student.id ? 'all' : student.id"), 'clicking the selected student again must toggle back to all');
    assert.ok(calendarCss.includes('.cc-event--available'));
    assert.ok(calendarCss.includes('.cc-event--advance'));
    assert.ok(calendarCss.includes('overflow: visible'));
    const calendarJsx = await readFile(new URL('../frontend/src/components/AppointmentCalendar.jsx', import.meta.url), 'utf8');
    assert.ok(calendarJsx.includes('contentHeight'), 'event cards must grow to fit their text instead of clipping');
    assert.ok(clinicalPrivacy.includes('duration_minutes AS duration_minutes'));
    // No hardcoded sample people from the reference screenshot.
    for (const sample of ['Dr. Sarah Johnson', 'Emma Collins', 'Darlene Robertson']) {
        assert.equal(studentCalendar.includes(sample), false);
        assert.equal(doctorCalendar.includes(sample), false);
    }
});

test('unified appointments page embeds doctors, booking, and calendar; old routes redirect', async () => {
    const unified = await readFile(new URL('../frontend/src/pages/student/Appointments.jsx', import.meta.url), 'utf8');
    const server = await readFile(new URL('../backend/server.js', import.meta.url), 'utf8');
    const appJsx = await readFile(new URL('../frontend/src/App.jsx', import.meta.url), 'utf8');
    const studentLayout = await readFile(new URL('../frontend/src/layouts/StudentLayout.jsx', import.meta.url), 'utf8');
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
    const appointmentsCss = await readFile(new URL('../frontend/src/pages/student/Appointments.css', import.meta.url), 'utf8');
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
    assert.ok(studentLayout.includes("to: '/student/appointments'"));
    for (const sample of ['Cris Jhonsan', 'Dr. Sarah Johnson', 'Emma Collins']) {
        assert.equal(unified.includes(sample), false);
    }
});

test('standalone Book Appointments page is retired in favour of the unified page', async () => {
    const appJsx = await readFile(new URL('../frontend/src/App.jsx', import.meta.url), 'utf8');
    const studentLayout = await readFile(new URL('../frontend/src/layouts/StudentLayout.jsx', import.meta.url), 'utf8');
    assert.equal(appJsx.includes('element={<BookAppointment />}'), false);
    assert.ok(appJsx.includes('path="/student/book-appointment" element={<BookAppointmentRedirect />}'));
    assert.equal(studentLayout.includes('to="/student/book-appointment"'), false);
    assert.equal(studentLayout.includes('Book Appointment'), false);
    assert.ok(studentLayout.includes("to: '/student/appointments'"));
});

test('waitlist section removed from the student page (backend waitlist untouched)', async () => {
    const appJsx = await readFile(new URL('../frontend/src/App.jsx', import.meta.url), 'utf8');
    const studentLayout = await readFile(new URL('../frontend/src/layouts/StudentLayout.jsx', import.meta.url), 'utf8');
    const unified = await readFile(new URL('../frontend/src/pages/student/Appointments.jsx', import.meta.url), 'utf8');
    assert.equal(appJsx.includes('element={<Waitlist />}'), false);
    assert.ok(appJsx.includes('path="/student/waitlist" element={<Navigate to="/student/appointments?tab=schedule"'));
    assert.equal(studentLayout.includes('to="/student/waitlist"'), false);
    assert.equal(unified.includes('WaitlistSection'), false, 'waitlist section no longer rendered on the student page');
    assert.equal(unified.includes("from './Waitlist'"), false, 'waitlist component no longer imported');
    assert.ok(unified.includes('StudentCalendarPage'), 'My Schedule calendar itself remains');
    await assert.rejects(readFile(new URL('../frontend/src/pages/student/Waitlist.jsx', import.meta.url), 'utf8'), 'student waitlist component-file removed');
    assert.ok(server.includes('/api/waitlist'), 'backend waitlist endpoints retained');
});

test('student header elements exist once, in the top bar only', async () => {
    const layout = await readFile(new URL('../frontend/src/layouts/StudentLayout.jsx', import.meta.url), 'utf8');
    const unified = await readFile(new URL('../frontend/src/pages/student/Appointments.jsx', import.meta.url), 'utf8');
    assert.ok(layout.includes('searchNode='), 'doctor search lives in the main top header');
    assert.ok(layout.includes('onNotifications='), 'notification bell lives in the main top header');
    assert.ok(layout.includes('onProfile='), 'user chip lives in the main top header');
    assert.equal(unified.includes('doc-topsearch'), false, 'no duplicate in-page search bar');
    assert.equal(unified.includes('doc-userchip'), false, 'no duplicate in-page user chip');
    assert.equal(unified.includes('aria-label="Notifications"'), false, 'no duplicate in-page bell button');
    assert.equal(unified.includes('<Bell'), false, 'no duplicate bell icon on the page');
});

test('no duplicate student search bars: only the Appointments doctor search remains', async () => {
    const layout = await readFile(new URL('../frontend/src/layouts/StudentLayout.jsx', import.meta.url), 'utf8');
    const unified = await readFile(new URL('../frontend/src/pages/student/Appointments.jsx', import.meta.url), 'utf8');
    const calendar = await readFile(new URL('../frontend/src/pages/student/Calendar.jsx', import.meta.url), 'utf8');
    assert.equal(layout.includes('student-topsearch'), false);
    assert.equal(layout.includes('submitSearch'), false);
    assert.ok(layout.includes('aria-label="Search doctors or specialists"'), 'doctor search lives in the top header');
    assert.equal(unified.includes('aria-label="Search doctors or specialists"'), false, 'no in-page duplicate search');
    assert.equal(calendar.includes('aria-label="Search doctors"'), false);
});

test('dashboards share the navigation design tokens (padding, accent, focus)', async () => {
    const topNavCss = await readFile(new URL('../frontend/src/layouts/TopNavigation.css', import.meta.url), 'utf8');
    const dashCss = await readFile(new URL('../frontend/src/pages/student/DashboardRefresh.css', import.meta.url), 'utf8');
    assert.ok(topNavCss.includes('.topnav-page.page-content { padding: 18px 18px 26px; }'));
    assert.ok(dashCss.includes('.dash-page .submit-btn { background: #2f9df4;'));
    assert.ok(dashCss.includes('.dash-card-head h3'));
});

test('staff pages share the student design tokens via StaffDesign.css', async () => {
    const adminLayout = await readFile(new URL('../frontend/src/layouts/AdminLayout.jsx', import.meta.url), 'utf8');
    const staffCss = await readFile(new URL('../frontend/src/layouts/StaffDesign.css', import.meta.url), 'utf8');
    const patientCss = await readFile(new URL('../frontend/src/pages/admin/PatientRecords.css', import.meta.url), 'utf8');
    assert.ok(adminLayout.includes('StaffDesign.css'));
    assert.ok(staffCss.includes('.topnav-page .submit-btn'));
    assert.ok(staffCss.includes('#2f9df4'));
    assert.equal(/#2563eb|#3b82f6|#1d4ed8/i.test(patientCss), false, 'legacy blues token-swapped to nav blue');
});

test('clinic availability saves are duplicate-safe and token-styled', async () => {
    const clinicPage = await readFile(new URL('../frontend/src/pages/admin/ManageClinicAvailability.jsx', import.meta.url), 'utf8');
    assert.ok(clinicPage.includes('clinic-availability-page'));
    assert.ok(clinicPage.includes('setSaving(true)'));
    assert.ok(clinicPage.includes('disabled={saving}'));
    assert.ok(clinicPage.includes('finally { setSaving(false); }'));
});

test('staff shell is locked to the viewport with contained scrolling', async () => {
    const staffCss = await readFile(new URL('../frontend/src/layouts/StaffDesign.css', import.meta.url), 'utf8');
    const adminLayout = await readFile(new URL('../frontend/src/layouts/AdminLayout.jsx', import.meta.url), 'utf8');
    assert.ok(adminLayout.includes('topnav-shell staff-shell'));
    assert.ok(staffCss.includes('height: 100dvh'));
    assert.ok(staffCss.includes('.staff-shell .topnav-page'));
    assert.ok(staffCss.includes('overflow-y: auto'));
});

test('staff Reports page removed (Super Admin keeps analytics); no staff links remain', async () => {
    const app = await readFile(new URL('../frontend/src/App.jsx', import.meta.url), 'utf8');
    const layout = await readFile(new URL('../frontend/src/layouts/AdminLayout.jsx', import.meta.url), 'utf8');
    assert.equal(app.includes('AppointmentReports'), false, 'Reports component not routed for staff');
    assert.ok(app.includes('path="/admin/reports" element={<Navigate to="/admin/dashboard"'), 'old staff Reports URL redirects to dashboard');
    assert.equal(layout.includes("label: 'Reports'"), false, 'Reports gone from staff nav');
    for (const rel of ['../frontend/src/pages/admin/adminDashboard.jsx', '../frontend/src/pages/admin/WaitingQueue.jsx', '../frontend/src/pages/admin/PatientRecords.jsx', '../frontend/src/pages/admin/ManageAppointmentTypes.jsx']) {
        const page = await readFile(new URL(rel, import.meta.url), 'utf8');
        assert.equal(page.includes('/admin/reports'), false, `${rel} must not link to staff reports`);
    }
});

test('staff nav drops Follow-ups and Schedules pages; Settings is functional', async () => {
    const app = await readFile(new URL('../frontend/src/App.jsx', import.meta.url), 'utf8');
    const layout = await readFile(new URL('../frontend/src/layouts/AdminLayout.jsx', import.meta.url), 'utf8');
    const settings = await readFile(new URL('../frontend/src/pages/admin/StaffSettings.jsx', import.meta.url), 'utf8');

    assert.equal(app.includes('ManageSchedules'), false, 'Schedules page component must not be routed');
    assert.equal(app.includes('ManageFollowUps'), false, 'Follow-up page component must not be routed');
    assert.ok(app.includes('path="/admin/settings"'), 'Settings route exists');
    assert.ok(app.includes('path="/admin/schedules" element={<Navigate to="/admin/clinic-availability"'), 'old schedules URL redirects to Clinic Availability');
    assert.ok(app.includes('path="/admin/clinic-availability"'), 'Clinic Availability route intact');

    assert.equal(layout.includes("label: 'Follow-ups'"), false);
    assert.equal(layout.includes("label: 'Schedules'"), false);
    assert.ok(layout.includes("label: 'Settings', to: '/admin/settings'"), 'Settings in staff nav');
    assert.equal(layout.includes('My Admin Profile'), false, 'profile lives on Settings, not a duplicate modal');

    assert.ok(settings.includes("apiFetch('/api/admin/profile'"), 'Settings loads the staff profile');
    assert.ok(settings.includes("apiFetch('/api/auth/change-password'"), 'Settings changes the password');
    assert.ok(settings.includes("apiFetch('/api/notifications/read-all'"), 'Settings marks notifications read');
    assert.ok(settings.includes('Account Settings'));
    assert.ok(settings.includes('Notification Settings'));
    assert.ok(settings.includes('Display Preferences'));

    assert.ok(settings.includes('Appointment Disclaimer and Consent'), 'consent lives on Settings');
    assert.ok(settings.includes("apiFetch('/api/admin/appointment-consent'"), 'Settings loads/saves the consent policy');
    assert.ok(settings.includes('Profession-Specific Disclaimers'), 'profession disclaimers live on Settings');
    assert.ok(settings.includes("apiFetch(`/api/admin/profession-disclaimers/${encodeURIComponent(professionKey)}`"), 'Settings saves profession disclaimers');
    assert.ok(settings.includes('canonicalSpecialty(user?.position)'), 'staff still only edit their own profession template');
    assert.ok(app.includes('path="/super-admin/settings" element={<Navigate to="/super-admin/dashboard"'), 'Super Admin Settings route removed (redirects to dashboard)');
    assert.ok(app.includes('path="/super-admin/clinic-availability" element={<Navigate to="/super-admin/dashboard"'), 'Super Admin Clinic Availability route removed (redirects to dashboard)');
});

test('clinic availability keeps only schedules and exceptions; policies moved or removed', async () => {
    const clinicPage = await readFile(new URL('../frontend/src/pages/admin/ManageClinicAvailability.jsx', import.meta.url), 'utf8');
    for (const removed of ['Weekly clinic hours', 'Student self check-in policy', 'Appointment booking and reminder policy', 'Appointment disclaimer and consent', 'Profession-specific disclaimers', '/api/admin/clinic-hours', '/api/admin/attendance-policy', '/api/admin/appointment-policy', '/api/admin/appointment-consent', '/api/admin/profession-disclaimers']) {
        assert.equal(clinicPage.includes(removed), false, `Clinic Availability must not contain ${removed}`);
    }
    assert.ok(clinicPage.includes('Add Weekly Schedule'), 'weekly schedule form present');
    assert.ok(clinicPage.includes('Day of Week'), 'weekday selector present');
    assert.equal(clinicPage.includes('schedule-date'), false, 'no date picker in the management form');
    assert.equal(clinicPage.includes('available_date: event.target.value'), false, 'form no longer writes specific dates');
    assert.ok(clinicPage.includes('weekday: Number(scheduleForm.weekday)'), 'form submits a weekday template');
    assert.ok(clinicPage.includes('Add Schedule') || clinicPage.includes('Add Weekly Schedule'), 'schedule form stays');
    assert.ok(clinicPage.includes('Available Schedules'), 'schedule table stays');
    assert.equal(clinicPage.includes('schedule-exceptions'), false, 'schedule exceptions removed from the page');
    assert.equal(clinicPage.includes('Schedule exception'), false, 'schedule exception UI removed');
    assert.ok(clinicPage.includes('/api/admin/schedules'), 'schedule API wiring stays');
});

test('specified pages use system blue, not decorative teal/light-green accents', async () => {
    const decorativeGreens = ['#def3e4', '#e6fbf7', '#12b5a5', '#0b6e63', '#1e9e57', '#177245', '#3aa564', '#1e4d31', '#3d7a56'];
    for (const rel of [
        '../frontend/src/pages/student/Appointments.css',
        '../frontend/src/components/AppointmentCalendar.css',
        '../frontend/src/pages/admin/PatientRecords.css',
        '../frontend/src/pages/admin/PatientRecords.jsx',
        '../frontend/src/pages/admin/WaitingQueue.css',
        '../frontend/src/pages/admin/WaitingQueue.jsx',
        '../frontend/src/pages/admin/AppointmentTypes.css',
        '../frontend/src/pages/admin/ClinicAvailability.css'
    ]) {
        const page = await readFile(new URL(rel, import.meta.url), 'utf8');
        for (const hex of decorativeGreens) {
            // Status "active/in-consultation" badges are decorative accents here;
            // semantic completed/success greens in shared files are out of scope.
            assert.equal(page.toLowerCase().includes(hex), false, `${rel} must not contain decorative ${hex}`);
        }
    }
});

test('all time displays use the shared 12-hour formatter; time inputs are en-US', async () => {
    const util = await readFile(new URL('../frontend/src/utils/timeFormat.js', import.meta.url), 'utf8');
    assert.ok(util.includes('formatTime12'));
    assert.ok(util.includes('formatMinutes12'));
    for (const rel of [
        '../frontend/src/pages/student/BookAppointment.jsx',
        '../frontend/src/pages/student/Calendar.jsx',
        '../frontend/src/pages/student/Dashboard.jsx',
        '../frontend/src/pages/student/Appointments.jsx',
        '../frontend/src/pages/admin/DoctorCalendar.jsx',
        '../frontend/src/pages/admin/ManageClinicAvailability.jsx'
    ]) {
        const page = await readFile(new URL(rel, import.meta.url), 'utf8');
        assert.ok(page.includes("from '../../utils/timeFormat'") || page.includes('from "../../utils/timeFormat"'), `${rel} imports the shared 12-hour formatter`);
    }
});

test('appointment type form omits advanced fields and keeps a compact single row', async () => {
    const page = await readFile(new URL('../frontend/src/pages/admin/ManageAppointmentTypes.jsx', import.meta.url), 'utf8');
    for (const removed of ['Required information fields (comma separated)', 'Allowed weekdays', 'Bookable within (days)', 'Allowed staff IDs (comma separated)', 'Scheduling restrictions (JSON)', 'scheduling_restrictions_text', 'required_information_text']) {
        assert.equal(page.includes(removed), false, `form should not render ${removed}`);
    }
    assert.ok(page.includes('Requires staff approval'), 'approval control stays in the compact row');
    assert.ok(page.includes('preservedSettings'), 'existing backend settings are round-tripped untouched on edit');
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
