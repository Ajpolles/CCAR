export const getAdminAppointments = async (queryable, staffId) => {
    const { rows } = await queryable.query(
        `SELECT a.id, a.reference_number,
                CASE WHEN COALESCE(permission.can_view_records, FALSE) THEN a.user_id END AS user_id,
                a.appointment_date, a.appointment_time,
                CASE WHEN COALESCE(permission.can_view_records, FALSE) THEN a.reason END AS reason,
                CASE WHEN COALESCE(permission.can_view_records, FALSE) THEN a.additional_information END AS additional_information,
                a.status, a.created_at, a.updated_at,
                attendance.status AS attendance_status, attendance.checked_in_at,
                s.student_number AS school_id, s.student_number,
                concat_ws(' ', s.first_name, s.last_name) AS student_name,
                CASE WHEN COALESCE(permission.can_view_records, FALSE) THEN s.first_name END AS student_first_name,
                CASE WHEN COALESCE(permission.can_view_records, FALSE) THEN s.last_name END AS student_last_name,
                CASE WHEN COALESCE(permission.can_view_records, FALSE) THEN s.email END AS student_email,
                CASE WHEN COALESCE(permission.can_view_records, FALSE) THEN s.course END AS course,
                CASE WHEN COALESCE(permission.can_view_records, FALSE) THEN s.year_level END AS year_level,
                CASE WHEN COALESCE(permission.can_view_records, FALSE) THEN s.section END AS section,
                CASE WHEN COALESCE(permission.can_view_records, FALSE) THEN s.contact_number END AS contact_number,
                COALESCE(permission.can_view_records, FALSE) AS can_view_sensitive_details,
                staff.first_name AS admin_first_name, staff.last_name AS admin_last_name,
                CASE WHEN COALESCE(permission.can_view_records, FALSE) THEN EXISTS (
                    SELECT 1 FROM patient_records pr WHERE pr.appointment_id=a.id
                ) END AS has_medical_record
         FROM appointments a
         JOIN users s ON s.user_id=a.user_id
         LEFT JOIN staff_schedules ss ON ss.id=a.schedule_id
         LEFT JOIN users staff ON staff.user_id=ss.user_id
         LEFT JOIN appointment_attendance attendance ON attendance.appointment_id=a.id
         LEFT JOIN staff_clinical_permissions permission ON permission.user_id=$1
         ORDER BY a.appointment_date DESC, a.appointment_time DESC, a.id DESC`,
        [staffId]
    );
    return rows;
};

export const auditClinicalRecordRead = (queryable, { actorId, actorRole, resource, subjectType, subjectIds = [], studentId = null }) => queryable.query(
    `INSERT INTO activity_logs (actor_id, actor_role, action, details)
     VALUES ($1, $2, 'clinical_record_read', $3)`,
    [actorId, actorRole, JSON.stringify({ resource, subject_type: subjectType, subject_ids: subjectIds, student_id: studentId })]
);
