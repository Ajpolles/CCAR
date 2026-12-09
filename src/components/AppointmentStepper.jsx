import { Check } from 'lucide-react';
import { appointmentStage } from './calendarUtils';

const STEPS = ['Booked', 'Confirmed', 'Checked In', 'In Consultation', 'Completed'];

export default function AppointmentStepper({ status, attendanceStatus }) {
    const current = appointmentStage(status, attendanceStatus);
    if (current < 0) return null;
    return (
        <ol className="appt-stepper" aria-label={`Appointment progress: ${STEPS[current]}`}>
            {STEPS.map((label, index) => (
                <li key={label} className={`appt-stepper-item${index < current ? ' is-done' : ''}${index === current ? ' is-current' : ''}`}>
                    <span className="appt-stepper-dot" aria-hidden="true">
                        {index < current ? <Check size={13} /> : null}
                    </span>
                    <span className="appt-stepper-label">{label}{index === current ? ' (Current)' : ''}</span>
                </li>
            ))}
        </ol>
    );
}
