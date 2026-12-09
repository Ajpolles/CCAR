// Helpers for the student Doctor Selection page. Specialties are derived
// from the staff accounts' actual `position` values in the database — no
// fake doctors or specialties are invented here.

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

export const canonicalSpecialty = (position) => {
    const text = String(position || '').trim();
    if (!text) return null;
    const lower = text.toLowerCase();
    for (const [canonical, keywords] of SPECIALTY_PATTERNS) {
        if (keywords.some(keyword => lower.includes(keyword))) return canonical;
    }
    return text;
};

const CONCERN_PATTERNS = [
    ['Dentistry', ['tooth', 'teeth', 'dental', 'dentist', 'cavity', 'gum', 'toothache', 'tooth extraction']],
    ['Dermatology', ['skin', 'rash', 'acne', 'eczema', 'dermatolog']],
    ['Ophthalmology', ['eye', 'vision', 'blurry', 'ophthalm', 'optic']],
    ['Psychology', ['anxiety', 'anxious', 'depress', 'mental', 'emotional', 'panic', 'psycholog', 'stress', 'sleep disorder']],
    ['Orthopedics', ['bone', 'joint', 'fracture', 'sprain', 'orthoped', 'knee', 'ankle']],
    ['Traumatology', ['trauma', 'injury', 'injured']],
    ['Cardiology', ['chest', 'heart', 'cardio', 'palpitat']],
    ['Pulmonology', ['breath', 'lung', 'asthma', 'pulmonolog', 'wheez']],
    ['Obstetrics and Gynecology', ['pregnan', 'obstetric', 'gynecolog', 'gynaecolog']],
    ['Pediatrics', ['child', 'baby', 'toddler', 'pediatric']],
    ['Anesthesiology', ['anesthes', 'anaesthes']],
    ['General Medicine', ['fever', 'flu', 'general illness', 'not sure', 'unsure', 'dont know', "don't know"]]
];

export const suggestSpecialties = (concern) => {
    const text = String(concern || '').toLowerCase();
    if (!text.trim()) return [];
    const matched = [];
    for (const [specialty, keywords] of CONCERN_PATTERNS) {
        if (keywords.some(keyword => text.includes(keyword))) matched.push(specialty);
    }
    return matched.length ? matched : ['General Medicine'];
};
