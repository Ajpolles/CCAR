const INVALID_REQUEST = 'INVALID_CLINICAL_PERMISSION_BULK_REQUEST';

export function validateClinicalPermissionBulkRequest(body = {}) {
    const { user_ids, can_view_records, can_document, can_finalize, reason } = body;
    if (!Array.isArray(user_ids) || user_ids.length < 1 || user_ids.length > 100
        || user_ids.some(id => !Number.isSafeInteger(id) || id < 1 || id > 2147483647)
        || new Set(user_ids).size !== user_ids.length
        || [can_view_records, can_document, can_finalize].some(value => typeof value !== 'boolean')
        || (can_document && !can_view_records) || (can_finalize && !can_document)
        || typeof reason !== 'string' || !reason.trim() || reason.trim().length > 1000) {
        const error = new Error('Provide up to 100 unique active staff IDs, valid dependent access flags, and a non-empty reason');
        error.code = INVALID_REQUEST;
        throw error;
    }

    return {
        userIds: user_ids,
        permissions: { can_view_records, can_document, can_finalize },
        reason: reason.trim()
    };
}

export async function updateClinicalPermissionsForUsers(pool, { userIds, permissions, reason, changedBy }) {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const staff = await client.query(
            `SELECT user_id FROM users
             WHERE user_id=ANY($1::int[]) AND role='admin' AND is_active=TRUE
             ORDER BY user_id FOR UPDATE`, [userIds]
        );
        if (staff.rows.length !== userIds.length) {
            const error = new Error('One or more selected clinic staff accounts are no longer active');
            error.code = 'CLINICAL_PERMISSION_TARGET_NOT_FOUND';
            throw error;
        }

        const before = await client.query(
            `SELECT user_id, can_view_records, can_document, can_finalize
             FROM staff_clinical_permissions WHERE user_id=ANY($1::int[]) FOR UPDATE`, [userIds]
        );
        const previousByUserId = new Map(before.rows.map(row => [row.user_id, row]));

        for (const { user_id } of staff.rows) {
            await client.query(
                `INSERT INTO staff_clinical_permissions
                    (user_id, can_view_records, can_document, can_finalize, granted_by, updated_at)
                 VALUES ($1, $2, $3, $4, $5, CURRENT_TIMESTAMP)
                 ON CONFLICT (user_id) DO UPDATE SET
                    can_view_records=EXCLUDED.can_view_records,
                    can_document=EXCLUDED.can_document,
                    can_finalize=EXCLUDED.can_finalize,
                    granted_by=EXCLUDED.granted_by,
                    updated_at=CURRENT_TIMESTAMP`,
                [user_id, permissions.can_view_records, permissions.can_document, permissions.can_finalize, changedBy]
            );
            const previous = previousByUserId.get(user_id) || {
                can_view_records: false, can_document: false, can_finalize: false
            };
            await client.query(
                `INSERT INTO staff_clinical_permission_history
                    (user_id, previous_permissions, new_permissions, changed_by, reason)
                 VALUES ($1, $2, $3, $4, $5)`,
                [user_id, JSON.stringify(previous), JSON.stringify(permissions), changedBy, reason]
            );
            await client.query(
                `INSERT INTO activity_logs (actor_id, actor_role, action, details)
                 VALUES ($1, 'super_admin', 'clinical_permissions_updated', $2)`,
                [changedBy, JSON.stringify({ user_id, ...permissions, reason, bulk_update: true })]
            );
        }

        await client.query('COMMIT');
        return { updated: staff.rows.length };
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        client.release();
    }
}
