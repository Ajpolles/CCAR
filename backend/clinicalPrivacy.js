// Staff appointment review: any authenticated staff account (role 'admin',
// including doctors) or super_admin may view student details for appointments
// under review. Access remains role-gated at the route level and sensitive
// reads are audit-logged by callers via auditClinicalRecordRead.
export const getAdminAppointments = async (queryable) => {
    const { rows } = await queryable.query(
        `SELECT a.id, a.reference_number, a.user_id, a.schedule_id,
                ss.user_id AS assigned_staff_id,
                a.appointment_date, a.appointment_time,
                a.reason, a.additional_information,
                a.status, a.created_at, a.updated_at,
                attendance.status AS attendance_status, attendance.checked_in_at,
                s.student_number AS school_id, s.student_number,
                concat_ws(' ', s.first_name, s.last_name) AS student_name,
                s.first_name AS student_first_name,
                s.last_name AS student_last_name,
                s.email AS student_email,
                s.course, s.year_level, s.section, s.contact_number,
                TRUE AS can_view_sensitive_details,
                staff.first_name AS admin_first_name, staff.last_name AS admin_last_name,
                EXISTS (
                    SELECT 1 FROM patient_records pr WHERE pr.appointment_id=a.id
                ) AS has_medical_record,
                t.name AS appointment_type_name,
                t.duration_minutes AS duration_minutes
         FROM appointments a
         JOIN users s ON s.user_id=a.user_id
         LEFT JOIN staff_schedules ss ON ss.id=a.schedule_id
         LEFT JOIN users staff ON staff.user_id=ss.user_id
         LEFT JOIN appointment_types t ON t.id=a.appointment_type_id
         LEFT JOIN appointment_attendance attendance ON attendance.appointment_id=a.id
         ORDER BY a.appointment_date DESC, a.appointment_time DESC, a.id DESC`
    );
    return rows;
};

export const auditClinicalRecordRead = (queryable, { actorId, actorRole, resource, subjectType, subjectIds = [], studentId = null }) => queryable.query(
    `INSERT INTO activity_logs (actor_id, actor_role, action, details)
     VALUES ($1, $2, 'clinical_record_read', $3)`,
    [actorId, actorRole, JSON.stringify({ resource, subject_type: subjectType, subject_ids: subjectIds, student_id: studentId })]
);
