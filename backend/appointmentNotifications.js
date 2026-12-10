export const buildBookingNotification = ({ appointment, appointmentType, staff, requiredDocuments = [] }) => {
    const status = appointment.status === 'confirmed' ? 'Confirmed' : 'Pending staff approval';
    const preparation = appointmentType.description?.trim() || 'Arrive a few minutes early and follow the clinic staff instructions.';
    const documents = requiredDocuments.length ? requiredDocuments.join(', ') : 'None listed';
    const when = appointment.appointment_time
        ? `${appointment.appointment_date} at ${String(appointment.appointment_time).slice(0, 5)}`
        : `${appointment.appointment_date} at a flexible time (clinic staff will assign a time)`;
    const message = [
        `${appointmentType.name} appointment: ${when}.`,
        `Doctor: ${[staff.first_name, staff.last_name].filter(Boolean).join(' ') || 'Clinic staff'}.`,
        `Status: ${status}.`,
        `Preparation: ${preparation}`,
        `Required documents: ${documents}.`
    ].join('\n');
    return { title: appointment.status === 'confirmed' ? 'Appointment confirmed' : 'Appointment request received', message };
};

export const buildStatusNotification = ({ status, appointment, appointmentType, staff, requiredDocuments = [], rejectionReason = '', followUpInstructions = '', nextAppointmentGuidance = '' }) => {
    if (status === 'confirmed') return buildBookingNotification({
        appointment, appointmentType, staff, requiredDocuments
    });
    const schedule = `${appointment.appointment_date} at ${String(appointment.appointment_time).slice(0, 5)}`;
    const messages = {
        rejected: { title: 'Appointment request declined', message: `Your appointment request for ${schedule} was declined.${rejectionReason ? ` Clinic note: ${rejectionReason}` : ''}` },
        cancelled: { title: 'Appointment cancelled', message: `Your appointment scheduled for ${schedule} was cancelled.${rejectionReason ? ` Clinic note: ${rejectionReason}` : ''} Contact the clinic if you need help booking another time.` },
        in_consultation: { title: 'Consultation started', message: `Your consultation at ${schedule} has started. Please follow the clinic staff instructions.` },
        completed: { title: 'Appointment completed', message: [
            `Your appointment at ${schedule} is complete.`,
            `Follow-up instructions: ${followUpInstructions.slice(0, 2500) || 'Follow your provider’s care instructions and contact the clinic if you have questions.'}`,
            nextAppointmentGuidance ? `Next appointment: ${nextAppointmentGuidance.slice(0, 1500)}` : 'Contact the clinic to arrange another appointment if your provider recommended one.'
        ].filter(Boolean).join('\n') },
        no_show: { title: 'Appointment marked no-show', message: `Your appointment at ${schedule} was marked as a no-show. Contact the clinic if you need to discuss this appointment.` }
    };
    return messages[status] || { title: 'Appointment updated', message: `Your appointment for ${schedule} is now ${status.replace(/_/g, ' ')}.` };
};
