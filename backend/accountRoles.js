export const ACCOUNT_ROLES = Object.freeze(['student', 'staff', 'super_admin']);

export const isAccountRole = (role) => ACCOUNT_ROLES.includes(role);

export const normalizeLegacyRole = (role) => ['admin', 'doctor'].includes(role) ? 'staff' : role;

export const validateAccountRoleChange = ({
    accountId, actorId, currentRole, isActive, studentNumber, requestedRole,
    activeSuperAdminCount = 0, hasActiveClinicWork = false
}) => {
    if (!isAccountRole(requestedRole)) {
        return { status: 400, error: 'Provide one of the supported account roles' };
    }
    if (Number(accountId) === Number(actorId)) {
        return { status: 400, error: 'You cannot change your own account role' };
    }
    if (currentRole === requestedRole) {
        return { status: 400, error: 'The account already has this role' };
    }
    if (currentRole === 'staff' && requestedRole !== 'staff' && hasActiveClinicWork) {
        return { status: 409, error: 'Resolve the Staff account upcoming schedules and active appointments before changing its role' };
    }
    if (currentRole === 'super_admin' && isActive && requestedRole !== 'super_admin' && activeSuperAdminCount <= 1) {
        return { status: 409, error: 'The last active Super Admin cannot be assigned another role' };
    }
    if (requestedRole === 'student' && !(typeof studentNumber === 'string' && studentNumber.trim())) {
        return { status: 400, error: 'A student number is required when assigning the Student role' };
    }
    return null;
};
