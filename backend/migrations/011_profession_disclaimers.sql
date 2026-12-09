-- Profession-specific disclaimer templates shown during student booking.
-- The template applicable to a booking is resolved from the selected staff
-- member's profession (users.position) or, failing that, the appointment
-- type. The exact title/version/content acknowledged is snapshotted into
-- the appointment's additional_information at submission time, so editing
-- a template here never alters historical acknowledgments.
BEGIN;

CREATE TABLE IF NOT EXISTS profession_disclaimer_templates (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    profession_key VARCHAR(80) NOT NULL UNIQUE,
    title VARCHAR(160) NOT NULL CHECK (length(trim(title)) > 0),
    content TEXT NOT NULL CHECK (length(trim(content)) > 0),
    version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    updated_by INTEGER REFERENCES users(user_id) ON DELETE SET NULL,
    created_at TIMESTAMP WITHOUT TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITHOUT TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
);

INSERT INTO profession_disclaimer_templates (profession_key, title, content) VALUES
('general', 'General Consultation Disclaimer', 'This consultation is intended to assess your health concerns and discuss appropriate next steps with the clinic staff. The clinician will evaluate your condition before recommending any treatment. Additional assessments, referrals, or appointments may be necessary. Clinic appointments are not for medical emergencies; if you may be experiencing an emergency, contact local emergency services.'),
('General Medicine', 'General Medical Consultation Disclaimer', 'This consultation is intended to assess your general health concerns. The clinician will review your symptoms and history before recommending any treatment, procedure, or referral. Additional assessments or appointments may be necessary. Clinic appointments are not for medical emergencies; if you may be experiencing an emergency, contact local emergency services.'),
('Dentistry', 'Dental Consultation Disclaimer', 'This consultation is intended to assess your oral health concerns. The dentist will evaluate your condition before recommending or performing any dental procedure. Additional assessments or appointments may be necessary. Clinic appointments are not for medical emergencies; if you may be experiencing an emergency, contact local emergency services.'),
('Psychology', 'Mental Health Consultation Disclaimer', 'This consultation is intended to assess your mental health concerns and discuss appropriate support options. The clinician will evaluate your situation before recommending any treatment plan. Additional assessments, referrals, or appointments may be necessary. This booking does not replace emergency mental-health services; if you may be in crisis or experiencing an emergency, contact local emergency services or a crisis hotline immediately.'),
('Dermatology', 'Skin Consultation Disclaimer', 'This consultation is intended to assess your skin concerns. The clinician will evaluate your condition before recommending any treatment or procedure. Additional assessments or appointments may be necessary. Clinic appointments are not for medical emergencies; if you may be experiencing an emergency, contact local emergency services.'),
('Ophthalmology', 'Eye Consultation Disclaimer', 'This consultation is intended to assess your eye or vision concerns. The clinician will evaluate your condition before recommending any treatment or procedure. Additional assessments or appointments may be necessary. Clinic appointments are not for medical emergencies; if you may be experiencing an emergency, contact local emergency services.'),
('Pediatrics', 'Pediatric Consultation Disclaimer', 'This consultation is intended to assess the health concerns discussed by the student for a pediatric evaluation. The clinician will evaluate the situation before recommending any treatment. Additional assessments or appointments may be necessary. Clinic appointments are not for medical emergencies; if a child may be experiencing an emergency, contact local emergency services.'),
('Orthopedics', 'Musculoskeletal Consultation Disclaimer', 'This consultation is intended to assess bone, joint, or musculoskeletal concerns. The clinician will evaluate your condition before recommending any treatment, therapy, or procedure. Additional assessments, imaging, or appointments may be necessary. Clinic appointments are not for medical emergencies; if you may be experiencing an emergency, contact local emergency services.'),
('Traumatology', 'Trauma Consultation Disclaimer', 'This consultation is intended to assess injuries and related concerns. The clinician will evaluate your condition before recommending any treatment or procedure. Additional assessments, imaging, referrals, or appointments may be necessary. Clinic appointments are not for medical emergencies; if you may be experiencing an emergency, contact local emergency services.'),
('Cardiology', 'Cardiology Consultation Disclaimer', 'This consultation is intended to assess heart-related concerns. The clinician will evaluate your symptoms and history before recommending any treatment or further cardiac evaluation. Additional assessments or appointments may be necessary. Clinic appointments are not for medical emergencies; if you may be experiencing chest pain or another emergency, contact local emergency services immediately.'),
('Pulmonology', 'Respiratory Consultation Disclaimer', 'This consultation is intended to assess breathing or lung-related concerns. The clinician will evaluate your condition before recommending any treatment. Additional assessments or appointments may be necessary. Clinic appointments are not for medical emergencies; if you are having difficulty breathing, contact local emergency services immediately.'),
('Obstetrics and Gynecology', 'Obstetrics and Gynecology Consultation Disclaimer', 'This consultation is intended to assess concerns within obstetric and gynecologic care. The clinician will evaluate your situation before recommending any treatment or procedure. Additional assessments or appointments may be necessary. Clinic appointments are not for medical emergencies; if you may be experiencing an emergency, contact local emergency services.'),
('Anesthesiology', 'Anesthesiology Consultation Disclaimer', 'This consultation is intended to assess anesthesia-related concerns and suitability for planned procedures. The clinician will evaluate your history before making any recommendation. Additional assessments or appointments may be necessary. Clinic appointments are not for medical emergencies; if you may be experiencing an emergency, contact local emergency services.')
ON CONFLICT (profession_key) DO NOTHING;

COMMIT;
