// Profession-specific disclaimer resolution. The authoritative templates
// live in the profession_disclaimer_templates table (migration 011 /
// schema.sql); this module only maps a staff position or consultation
// service name to a profession key and loads the active template.

const SPECIALTY_PATTERNS = [
    ['Dentistry', ['dentist', 'dental', 'dentistry']],
    ['Psychology', ['psycholog', 'psychiat', 'mental health']],
    ['Pediatrics', ['pediatric', 'paediatric']],
    ['Dermatology', ['dermatolog', 'skin']],
    ['Ophthalmology', ['ophthalmolog', 'optometr', 'eye']],
    ['Orthopedics', ['orthopedic', 'orthopaedic']],
    ['Traumatology', ['traumatolog']],
    ['Anesthesiology', ['anesthesiolog']],
    ['Cardiology', ['cardiolog', 'heart']],
    ['Pulmonology', ['pulmonolog', 'respiratory']],
    ['Obstetrics and Gynecology', ['obstetric', 'gynecolog', 'gynaecolog']],
    ['General Medicine', ['general medicine', 'family medicine', 'internal medicine', 'physician']]
];

export const matchSpecialty = (text) => {
    const lower = String(text || '').trim().toLowerCase();
    if (!lower) return null;
    for (const [canonical, keywords] of SPECIALTY_PATTERNS) {
        if (keywords.some(keyword => lower.includes(keyword))) return canonical;
    }
    return null;
};

export const resolveProfessionKey = ({ position, typeName } = {}) =>
    matchSpecialty(position) || matchSpecialty(typeName) || 'general';

export const fetchDisclaimerTemplate = async (queryable, professionKey) => {
    try {
        const { rows } = await queryable.query(
            `SELECT profession_key, title, content, version FROM profession_disclaimer_templates
             WHERE profession_key=$1 AND is_active=TRUE`, [professionKey]);
        if (rows[0]) return rows[0];
        if (professionKey !== 'general') {
            const fallback = await queryable.query(
                `SELECT profession_key, title, content, version FROM profession_disclaimer_templates
                 WHERE profession_key='general' AND is_active=TRUE`);
            return fallback.rows[0] || null;
        }
        return null;
    } catch (error) {
        // Migration 011 not applied yet on this database: no profession
        // templates are enforced (the existing global consent still applies).
        if (error.code === '42P01') return null;
        throw error;
    }
};

export const validateProfessionAcknowledgment = (template, acknowledgment) => {
    if (!template) return { valid: true };
    if (!acknowledgment || acknowledgment.acknowledged !== true
        || Number(acknowledgment.version) !== Number(template.version)) {
        return { valid: false, error: `Please read and acknowledge the ${template.title} before submitting` };
    }
    return { valid: true };
};

export const professionSnapshotFields = (template) => template ? {
    profession_key: template.profession_key,
    profession_disclaimer_title: template.title,
    profession_disclaimer_version: String(template.version),
    profession_disclaimer_text: template.content
} : {};
