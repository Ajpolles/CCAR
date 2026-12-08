import { Buffer } from 'node:buffer';

export const MAX_PATIENT_DOCUMENT_BYTES = 5 * 1024 * 1024;

const signatures = {
    'application/pdf': { extension: '.pdf', bytes: Buffer.from('%PDF-') },
    'image/png': { extension: '.png', bytes: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) },
    'image/jpeg': { extension: '.jpg', bytes: Buffer.from([0xff, 0xd8, 0xff]) },
    'image/webp': { extension: '.webp', bytes: Buffer.from('RIFF') }
};

export const validatePatientDocument = ({ name, contentType, data }) => {
    if (typeof name !== 'string' || name.length > 180 || name.includes('/') || name.includes('\\')
        || Array.from(name).some(character => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127) || !name.trim()
        || !Buffer.isBuffer(data) || data.length < 1 || data.length > MAX_PATIENT_DOCUMENT_BYTES) {
        return { valid: false, error: 'Provide a safe file name and a document up to 5 MB' };
    }
    const type = String(contentType || '').split(';')[0].trim().toLowerCase();
    const signature = signatures[type];
    const lowerName = name.toLowerCase();
    if (!signature || !lowerName.endsWith(signature.extension)
        || !data.subarray(0, signature.bytes.length).equals(signature.bytes)
        || (type === 'image/webp' && data.subarray(8, 12).toString() !== 'WEBP')) {
        return { valid: false, error: 'Only valid PDF, PNG, JPEG, or WebP documents are accepted' };
    }
    return { valid: true, name: name.trim(), mimeType: type };
};

export const insertPatientDocument = (queryable, { studentId, appointmentId = null, name, mimeType, data, uploadedBy }) => queryable.query(
    `INSERT INTO patient_documents (student_id, appointment_id, file_name, mime_type, file_data, uploaded_by)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING id, student_id, appointment_id, file_name, mime_type,
               octet_length(file_data)::int AS size_bytes, uploaded_at`,
    [studentId, appointmentId, name, mimeType, data, uploadedBy]
);
