import test from 'node:test';
import assert from 'node:assert/strict';
import { buildBookingNotification, buildStatusNotification } from '../backend/appointmentNotifications.js';

test('booking notification includes appointment details and preparation without revealing consultation reason', () => {
    const notification = buildBookingNotification({
        appointment: { appointment_date: '2026-12-18', appointment_time: '09:30:00', status: 'pending', reason: 'Private symptom' },
        appointmentType: { name: 'Consultation', description: 'Bring previous lab results.' },
        staff: { first_name: 'Pat', last_name: 'Lee' },
        requiredDocuments: ['Student ID', 'Lab results']
    });
    assert.match(notification.title, /received/);
    assert.match(notification.message, /2026-12-18 at 09:30/);
    assert.match(notification.message, /Pat Lee/);
    assert.match(notification.message, /Pending staff approval/);
    assert.match(notification.message, /previous lab results/);
    assert.match(notification.message, /Student ID, Lab results/);
    assert.equal(notification.message.includes('Private symptom'), false);
});

test('status notifications distinguish consultation and completion stages', () => {
    const appointment = { appointment_date: '2026-12-18', appointment_time: '09:30:00' };
    assert.equal(buildStatusNotification({ status: 'in_consultation', appointment }).title, 'Consultation started');
    const completed = buildStatusNotification({ status: 'completed', appointment });
    assert.equal(completed.title, 'Appointment completed');
    assert.match(completed.message, /follow-up instructions/i);
    const guided = buildStatusNotification({ status: 'completed', appointment,
        followUpInstructions: 'Rest and drink water.', nextAppointmentGuidance: 'Book again in two weeks.' });
    assert.match(guided.message, /Rest and drink water/);
    assert.match(guided.message, /Book again in two weeks/);
});
