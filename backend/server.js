import express from 'express';
import pg from 'pg';
import dotenv from 'dotenv';
import cors from 'cors';
import bcrypt from 'bcrypt';
import { randomUUID } from 'node:crypto';
import process from 'node:process';
import { Buffer } from 'node:buffer';
import { authorizeRole, createAuthenticateToken } from './auth.js';
import { createAuthRouter } from './authRoutes.js';
import { auditClinicalRecordRead, getAdminAppointments } from './clinicalPrivacy.js';
import { persistConsentAcknowledgment, validateConsentAcknowledgment } from './appointmentConsent.js';
import { fetchDisclaimerTemplate, matchSpecialty, professionSnapshotFields, resolveProfessionKey, validateProfessionAcknowledgment } from './professionDisclaimers.js';
import { buildBookingNotification, buildStatusNotification } from './appointmentNotifications.js';
import { isNotificationEmailEnabled, sendNotificationEmail } from './notificationMailer.js';
import { createNotification as saveNotification } from './notifications.js';
import { scheduleRestrictionError, validSchedulingRestrictions } from './schedulingRestrictions.js';
import { insertPatientDocument, MAX_PATIENT_DOCUMENT_BYTES, validatePatientDocument } from './patientDocuments.js';
import path from 'path';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Local development only: load backend/.env when it exists. In production
// (Render) there is no .env file — all configuration comes from environment
// variables — so a missing file must never be an error.
const localEnvPath = path.join(__dirname, '.env');
if (existsSync(localEnvPath)) {
    dotenv.config({ path: localEnvPath, quiet: true });
}

const { Pool } = pg;
const app = express();
const PORT = Number(process.env.PORT) || 5000;
const HOST = process.env.HOST || '0.0.0.0';
const JWT_SECRET = process.env.JWT_SECRET;

// Database can be configured either with a single DATABASE_URL (what hosted
// providers such as Render/Neon/Supabase supply) or with discrete DB_*
// variables (typical for a local PostgreSQL). DATABASE_URL takes precedence.
const DATABASE_URL = process.env.DATABASE_URL?.trim() || null;
const hasDatabaseUrl = Boolean(DATABASE_URL);

const requiredEnv = hasDatabaseUrl
    ? ['JWT_SECRET']
    : ['DB_USER', 'DB_HOST', 'DB_NAME', 'DB_PASSWORD', 'JWT_SECRET'];
const missingEnv = requiredEnv.filter(name => !process.env[name]?.trim());
if (missingEnv.length) {
    throw new Error(`Missing required environment variables: ${missingEnv.join(', ')} (see backend/.env.example)`);
}
if (JWT_SECRET.trim().length < 32) {
    throw new Error('JWT_SECRET must be at least 32 characters; generate a long random secret (see backend/.env.example)');
}


const corsOrigins = (
    process.env.CORS_ORIGIN ||
    'http://localhost:5173,http://127.0.0.1:5173,https://ccar-navy.vercel.app'
)
    .split(',')
    .map(origin => origin.trim().replace(/\/+$/, ''))
    .filter(Boolean);

// Vercel serves every preview deployment from its own
// https://ccar-navy-<hash>.vercel.app host, which cannot be listed ahead of
// time. That project's preview hosts are allowed by default (set
// CORS_ALLOW_VERCEL_PREVIEWS=false to opt out). This is a narrow
// project-specific pattern, never a wildcard origin.
const allowVercelPreviews = process.env.CORS_ALLOW_VERCEL_PREVIEWS !== 'false';
const vercelPreviewOrigin = /^https:\/\/ccar-navy(-[a-z0-9-]+)*\.vercel\.app$/;

app.use(cors({
    origin: (origin, callback) => {
        if (!origin
            || corsOrigins.includes(origin)
            || (allowVercelPreviews && vercelPreviewOrigin.test(origin))) {
            return callback(null, true);
        }
        // Not an error: the request proceeds without CORS headers and the
        // browser blocks the caller from reading the response.
        return callback(null, false);
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization']
}));


app.use(express.json({ limit: '1mb' }));
app.use((error, req, res, next) => {
    if (error?.type === 'entity.parse.failed' || error instanceof SyntaxError) {
        return res.status(400).json({ error: 'Request body is not valid JSON' });
    }
    if (error?.type === 'entity.too.large') {
        return res.status(413).json({ error: 'Request body is too large' });
    }
    return next(error);
});

// SSL is on automatically for non-local database hosts (hosted providers
// require it) and off for local ones. Override explicitly with DB_SSL:
//   DB_SSL=false  -> never use SSL (local Docker Compose databases, e.g.)
//   DB_SSL=true   -> always use SSL; add DB_SSL_REJECT_UNAUTHORIZED=false for
//                    providers whose certificate chain node cannot verify.
// An sslmode parameter in DATABASE_URL is honoured when DB_SSL is unset.
const resolveDatabaseSsl = () => {
    const mode = process.env.DB_SSL?.trim().toLowerCase();
    const rejectUnauthorized = process.env.DB_SSL_REJECT_UNAUTHORIZED === 'true';

    if (mode) {
        if (['false', 'disable', 'disabled', 'off', '0'].includes(mode)) return false;
        if (['true', 'require', 'required', 'on', '1'].includes(mode)) return { rejectUnauthorized };
        console.warn(`Ignoring unrecognised DB_SSL value "${process.env.DB_SSL}"; falling back to automatic detection.`);
    }

    let hostname = null;
    let sslmode = null;
    if (hasDatabaseUrl) {
        try {
            const url = new URL(DATABASE_URL);
            hostname = url.hostname;
            sslmode = url.searchParams.get('sslmode')?.toLowerCase();
        } catch {
            console.warn('DATABASE_URL is not a valid URL; PostgreSQL will report the underlying error on connect.');
        }
    } else {
        hostname = process.env.DB_HOST;
    }

    if (sslmode === 'disable') return false;
    if (sslmode === 'verify-ca' || sslmode === 'verify-full') return { rejectUnauthorized: true };
    if (sslmode === 'require' || sslmode === 'prefer') return { rejectUnauthorized };

    const isLocalHost = !hostname
        || ['localhost', '127.0.0.1', '::1'].includes(hostname.toLowerCase())
        || hostname.toLowerCase().endsWith('.local');
    return isLocalHost ? false : { rejectUnauthorized };
};

// One shared pool for the process lifetime (never per-request). Sizes and
// timeouts are env-tunable for hosted deployments.
const pool = new Pool({
    ...(hasDatabaseUrl
        ? { connectionString: DATABASE_URL }
        : {
            user: process.env.DB_USER,
            host: process.env.DB_HOST,
            database: process.env.DB_NAME,
            password: process.env.DB_PASSWORD,
            port: Number(process.env.DB_PORT) || 5432
        }),
    ssl: resolveDatabaseSsl(),
    max: Number(process.env.DB_POOL_MAX) || 10,
    connectionTimeoutMillis: Number(process.env.DB_CONNECTION_TIMEOUT_MS) || 10000,
    idleTimeoutMillis: Number(process.env.DB_IDLE_TIMEOUT_MS) || 30000,
    query_timeout: 30000
});
pool.on('error', (error) => {
    console.error('PostgreSQL pool error:', error.message);
});

const authenticateToken = createAuthenticateToken(pool, JWT_SECRET);

const handleError = (res, label, error) => {
    console.error(`${label}:`, error.message);

    return res.status(500).json({
        error: `${label} failed`
    });
};

const logActivity = async (
    actorId,
    actorRole,
    action,
    details = {}
) => {
    try {
        const validRole = actorRole || 'system';

        await pool.query(
            `INSERT INTO activity_logs
                (actor_id, actor_role, action, details)
             VALUES ($1, $2, $3, $4)`,
            [
                actorId ?? null,
                validRole,
                action,
                JSON.stringify(details)
            ]
        );
    } catch (error) {
        console.error('Activity log failed:', error.message);
    }
};

const createNotification = (queryable, notification) => saveNotification(queryable, notification,
    { emailEnabled: isNotificationEmailEnabled() });

const notifyActiveAdmins = async (queryable, notification) => {
    const { rows } = await queryable.query("SELECT user_id FROM users WHERE role='admin' AND is_active=TRUE");
    for (const { user_id: userId } of rows) {
        await createNotification(queryable, { ...notification, userId, dedupeKey: `${notification.dedupeKey}:admin:${userId}` });
    }
};

const notifyWaitlistForReleasedSlot = async (queryable, appointment) => {
    if (!appointment.appointment_type_id || !appointment.user_id) return;
    const { rows } = await queryable.query(
        `SELECT w.id, w.user_id, t.name AS type_name
         FROM appointment_waitlists w JOIN users u ON u.user_id=w.user_id
         JOIN appointment_types t ON t.id=w.appointment_type_id
         WHERE w.status IN ('active','notified') AND u.is_active=TRUE
           AND w.appointment_type_id=$1 AND $2::date BETWEEN w.start_date AND w.end_date
           AND (w.preferred_start_time IS NULL OR $3::time >= w.preferred_start_time)
           AND (w.preferred_end_time IS NULL OR $3::time < w.preferred_end_time)
           AND NOT EXISTS (SELECT 1 FROM appointment_waitlist_offers o WHERE o.waitlist_id=w.id AND o.appointment_id=$4)
         ORDER BY w.created_at, w.id FOR UPDATE OF w`,
        [appointment.appointment_type_id, appointment.appointment_date, appointment.appointment_time, appointment.id]
    );
    for (const waitlist of rows) {
        const offer = await queryable.query(
            `INSERT INTO appointment_waitlist_offers (waitlist_id, appointment_id)
             VALUES ($1, $2) ON CONFLICT (waitlist_id, appointment_id) DO NOTHING RETURNING id`, [waitlist.id, appointment.id]
        );
        if (!offer.rows[0]) continue;
        await createNotification(queryable, {
            userId: waitlist.user_id, appointmentId: appointment.id, type: 'waitlist_slot_available',
            title: 'A requested appointment time may be available',
            message: `A ${waitlist.type_name} time on ${String(appointment.appointment_date).slice(0, 10)} at ${String(appointment.appointment_time).slice(0, 5)} opened. Availability is rechecked when you book.`,
            dedupeKey: `waitlist-offer:${offer.rows[0].id}:user:${waitlist.user_id}`
        });
        await queryable.query("UPDATE appointment_waitlists SET status='notified', updated_at=CURRENT_TIMESTAMP WHERE id=$1", [waitlist.id]);
        await queryable.query(
            `UPDATE appointment_waitlist_offers SET notification_id=(SELECT id FROM notifications WHERE dedupe_key=$1)
             WHERE id=$2`, [`waitlist-offer:${offer.rows[0].id}:user:${waitlist.user_id}`, offer.rows[0].id]
        );
    }
};

const fullName = (account) =>
    [account.first_name, account.last_name]
        .filter(Boolean)
        .join(' ');

const hasText = (value) => typeof value === 'string' && Boolean(value.trim());
const optionalText = (value) => hasText(value) ? value.trim() : null;
const isValidDateOnly = (value) => {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const date = new Date(`${value}T00:00:00.000Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
};
const isValidTime = (value) => typeof value === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(value);
const timeToSeconds = (value) => {
    const [hours, minutes, seconds = 0] = value.split(':').map(Number);
    return hours * 3600 + minutes * 60 + seconds;
};
const formatTime = (seconds) => `${String(Math.floor(seconds / 3600)).padStart(2, '0')}:${String(Math.floor(seconds % 3600 / 60)).padStart(2, '0')}`;
const appointmentReference = () => `CCAR-${randomUUID().toUpperCase()}`;

const validateClinicWindow = async (queryable, date, startTime, endTime, lock = false) => {
    const { rows } = await queryable.query(
        `SELECT open_time::text AS open_time, close_time::text AS close_time, is_closed
         FROM clinic_operating_hours WHERE weekday=EXTRACT(DOW FROM $1::date)::int${lock ? ' FOR SHARE' : ''}`, [date]
    );
    if (!rows[0]) return true;
    const hours = rows[0];
    return !hours.is_closed && timeToSeconds(startTime) >= timeToSeconds(hours.open_time)
        && timeToSeconds(endTime) <= timeToSeconds(hours.close_time);
};

const validateSlotOccupancy = async (queryable, {
    scheduleId, staffId, userId, appointmentTypeId, date, time, durationMinutes,
    capacity, pendingReserves = true, ignoreAppointmentId = null
}) => {
    await queryable.query('SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))', [`staff:${staffId}`, date]);
    if (userId !== null && userId !== undefined) {
        await queryable.query('SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))', [`student:${userId}`, date]);
    }
    const { rows } = await queryable.query(
        `WITH reservations AS (
            SELECT a.id, a.user_id, a.schedule_id, a.appointment_type_id, a.appointment_date,
                   a.appointment_time, a.status, booked_staff.user_id AS booked_staff_id,
                   COALESCE(booked_type.duration_minutes, 30)::int AS booked_duration_minutes
            FROM appointments a
            LEFT JOIN staff_schedules booked_staff ON booked_staff.id=a.schedule_id
            LEFT JOIN appointment_types booked_type ON booked_type.id=a.appointment_type_id
            WHERE a.appointment_date=$1::date AND a.status IN ('pending','confirmed','checked_in','in_consultation')
              AND ($9::int IS NULL OR a.id<>$9)
         )
         SELECT COUNT(*) FILTER (WHERE user_id=$2
                    AND (appointment_date+appointment_time) < ($1::date+$6::time+($7::int*INTERVAL '1 minute'))
                    AND (appointment_date+appointment_time+(booked_duration_minutes*INTERVAL '1 minute')) > ($1::date+$6::time))::int AS student_conflicts,
                COUNT(*) FILTER (WHERE booked_staff_id=$3 AND (status<>'pending' OR $8::boolean)
                    AND (appointment_date+appointment_time) < ($1::date+$6::time+($7::int*INTERVAL '1 minute'))
                    AND (appointment_date+appointment_time+(booked_duration_minutes*INTERVAL '1 minute')) > ($1::date+$6::time)
                    AND NOT (schedule_id=$4 AND appointment_type_id=$5 AND appointment_time=$6::time))::int AS staff_conflicts,
                COUNT(*) FILTER (WHERE schedule_id=$4 AND appointment_type_id=$5 AND appointment_time=$6::time
                    AND (status<>'pending' OR $8::boolean))::int AS slot_bookings
         FROM reservations`,
        [date, userId, staffId, scheduleId, appointmentTypeId, time, durationMinutes, pendingReserves,
            ignoreAppointmentId]
    );
    if (rows[0].student_conflicts > 0) return { error: 'You already have an overlapping appointment', status: 409 };
    if (rows[0].staff_conflicts > 0) return { error: 'The staff schedule overlaps an existing appointment', status: 409 };
    if (rows[0].slot_bookings >= capacity) return { error: 'That appointment time is at capacity', status: 409 };
    return null;
};

const recordAppointmentEvent = async (client, {
    appointmentId, eventType = 'status_change', previousStatus = null,
    newStatus, actorId = null, actorRole = 'system', reason = null, metadata = {}
}) => {
    await client.query(
        `INSERT INTO appointment_status_history
            (appointment_id, event_type, previous_status, new_status, actor_id, actor_role, reason, metadata)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [appointmentId, eventType, previousStatus, newStatus, actorId, actorRole, reason, JSON.stringify(metadata)]
    );
};

const recordAttendanceEvent = (client, { appointmentId, previousStatus = null, newStatus, actorId, actorRole, reason = null }) => client.query(
    `INSERT INTO appointment_attendance_history (appointment_id, previous_status, new_status, actor_id, actor_role, reason)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [appointmentId, previousStatus, newStatus, actorId, actorRole, optionalText(reason)]
);

const removeFromWaitingQueue = async (client, { appointmentId, actorId, actorRole, reason }) => {
    const { rows } = await client.query(
        `WITH active AS (
            SELECT id, status FROM clinic_waiting_queue
            WHERE appointment_id=$1 AND status IN ('waiting','called','in_consultation') FOR UPDATE
         ), updated AS (
            UPDATE clinic_waiting_queue q SET status='removed', removed_at=CURRENT_TIMESTAMP, removal_reason=$2
            FROM active WHERE q.id=active.id
            RETURNING q.id, active.status AS previous_status
         ) SELECT * FROM updated`, [appointmentId, reason]
    );
    if (!rows[0]) return;
    await client.query(
        `INSERT INTO clinic_waiting_queue_history (queue_entry_id, previous_status, new_status, actor_id, actor_role, reason)
         VALUES ($1, $2, 'removed', $3, $4, $5)`, [rows[0].id, rows[0].previous_status, actorId, actorRole, reason]
    );
};

// Individual clinical-permission grants no longer gate staff access: any
// authenticated staff (admin) or super_admin account may review appointments
// and related student records. Role authorization (authorizeRole) and
// clinical_record_read audit logging remain enforced at the routes below.

// The queue is for the day the student actually arrived and was checked
// in, not the booked appointment_date: staff can record attendance on a
// different day than the scheduled date, and that student belongs in
// today's queue (the Waiting Queue page defaults to today).
const addToWaitingQueue = async (client, { appointmentId, actorId, actorRole }) => {
    const { rows: [{ queue_date: date }] } = await client.query('SELECT CURRENT_DATE::text AS queue_date');
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))', ['clinic-waiting-queue', date]);
    const existing = await client.query(
        `SELECT id, status, queue_date::text AS queue_date FROM clinic_waiting_queue WHERE appointment_id=$1 FOR UPDATE`,
        [appointmentId]
    );
    const position = await client.query(
        `SELECT COALESCE(MAX(position), 0)::int + 1 AS next_position
         FROM clinic_waiting_queue WHERE queue_date=$1::date AND status IN ('waiting','called','in_consultation')`, [date]
    );
    const recordHistory = (queueEntryId, previousStatus, newStatus) => client.query(
        `INSERT INTO clinic_waiting_queue_history (queue_entry_id, previous_status, new_status, actor_id, actor_role)
         VALUES ($1, $2, $3, $4, $5)`, [queueEntryId, previousStatus, newStatus, actorId, actorRole]
    );
    if (existing.rows[0]) {
        const entry = existing.rows[0];
        // Already actively queued for today: nothing to do (unique
        // appointment_id means this single row is the only entry ever).
        if (['waiting', 'called', 'in_consultation'].includes(entry.status) && entry.queue_date === date) return entry;
        if (['waiting', 'called', 'in_consultation'].includes(entry.status)) {
            // Checked in on an earlier/later day than queued: move the
            // active entry to today's queue, keeping its call state.
            const { rows } = await client.query(
                `UPDATE clinic_waiting_queue SET queue_date=$1::date, position=$2, added_by=$3
                 WHERE id=$4 RETURNING id, appointment_id, queue_date::text AS queue_date, position, status, created_at`,
                [date, position.rows[0].next_position, actorId, entry.id]
            );
            await recordHistory(entry.id, entry.status, entry.status);
            return rows[0];
        }
        // Removed/completed entry from a previous attendance record:
        // revive it as today's waiting entry instead of returning a
        // dead row the queue listing can never show.
        const { rows } = await client.query(
            `UPDATE clinic_waiting_queue SET status='waiting', queue_date=$1::date, position=$2, added_by=$3,
                    assigned_staff_id=NULL, called_at=NULL, removed_at=NULL, removal_reason=NULL
             WHERE id=$4 RETURNING id, appointment_id, queue_date::text AS queue_date, position, status, created_at`,
            [date, position.rows[0].next_position, actorId, entry.id]
        );
        await recordHistory(entry.id, entry.status, 'waiting');
        return rows[0];
    }
    const { rows } = await client.query(
        `INSERT INTO clinic_waiting_queue (appointment_id, queue_date, position, added_by)
         VALUES ($1, $2::date, $3, $4) RETURNING id, appointment_id, queue_date::text AS queue_date, position, status, created_at`,
        [appointmentId, date, position.rows[0].next_position, actorId]
    );
    await recordHistory(rows[0].id, null, 'waiting');
    return rows[0];
};

// ========================================
// HEALTH CHECK
// ========================================

app.get('/api/health', async (req, res) => {
    try {
        const result = await pool.query(
            'SELECT current_database() AS database'
        );

        res.json({
            status: 'ok',
            database: result.rows[0].database
        });
    } catch (error) {
        // 503 (not the generic 500 payload) lets platform health checks such
        // as Render's distinguish "process up, database down".
        console.error('Database health check:', error.message);
        res.status(503).json({ status: 'error', database: 'unreachable' });
    }
});

// ========================================
// STUDENT REGISTRATION
// ========================================

app.get('/api/notifications', authenticateToken, async (req, res) => {
    const limit = Math.min(Math.max(Number.parseInt(req.query.limit, 10) || 20, 1), 100);
    const offset = Math.max(Number.parseInt(req.query.offset, 10) || 0, 0);
    try {
        const [items, unread] = await Promise.all([
            pool.query(
                `SELECT id, appointment_id, type, title, message, is_read, created_at, read_at
                 FROM notifications WHERE user_id=$1 ORDER BY created_at DESC, id DESC LIMIT $2 OFFSET $3`,
                [req.user.id, limit, offset]
            ),
            pool.query('SELECT COUNT(*)::int AS count FROM notifications WHERE user_id=$1 AND is_read=FALSE', [req.user.id])
        ]);
        res.json({ notifications: items.rows, unread_count: unread.rows[0].count, limit, offset });
    } catch (error) {
        handleError(res, 'Fetching notifications', error);
    }
});

app.patch('/api/notifications/:id/read', authenticateToken, async (req, res) => {
    if (!accountIdIsValid(req.params.id)) return res.status(400).json({ error: 'Notification ID is invalid' });
    try {
        const { rows } = await pool.query(
            `UPDATE notifications SET is_read=TRUE, read_at=COALESCE(read_at, CURRENT_TIMESTAMP)
             WHERE id=$1 AND user_id=$2 RETURNING id, appointment_id, type, title, message, is_read, created_at, read_at`,
            [Number(req.params.id), req.user.id]
        );
        if (!rows[0]) return res.status(404).json({ error: 'Notification not found' });
        res.json({ notification: rows[0] });
    } catch (error) {
        handleError(res, 'Marking notification as read', error);
    }
});

app.patch('/api/notifications/read-all', authenticateToken, async (req, res) => {
    try {
        const { rowCount } = await pool.query(
            'UPDATE notifications SET is_read=TRUE, read_at=CURRENT_TIMESTAMP WHERE user_id=$1 AND is_read=FALSE',
            [req.user.id]
        );
        res.json({ marked_read: rowCount });
    } catch (error) {
        handleError(res, 'Marking notifications as read', error);
    }
});

app.get('/api/admin/attendance-policy', authenticateToken, authorizeRole(['admin', 'super_admin']), async (req, res) => {
    try {
        const { rows } = await pool.query(
            'SELECT self_checkin_enabled, timezone, opens_minutes_before, closes_minutes_after, updated_by, updated_at FROM clinic_attendance_policy WHERE id=1'
        );
        res.json(rows[0] || { self_checkin_enabled: false, timezone: null, opens_minutes_before: null, closes_minutes_after: null });
    } catch (error) {
        handleError(res, 'Fetching attendance policy', error);
    }
});

app.get('/api/admin/appointment-policy', authenticateToken, authorizeRole(['admin', 'super_admin']), async (req, res) => {
    try {
        const { rows } = await pool.query('SELECT * FROM clinic_appointment_policy WHERE id=1');
        res.json(rows[0]);
    } catch (error) { handleError(res, 'Fetching appointment policy', error); }
});

app.put('/api/admin/appointment-policy', authenticateToken, authorizeRole(['admin', 'super_admin']), async (req, res) => {
    const { pending_requests_reserve_capacity, pending_expiration_minutes, max_active_appointments_per_student,
        student_cancellation_deadline_hours, clinic_timezone, reminder_offsets_minutes, reason } = req.body || {};
    const validNullableInt = (value, min, max) => value === null || value === undefined
        || (Number.isInteger(value) && value >= min && value <= max);
    const offsetsValid = Array.isArray(reminder_offsets_minutes) && reminder_offsets_minutes.length <= 10
        && reminder_offsets_minutes.every(value => Number.isInteger(value) && value >= 1 && value <= 10080)
        && new Set(reminder_offsets_minutes).size === reminder_offsets_minutes.length;
    if (typeof pending_requests_reserve_capacity !== 'boolean'
        || !validNullableInt(pending_expiration_minutes, 5, 43200)
        || !validNullableInt(max_active_appointments_per_student, 1, 100)
        || !validNullableInt(student_cancellation_deadline_hours, 0, 720)
        || !offsetsValid
        || (clinic_timezone !== null && clinic_timezone !== undefined && (typeof clinic_timezone !== 'string' || clinic_timezone.length > 100))
        || ((reminder_offsets_minutes.length > 0 || student_cancellation_deadline_hours !== null) && !hasText(clinic_timezone))
        || !hasText(reason) || reason.trim().length > 1000) {
        return res.status(400).json({ error: 'Provide valid policy values and a non-empty reason; reminder offsets require an approved timezone' });
    }
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        if (clinic_timezone) {
            const zone = await client.query('SELECT 1 FROM pg_timezone_names WHERE name=$1', [clinic_timezone]);
            if (!zone.rows[0]) {
                await client.query('ROLLBACK');
                return res.status(400).json({ error: 'Reminder timezone must be a valid IANA timezone' });
            }
        }
        const before = await client.query('SELECT * FROM clinic_appointment_policy WHERE id=1 FOR UPDATE');
        const { rows } = await client.query(
            `UPDATE clinic_appointment_policy SET pending_requests_reserve_capacity=$1, pending_expiration_minutes=$2,
                max_active_appointments_per_student=$3, student_cancellation_deadline_hours=$4,
                clinic_timezone=$5, reminder_offsets_minutes=$6::smallint[], updated_by=$7, updated_at=CURRENT_TIMESTAMP
             WHERE id=1 RETURNING *`,
            [pending_requests_reserve_capacity, pending_expiration_minutes ?? null, max_active_appointments_per_student ?? null,
                student_cancellation_deadline_hours ?? null, optionalText(clinic_timezone), reminder_offsets_minutes, req.user.id]
        );
        await client.query(
            `INSERT INTO clinic_appointment_policy_history (previous_values, new_values, changed_by, reason) VALUES ($1, $2, $3, $4)`,
            [JSON.stringify(before.rows[0]), JSON.stringify(rows[0]), req.user.id, reason.trim()]
        );
        await client.query(
            `INSERT INTO activity_logs (actor_id, actor_role, action, details) VALUES ($1, $2, 'appointment_policy_updated', $3)`,
            [req.user.id, req.user.role, JSON.stringify({ reason: reason.trim(), new_values: rows[0] })]
        );
        await client.query('COMMIT');
        res.json(rows[0]);
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        handleError(res, 'Updating appointment policy', error);
    } finally { client.release(); }
});

app.get('/api/admin/clinical-permissions', authenticateToken, authorizeRole(['super_admin']), async (req, res) => {
    try {
        const { rows } = await pool.query(
            `SELECT u.user_id, u.first_name, u.last_name, u.email, u.position,
                    COALESCE(p.can_view_records, FALSE) AS can_view_records,
                    COALESCE(p.can_document, FALSE) AS can_document,
                    COALESCE(p.can_finalize, FALSE) AS can_finalize,
                    p.updated_at, grantor.first_name AS granted_by_first_name, grantor.last_name AS granted_by_last_name
             FROM users u LEFT JOIN staff_clinical_permissions p ON p.user_id=u.user_id
             LEFT JOIN users grantor ON grantor.user_id=p.granted_by
             WHERE u.role='admin' AND u.is_active=TRUE ORDER BY u.last_name, u.first_name, u.user_id`
        );
        res.json(rows);
    } catch (error) {
        handleError(res, 'Fetching clinical access settings', error);
    }
});

app.put('/api/admin/clinical-permissions/:userId', authenticateToken, authorizeRole(['super_admin']), async (req, res) => {
    const { can_view_records, can_document, can_finalize, reason } = req.body || {};
    if (!accountIdIsValid(req.params.userId) || [can_view_records, can_document, can_finalize].some(value => typeof value !== 'boolean')
        || (can_document && !can_view_records) || (can_finalize && !can_document)
        || typeof reason !== 'string' || !hasText(reason) || reason.trim().length > 1000) {
        return res.status(400).json({ error: 'Provide valid clinical access flags, a non-empty reason, and the required permission dependencies' });
    }
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const staff = await client.query("SELECT user_id FROM users WHERE user_id=$1 AND role='admin' AND is_active=TRUE FOR UPDATE", [Number(req.params.userId)]);
        if (!staff.rows[0]) {
            await client.query('ROLLBACK');
            return res.status(404).json({ error: 'Active clinic staff account not found' });
        }
        const before = await client.query('SELECT can_view_records, can_document, can_finalize FROM staff_clinical_permissions WHERE user_id=$1 FOR UPDATE', [staff.rows[0].user_id]);
        const permissions = { can_view_records, can_document, can_finalize };
        await client.query(
            `INSERT INTO staff_clinical_permissions (user_id, can_view_records, can_document, can_finalize, granted_by, updated_at)
             VALUES ($1, $2, $3, $4, $5, CURRENT_TIMESTAMP)
             ON CONFLICT (user_id) DO UPDATE SET can_view_records=EXCLUDED.can_view_records,
                can_document=EXCLUDED.can_document, can_finalize=EXCLUDED.can_finalize, granted_by=EXCLUDED.granted_by, updated_at=CURRENT_TIMESTAMP`,
            [staff.rows[0].user_id, can_view_records, can_document, can_finalize, req.user.id]
        );
        const previous = before.rows[0] || { can_view_records: false, can_document: false, can_finalize: false };
        await client.query(
            `INSERT INTO staff_clinical_permission_history (user_id, previous_permissions, new_permissions, changed_by, reason)
             VALUES ($1, $2, $3, $4, $5)`,
            [staff.rows[0].user_id, JSON.stringify(previous), JSON.stringify(permissions), req.user.id, reason.trim()]
        );
        await client.query(
            `INSERT INTO activity_logs (actor_id, actor_role, action, details) VALUES ($1, $2, 'clinical_permissions_updated', $3)`,
            [req.user.id, req.user.role, JSON.stringify({ user_id: staff.rows[0].user_id, ...permissions, reason: reason.trim() })]
        );
        await client.query('COMMIT');
        res.json({ user_id: staff.rows[0].user_id, ...permissions });
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        handleError(res, 'Updating clinical access settings', error);
    } finally {
        client.release();
    }
});

app.put('/api/admin/attendance-policy', authenticateToken, authorizeRole(['admin', 'super_admin']), async (req, res) => {
    const { self_checkin_enabled, timezone, opens_minutes_before, closes_minutes_after } = req.body || {};
    if (typeof self_checkin_enabled !== 'boolean'
        || (self_checkin_enabled && (typeof timezone !== 'string' || !timezone.trim() || timezone.length > 100
            || !Number.isInteger(opens_minutes_before) || opens_minutes_before < 0 || opens_minutes_before > 1440
            || !Number.isInteger(closes_minutes_after) || closes_minutes_after < 0 || closes_minutes_after > 1440))) {
        return res.status(400).json({ error: 'Enabled self check-in requires a timezone and valid before/after windows (0–1440 minutes)' });
    }
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const before = await client.query('SELECT self_checkin_enabled, timezone, opens_minutes_before, closes_minutes_after FROM clinic_attendance_policy WHERE id=1 FOR UPDATE');
        const normalizedTimezone = self_checkin_enabled ? timezone.trim() : null;
        if (self_checkin_enabled) {
            const validTimezone = await client.query('SELECT 1 FROM pg_timezone_names WHERE name=$1', [normalizedTimezone]);
            if (!validTimezone.rows[0]) {
                await client.query('ROLLBACK');
                return res.status(400).json({ error: 'Choose a timezone recognized by PostgreSQL' });
            }
        }
        const { rows } = await client.query(
            `INSERT INTO clinic_attendance_policy (id, self_checkin_enabled, timezone, opens_minutes_before, closes_minutes_after, updated_by)
             VALUES (1, $1, $2, $3, $4, $5)
             ON CONFLICT (id) DO UPDATE SET self_checkin_enabled=EXCLUDED.self_checkin_enabled, timezone=EXCLUDED.timezone,
                opens_minutes_before=EXCLUDED.opens_minutes_before, closes_minutes_after=EXCLUDED.closes_minutes_after,
                updated_by=EXCLUDED.updated_by, updated_at=CURRENT_TIMESTAMP
             RETURNING self_checkin_enabled, timezone, opens_minutes_before, closes_minutes_after, updated_by, updated_at`,
            [self_checkin_enabled, normalizedTimezone, self_checkin_enabled ? opens_minutes_before : null,
                self_checkin_enabled ? closes_minutes_after : null, req.user.id]
        );
        await client.query(`INSERT INTO activity_logs (actor_id, actor_role, action, details) VALUES ($1, $2, 'attendance_policy_updated', $3)`,
            [req.user.id, req.user.role, JSON.stringify({ previous: before.rows[0] || null,
                next: { self_checkin_enabled, timezone: normalizedTimezone,
                    opens_minutes_before: self_checkin_enabled ? opens_minutes_before : null,
                    closes_minutes_after: self_checkin_enabled ? closes_minutes_after : null } })]);
        await client.query('COMMIT');
        res.json({ policy: rows[0] });
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        handleError(res, 'Updating attendance policy', error);
    } finally {
        client.release();
    }
});

app.get('/api/attendance-policy', authenticateToken, async (req, res) => {
    try {
        const { rows } = await pool.query(
            'SELECT self_checkin_enabled, timezone, opens_minutes_before, closes_minutes_after FROM clinic_attendance_policy WHERE id=1'
        );
        res.json(rows[0] || { self_checkin_enabled: false, timezone: null, opens_minutes_before: null, closes_minutes_after: null });
    } catch (error) {
        handleError(res, 'Fetching student check-in policy', error);
    }
});

app.get('/api/appointments/:id/attendance', authenticateToken, authorizeRole(['student']), async (req, res) => {
    if (!accountIdIsValid(req.params.id)) return res.status(400).json({ error: 'Appointment ID is invalid' });
    try {
        const owner = await pool.query('SELECT id FROM appointments WHERE id=$1 AND user_id=$2', [Number(req.params.id), req.user.id]);
        if (!owner.rows[0]) return res.status(404).json({ error: 'Appointment not found' });
        const { rows } = await pool.query(
            `SELECT id, appointment_id, status, checked_in_at, reason, updated_at
             FROM appointment_attendance WHERE appointment_id=$1`, [Number(req.params.id)]
        );
        res.json({ attendance: rows[0] || null });
    } catch (error) {
        handleError(res, 'Fetching appointment attendance', error);
    }
});

app.post('/api/appointments/:id/check-in', authenticateToken, authorizeRole(['student']), async (req, res) => {
    if (!accountIdIsValid(req.params.id)) return res.status(400).json({ error: 'Appointment ID is invalid' });
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const appointment = await client.query(
            `SELECT id, appointment_date::text AS appointment_date, appointment_time FROM appointments
             WHERE id=$1 AND user_id=$2 AND status='confirmed' FOR UPDATE`, [Number(req.params.id), req.user.id]
        );
        if (!appointment.rows[0]) {
            await client.query('ROLLBACK');
            return res.status(404).json({ error: 'Confirmed appointment not found' });
        }
        const policy = await client.query('SELECT * FROM clinic_attendance_policy WHERE id=1 FOR SHARE');
        if (!policy.rows[0]?.self_checkin_enabled) {
            await client.query('ROLLBACK');
            return res.status(403).json({ error: 'Student self check-in is not configured by the clinic' });
        }
        const inWindow = await client.query(
            `SELECT timezone($1, CURRENT_TIMESTAMP) BETWEEN
                    ($2::date + $3::time) - ($4::int * INTERVAL '1 minute') AND
                    ($2::date + $3::time) + ($5::int * INTERVAL '1 minute') AS valid`,
            [policy.rows[0].timezone, appointment.rows[0].appointment_date, appointment.rows[0].appointment_time,
                policy.rows[0].opens_minutes_before, policy.rows[0].closes_minutes_after]
        );
        if (!inWindow.rows[0].valid) {
            await client.query('ROLLBACK');
            return res.status(409).json({ error: 'Check-in is outside the clinic-configured window' });
        }
        const { rows } = await client.query(
            `INSERT INTO appointment_attendance (appointment_id, status, checked_in_at, recorded_by)
             VALUES ($1, 'checked_in', CURRENT_TIMESTAMP, $2)
             RETURNING id, appointment_id, status, checked_in_at, reason, updated_at`, [Number(req.params.id), req.user.id]
        );
        await recordAttendanceEvent(client, { appointmentId: Number(req.params.id), newStatus: 'checked_in', actorId: req.user.id, actorRole: req.user.role });
        const queueEntry = await addToWaitingQueue(client, { appointmentId: Number(req.params.id),
            actorId: req.user.id, actorRole: req.user.role });
        await client.query(`INSERT INTO activity_logs (actor_id, actor_role, action, details) VALUES ($1, $2, 'appointment_self_checked_in', $3)`,
            [req.user.id, req.user.role, JSON.stringify({ appointment_id: Number(req.params.id) })]);
        await client.query('COMMIT');
        res.json({ attendance: rows[0], queue_entry: queueEntry });
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        if (error.code === '23505') return res.status(409).json({ error: 'Attendance has already been recorded for this appointment' });
        handleError(res, 'Checking in for appointment', error);
    } finally {
        client.release();
    }
});

app.get('/api/admin/attendance', authenticateToken, authorizeRole(['admin', 'super_admin']), async (req, res) => {
    const date = req.query.date;
    if (date && !isValidDateOnly(date)) return res.status(400).json({ error: 'Choose a valid date' });
    try {
        const { rows } = await pool.query(
            `SELECT a.id AS appointment_id, a.reference_number, a.appointment_date::text AS appointment_date,
                    a.appointment_time::text AS appointment_time, a.status AS appointment_status,
                    s.student_number, concat_ws(' ', s.first_name, s.last_name) AS student_name,
                    COALESCE(ar.status, 'not_checked_in') AS attendance_status, ar.checked_in_at, ar.reason
             FROM appointments a JOIN users s ON s.user_id=a.user_id
             LEFT JOIN appointment_attendance ar ON ar.appointment_id=a.id
             WHERE ($1::date IS NULL OR a.appointment_date=$1::date)
             ORDER BY a.appointment_date, a.appointment_time, a.id`, [date || null]
        );
        await auditClinicalRecordRead(pool, { actorId: req.user.id, actorRole: req.user.role,
            resource: 'appointment_attendance_list', subjectType: 'appointment', subjectIds: rows.map(row => row.appointment_id) });
        res.json(rows);
    } catch (error) {
        handleError(res, 'Fetching attendance queue', error);
    }
});

app.put('/api/admin/appointments/:id/attendance', authenticateToken, authorizeRole(['admin', 'super_admin']), async (req, res) => {
    const { status, reason } = req.body || {};
    if (!accountIdIsValid(req.params.id) || !['checked_in', 'late', 'no_show', 'excused'].includes(status)
        || (reason !== undefined && (typeof reason !== 'string' || reason.length > 1000))
        || (['no_show', 'excused'].includes(status) && !hasText(reason))) {
        return res.status(400).json({ error: 'Provide a valid attendance status and a reason for no-show or excused records' });
    }
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const appointment = await client.query(
            `SELECT id, status, appointment_date::text AS appointment_date FROM appointments WHERE id=$1 AND status NOT IN ('cancelled','rejected') FOR UPDATE`, [Number(req.params.id)]
        );
        if (!appointment.rows[0]) {
            await client.query('ROLLBACK');
            return res.status(404).json({ error: 'Appointment not found or attendance cannot be changed' });
        }
        const current = await client.query('SELECT status, checked_in_at, reason FROM appointment_attendance WHERE appointment_id=$1 FOR UPDATE', [Number(req.params.id)]);
        if (current.rows[0]?.status === status && (optionalText(reason) || null) === (current.rows[0].reason || null)) {
            await client.query('ROLLBACK');
            return res.status(409).json({ error: 'Attendance already has that status' });
        }
        const { rows } = await client.query(
            `INSERT INTO appointment_attendance (appointment_id, status, checked_in_at, recorded_by, reason)
             VALUES ($1, $2, CASE WHEN $2::varchar IN ('checked_in','late') THEN CURRENT_TIMESTAMP ELSE NULL END, $3, $4)
             ON CONFLICT (appointment_id) DO UPDATE SET status=EXCLUDED.status,
                checked_in_at=CASE WHEN EXCLUDED.status IN ('checked_in','late')
                    THEN COALESCE(appointment_attendance.checked_in_at, CURRENT_TIMESTAMP) ELSE NULL END,
                recorded_by=EXCLUDED.recorded_by, reason=EXCLUDED.reason, updated_at=CURRENT_TIMESTAMP
             RETURNING id, appointment_id, status, checked_in_at, recorded_by, reason, updated_at`,
            [Number(req.params.id), status, req.user.id, optionalText(reason)]
        );
        await recordAttendanceEvent(client, { appointmentId: Number(req.params.id), previousStatus: current.rows[0]?.status,
            newStatus: status, actorId: req.user.id, actorRole: req.user.role, reason });
        const queueEntry = ['checked_in', 'late'].includes(status)
            ? await addToWaitingQueue(client, { appointmentId: Number(req.params.id),
                actorId: req.user.id, actorRole: req.user.role })
            : null;
        await client.query(`INSERT INTO activity_logs (actor_id, actor_role, action, details) VALUES ($1, $2, 'appointment_attendance_updated', $3)`,
            [req.user.id, req.user.role, JSON.stringify({ appointment_id: Number(req.params.id), previous_status: current.rows[0]?.status || null, status })]);
        if (['no_show', 'excused'].includes(status)) await removeFromWaitingQueue(client, {
            appointmentId: Number(req.params.id), actorId: req.user.id, actorRole: req.user.role,
            reason: optionalText(reason) || `Attendance marked ${status}`
        });
        await client.query('COMMIT');
        res.json({ attendance: rows[0], queue_entry: queueEntry });
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        handleError(res, 'Updating appointment attendance', error);
    } finally {
        client.release();
    }
});

app.get('/api/admin/appointments/:id/attendance-history', authenticateToken, authorizeRole(['admin', 'super_admin']), async (req, res) => {
    if (!accountIdIsValid(req.params.id)) return res.status(400).json({ error: 'Appointment ID is invalid' });
    try {
        const appointment = await pool.query('SELECT id FROM appointments WHERE id=$1', [Number(req.params.id)]);
        if (!appointment.rows[0]) return res.status(404).json({ error: 'Appointment not found' });
        const { rows } = await pool.query(
            `SELECT h.id, h.previous_status, h.new_status, h.actor_role, h.reason, h.created_at,
                    u.first_name AS actor_first_name, u.last_name AS actor_last_name
             FROM appointment_attendance_history h LEFT JOIN users u ON u.user_id=h.actor_id
             WHERE h.appointment_id=$1 ORDER BY h.created_at, h.id`, [Number(req.params.id)]
        );
        await auditClinicalRecordRead(pool, { actorId: req.user.id, actorRole: req.user.role,
            resource: 'appointment_attendance_history', subjectType: 'appointment', subjectIds: [Number(req.params.id)] });
        res.json(rows);
    } catch (error) {
        handleError(res, 'Fetching attendance history', error);
    }
});

app.get('/api/admin/waiting-queue', authenticateToken, authorizeRole(['admin', 'super_admin']), async (req, res) => {
    const date = req.query.date;
    if (date && !isValidDateOnly(date)) return res.status(400).json({ error: 'Choose a valid queue date' });
    try {
        // Each staff member (admin) sees only students whose appointment is
        // assigned to them: via the booked schedule (staff_schedules.user_id)
        // or, once a consultation starts, queue.assigned_staff_id. Students
        // booked to another staff member never appear in their queue;
        // super_admin keeps the clinic-wide view.
        const { rows } = await pool.query(
            `SELECT q.id AS queue_entry_id, q.appointment_id, q.queue_date::text AS queue_date, q.position,
                    q.status AS queue_status, q.created_at AS queue_entered_at, q.called_at,
                    EXTRACT(EPOCH FROM (CURRENT_TIMESTAMP - q.created_at))::int AS waiting_seconds,
                    a.reference_number, a.appointment_date::text AS appointment_date,
                    a.appointment_time::text AS appointment_time, a.status AS appointment_status,
                    ar.status AS attendance_status, ar.checked_in_at,
                    s.student_number, concat_ws(' ', s.first_name, s.last_name) AS student_name,
                    t.name AS appointment_type_name,
                    COALESCE(ss.user_id, q.assigned_staff_id) AS assigned_staff_id,
                    staff.first_name AS staff_first_name, staff.last_name AS staff_last_name
             FROM clinic_waiting_queue q JOIN appointments a ON a.id=q.appointment_id
             JOIN users s ON s.user_id=a.user_id
             LEFT JOIN staff_schedules ss ON ss.id=a.schedule_id
             LEFT JOIN appointment_attendance ar ON ar.appointment_id=a.id
             LEFT JOIN appointment_types t ON t.id=a.appointment_type_id
             LEFT JOIN users staff ON staff.user_id=COALESCE(ss.user_id, q.assigned_staff_id)
             WHERE q.queue_date=COALESCE($1::date, CURRENT_DATE) AND q.status IN ('waiting','called','in_consultation')
                   AND ($2::boolean OR ss.user_id=$3 OR q.assigned_staff_id=$3)
             ORDER BY q.position, q.created_at, q.id`,
            [date || null, req.user.role === 'super_admin', req.user.id]
        );
        res.json(rows);
    } catch (error) {
        handleError(res, 'Fetching clinic waiting queue', error);
    }
});

app.post('/api/admin/waiting-queue/:appointmentId', authenticateToken, authorizeRole(['admin', 'super_admin']), async (req, res) => {
    if (!accountIdIsValid(req.params.appointmentId)) return res.status(400).json({ error: 'Appointment ID is invalid' });
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const appointmentResult = await client.query(
            `SELECT a.id, a.appointment_date::text AS appointment_date, a.status,
                    ar.status AS attendance_status, CURRENT_DATE::text AS queue_date,
                    ss.user_id AS assigned_staff_id
             FROM appointments a LEFT JOIN appointment_attendance ar ON ar.appointment_id=a.id
             LEFT JOIN staff_schedules ss ON ss.id=a.schedule_id
             WHERE a.id=$1 FOR UPDATE OF a`, [Number(req.params.appointmentId)]
        );
        const appointment = appointmentResult.rows[0];
        // Staff may only queue students booked to them (super_admin: anyone).
        const notYours = appointment && req.user.role !== 'super_admin'
            && String(appointment.assigned_staff_id ?? '') !== String(req.user.id);
        if (!appointment || notYours || !['pending','confirmed'].includes(appointment.status)) {
            await client.query('ROLLBACK');
            return res.status(404).json({ error: 'Appointment not found or not eligible for the waiting queue' });
        }
        if (!['checked_in', 'late'].includes(appointment.attendance_status)) {
            await client.query('ROLLBACK');
            return res.status(409).json({ error: 'Record student attendance before adding the appointment to the queue' });
        }
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))', ['clinic-waiting-queue', appointment.queue_date]);
        const position = await client.query(
            `SELECT COALESCE(MAX(position), 0)::int + 1 AS next_position
             FROM clinic_waiting_queue WHERE queue_date=$1::date AND status IN ('waiting','called','in_consultation')`, [appointment.queue_date]
        );
        const { rows } = await client.query(
            `INSERT INTO clinic_waiting_queue (appointment_id, queue_date, position, added_by)
             VALUES ($1, $2::date, $3, $4)
             RETURNING id, appointment_id, queue_date::text AS queue_date, position, status, created_at`,
            [appointment.id, appointment.queue_date, position.rows[0].next_position, req.user.id]
        );
        await client.query(
            `INSERT INTO clinic_waiting_queue_history (queue_entry_id, new_status, actor_id, actor_role)
             VALUES ($1, 'waiting', $2, $3)`, [rows[0].id, req.user.id, req.user.role]
        );
        await client.query(`INSERT INTO activity_logs (actor_id, actor_role, action, details) VALUES ($1, $2, 'appointment_added_to_waiting_queue', $3)`,
            [req.user.id, req.user.role, JSON.stringify({ appointment_id: appointment.id, queue_entry_id: rows[0].id, position: rows[0].position })]);
        await client.query('COMMIT');
        res.status(201).json({ entry: rows[0] });
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        if (error.code === '23505') return res.status(409).json({ error: 'Appointment is already in the waiting queue' });
        handleError(res, 'Adding appointment to waiting queue', error);
    } finally {
        client.release();
    }
});

app.patch('/api/admin/waiting-queue/:entryId/status', authenticateToken, authorizeRole(['admin', 'super_admin']), async (req, res) => {
    const { status, reason } = req.body || {};
    if (!accountIdIsValid(req.params.entryId) || !['waiting', 'called', 'removed'].includes(status)
        || (reason !== undefined && (typeof reason !== 'string' || reason.length > 1000))
        || (status === 'removed' && !hasText(reason))) {
        return res.status(400).json({ error: 'Provide a valid queue status and a reason when removing the entry' });
    }
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const current = await client.query(
            `SELECT q.id, q.appointment_id, q.status, q.assigned_staff_id AS queue_staff_id,
                    ss.user_id AS assigned_staff_id
             FROM clinic_waiting_queue q
             JOIN appointments a ON a.id=q.appointment_id
             LEFT JOIN staff_schedules ss ON ss.id=a.schedule_id
             WHERE q.id=$1 FOR UPDATE OF q`, [Number(req.params.entryId)]);
        // Staff may only act on queue entries for students booked to them.
        const notYours = current.rows[0] && req.user.role !== 'super_admin'
            && String(current.rows[0].assigned_staff_id ?? '') !== String(req.user.id)
            && String(current.rows[0].queue_staff_id ?? '') !== String(req.user.id);
        if (!current.rows[0] || notYours || current.rows[0].status === 'removed') {
            await client.query('ROLLBACK');
            return res.status(404).json({ error: 'Active queue entry not found' });
        }
        if (current.rows[0].status === status) {
            await client.query('ROLLBACK');
            return res.status(409).json({ error: 'Queue entry already has that status' });
        }
        const { rows } = await client.query(
            `UPDATE clinic_waiting_queue SET status=$1, called_at=CASE WHEN $1::varchar='called' THEN COALESCE(called_at, CURRENT_TIMESTAMP) ELSE called_at END,
                removed_at=CASE WHEN $1::varchar='removed' THEN CURRENT_TIMESTAMP ELSE NULL END,
                removal_reason=CASE WHEN $1::varchar='removed' THEN $2 ELSE NULL END
             WHERE id=$3 RETURNING id, appointment_id, queue_date::text AS queue_date, position, status, created_at, called_at, removed_at, removal_reason`,
            [status, optionalText(reason), Number(req.params.entryId)]
        );
        await client.query(
            `INSERT INTO clinic_waiting_queue_history (queue_entry_id, previous_status, new_status, actor_id, actor_role, reason)
             VALUES ($1, $2, $3, $4, $5, $6)`,
            [rows[0].id, current.rows[0].status, status, req.user.id, req.user.role, optionalText(reason)]
        );
        await client.query(`INSERT INTO activity_logs (actor_id, actor_role, action, details) VALUES ($1, $2, 'waiting_queue_status_updated', $3)`,
            [req.user.id, req.user.role, JSON.stringify({ appointment_id: rows[0].appointment_id, queue_entry_id: rows[0].id, previous_status: current.rows[0].status, status })]);
        await client.query('COMMIT');
        res.json({ entry: rows[0] });
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        handleError(res, 'Updating waiting queue entry', error);
    } finally {
        client.release();
    }
});

app.use('/api/auth', createAuthRouter({ pool, jwtSecret: JWT_SECRET }));

app.get('/api/auth/me', authenticateToken, (req, res) => {
    const {
        id,
        user_id,
        role,
        name,
        email,
        student_number,
        course,
        year_level,
        section,
        position,
        contact_number
    } = req.user;

    res.json({
        user: {
            id,
            user_id,
            role,
            name,
            email,
            student_number,
            course,
            year_level,
            section,
            position,
            contact_number
        }
    });
});

const getOwnProfile = (role) => async (req, res) => {
    try {
        const { rows } = await pool.query(
            `SELECT u.user_id AS id, u.first_name, u.last_name, u.email, u.student_number, u.course, u.year_level, u.section,
                    u.position, u.contact_number, u.role, u.is_active, u.created_by, u.created_at, u.updated_at,
                    CASE WHEN creator.user_id IS NULL THEN NULL ELSE concat_ws(' ', creator.first_name, creator.last_name) END AS creator_name
             FROM users u LEFT JOIN users creator ON creator.user_id=u.created_by
             WHERE u.user_id=$1 AND u.role=$2`, [req.user.id, role]);
        if (!rows[0]) return res.status(404).json({ error: 'Profile not found' });
        res.json({ ...rows[0], name: fullName(rows[0]) });
    } catch (error) {
        handleError(res, `Fetching ${role} profile`, error);
    }
};

const updateOwnProfile = (role) => async (req, res) => {
    const { first_name, last_name, email, contact_number, position } = req.body || {};
    if (!hasText(first_name) || !hasText(last_name) || !accountEmailIsValid(email)) {
        return res.status(400).json({ error: 'First name, last name, and a valid email address are required' });
    }
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const existing = await client.query('SELECT email FROM users WHERE user_id=$1 AND role=$2 FOR UPDATE', [req.user.id, role]);
        if (!existing.rows[0]) {
            await client.query('ROLLBACK');
            return res.status(404).json({ error: 'Profile not found' });
        }
        const normalizedEmail = email.trim().toLowerCase();
        const emailChanged = existing.rows[0].email.toLowerCase() !== normalizedEmail;
        const { rows } = await client.query(
            `UPDATE users SET first_name=$1, last_name=$2, email=$3,
                    contact_number=$4,
                    position=CASE WHEN $5::boolean THEN $6 ELSE position END, updated_at=CURRENT_TIMESTAMP
             WHERE user_id=$7 AND role=$8
             RETURNING user_id AS id, first_name, last_name, email, student_number, course, year_level, section,
                       position, contact_number, role, is_active, created_by, created_at, updated_at`,
            [first_name.trim(), last_name.trim(), normalizedEmail, optionalText(contact_number), role === 'admin', optionalText(position), req.user.id, role]);
        await client.query(`INSERT INTO activity_logs (actor_id, actor_role, action, details) VALUES ($1, $2, 'profile_updated', $3)`,
            [req.user.id, role, JSON.stringify({ user_id: req.user.id, email_changed: emailChanged })]);
        await client.query('COMMIT');
        res.json({ ...rows[0], name: fullName(rows[0]) });
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        if (error.code === '23505') return res.status(409).json({ error: 'Email is already registered' });
        if (error.status) return res.status(error.status).json({ error: error.message });
        handleError(res, `Updating ${role} profile`, error);
    } finally {
        client.release();
    }
};

app.get('/api/student/profile', authenticateToken, authorizeRole(['student']), getOwnProfile('student'));
app.put('/api/student/profile', authenticateToken, authorizeRole(['student']), updateOwnProfile('student'));
app.get('/api/admin/profile', authenticateToken, authorizeRole(['admin']), getOwnProfile('admin'));
app.put('/api/admin/profile', authenticateToken, authorizeRole(['admin']), updateOwnProfile('admin'));

// ========================================
// STUDENT: VIEW OWN APPOINTMENTS
// ========================================

app.get(
    '/api/appointments',
    authenticateToken,
    authorizeRole(['student']),
    async (req, res) => {
        try {
            const { rows } = await pool.query(
                `SELECT
                    a.*,
                    appointment_type.name AS appointment_type_name,
                    ss.available_date,
                    ss.start_time,
                    ss.end_time,
                    staff.first_name AS admin_first_name,
                    staff.last_name AS admin_last_name,
                    attendance.status AS attendance_status,
                    attendance.checked_in_at
                 FROM appointments a
                 LEFT JOIN staff_schedules ss
                    ON a.schedule_id = ss.id
                 LEFT JOIN users staff
                    ON ss.user_id = staff.user_id
                 LEFT JOIN appointment_types appointment_type
                    ON a.appointment_type_id = appointment_type.id
                 LEFT JOIN appointment_attendance attendance
                    ON attendance.appointment_id = a.id
                 WHERE a.user_id = $1
                 ORDER BY
                    a.appointment_date DESC,
                    a.appointment_time DESC`,
                [req.user.id]
            );

            res.json(rows);
        } catch (error) {
            handleError(res, 'Fetching appointments', error);
        }
    }
);

app.get('/api/appointments/:id/history', authenticateToken, authorizeRole(['student']), async (req, res) => {
    if (!accountIdIsValid(req.params.id)) return res.status(400).json({ error: 'Appointment ID is invalid' });
    try {
        const owner = await pool.query('SELECT id FROM appointments WHERE id=$1 AND user_id=$2', [Number(req.params.id), req.user.id]);
        if (!owner.rows[0]) return res.status(404).json({ error: 'Appointment not found' });
        const { rows } = await pool.query(
            `SELECT h.id, h.event_type, h.previous_status, h.new_status, h.actor_role, h.reason, h.metadata, h.created_at
             FROM appointment_status_history h
             WHERE h.appointment_id=$1
             ORDER BY h.created_at, h.id`, [Number(req.params.id)]
        );
        res.json(rows);
    } catch (error) {
        handleError(res, 'Fetching appointment history', error);
    }
});

app.get('/api/appointments/:id/consent', authenticateToken, authorizeRole(['student']), async (req, res) => {
    if (!accountIdIsValid(req.params.id)) return res.status(400).json({ error: 'Appointment ID is invalid' });
    try {
        const owner = await pool.query('SELECT id FROM appointments WHERE id=$1 AND user_id=$2', [Number(req.params.id), req.user.id]);
        if (!owner.rows[0]) return res.status(404).json({ error: 'Appointment not found' });
        const { rows } = await pool.query(
            `SELECT policy_version, acknowledged_at, signature_name, required_documents_snapshot
             FROM appointment_consent_acknowledgments WHERE appointment_id=$1`, [Number(req.params.id)]);
        if (!rows[0]) return res.json({ acknowledged: false });
        res.json({ acknowledged: true, ...rows[0], has_signature: Boolean(rows[0].signature_name) });
    } catch (error) {
        handleError(res, 'Fetching appointment consent', error);
    }
});

app.get('/api/appointments/:id/information-requests', authenticateToken, authorizeRole(['student']), async (req, res) => {
    if (!accountIdIsValid(req.params.id)) return res.status(400).json({ error: 'Appointment ID is invalid' });
    try {
        const { rows } = await pool.query(
            `SELECT r.id, r.question, r.response, r.status, r.created_at, r.responded_at,
                    u.first_name AS staff_first_name, u.last_name AS staff_last_name
             FROM appointments a JOIN appointment_information_requests r ON r.appointment_id=a.id
             LEFT JOIN users u ON u.user_id=r.requested_by
             WHERE a.id=$1 AND a.user_id=$2 ORDER BY r.created_at, r.id`,
            [Number(req.params.id), req.user.id]
        );
        const owner = await pool.query('SELECT id FROM appointments WHERE id=$1 AND user_id=$2', [Number(req.params.id), req.user.id]);
        if (!owner.rows[0]) return res.status(404).json({ error: 'Appointment not found' });
        res.json(rows);
    } catch (error) {
        handleError(res, 'Fetching appointment information requests', error);
    }
});

app.get('/api/admin/appointments/:id/information-requests', authenticateToken, authorizeRole(['admin', 'super_admin']), async (req, res) => {
    if (!accountIdIsValid(req.params.id)) return res.status(400).json({ error: 'Appointment ID is invalid' });
    try {
        const { rows } = await pool.query(
            `SELECT r.id, r.question, r.response, r.status, r.created_at, r.responded_at,
                    u.first_name AS student_first_name, u.last_name AS student_last_name
             FROM appointment_information_requests r JOIN appointments a ON a.id=r.appointment_id
             LEFT JOIN users u ON u.user_id=a.user_id WHERE a.id=$1 ORDER BY r.created_at, r.id`,
            [Number(req.params.id)]
        );
        const appointment = await pool.query('SELECT id FROM appointments WHERE id=$1', [Number(req.params.id)]);
        if (!appointment.rows[0]) return res.status(404).json({ error: 'Appointment not found' });
        await auditClinicalRecordRead(pool, { actorId: req.user.id, actorRole: req.user.role,
            resource: 'appointment_information_requests', subjectType: 'appointment', subjectIds: [Number(req.params.id)] });
        res.json(rows);
    } catch (error) {
        handleError(res, 'Fetching appointment information requests', error);
    }
});

app.post('/api/admin/appointments/:id/information-requests', authenticateToken, authorizeRole(['admin', 'super_admin']), async (req, res) => {
    const { question } = req.body || {};
    if (!accountIdIsValid(req.params.id) || !hasText(question) || question.trim().length > 1000) {
        return res.status(400).json({ error: 'Provide a valid appointment and question (up to 1000 characters)' });
    }
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const appointment = await client.query('SELECT id, user_id FROM appointments WHERE id=$1 FOR UPDATE', [Number(req.params.id)]);
        if (!appointment.rows[0]) {
            await client.query('ROLLBACK');
            return res.status(404).json({ error: 'Appointment not found' });
        }
        const pending = await client.query("SELECT id FROM appointment_information_requests WHERE appointment_id=$1 AND status='pending'", [Number(req.params.id)]);
        if (pending.rows[0]) {
            await client.query('ROLLBACK');
            return res.status(409).json({ error: 'An unanswered information request already exists' });
        }
        const { rows } = await client.query(
            `INSERT INTO appointment_information_requests (appointment_id, requested_by, question)
             VALUES ($1, $2, $3) RETURNING id, appointment_id, requested_by, question, response, status, created_at, responded_at`,
            [Number(req.params.id), req.user.id, question.trim()]
        );
        if (appointment.rows[0].user_id) await createNotification(client, {
            userId: appointment.rows[0].user_id, appointmentId: Number(req.params.id), type: 'information_requested',
            title: 'Clinic needs more information', message: 'Open your appointment details to read and answer a clinic question.',
            dedupeKey: `appointment:${req.params.id}:information-request:${rows[0].id}:user:${appointment.rows[0].user_id}`
        });
        await client.query('COMMIT');
        await logActivity(req.user.id, req.user.role, 'appointment_information_requested', { appointment_id: Number(req.params.id), request_id: rows[0].id });
        res.status(201).json({ request: rows[0] });
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        handleError(res, 'Requesting appointment information', error);
    } finally {
        client.release();
    }
});

app.patch('/api/appointments/:id/information-requests/:requestId', authenticateToken, authorizeRole(['student']), async (req, res) => {
    const { response } = req.body || {};
    if (!accountIdIsValid(req.params.id) || !accountIdIsValid(req.params.requestId)
        || !hasText(response) || response.trim().length > 2000) {
        return res.status(400).json({ error: 'Provide a response of up to 2000 characters' });
    }
    try {
        const { rows } = await pool.query(
            `UPDATE appointment_information_requests r SET response=$1, status='answered', responded_at=CURRENT_TIMESTAMP
             FROM appointments a
             WHERE r.id=$2 AND r.appointment_id=a.id AND a.id=$3 AND a.user_id=$4 AND r.status='pending'
             RETURNING r.id, r.appointment_id, r.question, r.response, r.status, r.created_at, r.responded_at`,
            [response.trim(), Number(req.params.requestId), Number(req.params.id), req.user.id]
        );
        if (!rows[0]) return res.status(404).json({ error: 'Pending information request not found' });
        await notifyActiveAdmins(pool, {
            appointmentId: Number(req.params.id), type: 'information_provided', title: 'Student replied to an information request',
            message: 'A student responded to a clinic question. Review the appointment details.',
            dedupeKey: `appointment:${req.params.id}:information-replied:${rows[0].id}`
        });
        await logActivity(req.user.id, req.user.role, 'appointment_information_provided', { appointment_id: Number(req.params.id), request_id: rows[0].id });
        res.json({ request: rows[0] });
    } catch (error) {
        handleError(res, 'Responding to appointment information request', error);
    }
});

const validateProposalSlot = async (client, appointmentId, userId, scheduleId, date, time) => {
    const appointmentResult = await client.query(
        `SELECT a.id, a.user_id, a.status, a.appointment_type_id, a.appointment_date::text AS appointment_date,
                a.appointment_time::text AS appointment_time, t.duration_minutes, t.capacity_per_slot, t.scheduling_restrictions
         FROM appointments a JOIN appointment_types t ON t.id=a.appointment_type_id
         WHERE a.id=$1 AND a.status IN ('pending', 'confirmed') FOR UPDATE OF a`, [appointmentId]
    );
    const appointment = appointmentResult.rows[0];
    if (!appointment || (userId !== undefined && appointment.user_id !== userId)) return { error: 'Appointment not found or cannot be rescheduled', status: 404 };
    const scheduleResult = await client.query(
        `SELECT ss.id, ss.user_id, ss.start_time::text AS start_time, ss.end_time::text AS end_time
         FROM staff_schedules ss JOIN users staff ON staff.user_id=ss.user_id
         WHERE ss.id=$1 AND ss.is_available=TRUE AND $2::date>=CURRENT_DATE AND (ss.available_date=$2::date OR (ss.is_recurring=TRUE AND ss.weekday=EXTRACT(DOW FROM $2::date)::int))
           AND staff.role='admin' AND staff.is_active=TRUE FOR UPDATE OF ss`, [scheduleId, date]
    );
    const schedule = scheduleResult.rows[0];
    if (!schedule) return { error: 'The proposed schedule is unavailable', status: 400 };
    const { rows: dateRows } = await client.query('SELECT CURRENT_DATE::text AS today');
    const restrictionError = scheduleRestrictionError(appointment.scheduling_restrictions, { date, staffId: schedule.user_id, today: dateRows[0].today });
    if (restrictionError) return { error: restrictionError, status: 400 };
    const start = timeToSeconds(schedule.start_time);
    const selected = timeToSeconds(time);
    const duration = appointment.duration_minutes * 60;
    if (selected < start || selected + duration > timeToSeconds(schedule.end_time) || (selected - start) % duration !== 0) {
        return { error: 'Choose a time slot generated for this appointment type', status: 400 };
    }
    const endTime = formatTime(selected + duration);
    if (!await validateClinicWindow(client, date, time, endTime, true)) return { error: 'The proposed time is outside clinic operating hours', status: 400 };
    const exceptions = await client.query(
        `SELECT start_time::text AS start_time, end_time::text AS end_time FROM staff_schedule_exceptions
         WHERE is_active=TRUE AND start_date <= $1::date AND end_date >= $1::date
           AND (staff_id IS NULL OR staff_id=$2) FOR SHARE`, [date, schedule.user_id]
    );
    if (exceptions.rows.some(exception => !exception.start_time
        || (selected < timeToSeconds(exception.end_time) && selected + duration > timeToSeconds(exception.start_time)))) {
        return { error: 'The proposed time is blocked by a clinic or staff schedule exception', status: 400 };
    }
    const policy = await client.query('SELECT pending_requests_reserve_capacity FROM clinic_appointment_policy WHERE id=1 FOR SHARE');
    const occupancyConflict = await validateSlotOccupancy(client, {
        scheduleId, staffId: schedule.user_id, userId: appointment.user_id,
        appointmentTypeId: appointment.appointment_type_id, date, time,
        durationMinutes: appointment.duration_minutes, capacity: appointment.capacity_per_slot,
        pendingReserves: policy.rows[0]?.pending_requests_reserve_capacity !== false,
        ignoreAppointmentId: appointmentId
    });
    if (occupancyConflict) return occupancyConflict;
    return { appointment, schedule };
};

app.get('/api/appointments/:id/schedule-proposals', authenticateToken, authorizeRole(['student']), async (req, res) => {
    if (!accountIdIsValid(req.params.id)) return res.status(400).json({ error: 'Appointment ID is invalid' });
    try {
        const owner = await pool.query('SELECT id FROM appointments WHERE id=$1 AND user_id=$2', [Number(req.params.id), req.user.id]);
        if (!owner.rows[0]) return res.status(404).json({ error: 'Appointment not found' });
        const { rows } = await pool.query(
            `SELECT p.id, p.schedule_id, p.proposed_date::text AS proposed_date, p.proposed_time::text AS proposed_time,
                    p.message, p.response_reason, p.status, p.created_at, p.responded_at,
                    u.first_name AS staff_first_name, u.last_name AS staff_last_name
             FROM appointment_schedule_proposals p LEFT JOIN users u ON u.user_id=p.proposed_by
             WHERE p.appointment_id=$1 ORDER BY p.created_at DESC, p.id DESC`, [Number(req.params.id)]
        );
        res.json(rows);
    } catch (error) {
        handleError(res, 'Fetching schedule proposals', error);
    }
});

app.get('/api/admin/appointments/:id/schedule-proposals', authenticateToken, authorizeRole(['admin', 'super_admin']), async (req, res) => {
    if (!accountIdIsValid(req.params.id)) return res.status(400).json({ error: 'Appointment ID is invalid' });
    try {
        const { rows } = await pool.query(
            `SELECT p.id, p.schedule_id, p.proposed_date::text AS proposed_date, p.proposed_time::text AS proposed_time,
                    p.message, p.response_reason, p.status, p.created_at, p.responded_at,
                    u.first_name AS student_first_name, u.last_name AS student_last_name
             FROM appointment_schedule_proposals p JOIN appointments a ON a.id=p.appointment_id
             LEFT JOIN users u ON u.user_id=a.user_id WHERE a.id=$1 ORDER BY p.created_at DESC, p.id DESC`, [Number(req.params.id)]
        );
        const appointment = await pool.query('SELECT id FROM appointments WHERE id=$1', [Number(req.params.id)]);
        if (!appointment.rows[0]) return res.status(404).json({ error: 'Appointment not found' });
        res.json(rows);
    } catch (error) {
        handleError(res, 'Fetching schedule proposals', error);
    }
});

app.post('/api/admin/appointments/:id/schedule-proposals', authenticateToken, authorizeRole(['admin', 'super_admin']), async (req, res) => {
    const { schedule_id, date, time, message } = req.body || {};
    if (!accountIdIsValid(req.params.id) || !accountIdIsValid(String(schedule_id ?? ''))
        || !isValidDateOnly(date) || !isValidTime(time) || (message !== undefined && (typeof message !== 'string' || message.trim().length > 1000))) {
        return res.status(400).json({ error: 'Provide a valid appointment, schedule, date, time, and optional message' });
    }
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const validation = await validateProposalSlot(client, Number(req.params.id), undefined, Number(schedule_id), date, time);
        if (validation.error) {
            await client.query('ROLLBACK');
            return res.status(validation.status).json({ error: validation.error });
        }
        const { rows } = await client.query(
            `INSERT INTO appointment_schedule_proposals (appointment_id, proposed_by, schedule_id, proposed_date, proposed_time, message)
             VALUES ($1, $2, $3, $4, $5, $6) RETURNING id, appointment_id, schedule_id, proposed_date::text AS proposed_date,
                       proposed_time::text AS proposed_time, message, response_reason, status, created_at, responded_at`,
            [Number(req.params.id), req.user.id, Number(schedule_id), date, time, optionalText(message)]
        );
        await client.query(`INSERT INTO activity_logs (actor_id, actor_role, action, details) VALUES ($1, $2, 'appointment_schedule_proposed', $3)`,
            [req.user.id, req.user.role, JSON.stringify({ appointment_id: Number(req.params.id), proposal_id: rows[0].id })]);
        if (validation.appointment.user_id) await createNotification(client, {
            userId: validation.appointment.user_id, appointmentId: Number(req.params.id), type: 'schedule_proposed',
            title: 'Clinic proposed another appointment time', message: 'Review the proposed time in your appointment details.',
            dedupeKey: `appointment:${req.params.id}:schedule-proposal:${rows[0].id}:user:${validation.appointment.user_id}`
        });
        await client.query('COMMIT');
        res.status(201).json({ proposal: rows[0] });
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        if (error.code === '23505') return res.status(409).json({ error: 'A schedule proposal is already awaiting the student response' });
        handleError(res, 'Proposing an alternative appointment time', error);
    } finally {
        client.release();
    }
});

app.patch('/api/appointments/:id/schedule-proposals/:proposalId', authenticateToken, authorizeRole(['student']), async (req, res) => {
    const { decision, reason } = req.body || {};
    if (!accountIdIsValid(req.params.id) || !accountIdIsValid(req.params.proposalId)
        || !['accepted', 'rejected'].includes(decision) || (reason !== undefined && (typeof reason !== 'string' || reason.trim().length > 1000))) {
        return res.status(400).json({ error: 'Provide a valid proposal decision and optional response reason' });
    }
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const proposalResult = await client.query(
            `SELECT p.id, p.schedule_id, p.proposed_by, p.proposed_date::text AS proposed_date, p.proposed_time::text AS proposed_time
             FROM appointment_schedule_proposals p JOIN appointments a ON a.id=p.appointment_id
             WHERE p.id=$1 AND p.appointment_id=$2 AND a.user_id=$3 AND p.status='pending' FOR UPDATE OF p, a`,
            [Number(req.params.proposalId), Number(req.params.id), req.user.id]
        );
        const proposal = proposalResult.rows[0];
        if (!proposal) {
            await client.query('ROLLBACK');
            return res.status(404).json({ error: 'Pending schedule proposal not found' });
        }
        if (decision === 'accepted') {
            const validation = await validateProposalSlot(client, Number(req.params.id), req.user.id,
                proposal.schedule_id, proposal.proposed_date, proposal.proposed_time);
            if (validation.error) {
                await client.query(`UPDATE appointment_schedule_proposals SET status='expired', responded_at=CURRENT_TIMESTAMP WHERE id=$1`, [proposal.id]);
                await client.query('COMMIT');
                return res.status(409).json({ error: `${validation.error}. The proposal expired; contact the clinic for another time.` });
            }
            const appointment = validation.appointment;
            await client.query(
                `UPDATE appointments SET schedule_id=$1, appointment_date=$2::date, appointment_time=$3::time, updated_at=CURRENT_TIMESTAMP WHERE id=$4`,
                [proposal.schedule_id, proposal.proposed_date, proposal.proposed_time, Number(req.params.id)]
            );
            await recordAppointmentEvent(client, { appointmentId: appointment.id, eventType: 'rescheduled',
                newStatus: appointment.status, previousStatus: appointment.status, actorId: req.user.id, actorRole: req.user.role,
                metadata: { from_date: appointment.appointment_date, from_time: appointment.appointment_time,
                    to_date: proposal.proposed_date, to_time: proposal.proposed_time, proposal_id: proposal.id } });
        }
        const { rows } = await client.query(
            `UPDATE appointment_schedule_proposals SET status=$1, response_reason=$2, responded_at=CURRENT_TIMESTAMP
             WHERE id=$3 RETURNING id, schedule_id, proposed_date::text AS proposed_date, proposed_time::text AS proposed_time,
                       message, response_reason, status, created_at, responded_at`,
            [decision, optionalText(reason), proposal.id]
        );
        await client.query(`INSERT INTO activity_logs (actor_id, actor_role, action, details) VALUES ($1, $2, $3, $4)`,
            [req.user.id, req.user.role, `appointment_schedule_proposal_${decision}`, JSON.stringify({ appointment_id: Number(req.params.id), proposal_id: proposal.id })]);
        if (proposal.proposed_by) await createNotification(client, {
            userId: proposal.proposed_by, appointmentId: Number(req.params.id), type: `schedule_proposal_${decision}`,
            title: `Student ${decision} the proposed time`, message: `The student ${decision} the alternative appointment time.`,
            dedupeKey: `appointment:${req.params.id}:schedule-proposal:${proposal.id}:${decision}:staff:${proposal.proposed_by}`
        });
        await client.query('COMMIT');
        res.json({ proposal: rows[0] });
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        handleError(res, 'Responding to schedule proposal', error);
    } finally {
        client.release();
    }
});

app.get('/api/appointments/:id/reschedule-requests', authenticateToken, authorizeRole(['student']), async (req, res) => {
    if (!accountIdIsValid(req.params.id)) return res.status(400).json({ error: 'Appointment ID is invalid' });
    try {
        const owner = await pool.query('SELECT id FROM appointments WHERE id=$1 AND user_id=$2', [Number(req.params.id), req.user.id]);
        if (!owner.rows[0]) return res.status(404).json({ error: 'Appointment not found' });
        const { rows } = await pool.query(
            `SELECT id, requested_date, requested_time, student_reason, status, review_reason, created_at, updated_at
             FROM appointment_reschedule_requests WHERE appointment_id=$1 ORDER BY created_at, id`,
            [Number(req.params.id)]
        );
        res.json(rows);
    } catch (error) {
        handleError(res, 'Fetching reschedule requests', error);
    }
});

app.post('/api/appointments/:id/reschedule-requests', authenticateToken, authorizeRole(['student']), async (req, res) => {
    const { schedule_id, appointment_date, appointment_time, reason } = req.body || {};
    if (!accountIdIsValid(req.params.id) || !accountIdIsValid(String(schedule_id ?? ''))
        || !isValidDateOnly(appointment_date) || !isValidTime(appointment_time)
        || !hasText(reason) || reason.trim().length > 1000) {
        return res.status(400).json({ error: 'Choose an available schedule, date, time, and reason (up to 1000 characters)' });
    }
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const appointment = await client.query(
            `SELECT id, status FROM appointments WHERE id=$1 AND user_id=$2 AND status IN ('pending', 'confirmed') FOR UPDATE`,
            [Number(req.params.id), req.user.id]
        );
        if (!appointment.rows[0]) {
            await client.query('ROLLBACK');
            return res.status(404).json({ error: 'Appointment not found or cannot be rescheduled' });
        }
        const schedule = await client.query(
            `SELECT ss.id, ss.user_id FROM staff_schedules ss JOIN users staff ON staff.user_id=ss.user_id
             WHERE ss.id=$1 AND ss.is_available=TRUE AND $2::date>=CURRENT_DATE AND (ss.available_date=$2::date OR (ss.is_recurring=TRUE AND ss.weekday=EXTRACT(DOW FROM $2::date)::int))
               AND $3::time >= ss.start_time AND $3::time < ss.end_time
               AND staff.role='admin' AND staff.is_active=TRUE FOR UPDATE OF ss`,
            [Number(schedule_id), appointment_date, appointment_time]
        );
        if (!schedule.rows[0]) {
            await client.query('ROLLBACK');
            return res.status(400).json({ error: 'The requested schedule is unavailable' });
        }
        const slot = `${appointment_date} ${appointment_time}`;
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))', [`staff:${schedule.rows[0].user_id}`, slot]);
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))', [`student:${req.user.id}`, slot]);
        const conflict = await client.query(
            `SELECT 1 FROM appointments a LEFT JOIN staff_schedules booked ON booked.id=a.schedule_id
             WHERE a.id<>$1 AND a.appointment_date=$2::date AND a.appointment_time=$3::time
               AND a.status IN ('pending', 'confirmed', 'checked_in', 'in_consultation')
               AND (booked.user_id=$4 OR a.user_id=$5) LIMIT 1`,
            [appointment.rows[0].id, appointment_date, appointment_time, schedule.rows[0].user_id, req.user.id]
        );
        if (conflict.rows.length) {
            await client.query('ROLLBACK');
            return res.status(409).json({ error: 'That requested time is no longer available' });
        }
        const { rows } = await client.query(
            `INSERT INTO appointment_reschedule_requests
                (appointment_id, student_id, requested_schedule_id, requested_date, requested_time, student_reason)
             VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
            [appointment.rows[0].id, req.user.id, Number(schedule_id), appointment_date, appointment_time, reason.trim()]
        );
        await notifyActiveAdmins(client, {
            appointmentId: appointment.rows[0].id, type: 'reschedule_requested', title: 'Reschedule request needs review',
            message: 'A student requested a change to an appointment time.', dedupeKey: `reschedule-request:${rows[0].id}`
        });
        await client.query(`INSERT INTO activity_logs (actor_id, actor_role, action, details)
            VALUES ($1, $2, 'appointment_reschedule_requested', $3)`,
        [req.user.id, req.user.role, JSON.stringify({ appointment_id: appointment.rows[0].id, request_id: rows[0].id })]);
        await client.query('COMMIT');
        res.status(201).json({ message: 'Reschedule request submitted. Your current appointment remains unchanged until review.', request: rows[0] });
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        if (error.code === '23505') return res.status(409).json({ error: 'A reschedule request is already awaiting review' });
        handleError(res, 'Submitting reschedule request', error);
    } finally {
        client.release();
    }
});

app.patch('/api/appointments/:id/reschedule-requests/:requestId/cancel', authenticateToken, authorizeRole(['student']), async (req, res) => {
    if (!accountIdIsValid(req.params.id) || !accountIdIsValid(req.params.requestId)) {
        return res.status(400).json({ error: 'Reschedule request ID is invalid' });
    }
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const { rows } = await client.query(
            `UPDATE appointment_reschedule_requests r SET status='cancelled', updated_at=CURRENT_TIMESTAMP
             FROM appointments a
             WHERE r.id=$1 AND r.appointment_id=$2 AND r.student_id=$3
               AND r.status='pending' AND a.id=r.appointment_id AND a.user_id=$3
             RETURNING r.*`,
            [Number(req.params.requestId), Number(req.params.id), req.user.id]
        );
        if (!rows[0]) {
            await client.query('ROLLBACK');
            return res.status(404).json({ error: 'Pending reschedule request not found' });
        }
        await client.query(`INSERT INTO activity_logs (actor_id, actor_role, action, details)
            VALUES ($1, $2, 'appointment_reschedule_request_cancelled', $3)`,
        [req.user.id, req.user.role, JSON.stringify({ appointment_id: Number(req.params.id), request_id: rows[0].id })]);
        await client.query('COMMIT');
        res.json({ message: 'Reschedule request withdrawn', request: rows[0] });
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        handleError(res, 'Cancelling reschedule request', error);
    } finally {
        client.release();
    }
});

// ========================================
// STUDENT: BOOK APPOINTMENT
// ========================================

app.post(
    '/api/appointments',
    authenticateToken,
    authorizeRole(['student']),
    async (req, res) => {
        const {
            date,
            time,
            reason,
            schedule_id,
            appointment_type_id,
            additional_information = {},
            consent,
            profession_acknowledgment,
            flexible_time
        } = req.body || {};

        // schedule_id is optional (NULL = clinic assigns one at review) and
        // time is optional only with an explicit flexible_time: true. An
        // empty time without that flag is never silently accepted.
        const flexibleTime = flexible_time === true;
        const hasScheduleId = schedule_id !== undefined && schedule_id !== null && String(schedule_id).trim() !== '';
        const hasTime = typeof time === 'string' && time.trim() !== '';

        if (!isValidDateOnly(date)
            || (hasTime && !isValidTime(time))
            || (!hasTime && !flexibleTime)
            || (hasTime && flexibleTime)
            || (hasScheduleId && !accountIdIsValid(String(schedule_id)))
            || !accountIdIsValid(String(appointment_type_id ?? ''))
            || !additional_information || typeof additional_information !== 'object' || Array.isArray(additional_information)
            || Object.entries(additional_information).length > 20
            || Object.entries(additional_information).some(([key, value]) => !key.trim() || key.length > 80 || typeof value !== 'string' || value.length > 1000)
            || JSON.stringify(additional_information).length > 5000
            || typeof reason !== 'string' || !reason.trim() || reason.trim().length > 1000) {
            return res.status(400).json({
                error: 'Provide a valid date, appointment type, and reason (up to 1000 characters), plus either a preferred time or flexible_time: true'
            });
        }

        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            const consentPolicy = await client.query(
                'SELECT version, disclaimer_text, required_documents, require_signature FROM clinic_appointment_consent_policy WHERE id=1 FOR SHARE'
            );
            const student = await client.query('SELECT concat_ws(\' \', first_name, last_name) AS full_name FROM users WHERE user_id=$1', [req.user.id]);
            const consentValidation = validateConsentAcknowledgment(consentPolicy.rows[0], consent, student.rows[0]?.full_name);
            if (!consentValidation.valid) {
                await client.query('ROLLBACK');
                return res.status(400).json({ error: consentValidation.error });
            }
            const appointmentType = await client.query(
                'SELECT id, name, description, duration_minutes, capacity_per_slot, requires_approval, required_information, scheduling_restrictions FROM appointment_types WHERE id = $1 AND is_active = TRUE FOR SHARE',
                [Number(appointment_type_id)]
            );
            if (!appointmentType.rows[0]) {
                await client.query('ROLLBACK');
                return res.status(400).json({ error: 'Choose an active appointment type' });
            }
            const missingInformation = appointmentType.rows[0].required_information.filter(field => !hasText(additional_information[field]));
            if (missingInformation.length) {
                await client.query('ROLLBACK');
                return res.status(400).json({ error: 'Complete all required appointment information', missing_information: missingInformation });
            }
            // A provided schedule must exist (and belong to an active staff
            // admin), but it does NOT have to be currently available, and no
            // schedule is required at all (schedule_id NULL, assigned at
            // review). Such requests are saved as pending for clinic review
            // instead of being rejected (see requiresReview below).
            // Availability still governs the strict slot path and staff
            // confirmation.
            const { rows: todayRows } = await client.query('SELECT CURRENT_DATE::text AS today');
            let scheduleRow = null;
            if (hasScheduleId) {
                const schedule = await client.query(
                    `SELECT ss.id, ss.user_id, ss.start_time::text AS start_time, ss.end_time::text AS end_time,
                            ss.available_date::text AS available_date, ss.weekday, ss.is_recurring, ss.is_available,
                            staff.first_name, staff.last_name, staff.position AS staff_position
                     FROM staff_schedules ss
                     JOIN users staff ON staff.user_id = ss.user_id
                     WHERE ss.id = $1
                       AND staff.role = 'admin' AND staff.is_active = TRUE
                     FOR UPDATE OF ss`,
                    [Number(schedule_id)]
                );
                if (!schedule.rows[0]) {
                    await client.query('ROLLBACK');
                    return res.status(400).json({ error: 'Choose a clinic schedule for that appointment' });
                }
                scheduleRow = schedule.rows[0];
            }
            let scheduleAvailable = false;
            if (scheduleRow && hasTime) {
                const [dateYear, dateMonth, dateDay] = date.split('-').map(Number);
                const requestedWeekday = new Date(Date.UTC(dateYear, dateMonth - 1, dateDay)).getUTCDay();
                const scheduleDateMatches = scheduleRow.available_date === date
                    || (scheduleRow.is_recurring === true && Number(scheduleRow.weekday) === requestedWeekday);
                const scheduleWindowMatches = timeToSeconds(time) >= timeToSeconds(scheduleRow.start_time)
                    && timeToSeconds(time) < timeToSeconds(scheduleRow.end_time);
                scheduleAvailable = scheduleRow.is_available === true
                    && date >= todayRows[0].today
                    && scheduleDateMatches
                    && scheduleWindowMatches;
            }
            const requiresReview = !scheduleAvailable;
            if (requiresReview && date < todayRows[0].today) {
                await client.query('ROLLBACK');
                return res.status(400).json({ error: 'Choose today or a future date for an appointment request' });
            }
            const restrictionInput = scheduleRow
                ? appointmentType.rows[0].scheduling_restrictions
                : { ...appointmentType.rows[0].scheduling_restrictions };
            if (!scheduleRow) delete restrictionInput.allowed_staff_ids;
            const restrictionError = scheduleRestrictionError(restrictionInput, {
                date, staffId: scheduleRow?.user_id ?? 0, today: todayRows[0].today
            });
            if (restrictionError) {
                await client.query('ROLLBACK');
                return res.status(400).json({ error: restrictionError });
            }
            let staffPosition = scheduleRow?.staff_position || null;
            if (!staffPosition && accountIdIsValid(String(additional_information.preferred_doctor_id ?? ''))) {
                const doctor = await client.query(
                    `SELECT position FROM users WHERE user_id=$1 AND role='admin' AND is_active=TRUE`,
                    [Number(additional_information.preferred_doctor_id)]);
                staffPosition = doctor.rows[0]?.position || null;
            }
            const professionKey = resolveProfessionKey({ position: staffPosition, typeName: appointmentType.rows[0].name });
            const professionTemplate = await fetchDisclaimerTemplate(client, professionKey);
            const professionValidation = validateProfessionAcknowledgment(professionTemplate, profession_acknowledgment);
            if (!professionValidation.valid) {
                await client.query('ROLLBACK');
                return res.status(400).json({ error: professionValidation.error });
            }

            const staffId = scheduleRow?.user_id ?? null;
            const policy = await client.query('SELECT * FROM clinic_appointment_policy WHERE id=1 FOR SHARE');
            const clinicPolicy = policy.rows[0];
            if (clinicPolicy.max_active_appointments_per_student !== null) {
                const active = await client.query(
                    `SELECT COUNT(*)::int AS count FROM appointments WHERE user_id=$1 AND status IN ('pending','confirmed','checked_in','in_consultation')`,
                    [req.user.id]
                );
                if (active.rows[0].count >= clinicPolicy.max_active_appointments_per_student) {
                    await client.query('ROLLBACK');
                    return res.status(409).json({ error: 'You have reached the clinic-configured active appointment limit' });
                }
            }

            // Strict slot rules (grid alignment, clinic window, exceptions,
            // capacity) apply only when the requested schedule is available
            // for that date/time. When it is not, the request is still saved
            // below as pending for clinic review; staff re-validate the slot
            // before confirming, exactly as for advance requests.
            if (!requiresReview) {
                const selectedSeconds = timeToSeconds(time);
                const startSeconds = timeToSeconds(scheduleRow.start_time);
                const endSeconds = timeToSeconds(scheduleRow.end_time);
                const durationSeconds = appointmentType.rows[0].duration_minutes * 60;
                if (selectedSeconds < startSeconds || selectedSeconds + durationSeconds > endSeconds
                    || (selectedSeconds - startSeconds) % durationSeconds !== 0) {
                    await client.query('ROLLBACK');
                    return res.status(400).json({ error: 'Choose a time slot generated for this appointment type' });
                }
                const slotEnd = formatTime(selectedSeconds + durationSeconds);
                if (!await validateClinicWindow(client, date, time, slotEnd, true)) {
                    await client.query('ROLLBACK');
                    return res.status(400).json({ error: 'The selected time is outside clinic operating hours' });
                }
                const exceptions = await client.query(
                    `SELECT start_time::text AS start_time, end_time::text AS end_time
                     FROM staff_schedule_exceptions
                     WHERE is_active=TRUE AND start_date <= $1::date AND end_date >= $1::date
                       AND (staff_id IS NULL OR staff_id=$2) FOR SHARE`,
                    [date, scheduleRow.user_id]
                );
                const blocked = exceptions.rows.some(exception => !exception.start_time
                    || (selectedSeconds < timeToSeconds(exception.end_time)
                        && selectedSeconds + durationSeconds > timeToSeconds(exception.start_time)));
                if (blocked) {
                    await client.query('ROLLBACK');
                    return res.status(400).json({ error: 'The selected time is blocked by a clinic or staff schedule exception' });
                }

                const occupancyConflict = await validateSlotOccupancy(client, {
                    scheduleId: Number(schedule_id), staffId, userId: req.user.id,
                    appointmentTypeId: Number(appointment_type_id), date, time,
                    durationMinutes: appointmentType.rows[0].duration_minutes,
                    capacity: appointmentType.rows[0].capacity_per_slot,
                    pendingReserves: clinicPolicy.pending_requests_reserve_capacity
                });
                if (occupancyConflict) {
                    await client.query('ROLLBACK');
                    return res.status(occupancyConflict.status).json({ error: occupancyConflict.error });
                }
            }

            const { rows } = await client.query(
                `INSERT INTO appointments
                    (
                        user_id,
                        schedule_id,
                        appointment_type_id,
                        reference_number,
                        appointment_date,
                        appointment_time,
                        reason,
                        additional_information,
                        status
                    )
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
                 RETURNING *`,
                [
                    req.user.id,
                    hasScheduleId ? Number(schedule_id) : null,
                    Number(appointment_type_id),
                    appointmentReference(),
                    date,
                    flexibleTime ? null : time,
                    reason.trim(),
                    JSON.stringify({
                        ...additional_information,
                        ...professionSnapshotFields(professionTemplate),
                        ...(requiresReview
                            ? {
                                request_kind: hasScheduleId ? 'unavailable_schedule' : 'advance',
                                ...(flexibleTime ? { flexible_time: true } : {})
                            }
                            : {})
                    }),
                    requiresReview || appointmentType.rows[0].requires_approval ? 'pending' : 'confirmed'
                ]
            );

            await recordAppointmentEvent(client, {
                appointmentId: rows[0].id,
                newStatus: rows[0].status,
                actorId: req.user.id,
                actorRole: req.user.role,
                metadata: {
                    ...(professionTemplate ? { profession_key: professionTemplate.profession_key, profession_disclaimer_version: professionTemplate.version } : {}),
                    ...(requiresReview
                        ? {
                            request_kind: hasScheduleId ? 'unavailable_schedule' : 'advance',
                            ...(flexibleTime ? { flexible_time: true } : {})
                        }
                        : {})
                }
            });

            await persistConsentAcknowledgment(client, {
                appointmentId: rows[0].id, userId: req.user.id, policy: consentPolicy.rows[0], acknowledgment: consent
            });

            await client.query(
                `INSERT INTO activity_logs (actor_id, actor_role, action, details)
                 VALUES ($1, 'student', 'appointment_booked', $2)`,
                [req.user.id, JSON.stringify({ appointment_id: rows[0].id })]
            );
            await createNotification(client, {
                userId: req.user.id, appointmentId: rows[0].id, type: 'booking_submitted',
                ...buildBookingNotification({ appointment: rows[0], appointmentType: appointmentType.rows[0],
                    staff: scheduleRow || {}, requiredDocuments: consentPolicy.rows[0].required_documents }),
                dedupeKey: `appointment:${rows[0].id}:booking-submitted:user:${req.user.id}`
            });
            if (rows[0].status === 'pending') await notifyActiveAdmins(client, {
                appointmentId: rows[0].id, type: 'booking_pending', title: 'Appointment needs review',
                message: 'A student submitted an appointment request for staff review.',
                dedupeKey: `appointment:${rows[0].id}:booking-pending`
            });
            await client.query('COMMIT');

            res.status(201).json({
                message: requiresReview
                    ? 'Appointment request submitted. It is not yet confirmed; clinic staff will review it.'
                    : 'Appointment booked successfully',
                appointment: rows[0]
            });
        } catch (error) {
            await client.query('ROLLBACK').catch(() => {});
            handleError(res, 'Booking appointment', error);
        } finally {
            client.release();
        }
    }
);

// ========================================
// STUDENT: ADVANCE APPOINTMENT REQUEST
// Preferred date/time when no official slot is available. Stored as a
// pending appointment with no schedule assigned (schedule_id NULL) and
// marked via additional_information.request_kind='advance'. It reserves
// no slot/capacity; staff assign a schedule later (direct accept with a
// schedule_id, or the existing schedule-proposal flow) before confirming.
// ========================================

app.post(
    '/api/appointments/advance',
    authenticateToken,
    authorizeRole(['student']),
    async (req, res) => {
        const {
            date, time, preferred_end_time, alternative_date, alternative_time,
            reason, appointment_type_id, additional_information = {}, consent, profession_acknowledgment
        } = req.body || {};

        if (!isValidDateOnly(date) || !isValidTime(time)
            || (preferred_end_time !== undefined && preferred_end_time !== null && preferred_end_time !== '' && !isValidTime(preferred_end_time))
            || (preferred_end_time && timeToSeconds(preferred_end_time) <= timeToSeconds(time))
            || (alternative_date && !isValidDateOnly(alternative_date))
            || (alternative_time && !isValidTime(alternative_time))
            || !accountIdIsValid(String(appointment_type_id ?? ''))
            || !additional_information || typeof additional_information !== 'object' || Array.isArray(additional_information)
            || Object.entries(additional_information).length > 20
            || Object.entries(additional_information).some(([key, value]) => !key.trim() || key.length > 80 || typeof value !== 'string' || value.length > 1000)
            || JSON.stringify(additional_information).length > 5000
            || typeof reason !== 'string' || !reason.trim() || reason.trim().length > 1000) {
            return res.status(400).json({
                error: 'Choose a valid future date, preferred time, appointment type, and provide a reason (up to 1000 characters)'
            });
        }

        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            const { rows: todayRows } = await client.query('SELECT CURRENT_DATE::text AS today');
            const today = todayRows[0].today;
            if (date < today || (alternative_date && alternative_date < today)) {
                await client.query('ROLLBACK');
                return res.status(400).json({ error: 'Choose today or a future date for an advance appointment request' });
            }
            const consentPolicy = await client.query(
                'SELECT version, disclaimer_text, required_documents, require_signature FROM clinic_appointment_consent_policy WHERE id=1 FOR SHARE'
            );
            const student = await client.query('SELECT concat_ws(\' \', first_name, last_name) AS full_name FROM users WHERE user_id=$1', [req.user.id]);
            const consentValidation = validateConsentAcknowledgment(consentPolicy.rows[0], consent, student.rows[0]?.full_name);
            if (!consentValidation.valid) {
                await client.query('ROLLBACK');
                return res.status(400).json({ error: consentValidation.error });
            }
            const appointmentType = await client.query(
                'SELECT id, name, description, duration_minutes, capacity_per_slot, requires_approval, required_information, scheduling_restrictions FROM appointment_types WHERE id = $1 AND is_active = TRUE FOR SHARE',
                [Number(appointment_type_id)]
            );
            if (!appointmentType.rows[0]) {
                await client.query('ROLLBACK');
                return res.status(400).json({ error: 'Choose an active appointment type' });
            }
            const missingInformation = appointmentType.rows[0].required_information.filter(field => !hasText(additional_information[field]));
            if (missingInformation.length) {
                await client.query('ROLLBACK');
                return res.status(400).json({ error: 'Complete all required appointment information', missing_information: missingInformation });
            }
            // Respect the type's configured booking period/weekdays, but not
            // staff assignments: an advance request has no staff yet.
            const preferenceRestrictions = { ...appointmentType.rows[0].scheduling_restrictions };
            delete preferenceRestrictions.allowed_staff_ids;
            const restrictionError = scheduleRestrictionError(preferenceRestrictions, { date, staffId: 0, today });
            if (restrictionError) {
                await client.query('ROLLBACK');
                return res.status(400).json({ error: restrictionError });
            }

            // Resolve the applicable disclaimer from the preferred doctor
            // carried in additional_information, else the appointment type.
            let preferredDoctorPosition = null;
            if (accountIdIsValid(String(additional_information.preferred_doctor_id ?? ''))) {
                const doctor = await client.query(
                    `SELECT position FROM users WHERE user_id=$1 AND role='admin' AND is_active=TRUE`,
                    [Number(additional_information.preferred_doctor_id)]);
                preferredDoctorPosition = doctor.rows[0]?.position || null;
            }
            const professionKey = resolveProfessionKey({ position: preferredDoctorPosition, typeName: appointmentType.rows[0].name });
            const professionTemplate = await fetchDisclaimerTemplate(client, professionKey);
            const professionValidation = validateProfessionAcknowledgment(professionTemplate, profession_acknowledgment);
            if (!professionValidation.valid) {
                await client.query('ROLLBACK');
                return res.status(400).json({ error: professionValidation.error });
            }

            const preferenceInformation = {
                ...additional_information,
                ...professionSnapshotFields(professionTemplate),
                request_kind: 'advance',
                preferred_time: time,
                ...(preferred_end_time ? { preferred_end_time } : {}),
                ...(alternative_date ? { alternative_date } : {}),
                ...(alternative_time ? { alternative_time } : {})
            };
            const { rows } = await client.query(
                `INSERT INTO appointments
                     (user_id, schedule_id, appointment_type_id, reference_number,
                      appointment_date, appointment_time, reason, additional_information, status)
                 VALUES ($1, NULL, $2, $3, $4, $5, $6, $7, 'pending')
                 RETURNING *`,
                [req.user.id, Number(appointment_type_id), appointmentReference(), date, time,
                    reason.trim(), JSON.stringify(preferenceInformation)]
            );
            await recordAppointmentEvent(client, {
                appointmentId: rows[0].id, newStatus: 'pending',
                actorId: req.user.id, actorRole: req.user.role,
                metadata: { request_kind: 'advance' }
            });
            await persistConsentAcknowledgment(client, {
                appointmentId: rows[0].id, userId: req.user.id, policy: consentPolicy.rows[0], acknowledgment: consent
            });
            await client.query(
                `INSERT INTO activity_logs (actor_id, actor_role, action, details)
                 VALUES ($1, 'student', 'advance_appointment_requested', $2)`,
                [req.user.id, JSON.stringify({ appointment_id: rows[0].id })]
            );
            await createNotification(client, {
                userId: req.user.id, appointmentId: rows[0].id, type: 'advance_request_submitted',
                title: 'Advance appointment request received',
                message: `Your advance ${appointmentType.rows[0].name} request for ${date} at ${String(time).slice(0, 5)} was received. This is not yet confirmed; clinic staff will review it and notify you.`,
                emailMessage: `Your advance appointment request for ${date} was received. This is not yet confirmed; clinic staff will review it and notify you.`,
                dedupeKey: `appointment:${rows[0].id}:advance-submitted:user:${req.user.id}`
            });
            await notifyActiveAdmins(client, {
                appointmentId: rows[0].id, type: 'advance_request_pending', title: 'Advance appointment request needs review',
                message: 'A student submitted an advance appointment request for staff review.',
                dedupeKey: `appointment:${rows[0].id}:advance-pending`
            });
            await client.query('COMMIT');
            res.status(201).json({
                message: 'Advance appointment request submitted. It is not yet confirmed; clinic staff will review it.',
                appointment: rows[0]
            });
        } catch (error) {
            await client.query('ROLLBACK').catch(() => {});
            handleError(res, 'Submitting advance appointment request', error);
        } finally {
            client.release();
        }
    }
);

// ========================================
// STUDENT: CANCEL APPOINTMENT
// ========================================

app.patch(
    '/api/appointments/:id/cancel',
    authenticateToken,
    authorizeRole(['student']),
    async (req, res) => {
        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            const existing = await client.query(
                `SELECT id, status, appointment_date::text AS appointment_date, appointment_time::text AS appointment_time FROM appointments
                 WHERE id=$1 AND user_id=$2 AND status IN ('pending', 'confirmed')
                 FOR UPDATE`, [req.params.id, req.user.id]
            );
            if (!existing.rows[0]) {
                await client.query('ROLLBACK');
                return res.status(404).json({ error: 'Appointment not found or cannot be cancelled' });
            }
            const policy = await client.query('SELECT student_cancellation_deadline_hours, clinic_timezone FROM clinic_appointment_policy WHERE id=1 FOR SHARE');
            if (policy.rows[0]?.student_cancellation_deadline_hours !== null && policy.rows[0]?.student_cancellation_deadline_hours !== undefined) {
                const withinDeadline = await client.query(
                    `SELECT (($1::date + $2::time) AT TIME ZONE $3) <= CURRENT_TIMESTAMP
                            + ($4::int * INTERVAL '1 hour') AS blocked`,
                    [existing.rows[0].appointment_date, existing.rows[0].appointment_time, policy.rows[0].clinic_timezone,
                        policy.rows[0].student_cancellation_deadline_hours]
                );
                if (withinDeadline.rows[0].blocked) {
                    await client.query('ROLLBACK');
                    return res.status(409).json({ error: 'The clinic-configured cancellation deadline has passed' });
                }
            }
            const { rows } = await client.query(
                `UPDATE appointments
                 SET
                    status = 'cancelled',
                    updated_at = CURRENT_TIMESTAMP
                 WHERE id = $1
                   AND user_id = $2
                   AND status = $3
                 RETURNING *`,
                [req.params.id, req.user.id, existing.rows[0].status]
            );

            if (rows.length === 0) {
                await client.query('ROLLBACK');
                return res.status(404).json({
                    error: 'Appointment not found or cannot be cancelled'
                });
            }

            await recordAppointmentEvent(client, {
                appointmentId: rows[0].id,
                previousStatus: existing.rows[0].status,
                newStatus: 'cancelled',
                actorId: req.user.id,
                actorRole: req.user.role
            });
            await notifyActiveAdmins(client, {
                appointmentId: rows[0].id, type: 'appointment_cancelled', title: 'Appointment cancelled',
                message: 'A student cancelled an appointment.', dedupeKey: `appointment:${rows[0].id}:cancelled`
            });
            await notifyWaitlistForReleasedSlot(client, rows[0]);
            await client.query(`INSERT INTO activity_logs (actor_id, actor_role, action, details)
                VALUES ($1, $2, 'appointment_cancelled', $3)`,
            [req.user.id, req.user.role, JSON.stringify({ appointment_id: rows[0].id })]);
            await removeFromWaitingQueue(client, { appointmentId: rows[0].id, actorId: req.user.id, actorRole: req.user.role, reason: 'Appointment cancelled' });
            await client.query('COMMIT');

            res.json({
                message: 'Appointment cancelled',
                appointment: rows[0]
            });
        } catch (error) {
            await client.query('ROLLBACK').catch(() => {});
            handleError(res, 'Cancelling appointment', error);
        } finally {
            client.release();
        }
    }
);

// STUDENT: UPLOAD OWN SUPPORTING DOCUMENT (same validated pipeline as staff uploads)
app.post('/api/student/documents', authenticateToken, authorizeRole(['student']), async (req, res) => {
    const contentLength = Number(req.get('content-length'));
    if (!Number.isSafeInteger(contentLength) || contentLength < 1) return res.status(411).json({ error: 'Document content length is required' });
    if (contentLength > MAX_PATIENT_DOCUMENT_BYTES) return res.status(413).json({ error: 'Patient documents must be 5 MB or smaller' });
    let fileName;
    try { fileName = decodeURIComponent(req.get('x-document-name') || ''); }
    catch { return res.status(400).json({ error: 'Document file name is invalid' }); }
    const appointmentId = req.get('x-appointment-id');
    if (appointmentId && !accountIdIsValid(appointmentId)) return res.status(400).json({ error: 'Appointment ID is invalid' });
    try {
        const chunks = [];
        let received = 0;
        for await (const chunk of req) {
            received += chunk.length;
            if (received <= MAX_PATIENT_DOCUMENT_BYTES) chunks.push(chunk);
        }
        if (received !== contentLength || received > MAX_PATIENT_DOCUMENT_BYTES) return res.status(400).json({ error: 'Document size is invalid or exceeds 5 MB' });
        const fileData = Buffer.concat(chunks);
        const validation = validatePatientDocument({ name: fileName, contentType: req.get('content-type'), data: fileData });
        if (!validation.valid) return res.status(400).json({ error: validation.error });
        if (appointmentId) {
            const appointment = await pool.query('SELECT id FROM appointments WHERE id=$1 AND user_id=$2', [Number(appointmentId), req.user.id]);
            if (!appointment.rows[0]) return res.status(400).json({ error: 'Appointment does not belong to you' });
        }
        const { rows } = await insertPatientDocument(pool, { studentId: req.user.id,
            appointmentId: appointmentId ? Number(appointmentId) : null, name: validation.name,
            mimeType: validation.mimeType, data: fileData, uploadedBy: req.user.id });
        await logActivity(req.user.id, 'student', 'patient_document_uploaded', { student_id: req.user.id, document_id: rows[0].id });
        res.status(201).json(rows[0]);
    } catch (error) { handleError(res, 'Uploading patient document', error); }
});

// Fetch Student Medical Records
app.get('/api/student/records', authenticateToken, authorizeRole(['student']), async (req, res) => {
    try {
        const { rows } = await pool.query(`
            SELECT r.id, r.appointment_id, r.visit_date, r.diagnosis_notes, r.consultation_notes,
                   r.chief_complaint, r.history_of_present_illness, r.relevant_medical_history, r.vital_signs,
                   r.clinical_assessment, r.diagnosis, r.treatment, r.medication_information, r.instructions,
                   r.follow_up_recommendation, r.provider_id, a.reason
            FROM patient_records r 
            JOIN appointments a ON r.appointment_id = a.id 
            WHERE r.user_id = $1 AND r.record_status='finalized' AND a.status='completed'
            ORDER BY r.visit_date DESC
        `, [req.user.id]);
        await auditClinicalRecordRead(pool, { actorId: req.user.id, actorRole: req.user.role,
            resource: 'student_own_records', subjectType: 'patient_record', subjectIds: rows.map(row => row.id), studentId: req.user.id });
        res.json(rows);
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Failed to fetch medical records' });
    }
});

// ========================================
// ADMIN: DASHBOARD STATS
// ========================================
app.get(
    '/api/admin/dashboard-stats',
    authenticateToken,
    authorizeRole(['admin', 'super_admin']),
    async (req, res) => {
        try {
            const [appointments, students, records] = await Promise.all([
                pool.query(`SELECT COUNT(*)::int AS total,
                    COUNT(*) FILTER (WHERE appointment_date=CURRENT_DATE)::int AS today,
                    COUNT(*) FILTER (WHERE status='pending')::int AS pending,
                    COUNT(*) FILTER (WHERE status='confirmed')::int AS confirmed,
                    COUNT(*) FILTER (WHERE status='completed')::int AS completed,
                    COUNT(*) FILTER (WHERE status IN ('cancelled','rejected'))::int AS cancelled
                    FROM appointments`),
                pool.query("SELECT COUNT(*)::int AS count FROM users WHERE role = 'student'"),
                pool.query('SELECT COUNT(*)::int AS count FROM patient_records')
            ]);
            res.json({ ...appointments.rows[0], totalAppointments: appointments.rows[0].total, totalPatients: students.rows[0].count, totalRecords: records.rows[0].count });
        } catch (err) {
            console.error("Dashboard Stats Error:", err);
            res.status(500).json({ error: 'Failed to fetch stats' });
        }
    }
);

app.get('/api/admin/reports/appointments', authenticateToken, authorizeRole(['admin', 'super_admin']), async (req, res) => {
    const { from, to, appointment_type_id, staff_id } = req.query;
    if ((from && !isValidDateOnly(from)) || (to && !isValidDateOnly(to))
        || (from && to && from > to)
        || (appointment_type_id && !accountIdIsValid(String(appointment_type_id)))
        || (staff_id && !accountIdIsValid(String(staff_id)))) {
        return res.status(400).json({ error: 'Choose a valid date range and optional appointment type or staff filter' });
    }
    try {
        const filters = [from || null, to || null, appointment_type_id ? Number(appointment_type_id) : null,
            staff_id ? Number(staff_id) : null];
        const where = `($1::date IS NULL OR a.appointment_date >= $1::date)
            AND ($2::date IS NULL OR a.appointment_date <= $2::date)
            AND ($3::int IS NULL OR a.appointment_type_id=$3)
            AND ($4::int IS NULL OR ss.user_id=$4)`;
        const [summary, byStatus, byType, staffWorkload] = await Promise.all([
            pool.query(`SELECT COUNT(*)::int AS total,
                COUNT(*) FILTER (WHERE status='pending')::int AS pending,
                COUNT(*) FILTER (WHERE status='confirmed')::int AS confirmed,
                COUNT(*) FILTER (WHERE status='in_consultation')::int AS in_consultation,
                COUNT(*) FILTER (WHERE status='completed')::int AS completed,
                COUNT(*) FILTER (WHERE status IN ('cancelled','rejected'))::int AS cancelled,
                COUNT(*) FILTER (WHERE status='no_show')::int AS no_show
                FROM appointments a LEFT JOIN staff_schedules ss ON ss.id=a.schedule_id WHERE ${where}`, filters),
            pool.query(`SELECT a.status, COUNT(*)::int AS count FROM appointments a
                LEFT JOIN staff_schedules ss ON ss.id=a.schedule_id WHERE ${where} GROUP BY a.status ORDER BY a.status`, filters),
            pool.query(`SELECT COALESCE(t.name, 'Legacy appointment') AS appointment_type, COUNT(*)::int AS count
                FROM appointments a LEFT JOIN appointment_types t ON t.id=a.appointment_type_id
                LEFT JOIN staff_schedules ss ON ss.id=a.schedule_id WHERE ${where}
                GROUP BY COALESCE(t.name, 'Legacy appointment') ORDER BY count DESC, appointment_type`, filters),
            pool.query(`SELECT ss.user_id AS staff_id, concat_ws(' ', u.first_name, u.last_name) AS staff_name,
                    COUNT(a.id)::int AS appointments,
                    COUNT(*) FILTER (WHERE a.status='completed')::int AS completed
                FROM staff_schedules ss JOIN users u ON u.user_id=ss.user_id
                LEFT JOIN appointments a ON a.schedule_id=ss.id
                    AND ($1::date IS NULL OR a.appointment_date >= $1::date)
                    AND ($2::date IS NULL OR a.appointment_date <= $2::date)
                    AND ($3::int IS NULL OR a.appointment_type_id=$3)
                WHERE ($4::int IS NULL OR ss.user_id=$4)
                GROUP BY ss.user_id, u.first_name, u.last_name ORDER BY appointments DESC, staff_name`, filters)
        ]);
        res.json({ filters: { from: from || null, to: to || null, appointment_type_id: appointment_type_id || null, staff_id: staff_id || null },
            summary: summary.rows[0], byStatus: byStatus.rows, byType: byType.rows, staffWorkload: staffWorkload.rows });
    } catch (error) { handleError(res, 'Fetching appointment report', error); }
});

// ========================================
// ADMIN AND SUPER ADMIN: ALL APPOINTMENTS
// ========================================


app.get('/api/admin/appointments', authenticateToken, authorizeRole(['admin', 'super_admin']), async (req, res) => {
    try {
        const rows = await getAdminAppointments(pool, req.user.id);
        if (rows[0]?.can_view_sensitive_details) await auditClinicalRecordRead(pool, {
            actorId: req.user.id, actorRole: req.user.role, resource: 'appointments.sensitive_list',
            subjectType: 'appointment', subjectIds: rows.map(row => row.id)
        });
        res.json(rows);
    } catch (error) {
        handleError(res, 'Fetching all appointments', error);
    }
});

// STAFF CALENDAR: the full student directory (one row per student account,
// including students with no appointments and students whose appointments
// are unassigned or assigned elsewhere), with per-caller assignment counts
// computed server-side from the authenticated staff account.
app.get('/api/admin/my-students', authenticateToken, authorizeRole(['admin', 'super_admin']), async (req, res) => {
    try {
        const { rows } = await pool.query(
            `SELECT s.user_id AS id, s.first_name, s.last_name, s.student_number, s.course, s.year_level, s.section,
                    concat_ws(' ', s.first_name, s.last_name) AS name,
                    MIN(a.appointment_date) FILTER (WHERE a.appointment_date >= CURRENT_DATE) AS next_date,
                    COUNT(a.id)::int AS appointment_count,
                    COUNT(a.id) FILTER (WHERE ss.user_id = $1)::int AS assigned_to_me_count,
                    COUNT(a.id) FILTER (WHERE a.schedule_id IS NULL)::int AS unassigned_count,
                    COUNT(a.id) FILTER (WHERE ss.user_id IS NOT NULL AND ss.user_id <> $1)::int AS other_assigned_count
             FROM users s
             LEFT JOIN appointments a ON a.user_id = s.user_id
             LEFT JOIN staff_schedules ss ON ss.id = a.schedule_id
             WHERE s.role = 'student'
             GROUP BY s.user_id, s.first_name, s.last_name, s.student_number, s.course, s.year_level, s.section
             ORDER BY s.last_name, s.first_name`, [req.user.id]);
        res.json(rows.map(row => ({ ...row, next_date: row.next_date ? String(row.next_date).slice(0, 10) : null })));
    } catch (error) {
        handleError(res, 'Fetching students', error);
    }
});

// STAFF CALENDAR (default combined view): appointments assigned to the
// logged-in staff member plus currently unassigned appointments (no
// schedule), across all students. Assignment is never changed by reading.
app.get('/api/admin/my-appointments', authenticateToken, authorizeRole(['admin', 'super_admin']), async (req, res) => {
    try {
        const { rows } = await pool.query(
            `SELECT a.id, a.reference_number, a.user_id, a.schedule_id, a.appointment_type_id,
                    ss.user_id AS assigned_staff_id,
                    a.appointment_date::text AS appointment_date, a.appointment_time::text AS appointment_time,
                    a.reason, a.additional_information, a.status, a.created_at, a.updated_at,
                    s.student_number, concat_ws(' ', s.first_name, s.last_name) AS student_name,
                    s.email AS student_email, s.course, s.year_level, s.section, s.contact_number,
                    staff.first_name AS admin_first_name, staff.last_name AS admin_last_name, staff.position AS admin_position,
                    t.name AS appointment_type_name, t.duration_minutes,
                    att.status AS attendance_status, att.checked_in_at
             FROM appointments a
             LEFT JOIN staff_schedules ss ON ss.id = a.schedule_id
             JOIN users s ON s.user_id = a.user_id
             LEFT JOIN users staff ON staff.user_id = ss.user_id
             LEFT JOIN appointment_types t ON t.id = a.appointment_type_id
             LEFT JOIN appointment_attendance att ON att.appointment_id = a.id
             WHERE (ss.user_id = $1 OR a.schedule_id IS NULL) AND s.role = 'student'
             ORDER BY a.appointment_date DESC, a.appointment_time DESC, a.id DESC`,
            [req.user.id]);
        res.json(rows);
    } catch (error) {
        handleError(res, 'Fetching assigned appointments', error);
    }
});

// STAFF CALENDAR (individual view): all appointments of one student.
// Clinic-wide staff authorization applies (any authenticated staff may
// review any student's appointments, as elsewhere in CCAR); the read is
// audit-logged below. Students with no appointments return an empty list.
app.get('/api/admin/my-students/:studentId/appointments', authenticateToken, authorizeRole(['admin', 'super_admin']), async (req, res) => {
    if (!accountIdIsValid(req.params.studentId)) return res.status(400).json({ error: 'Student ID is invalid' });
    try {
        const student = await pool.query(`SELECT user_id FROM users WHERE user_id = $1 AND role = 'student'`, [Number(req.params.studentId)]);
        if (!student.rows[0]) {
            return res.status(404).json({ error: 'Student not found' });
        }
        const { rows } = await pool.query(
            `SELECT a.id, a.reference_number, a.user_id, a.schedule_id, a.appointment_type_id,
                    ss.user_id AS assigned_staff_id,
                    a.appointment_date::text AS appointment_date, a.appointment_time::text AS appointment_time,
                    a.reason, a.additional_information, a.status, a.created_at, a.updated_at,
                    s.student_number, concat_ws(' ', s.first_name, s.last_name) AS student_name,
                    s.email AS student_email, s.course, s.year_level, s.section, s.contact_number,
                    staff.first_name AS admin_first_name, staff.last_name AS admin_last_name, staff.position AS admin_position,
                    t.name AS appointment_type_name, t.duration_minutes,
                    att.status AS attendance_status, att.checked_in_at
             FROM appointments a
             LEFT JOIN staff_schedules ss ON ss.id = a.schedule_id
             JOIN users s ON s.user_id = a.user_id
             LEFT JOIN users staff ON staff.user_id = ss.user_id
             LEFT JOIN appointment_types t ON t.id = a.appointment_type_id
             LEFT JOIN appointment_attendance att ON att.appointment_id = a.id
             WHERE a.user_id = $1
             ORDER BY a.appointment_date DESC, a.appointment_time DESC, a.id DESC`,
            [Number(req.params.studentId)]);
        await auditClinicalRecordRead(pool, {
            actorId: req.user.id, actorRole: req.user.role, resource: 'assigned_student_calendar',
            subjectType: 'student', subjectIds: rows.map(row => row.id), studentId: Number(req.params.studentId)
        });
        res.json(rows);
    } catch (error) {
        handleError(res, 'Fetching assigned student appointments', error);
    }
});

// STAFF CALENDAR: unassigned advance requests (no schedule/staff yet) that
// any staff member may triage from the unified Appointments page.
app.get('/api/admin/advance-requests', authenticateToken, authorizeRole(['admin', 'super_admin']), async (req, res) => {
    try {
        const { rows } = await pool.query(
            `SELECT a.id, a.reference_number, a.user_id, a.appointment_type_id,
                    a.appointment_date::text AS appointment_date, a.appointment_time::text AS appointment_time,
                    a.reason, a.additional_information, a.status, a.created_at,
                    s.student_number, concat_ws(' ', s.first_name, s.last_name) AS student_name,
                    s.email AS student_email, s.course, s.year_level, s.section, s.contact_number,
                    t.name AS appointment_type_name, t.duration_minutes
             FROM appointments a
             JOIN users s ON s.user_id = a.user_id
             LEFT JOIN appointment_types t ON t.id = a.appointment_type_id
             WHERE a.schedule_id IS NULL AND a.additional_information->>'request_kind' = 'advance'
             ORDER BY a.appointment_date, a.appointment_time, a.id`);
        res.json(rows);
    } catch (error) {
        handleError(res, 'Fetching advance appointment requests', error);
    }
});

app.get('/api/admin/appointments/:id/history', authenticateToken, authorizeRole(['admin', 'super_admin']), async (req, res) => {
    if (!accountIdIsValid(req.params.id)) return res.status(400).json({ error: 'Appointment ID is invalid' });
    try {
        const { rows } = await pool.query(
            `SELECT h.id, h.event_type, h.previous_status, h.new_status, h.actor_id,
                    h.actor_role, h.reason, h.metadata, h.created_at,
                    NULLIF(BTRIM(CONCAT_WS(' ', u.first_name, u.last_name)), '') AS actor_name
             FROM appointment_status_history h
             LEFT JOIN users u ON u.user_id=h.actor_id
             WHERE h.appointment_id=$1
             ORDER BY h.created_at, h.id`, [Number(req.params.id)]
        );
        if (!rows.length) {
            const appointment = await pool.query('SELECT id FROM appointments WHERE id=$1', [Number(req.params.id)]);
            if (!appointment.rows[0]) return res.status(404).json({ error: 'Appointment not found' });
        }
        await auditClinicalRecordRead(pool, { actorId: req.user.id, actorRole: req.user.role,
            resource: 'appointment_history', subjectType: 'appointment', subjectIds: [Number(req.params.id)] });
        res.json(rows);
    } catch (error) {
        handleError(res, 'Fetching appointment history', error);
    }
});

app.get('/api/admin/appointments/:id/consent', authenticateToken, authorizeRole(['admin', 'super_admin']), async (req, res) => {
    if (!accountIdIsValid(req.params.id)) return res.status(400).json({ error: 'Appointment ID is invalid' });
    try {
        const appointment = await pool.query('SELECT id, user_id FROM appointments WHERE id=$1', [Number(req.params.id)]);
        if (!appointment.rows[0]) return res.status(404).json({ error: 'Appointment not found' });
        const { rows } = await pool.query(
            `SELECT policy_version, acknowledged_at, signature_name, required_documents_snapshot
             FROM appointment_consent_acknowledgments WHERE appointment_id=$1`, [Number(req.params.id)]);
        await auditClinicalRecordRead(pool, { actorId: req.user.id, actorRole: req.user.role,
            resource: 'appointment_consent', subjectType: 'appointment', subjectIds: [Number(req.params.id)], studentId: appointment.rows[0].user_id });
        if (!rows[0]) return res.json({ acknowledged: false });
        res.json({ acknowledged: true, ...rows[0], has_signature: Boolean(rows[0].signature_name) });
    } catch (error) {
        handleError(res, 'Fetching appointment consent', error);
    }
});

app.get('/api/admin/reschedule-requests', authenticateToken, authorizeRole(['admin', 'super_admin']), async (req, res) => {
    try {
        const { rows } = await pool.query(
            `SELECT r.id, r.appointment_id, r.student_id, r.requested_date, r.requested_time,
                    r.student_reason, r.status, r.created_at, a.reference_number,
                    a.appointment_date AS current_appointment_date, a.appointment_time AS current_appointment_time,
                    s.student_number, CONCAT_WS(' ', s.first_name, s.last_name) AS student_name
             FROM appointment_reschedule_requests r
             JOIN appointments a ON a.id=r.appointment_id
             JOIN users s ON s.user_id=r.student_id
             ORDER BY (r.status='pending') DESC, r.created_at, r.id`
        );
        await auditClinicalRecordRead(pool, { actorId: req.user.id, actorRole: req.user.role,
            resource: 'appointment_reschedule_requests', subjectType: 'appointment', subjectIds: rows.map(row => row.appointment_id) });
        res.json(rows);
    } catch (error) {
        handleError(res, 'Fetching reschedule requests', error);
    }
});

app.patch('/api/admin/reschedule-requests/:id', authenticateToken, authorizeRole(['admin', 'super_admin']), async (req, res) => {
    const { status, reason } = req.body || {};
    const nextStatus = typeof status === 'string' ? status.toLowerCase() : '';
    if (!accountIdIsValid(req.params.id) || !['approved', 'rejected'].includes(nextStatus)) {
        return res.status(400).json({ error: 'A valid reschedule request ID and decision are required' });
    }
    if (nextStatus === 'rejected' && (!hasText(reason) || reason.trim().length > 1000)) {
        return res.status(400).json({ error: 'A rejection reason of up to 1000 characters is required' });
    }
    if (reason !== undefined && (typeof reason !== 'string' || reason.trim().length > 1000)) {
        return res.status(400).json({ error: 'Reason must be 1000 characters or fewer' });
    }

    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const request = await client.query(
            'SELECT * FROM appointment_reschedule_requests WHERE id=$1 FOR UPDATE', [Number(req.params.id)]
        );
        if (!request.rows[0]) {
            await client.query('ROLLBACK');
            return res.status(404).json({ error: 'Reschedule request not found' });
        }
        if (request.rows[0].status !== 'pending') {
            await client.query('ROLLBACK');
            return res.status(409).json({ error: 'Reschedule request has already been decided' });
        }
        const appointment = await client.query(
            `SELECT id, user_id, status, appointment_date, appointment_time FROM appointments WHERE id=$1 FOR UPDATE`,
            [request.rows[0].appointment_id]
        );
        if (!appointment.rows[0] || !['pending', 'confirmed'].includes(appointment.rows[0].status)) {
            await client.query('ROLLBACK');
            return res.status(409).json({ error: 'The original appointment can no longer be rescheduled' });
        }

        if (nextStatus === 'rejected') {
            const { rows } = await client.query(
                `UPDATE appointment_reschedule_requests SET status='rejected', reviewer_id=$1,
                    review_reason=$2, updated_at=CURRENT_TIMESTAMP WHERE id=$3 RETURNING *`,
                [req.user.id, reason.trim(), Number(req.params.id)]
            );
            await client.query(`INSERT INTO activity_logs (actor_id, actor_role, action, details)
                VALUES ($1, $2, 'appointment_reschedule_rejected', $3)`,
            [req.user.id, req.user.role, JSON.stringify({ appointment_id: appointment.rows[0].id, request_id: rows[0].id })]);
            if (appointment.rows[0].user_id) await createNotification(client, {
                userId: appointment.rows[0].user_id, appointmentId: appointment.rows[0].id, type: 'reschedule_rejected',
                title: 'Reschedule request declined', message: 'The clinic declined your reschedule request. Your original appointment remains unchanged.',
                dedupeKey: `reschedule-request:${rows[0].id}:rejected:user:${appointment.rows[0].user_id}`
            });
            await client.query('COMMIT');
            return res.json({ message: 'Reschedule request rejected', request: {
                id: rows[0].id, appointment_id: rows[0].appointment_id, status: rows[0].status,
                updated_at: rows[0].updated_at
            } });
        }

        const schedule = await client.query(
            `SELECT ss.id, ss.user_id FROM staff_schedules ss JOIN users staff ON staff.user_id=ss.user_id
             WHERE ss.id=$1 AND ss.is_available=TRUE AND $2::date>=CURRENT_DATE AND (ss.available_date=$2::date OR (ss.is_recurring=TRUE AND ss.weekday=EXTRACT(DOW FROM $2::date)::int))
               AND $3::time >= ss.start_time AND $3::time < ss.end_time
               AND staff.role='admin' AND staff.is_active=TRUE FOR UPDATE OF ss`,
            [request.rows[0].requested_schedule_id, request.rows[0].requested_date, request.rows[0].requested_time]
        );
        if (!schedule.rows[0]) {
            await client.query('ROLLBACK');
            return res.status(409).json({ error: 'The requested schedule is no longer available' });
        }
        const slot = `${request.rows[0].requested_date} ${request.rows[0].requested_time}`;
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))', [`staff:${schedule.rows[0].user_id}`, slot]);
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))', [`student:${appointment.rows[0].user_id}`, slot]);
        const conflict = await client.query(
            `SELECT 1 FROM appointments a LEFT JOIN staff_schedules booked ON booked.id=a.schedule_id
             WHERE a.id<>$1 AND a.appointment_date=$2::date AND a.appointment_time=$3::time
               AND a.status IN ('pending', 'confirmed', 'checked_in', 'in_consultation')
               AND (booked.user_id=$4 OR a.user_id=$5) LIMIT 1`,
            [appointment.rows[0].id, request.rows[0].requested_date, request.rows[0].requested_time,
                schedule.rows[0].user_id, appointment.rows[0].user_id]
        );
        if (conflict.rows.length) {
            await client.query('ROLLBACK');
            return res.status(409).json({ error: 'The requested time has already been booked' });
        }
        const updatedAppointment = await client.query(
            `UPDATE appointments SET schedule_id=$1, appointment_date=$2, appointment_time=$3,
                updated_at=CURRENT_TIMESTAMP WHERE id=$4 RETURNING *`,
            [schedule.rows[0].id, request.rows[0].requested_date, request.rows[0].requested_time, appointment.rows[0].id]
        );
        const { rows } = await client.query(
            `UPDATE appointment_reschedule_requests SET status='approved', reviewer_id=$1,
                review_reason=$2, updated_at=CURRENT_TIMESTAMP WHERE id=$3 RETURNING *`,
            [req.user.id, optionalText(reason), Number(req.params.id)]
        );
        await recordAppointmentEvent(client, {
            appointmentId: appointment.rows[0].id,
            eventType: 'rescheduled',
            previousStatus: appointment.rows[0].status,
            newStatus: appointment.rows[0].status,
            actorId: req.user.id,
            actorRole: req.user.role,
            metadata: { request_id: rows[0].id, to_date: request.rows[0].requested_date, to_time: request.rows[0].requested_time }
        });
        await client.query(`INSERT INTO activity_logs (actor_id, actor_role, action, details)
            VALUES ($1, $2, 'appointment_rescheduled', $3)`,
        [req.user.id, req.user.role, JSON.stringify({ appointment_id: appointment.rows[0].id, request_id: rows[0].id })]);
        if (appointment.rows[0].user_id) await createNotification(client, {
            userId: appointment.rows[0].user_id, appointmentId: appointment.rows[0].id, type: 'reschedule_approved',
            title: 'Appointment time changed', message: 'Your reschedule request was approved. Check appointment details for the updated time.',
            dedupeKey: `reschedule-request:${rows[0].id}:approved:user:${appointment.rows[0].user_id}`
        });
        await client.query('COMMIT');
        res.json({ message: 'Reschedule request approved', request: {
            id: rows[0].id, appointment_id: rows[0].appointment_id, status: rows[0].status,
            updated_at: rows[0].updated_at
        }, appointment: {
            id: updatedAppointment.rows[0].id, appointment_date: updatedAppointment.rows[0].appointment_date,
            appointment_time: updatedAppointment.rows[0].appointment_time, status: updatedAppointment.rows[0].status
        } });
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        handleError(res, 'Reviewing reschedule request', error);
    } finally {
        client.release();
    }
});

// ========================================
// ADMIN: UPDATE APPOINTMENT STATUS
// ========================================

app.patch(
    '/api/admin/appointments/:id/status',
    authenticateToken,
    authorizeRole(['admin', 'super_admin']),
    async (req, res) => {
        const allowedStatuses = [
            'pending',
            'confirmed',
            'checked_in',
            'in_consultation',
            'completed',
            'cancelled',
            'rejected',
            'no_show'
        ];

        const { status, reason, schedule_id, appointment_time } = req.body || {};

        if (typeof status !== 'string' || !allowedStatuses.includes(status.toLowerCase())) {
            return res.status(400).json({
                error: 'Invalid status'
            });
        }
        if (status.toLowerCase() === 'checked_in') {
            return res.status(400).json({ error: 'Record attendance through the attendance workflow' });
        }
        if (status.toLowerCase() === 'rejected' && (!hasText(reason) || reason.trim().length > 1000)) {
            return res.status(400).json({ error: 'A rejection reason of up to 1000 characters is required' });
        }
        if (status.toLowerCase() === 'cancelled' && (!hasText(reason) || reason.trim().length > 1000)) {
            return res.status(400).json({ error: 'A cancellation reason of up to 1000 characters is required' });
        }
        if (reason !== undefined && (typeof reason !== 'string' || reason.trim().length > 1000)) {
            return res.status(400).json({ error: 'Reason must be 1000 characters or fewer' });
        }

        const transitions = {
            pending: ['confirmed', 'cancelled', 'rejected'],
            confirmed: ['in_consultation', 'cancelled', 'no_show'],
            checked_in: ['in_consultation', 'cancelled', 'no_show'],
            in_consultation: ['completed'],
            completed: [], cancelled: [], rejected: [], no_show: []
        };
        if (!accountIdIsValid(req.params.id)) return res.status(400).json({ error: 'Appointment ID is invalid' });
        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            const existing = await client.query('SELECT * FROM appointments WHERE id=$1 FOR UPDATE', [Number(req.params.id)]);
            if (!existing.rows[0]) {
                await client.query('ROLLBACK');
                return res.status(404).json({ error: 'Appointment not found' });
            }
            const previousStatus = String(existing.rows[0].status).toLowerCase();
            const nextStatus = status.toLowerCase();
            // Idempotent completion: finalizing a record already completes the
            // appointment server-side, so a repeat "completed" request (e.g. the
            // UI's follow-up PATCH after finalize) succeeds instead of 409ing.
            if (previousStatus === 'completed' && nextStatus === 'completed') {
                await client.query('ROLLBACK');
                return res.json({ message: 'Appointment already completed', appointment: {
                    id: existing.rows[0].id, status: existing.rows[0].status,
                    appointment_date: existing.rows[0].appointment_date, appointment_time: existing.rows[0].appointment_time,
                    updated_at: existing.rows[0].updated_at
                } });
            }
            if (!transitions[previousStatus]?.includes(nextStatus)) {
                await client.query('ROLLBACK');
                return res.status(409).json({ error: `Appointment cannot move from ${previousStatus} to ${nextStatus}` });
            }
            // Advance requests have no schedule yet: staff assign one when
            // accepting. The schedule is validated exactly like a normal
            // booking below, in this same transaction, before confirming.
            let assignedScheduleId = existing.rows[0].schedule_id;
            // Flexible-time requests have no appointment_time yet; staff may
            // supply one (appointment_time) when confirming with a schedule.
            let assignedTime = existing.rows[0].appointment_time
                ? String(existing.rows[0].appointment_time).slice(0, 5)
                : (isValidTime(appointment_time) ? appointment_time : null);
            // Set during confirmation below: staff acceptance always
            // succeeds against an assigned schedule by auto-adjusting the
            // appointment date (and, when needed, the time) to that
            // schedule instead of rejecting on a mismatch.
            let confirmedDate = null;
            let confirmedTime = assignedTime;
            if (previousStatus === 'pending' && nextStatus === 'confirmed' && !assignedScheduleId) {
                if (accountIdIsValid(String(schedule_id ?? ''))) {
                    assignedScheduleId = Number(schedule_id);
                }
                if (!assignedScheduleId) {
                    await client.query('ROLLBACK');
                    return res.status(409).json({ error: 'Assign a clinic schedule before confirming this request, or propose an alternative time' });
                }
            }
            if (previousStatus === 'pending' && nextStatus === 'confirmed') {
                const booking = await client.query(
                    `SELECT a.id, a.user_id, a.schedule_id, a.appointment_type_id,
                            a.appointment_date::text AS appointment_date, a.appointment_time::text AS appointment_time,
                            t.duration_minutes, t.capacity_per_slot, ss.user_id AS staff_id,
                            ss.available_date::text AS schedule_date,
                            ss.start_time::text AS start_time, ss.end_time::text AS end_time, ss.is_available,
                            ss.weekday, ss.is_recurring,
                            t.scheduling_restrictions
                     FROM appointments a JOIN appointment_types t ON t.id=a.appointment_type_id
                     JOIN staff_schedules ss ON ss.id=COALESCE(a.schedule_id, $2::int) WHERE a.id=$1 FOR UPDATE OF ss`, [existing.rows[0].id, assignedScheduleId]
                );
                const slot = booking.rows[0];
                if (!slot) {
                    await client.query('ROLLBACK');
                    return res.status(409).json({ error: 'The appointment schedule is no longer available' });
                }
                const { rows: todayRows } = await client.query('SELECT CURRENT_DATE::text AS today');
                const today = todayRows[0].today;

                // Auto-adjust the date to the assigned schedule: a specific
                // schedule moves the appointment to its date; a recurring
                // schedule moves it to the next matching weekday (never
                // before the requested date, never before today).
                const parseDateOnly = value => {
                    const [y, m, d] = String(value).slice(0, 10).split('-').map(Number);
                    return new Date(Date.UTC(y, m - 1, d));
                };
                const formatDateOnly = dateObj => dateObj.toISOString().slice(0, 10);
                let adjustedDate = slot.appointment_date;
                if (slot.is_recurring === true) {
                    const targetWeekday = Number(slot.weekday);
                    const cursor = parseDateOnly(slot.appointment_date);
                    cursor.setUTCDate(cursor.getUTCDate() + ((targetWeekday - cursor.getUTCDay() + 7) % 7));
                    while (formatDateOnly(cursor) < today) cursor.setUTCDate(cursor.getUTCDate() + 7);
                    adjustedDate = formatDateOnly(cursor);
                } else if (slot.schedule_date) {
                    adjustedDate = slot.schedule_date;
                }
                if (adjustedDate < today) {
                    await client.query('ROLLBACK');
                    return res.status(409).json({ error: 'The assigned clinic schedule is in the past. Choose an upcoming schedule' });
                }
                confirmedDate = adjustedDate;

                const restrictionError = scheduleRestrictionError(slot.scheduling_restrictions, {
                    date: adjustedDate, staffId: slot.staff_id, today
                });
                if (restrictionError) {
                    await client.query('ROLLBACK');
                    return res.status(409).json({ error: restrictionError });
                }

                // Auto-adjust the time to the nearest available grid slot
                // on the assigned schedule (this also assigns the first
                // slot for flexible-time requests with no time yet).
                const durationSeconds = slot.duration_minutes * 60;
                const windowStart = timeToSeconds(slot.start_time);
                const windowEnd = timeToSeconds(slot.end_time);
                const requestedSeconds = assignedTime ? timeToSeconds(assignedTime) : windowStart;
                const candidates = [];
                for (let t = windowStart; t + durationSeconds <= windowEnd; t += durationSeconds) {
                    candidates.push(t);
                }
                candidates.sort((a, b) => (Math.abs(a - requestedSeconds) - Math.abs(b - requestedSeconds)) || (a - b));

                const exception = await client.query(
                    `SELECT start_time::text AS start_time, end_time::text AS end_time FROM staff_schedule_exceptions
                     WHERE is_active=TRUE AND start_date <= $1::date AND end_date >= $1::date AND (staff_id IS NULL OR staff_id=$2) FOR SHARE`,
                    [adjustedDate, slot.staff_id]
                );
                const clinicPolicy = await client.query('SELECT pending_requests_reserve_capacity FROM clinic_appointment_policy WHERE id=1 FOR SHARE');

                let chosenTime = null;
                for (const candidate of candidates) {
                    const candidateTime = formatTime(candidate);
                    const blocked = exception.rows.some(item => !item.start_time
                        || (candidate < timeToSeconds(item.end_time)
                            && candidate + durationSeconds > timeToSeconds(item.start_time)));
                    if (blocked) continue;
                    if (!await validateClinicWindow(client, adjustedDate, candidateTime, formatTime(candidate + durationSeconds), true)) {
                        continue;
                    }
                    const occupancyConflict = await validateSlotOccupancy(client, {
                        scheduleId: assignedScheduleId, staffId: slot.staff_id, userId: slot.user_id,
                        appointmentTypeId: slot.appointment_type_id, date: adjustedDate,
                        time: candidateTime, durationMinutes: slot.duration_minutes,
                        capacity: slot.capacity_per_slot,
                        pendingReserves: clinicPolicy.rows[0]?.pending_requests_reserve_capacity !== false,
                        ignoreAppointmentId: slot.id
                    });
                    if (!occupancyConflict) {
                        chosenTime = candidateTime;
                        break;
                    }
                }
                if (!chosenTime) {
                    await client.query('ROLLBACK');
                    return res.status(409).json({ error: 'No available slot remains on the assigned clinic schedule. Choose another schedule or propose an alternative time' });
                }
                confirmedTime = chosenTime;
            }
            if (nextStatus === 'in_consultation') {
                const attendance = await client.query("SELECT status FROM appointment_attendance WHERE appointment_id=$1 FOR SHARE", [existing.rows[0].id]);
                const queue = await client.query("SELECT id, status FROM clinic_waiting_queue WHERE appointment_id=$1 FOR UPDATE", [existing.rows[0].id]);
                if (!['checked_in', 'late'].includes(attendance.rows[0]?.status) || queue.rows[0]?.status !== 'called') {
                    await client.query('ROLLBACK');
                    return res.status(409).json({ error: 'Record attendance and call the student from the waiting queue before starting consultation' });
                }
                // One active consultation per staff member (advisory-locked so
                // concurrent requests cannot both pass the check).
                const staffResult = await client.query('SELECT user_id FROM staff_schedules WHERE id=$1', [assignedScheduleId ?? existing.rows[0].schedule_id]);
                const staffId = staffResult.rows[0]?.user_id;
                if (staffId) {
                    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`consultation:${staffId}`]);
                    const active = await client.query(
                        `SELECT 1 FROM appointments a JOIN staff_schedules ss ON ss.id=a.schedule_id
                         WHERE ss.user_id=$1 AND a.status='in_consultation' AND a.id<>$2 LIMIT 1`,
                        [staffId, existing.rows[0].id]);
                    if (active.rows[0]) {
                        await client.query('ROLLBACK');
                        return res.status(409).json({ error: 'This staff member already has an active consultation. Complete it before starting another.' });
                    }
                }
            }
            if (nextStatus === 'completed') {
                const record = await client.query("SELECT 1 FROM patient_records WHERE appointment_id=$1 AND record_status='finalized'", [existing.rows[0].id]);
                if (!record.rows[0]) {
                    await client.query('ROLLBACK');
                    return res.status(409).json({ error: 'Finalize the clinical record before completing the appointment' });
                }
            }
            const { rows } = await client.query(`UPDATE appointments SET status=$1, schedule_id=COALESCE(schedule_id, $3::int), appointment_date=COALESCE($5::date, appointment_date), appointment_time=$4::time, updated_at=CURRENT_TIMESTAMP WHERE id=$2 RETURNING *`, [nextStatus, Number(req.params.id), assignedScheduleId, confirmedTime, confirmedDate]);
            if (nextStatus === 'in_consultation') {
                const queue = await client.query("UPDATE clinic_waiting_queue SET status='in_consultation', assigned_staff_id=$1, called_at=CURRENT_TIMESTAMP WHERE appointment_id=$2 AND status='called' RETURNING id, status", [req.user.id, rows[0].id]);
                await client.query(
                    `INSERT INTO clinic_waiting_queue_history (queue_entry_id, previous_status, new_status, actor_id, actor_role)
                     VALUES ($1, 'called', 'in_consultation', $2, $3)`, [queue.rows[0].id, req.user.id, req.user.role]
                );
            }
            await recordAppointmentEvent(client, {
                appointmentId: rows[0].id,
                previousStatus,
                newStatus: nextStatus,
                actorId: req.user.id,
                actorRole: req.user.role,
                reason: optionalText(reason)
            });
            await client.query(`INSERT INTO activity_logs (actor_id, actor_role, action, details) VALUES ($1, $2, 'appointment_status_updated', $3)`,
                [req.user.id, req.user.role, JSON.stringify({ appointment_id: rows[0].id, status: nextStatus })]);
            if (rows[0].user_id) {
                const details = await client.query(
                    `SELECT t.name AS type_name, t.description AS type_description,
                            staff.first_name, staff.last_name,
                            COALESCE(ack.required_documents_snapshot, policy.required_documents, '[]'::jsonb) AS required_documents
                     FROM appointments a LEFT JOIN appointment_types t ON t.id=a.appointment_type_id
                     LEFT JOIN staff_schedules ss ON ss.id=a.schedule_id LEFT JOIN users staff ON staff.user_id=ss.user_id
                     LEFT JOIN appointment_consent_acknowledgments ack ON ack.appointment_id=a.id
                     LEFT JOIN clinic_appointment_consent_policy policy ON policy.id=1 WHERE a.id=$1`, [rows[0].id]
                );
                const info = details.rows[0] || {};
                let followUpInstructions = '';
                let nextAppointmentGuidance = '';
                if (nextStatus === 'completed') {
                    const record = await client.query(`SELECT instructions, follow_up_recommendation FROM patient_records
                        WHERE appointment_id=$1 AND record_status='finalized'`, [rows[0].id]);
                    followUpInstructions = record.rows[0]?.instructions || '';
                    nextAppointmentGuidance = record.rows[0]?.follow_up_recommendation || '';
                }
                const notification = buildStatusNotification({
                    status: nextStatus,
                    appointment: rows[0],
                    appointmentType: { name: info.type_name || 'Clinic appointment', description: info.type_description },
                    staff: info,
                    requiredDocuments: info.required_documents || [],
                    rejectionReason: ['rejected', 'cancelled'].includes(nextStatus) ? optionalText(reason) : '',
                    followUpInstructions, nextAppointmentGuidance
                });
                await createNotification(client, {
                    userId: rows[0].user_id, appointmentId: rows[0].id, type: `appointment_${nextStatus}`,
                    ...notification,
                    ...(nextStatus !== 'confirmed' ? { emailMessage: `Your appointment was updated. Sign in to CCAR to review the ${nextStatus.replace(/_/g, ' ')} status.` } : {}),
                    dedupeKey: `appointment:${rows[0].id}:status:${nextStatus}:${String(rows[0].updated_at)}:user:${rows[0].user_id}`
                });
            }
            if (['cancelled', 'rejected'].includes(nextStatus)) await notifyWaitlistForReleasedSlot(client, rows[0]);
            await client.query('COMMIT');
            res.json({ message: 'Appointment status updated', appointment: {
                id: rows[0].id, status: rows[0].status, appointment_date: rows[0].appointment_date,
                appointment_time: rows[0].appointment_time, updated_at: rows[0].updated_at
            } });
        } catch (error) {
            await client.query('ROLLBACK').catch(() => {});
            handleError(res, 'Updating appointment', error);
        } finally {
            client.release();
        }
    }
);

// ========================================
// ADMIN: RESCHEDULE APPOINTMENT
// ========================================

app.patch(
    '/api/admin/appointments/:id/reschedule',
    authenticateToken,
    authorizeRole(['admin', 'super_admin']),
    async (req, res) => {
        const { appointment_date, appointment_time } = req.body || {};

        if (!appointment_date || !appointment_time) {
            return res.status(400).json({
                error: 'New appointment date and time are required'
            });
        }

        if (!accountIdIsValid(req.params.id) || !isValidDateOnly(appointment_date) || !isValidTime(appointment_time)) {
            return res.status(400).json({ error: 'A valid appointment date and time are required' });
        }

        try {
            const client = await pool.connect();
            try {
                await client.query('BEGIN');
                const existing = await client.query('SELECT * FROM appointments WHERE id=$1 FOR UPDATE', [Number(req.params.id)]);
                if (!existing.rows[0]) {
                    await client.query('ROLLBACK');
                    return res.status(404).json({ error: 'Appointment not found' });
                }
                if (!['pending', 'confirmed'].includes(String(existing.rows[0].status).toLowerCase())) {
                    await client.query('ROLLBACK');
                    return res.status(409).json({ error: 'Only pending or confirmed appointments can be rescheduled' });
                }
                const schedule = await client.query(
                    `SELECT ss.id, ss.user_id
                     FROM staff_schedules ss JOIN users staff ON staff.user_id = ss.user_id
                     WHERE ss.is_available = TRUE AND $1::date >= CURRENT_DATE AND (ss.available_date = $1::date OR (ss.is_recurring = TRUE AND ss.weekday = EXTRACT(DOW FROM $1::date)::int)) AND $2::time >= ss.start_time AND $2::time < ss.end_time
                       AND staff.role = 'admin' AND staff.is_active = TRUE
                     ORDER BY ss.id LIMIT 1 FOR UPDATE OF ss`,
                    [appointment_date, appointment_time]
                );
                if (!schedule.rows[0]) {
                    await client.query('ROLLBACK');
                    return res.status(400).json({ error: 'No available staff schedule matches that date and time' });
                }
                const validation = await validateProposalSlot(client, Number(req.params.id), undefined,
                    schedule.rows[0].id, appointment_date, appointment_time);
                if (validation.error) {
                    await client.query('ROLLBACK');
                    return res.status(validation.status).json({ error: validation.error });
                }
                const { rows } = await client.query(
                    `UPDATE appointments SET schedule_id=$1, appointment_date=$2, appointment_time=$3,
                        updated_at=CURRENT_TIMESTAMP WHERE id=$4 RETURNING *`,
                    [schedule.rows[0].id, appointment_date, appointment_time, Number(req.params.id)]
                );
                await recordAppointmentEvent(client, {
                    appointmentId: rows[0].id,
                    eventType: 'rescheduled',
                    previousStatus: existing.rows[0].status,
                    newStatus: existing.rows[0].status,
                    actorId: req.user.id,
                    actorRole: req.user.role,
                    metadata: {
                        from_date: String(existing.rows[0].appointment_date).slice(0, 10),
                        from_time: String(existing.rows[0].appointment_time).slice(0, 8),
                        to_date: appointment_date,
                        to_time: appointment_time
                    }
                });
                await notifyWaitlistForReleasedSlot(client, existing.rows[0]);
                await client.query(
                    `INSERT INTO activity_logs (actor_id, actor_role, action, details)
                     VALUES ($1, $2, 'appointment_rescheduled', $3)`,
                    [req.user.id, req.user.role, JSON.stringify({ appointment_id: rows[0].id, appointment_date, appointment_time })]
                );
                await client.query('COMMIT');
                return res.json({ message: 'Appointment rescheduled successfully', appointment: {
                    id: rows[0].id, appointment_date: rows[0].appointment_date,
                    appointment_time: rows[0].appointment_time, status: rows[0].status,
                    updated_at: rows[0].updated_at
                } });
            } catch (error) {
                await client.query('ROLLBACK').catch(() => {});
                throw error;
            } finally {
                client.release();
            }
        } catch (error) {
            handleError(res, 'Rescheduling appointment', error);
        }
    }
);

// ========================================
// ADMIN: CREATE STAFF SCHEDULE
// ========================================

app.post(
    '/api/admin/schedules',
    authenticateToken,
    authorizeRole(['admin', 'super_admin']),
    async (req, res) => {
        const { available_date, weekday, start_time, end_time } = req.body || {};
        const recurring = weekday !== undefined && weekday !== null;

        if (!isValidTime(start_time) || !isValidTime(end_time)) {
            return res.status(400).json({ error: 'Start time and end time are required' });
        }
        if (end_time <= start_time) {
            return res.status(400).json({ error: 'End time must be later than start time' });
        }
        if (recurring) {
            const day = Number(weekday);
            if (!Number.isInteger(day) || day < 0 || day > 6) {
                return res.status(400).json({ error: 'Day of the week must be a number from 0 (Sunday) to 6 (Saturday)' });
            }
            try {
                const sample = await pool.query(
                    'SELECT (CURRENT_DATE + (($1::int - EXTRACT(DOW FROM CURRENT_DATE)::int + 7) % 7))::text AS sample_date', [day]);
                if (!await validateClinicWindow(pool, sample.rows[0].sample_date, start_time, end_time)) {
                    return res.status(400).json({ error: 'Schedule must fall within the configured clinic operating hours for that weekday' });
                }
                const overlap = await pool.query(
                    `SELECT 1 FROM staff_schedules
                     WHERE user_id = $1 AND is_available = TRUE AND start_time < $4::time AND end_time > $3::time
                       AND ((is_recurring = TRUE AND weekday = $2)
                            OR (is_recurring = FALSE AND EXTRACT(DOW FROM available_date)::int = $2))
                     LIMIT 1`,
                    [req.user.id, day, start_time, end_time]
                );
                if (overlap.rows.length) {
                    return res.status(409).json({ error: 'This weekly schedule overlaps another schedule for the same staff member and day' });
                }
                const { rows } = await pool.query(
                    `INSERT INTO staff_schedules (user_id, available_date, weekday, is_recurring, start_time, end_time)
                     VALUES ($1, NULL, $2, TRUE, $3, $4) RETURNING *`,
                    [req.user.id, day, start_time, end_time]
                );
                await logActivity(req.user.id, req.user.role, 'schedule_created', {
                    schedule_id: rows[0].id, weekday: day, is_recurring: true
                });
                return res.status(201).json({ message: 'Weekly schedule added successfully', schedule: rows[0] });
            } catch (error) {
                return handleError(res, 'Creating weekly schedule', error);
            }
        }

        if (!isValidDateOnly(available_date)) {
            return res.status(400).json({ error: 'Date, start time, and end time are required' });
        }
        try {
            const futureDate = await pool.query('SELECT $1::date >= CURRENT_DATE AS valid', [available_date]);
            if (!futureDate.rows[0].valid) return res.status(400).json({ error: 'Schedule date must be today or later' });
            if (!await validateClinicWindow(pool, available_date, start_time, end_time)) {
                return res.status(400).json({ error: 'Schedule must fall within the configured clinic operating hours' });
            }
            const overlap = await pool.query(
                `SELECT 1 FROM staff_schedules
                 WHERE user_id = $1 AND is_available = TRUE AND start_time < $4::time AND end_time > $3::time
                   AND (available_date = $2::date
                        OR (is_recurring = TRUE AND weekday = EXTRACT(DOW FROM $2::date)::int))
                 LIMIT 1`,
                [req.user.id, available_date, start_time, end_time]
            );
            if (overlap.rows.length) {
                return res.status(409).json({ error: 'This schedule overlaps another schedule for the same staff member' });
            }
            const { rows } = await pool.query(
                `INSERT INTO staff_schedules (user_id, available_date, weekday, is_recurring, start_time, end_time)
                 VALUES ($1, $2, NULL, FALSE, $3, $4) RETURNING *`,
                [req.user.id, available_date, start_time, end_time]
            );
            await logActivity(req.user.id, req.user.role, 'schedule_created', {
                schedule_id: rows[0].id,
                available_date
            });
            res.status(201).json({
                message: 'Schedule added successfully',
                schedule: rows[0]
            });
        } catch (error) {
            handleError(res, 'Creating schedule', error);
        }
    }
);

// ========================================
// APPOINTMENT TYPES
// ========================================

app.get('/api/admin/clinic-hours', authenticateToken, authorizeRole(['admin', 'super_admin']), async (req, res) => {
    try {
        const { rows } = await pool.query('SELECT weekday, open_time::text AS open_time, close_time::text AS close_time, is_closed, updated_at FROM clinic_operating_hours ORDER BY weekday');
        res.json(rows);
    } catch (error) {
        handleError(res, 'Fetching clinic hours', error);
    }
});

app.put('/api/admin/clinic-hours/:weekday', authenticateToken, authorizeRole(['admin', 'super_admin']), async (req, res) => {
    const weekday = Number(req.params.weekday);
    const { open_time, close_time, is_closed } = req.body || {};
    if (!Number.isInteger(weekday) || weekday < 0 || weekday > 6 || typeof is_closed !== 'boolean'
        || (!is_closed && (!isValidTime(open_time) || !isValidTime(close_time) || close_time <= open_time))) {
        return res.status(400).json({ error: 'Provide a weekday and valid opening hours, or mark the clinic closed' });
    }
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const { rows } = await client.query(
            `INSERT INTO clinic_operating_hours (weekday, open_time, close_time, is_closed, updated_by)
             VALUES ($1, $2, $3, $4, $5)
             ON CONFLICT (weekday) DO UPDATE SET open_time=EXCLUDED.open_time, close_time=EXCLUDED.close_time,
                is_closed=EXCLUDED.is_closed, updated_by=EXCLUDED.updated_by, updated_at=CURRENT_TIMESTAMP
             RETURNING weekday, open_time::text AS open_time, close_time::text AS close_time, is_closed, updated_at`,
            [weekday, is_closed ? null : open_time, is_closed ? null : close_time, is_closed, req.user.id]
        );
        const affected = await client.query(
            `SELECT a.id, a.user_id, a.reference_number, a.appointment_date::text AS appointment_date,
                    a.appointment_time::text AS appointment_time, a.status,
                    s.first_name AS student_first_name, s.last_name AS student_last_name
             FROM appointments a
             LEFT JOIN appointment_types t ON t.id=a.appointment_type_id
             LEFT JOIN users s ON s.user_id=a.user_id
             WHERE EXTRACT(DOW FROM a.appointment_date)::int=$1
               AND a.status IN ('pending','confirmed','checked_in','in_consultation')
               AND ($2::boolean OR CASE WHEN t.duration_minutes IS NULL
                    THEN a.appointment_time < $3::time OR a.appointment_time >= $4::time
                    ELSE a.appointment_time < $3::time OR a.appointment_time + (t.duration_minutes * INTERVAL '1 minute') > $4::time END)
             ORDER BY a.appointment_date, a.appointment_time, a.id`,
            [weekday, is_closed, is_closed ? null : open_time, is_closed ? null : close_time]
        );
        for (const appointment of affected.rows) {
            if (!appointment.user_id) continue;
            await createNotification(client, {
                userId: appointment.user_id, appointmentId: appointment.id, type: 'schedule_change',
                title: 'A clinic schedule change may affect your appointment',
                message: 'The clinic recorded a schedule change that may affect your appointment. Check with clinic staff for details.',
                dedupeKey: `clinic-hours:${weekday}:${rows[0].updated_at}:appointment:${appointment.id}:user:${appointment.user_id}`
            });
        }
        await client.query(`INSERT INTO activity_logs (actor_id, actor_role, action, details) VALUES ($1, $2, 'clinic_hours_updated', $3)`,
            [req.user.id, req.user.role, JSON.stringify({ weekday, is_closed, affected_appointments: affected.rows.length })]);
        await client.query('COMMIT');
        res.json({ clinic_hours: rows[0], affected_appointments: affected.rows });
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        handleError(res, 'Updating clinic hours', error);
    } finally {
        client.release();
    }
});

app.get('/api/admin/schedule-exceptions', authenticateToken, authorizeRole(['admin', 'super_admin']), async (req, res) => {
    try {
        const { rows } = await pool.query(
            `SELECT e.id, e.staff_id, e.kind, e.start_date::text AS start_date, e.end_date::text AS end_date,
                    e.start_time::text AS start_time, e.end_time::text AS end_time, e.reason, e.is_active,
                    e.created_by, e.created_at, u.first_name AS staff_first_name, u.last_name AS staff_last_name
             FROM staff_schedule_exceptions e LEFT JOIN users u ON u.user_id=e.staff_id
             WHERE ($1::boolean OR e.staff_id=$2 OR e.staff_id IS NULL)
             ORDER BY e.start_date, e.start_time NULLS FIRST, e.id`,
            [req.user.role === 'super_admin', req.user.id]
        );
        res.json(rows);
    } catch (error) {
        handleError(res, 'Fetching schedule exceptions', error);
    }
});

app.post('/api/admin/schedule-exceptions', authenticateToken, authorizeRole(['admin', 'super_admin']), async (req, res) => {
    const { kind, start_date, end_date, start_time, end_time, reason } = req.body || {};
    const staffId = Object.hasOwn(req.body, 'staff_id')
        ? (req.body.staff_id == null ? null : Number(req.body.staff_id))
        : (req.user.role === 'super_admin' ? null : req.user.id);
    const validStaffId = staffId === null || (accountIdIsValid(String(staffId))
        && (req.user.role === 'super_admin' || staffId === req.user.id));
    const hasTimes = start_time != null || end_time != null;
    if (!validStaffId || !['break', 'leave', 'closure', 'unavailable'].includes(kind)
        || !isValidDateOnly(start_date) || !isValidDateOnly(end_date) || end_date < start_date
        || (hasTimes && (!isValidTime(start_time) || !isValidTime(end_time) || end_time <= start_time))
        || typeof reason !== 'string' || !reason.trim() || reason.trim().length > 500) {
        return res.status(400).json({ error: 'Provide a valid date range, exception type, reason, and matching optional time range' });
    }
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const { rows } = await client.query(
            `INSERT INTO staff_schedule_exceptions
                (staff_id, kind, start_date, end_date, start_time, end_time, reason, created_by)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
            [staffId, kind, start_date, end_date, hasTimes ? start_time : null, hasTimes ? end_time : null, reason.trim(), req.user.id]
        );
        const affected = await client.query(
            `SELECT a.id, a.user_id, a.reference_number, a.appointment_date::text AS appointment_date,
                    a.appointment_time::text AS appointment_time, a.status,
                    s.first_name AS student_first_name, s.last_name AS student_last_name
             FROM appointments a
             LEFT JOIN staff_schedules ss ON ss.id=a.schedule_id
             LEFT JOIN appointment_types t ON t.id=a.appointment_type_id
             LEFT JOIN users s ON s.user_id=a.user_id
             WHERE a.appointment_date BETWEEN $1::date AND $2::date
               AND a.status IN ('pending','confirmed','checked_in','in_consultation')
               AND ($3::int IS NULL OR ss.user_id=$3)
               AND ($4::time IS NULL OR (a.appointment_time < $5::time AND
                    CASE WHEN t.duration_minutes IS NULL THEN a.appointment_time >= $4::time
                         ELSE a.appointment_time + (t.duration_minutes * INTERVAL '1 minute') > $4::time END))
             ORDER BY a.appointment_date, a.appointment_time, a.id`,
            [start_date, end_date, staffId, hasTimes ? start_time : null, hasTimes ? end_time : null]
        );
        for (const appointment of affected.rows) {
            if (!appointment.user_id) continue;
            await createNotification(client, {
                userId: appointment.user_id, appointmentId: appointment.id, type: 'schedule_change',
                title: 'A clinic schedule change may affect your appointment',
                message: 'The clinic recorded a schedule change that may affect your appointment. Check with clinic staff for details.',
                dedupeKey: `schedule-exception:${rows[0].id}:appointment:${appointment.id}:user:${appointment.user_id}`
            });
        }
        await client.query(`INSERT INTO activity_logs (actor_id, actor_role, action, details) VALUES ($1, $2, 'schedule_exception_created', $3)`,
            [req.user.id, req.user.role, JSON.stringify({ exception_id: rows[0].id, kind, affected_appointments: affected.rows.length })]);
        await client.query('COMMIT');
        res.status(201).json({ exception: rows[0], affected_appointments: affected.rows });
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        handleError(res, 'Creating schedule exception', error);
    } finally {
        client.release();
    }
});

app.patch('/api/admin/schedule-exceptions/:id', authenticateToken, authorizeRole(['admin', 'super_admin']), async (req, res) => {
    if (!accountIdIsValid(req.params.id) || typeof req.body?.is_active !== 'boolean') {
        return res.status(400).json({ error: 'Provide an exception id and active state' });
    }
    try {
        const { rows } = await pool.query(
            `UPDATE staff_schedule_exceptions SET is_active=$1
             WHERE id=$2 AND ($3::boolean OR created_by=$4) RETURNING *`,
            [req.body.is_active, Number(req.params.id), req.user.role === 'super_admin', req.user.id]
        );
        if (!rows[0]) return res.status(404).json({ error: 'Schedule exception not found' });
        await logActivity(req.user.id, req.user.role, 'schedule_exception_updated', { exception_id: rows[0].id, is_active: rows[0].is_active });
        res.json({ exception: rows[0] });
    } catch (error) {
        handleError(res, 'Updating schedule exception', error);
    }
});

const appointmentTypeFields = `id, name, description, duration_minutes, capacity_per_slot,
    requires_approval, required_information, scheduling_restrictions, is_active, created_by, created_at, updated_at`;
const validAppointmentType = (body) => typeof body?.name === 'string' && body.name.trim().length > 0 && body.name.trim().length <= 120
    && (body.description == null || (typeof body.description === 'string' && body.description.length <= 1000))
    && Number.isInteger(body.duration_minutes) && body.duration_minutes >= 5 && body.duration_minutes <= 480
    && (body.capacity_per_slot === undefined || (Number.isInteger(body.capacity_per_slot) && body.capacity_per_slot >= 1 && body.capacity_per_slot <= 100))
    && (body.requires_approval === undefined || typeof body.requires_approval === 'boolean')
    && (body.required_information === undefined || (Array.isArray(body.required_information) && body.required_information.every(field => typeof field === 'string' && field.trim() && field.length <= 80)))
    && (body.scheduling_restrictions === undefined || validSchedulingRestrictions(body.scheduling_restrictions));

app.get('/api/appointment-types', authenticateToken, authorizeRole(['student']), async (req, res) => {
    try {
        const { rows } = await pool.query(
            `SELECT id, name, description, duration_minutes, capacity_per_slot, requires_approval, required_information, scheduling_restrictions
             FROM appointment_types WHERE is_active = TRUE ORDER BY name`
        );
        res.json(rows);
    } catch (error) {
        handleError(res, 'Fetching appointment types', error);
    }
});

app.get('/api/appointment-consent', authenticateToken, authorizeRole(['student']), async (req, res) => {
    try {
        const { rows } = await pool.query(`SELECT version, disclaimer_text, required_documents, require_signature
            FROM clinic_appointment_consent_policy WHERE id=1`);
        if (!rows[0]) return res.status(503).json({ error: 'Appointment consent policy is not configured' });
        res.json(rows[0]);
    } catch (error) {
        handleError(res, 'Fetching appointment consent policy', error);
    }
});

app.get('/api/admin/appointment-consent', authenticateToken, authorizeRole(['admin', 'super_admin']), async (req, res) => {
    try {
        const { rows } = await pool.query(`SELECT version, disclaimer_text, required_documents, require_signature
            FROM clinic_appointment_consent_policy WHERE id=1`);
        if (!rows[0]) return res.status(503).json({ error: 'Appointment consent policy is not configured' });
        res.json(rows[0]);
    } catch (error) {
        handleError(res, 'Fetching appointment consent policy', error);
    }
});

app.put('/api/admin/appointment-consent', authenticateToken, authorizeRole(['admin', 'super_admin']), async (req, res) => {
    const { disclaimer_text, required_documents, require_signature } = req.body || {};
    if (typeof disclaimer_text !== 'string' || !disclaimer_text.trim() || disclaimer_text.trim().length > 10000
        || !Array.isArray(required_documents) || required_documents.length > 20
        || required_documents.some(document => typeof document !== 'string' || !document.trim() || document.trim().length > 160)
        || typeof require_signature !== 'boolean') {
        return res.status(400).json({ error: 'Provide disclaimer text, up to 20 required documents, and a signature requirement' });
    }
    try {
        const { rows } = await pool.query(`UPDATE clinic_appointment_consent_policy
            SET version=version+1, disclaimer_text=$1, required_documents=$2::jsonb,
                require_signature=$3, updated_by=$4, updated_at=CURRENT_TIMESTAMP
            WHERE id=1
            RETURNING version, disclaimer_text, required_documents, require_signature, updated_at`,
        [disclaimer_text.trim(), JSON.stringify(required_documents.map(document => document.trim())), require_signature, req.user.id]);
        if (!rows[0]) return res.status(503).json({ error: 'Appointment consent policy is not configured' });
        await logActivity(req.user.id, req.user.role, 'appointment_consent_policy_updated', { version: rows[0].version });
        res.json(rows[0]);
    } catch (error) {
        handleError(res, 'Updating appointment consent policy', error);
    }
});

const listProfessionDisclaimers = (activeOnly) => async (req, res) => {
    try {
        const { rows } = await pool.query(
            `SELECT profession_key, title, content, version, is_active, updated_at
             FROM profession_disclaimer_templates
             ${activeOnly ? 'WHERE is_active=TRUE' : ''}
             ORDER BY profession_key`);
        res.json(rows);
    } catch (error) {
        if (error.code === '42P01') return res.json([]);
        handleError(res, 'Fetching profession disclaimers', error);
    }
};

app.get('/api/profession-disclaimers', authenticateToken, authorizeRole(['student', 'admin', 'super_admin']), listProfessionDisclaimers(true));
app.get('/api/admin/profession-disclaimers', authenticateToken, authorizeRole(['admin', 'super_admin']), listProfessionDisclaimers(false));

app.put('/api/admin/profession-disclaimers/:professionKey', authenticateToken, authorizeRole(['admin', 'super_admin']), async (req, res) => {
    const { title, content } = req.body || {};
    if (typeof content !== 'string' || !content.trim() || content.trim().length > 10000
        || (title !== undefined && (typeof title !== 'string' || !title.trim() || title.trim().length > 160))) {
        return res.status(400).json({ error: 'Provide disclaimer content up to 10000 characters and an optional title' });
    }
    // Staff may edit only their own profession's disclaimer; Super Admin may edit any.
    if (req.user.role !== 'super_admin' && matchSpecialty(req.user.position) !== req.params.professionKey) {
        return res.status(403).json({ error: 'You can only edit the disclaimer for your own profession' });
    }
    try {
        const { rows } = await pool.query(
            `UPDATE profession_disclaimer_templates
             SET title=COALESCE($2, title), content=$3, version=version+1, updated_by=$4, updated_at=CURRENT_TIMESTAMP
             WHERE profession_key=$1
             RETURNING profession_key, title, content, version, is_active, updated_at`,
            [req.params.professionKey, title?.trim() || null, content.trim(), req.user.id]);
        if (!rows[0]) return res.status(404).json({ error: 'Profession disclaimer not found' });
        await logActivity(req.user.id, req.user.role, 'profession_disclaimer_updated', { profession_key: req.params.professionKey, version: rows[0].version });
        res.json(rows[0]);
    } catch (error) {
        if (error.code === '42P01') return res.status(503).json({ error: 'Profession disclaimers are not configured on this database yet' });
        handleError(res, 'Updating profession disclaimer', error);
    }
});

app.get('/api/admin/appointment-types', authenticateToken, authorizeRole(['admin', 'super_admin']), async (req, res) => {
    try {
        const { rows } = await pool.query(`SELECT ${appointmentTypeFields} FROM appointment_types ORDER BY name`);
        res.json(rows);
    } catch (error) {
        handleError(res, 'Fetching appointment types', error);
    }
});

app.post('/api/admin/appointment-types', authenticateToken, authorizeRole(['admin', 'super_admin']), async (req, res) => {
    const body = req.body || {};
    if (!validAppointmentType(body)) return res.status(400).json({ error: 'Provide a name, valid duration, and valid appointment type settings' });
    try {
        const { rows } = await pool.query(
            `INSERT INTO appointment_types
                (name, description, duration_minutes, capacity_per_slot, requires_approval, required_information, scheduling_restrictions, created_by)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
             RETURNING ${appointmentTypeFields}`,
            [body.name.trim(), optionalText(body.description), body.duration_minutes, body.capacity_per_slot ?? 1,
                body.requires_approval ?? true, JSON.stringify(body.required_information ?? []), JSON.stringify(body.scheduling_restrictions ?? {}), req.user.id]
        );
        await logActivity(req.user.id, req.user.role, 'appointment_type_created', { appointment_type_id: rows[0].id });
        res.status(201).json({ appointmentType: rows[0] });
    } catch (error) {
        if (error.code === '23505') return res.status(409).json({ error: 'An appointment type with that name already exists' });
        handleError(res, 'Creating appointment type', error);
    }
});

app.patch('/api/admin/appointment-types/:id', authenticateToken, authorizeRole(['admin', 'super_admin']), async (req, res) => {
    const { is_active } = req.body || {};
    if (!accountIdIsValid(req.params.id) || typeof is_active !== 'boolean') {
        return res.status(400).json({ error: 'A valid appointment type and availability value are required' });
    }
    try {
        const { rows } = await pool.query(
            `UPDATE appointment_types SET is_active = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2 RETURNING ${appointmentTypeFields}`,
            [is_active, Number(req.params.id)]
        );
        if (!rows[0]) return res.status(404).json({ error: 'Appointment type not found' });
        await logActivity(req.user.id, req.user.role, 'appointment_type_availability_updated', { appointment_type_id: rows[0].id, is_active });
        res.json({ appointmentType: rows[0] });
    } catch (error) {
        handleError(res, 'Updating appointment type', error);
    }
});

app.put('/api/admin/appointment-types/:id', authenticateToken, authorizeRole(['admin', 'super_admin']), async (req, res) => {
    const body = req.body || {};
    if (!accountIdIsValid(req.params.id) || !validAppointmentType(body)) {
        return res.status(400).json({ error: 'Provide a name, valid duration, and valid appointment type settings' });
    }
    try {
        const { rows } = await pool.query(
            `UPDATE appointment_types SET name=$1, description=$2, duration_minutes=$3, capacity_per_slot=$4,
                requires_approval=$5, required_information=$6, scheduling_restrictions=$7,
                updated_at=CURRENT_TIMESTAMP WHERE id=$8 RETURNING ${appointmentTypeFields}`,
            [body.name.trim(), optionalText(body.description), body.duration_minutes, body.capacity_per_slot ?? 1,
                body.requires_approval ?? true, JSON.stringify(body.required_information ?? []), JSON.stringify(body.scheduling_restrictions ?? {}), Number(req.params.id)]
        );
        if (!rows[0]) return res.status(404).json({ error: 'Appointment type not found' });
        await logActivity(req.user.id, req.user.role, 'appointment_type_updated', { appointment_type_id: rows[0].id });
        res.json({ appointmentType: rows[0] });
    } catch (error) {
        if (error.code === '23505') return res.status(409).json({ error: 'An appointment type with that name already exists' });
        handleError(res, 'Updating appointment type', error);
    }
});

app.get('/api/available-slots', authenticateToken, authorizeRole(['student']), async (req, res) => {
    const { date, appointment_type_id, schedule_id } = req.query;
    if (!isValidDateOnly(date) || !accountIdIsValid(String(appointment_type_id ?? ''))
        || (schedule_id !== undefined && !accountIdIsValid(String(schedule_id)))) {
        return res.status(400).json({ error: 'Choose a valid date and appointment type' });
    }
    try {
        const typeResult = await pool.query(
            'SELECT duration_minutes, capacity_per_slot, scheduling_restrictions FROM appointment_types WHERE id=$1 AND is_active=TRUE',
            [Number(appointment_type_id)]
        );
        if (!typeResult.rows[0]) return res.status(400).json({ error: 'Choose an active appointment type' });
        const { duration_minutes: duration, capacity_per_slot: capacity, scheduling_restrictions: restrictions } = typeResult.rows[0];
        const policy = await pool.query('SELECT pending_requests_reserve_capacity FROM clinic_appointment_policy WHERE id=1');
        const pendingReserves = policy.rows[0]?.pending_requests_reserve_capacity !== false;
        const clinicHours = await pool.query(
            'SELECT open_time::text AS open_time, close_time::text AS close_time, is_closed FROM clinic_operating_hours WHERE weekday=EXTRACT(DOW FROM $1::date)::int',
            [date]
        );
        if (clinicHours.rows[0]?.is_closed) return res.json([]);
        const schedules = await pool.query(
            `SELECT ss.id AS schedule_id, ss.user_id, $1::date::text AS date, ss.weekday, ss.is_recurring,
                    ss.start_time::text AS start_time, ss.end_time::text AS end_time,
                    u.first_name AS staff_first_name, u.last_name AS staff_last_name
             FROM staff_schedules ss JOIN users u ON u.user_id=ss.user_id
             WHERE ss.is_available=TRUE AND $1::date>=CURRENT_DATE AND (ss.available_date=$1::date OR (ss.is_recurring=TRUE AND ss.weekday=EXTRACT(DOW FROM $1::date)::int))
               AND u.role='admin' AND u.is_active=TRUE AND ($2::int IS NULL OR ss.id=$2)
             ORDER BY ss.start_time, ss.id`,
            [date, schedule_id === undefined ? null : Number(schedule_id)]
        );
        const todayResult = await pool.query('SELECT CURRENT_DATE::text AS today');
        const allowedSchedules = schedules.rows.filter(schedule => !scheduleRestrictionError(restrictions, {
            date, staffId: schedule.user_id, today: todayResult.rows[0].today
        }));
        if (!allowedSchedules.length) return res.json([]);
        const exceptions = await pool.query(
            `SELECT staff_id, start_date::text AS start_date, end_date::text AS end_date,
                    start_time::text AS start_time, end_time::text AS end_time
             FROM staff_schedule_exceptions
             WHERE is_active=TRUE AND start_date <= $1::date AND end_date >= $1::date
               AND (staff_id IS NULL OR staff_id=ANY($2::int[]))`,
            [date, allowedSchedules.map(row => row.user_id)]
        );
        const bookings = await pool.query(
            `SELECT a.schedule_id, a.user_id, a.appointment_type_id, a.appointment_time::text AS time,
                    a.status, ss.user_id AS staff_id, COALESCE(booked_type.duration_minutes, 30)::int AS duration_minutes
             FROM appointments a LEFT JOIN staff_schedules ss ON ss.id=a.schedule_id
             LEFT JOIN appointment_types booked_type ON booked_type.id=a.appointment_type_id
             WHERE a.appointment_date=$1::date AND a.status IN ('pending','confirmed','checked_in','in_consultation')
               AND (a.schedule_id=ANY($2::int[]) OR a.user_id=$3)`,
            [date, schedules.rows.map(row => row.schedule_id), req.user.id]
        );
        const slots = [];
        for (const schedule of allowedSchedules) {
            const start = timeToSeconds(schedule.start_time);
            const end = timeToSeconds(schedule.end_time);
            for (let time = start; time + duration * 60 <= end; time += duration * 60) {
                const slotEnd = time + duration * 60;
                if (clinicHours.rows[0] && (time < timeToSeconds(clinicHours.rows[0].open_time)
                    || slotEnd > timeToSeconds(clinicHours.rows[0].close_time))) continue;
                const blocked = exceptions.rows.some(exception => {
                    if (exception.staff_id !== null && exception.staff_id !== schedule.user_id) return false;
                    if (!exception.start_time) return true;
                    return time < timeToSeconds(exception.end_time) && slotEnd > timeToSeconds(exception.start_time);
                });
                if (blocked) continue;
                const formatted = formatTime(time);
                const overlapping = bookings.rows.filter(booking => {
                    const bookedStart = timeToSeconds(booking.time);
                    const overlaps = bookedStart < slotEnd && bookedStart + booking.duration_minutes * 60 > time;
                    if (!overlaps) return false;
                    if (booking.user_id === req.user.id) return true;
                    if (booking.status === 'pending' && !pendingReserves) return false;
                    if (booking.staff_id !== schedule.user_id) return false;
                    return !(booking.schedule_id === schedule.schedule_id
                        && booking.appointment_type_id === Number(appointment_type_id)
                        && bookedStart === time);
                });
                if (overlapping.length) continue;
                const sameSlotBookings = bookings.rows.filter(booking => booking.schedule_id === schedule.schedule_id
                    && booking.appointment_type_id === Number(appointment_type_id)
                    && timeToSeconds(booking.time) === time
                    && (pendingReserves || booking.status !== 'pending')).length;
                const remaining = capacity - sameSlotBookings;
                if (remaining > 0) slots.push({
                    schedule_id: schedule.schedule_id, date: schedule.date,
                    start_time: schedule.start_time, end_time: schedule.end_time,
                    staff_first_name: schedule.staff_first_name, staff_last_name: schedule.staff_last_name,
                    time: formatted, remaining_capacity: remaining
                });
            }
        }
        res.json(slots);
    } catch (error) {
        handleError(res, 'Fetching available slots', error);
    }
});

// ========================================
// STUDENT: VIEW AVAILABLE SCHEDULES
// ========================================

app.get(
    '/api/schedules',
    authenticateToken,
    authorizeRole(['student']),
    async (req, res) => {
        try {
            const { rows } = await pool.query(
                `SELECT
                    ss.id,
                    ss.user_id,
                    ss.available_date::text AS available_date,
                    ss.weekday,
                    ss.is_recurring,
                    ss.start_time,
                    ss.end_time,
                    ss.is_available,
                    ad.first_name AS admin_first_name,
                    ad.last_name AS admin_last_name,
                    ad.position AS admin_position
                 FROM staff_schedules ss
                 JOIN users ad
                    ON ss.user_id = ad.user_id
                 WHERE ss.is_available = TRUE
                   AND (ss.available_date >= CURRENT_DATE OR ss.is_recurring = TRUE)
                   AND ad.is_active = TRUE
                   AND ad.role = 'admin'
                 ORDER BY
                    ss.available_date NULLS LAST,
                    ss.weekday NULLS LAST,
                    ss.start_time`
            );

            res.json(rows);
        } catch (error) {
            handleError(res, 'Fetching schedules', error);
        }
    }
);

// STUDENT: LIST DOCTORS (actual staff accounts with their specialty/position
// and next published availability; no credentials or private fields exposed)
app.get('/api/doctors', authenticateToken, authorizeRole(['student']), async (req, res) => {
    try {
        const { rows } = await pool.query(
            `SELECT u.user_id AS id, u.first_name, u.last_name, u.position,
                    LEAST(MIN(ss.available_date) FILTER (WHERE ss.is_available),
                          MIN(CURRENT_DATE + ((ss.weekday - EXTRACT(DOW FROM CURRENT_DATE)::int + 7) % 7)) FILTER (WHERE ss.is_available AND ss.is_recurring = TRUE)) AS next_available_date,
                    COUNT(ss.id) FILTER (WHERE ss.is_available AND (ss.available_date >= CURRENT_DATE OR ss.is_recurring = TRUE))::int AS upcoming_schedules
             FROM users u
             LEFT JOIN staff_schedules ss ON ss.user_id = u.user_id
             WHERE u.role = 'admin' AND u.is_active = TRUE
             GROUP BY u.user_id, u.first_name, u.last_name, u.position
             ORDER BY u.last_name, u.first_name, u.user_id`);
        res.json(rows.map(row => ({
            ...row,
            next_available_date: row.next_available_date ? String(row.next_available_date).slice(0, 10) : null,
            name: [row.first_name, row.last_name].filter(Boolean).join(' ')
        })));
    } catch (error) {
        handleError(res, 'Fetching doctors', error);
    }
});

// ========================================
// ADMIN: VIEW ALL SCHEDULES
// ========================================

app.get(
    '/api/admin/schedules',
    authenticateToken,
    authorizeRole(['admin', 'super_admin']),
    async (req, res) => {
        try {
            const { rows } = await pool.query(
                `SELECT
                    ss.id,
                    ss.user_id,
                    ss.available_date::text AS available_date,
                    ss.weekday,
                    ss.is_recurring,
                    ss.start_time,
                    ss.end_time,
                    ss.is_available,
                    ad.first_name AS admin_first_name,
                    ad.last_name AS admin_last_name
                 FROM staff_schedules ss
                 JOIN users ad
                    ON ss.user_id = ad.user_id
                 ORDER BY
                    ss.available_date DESC,
                    ss.start_time`
            );

            res.json(rows);
        } catch (error) {
            handleError(res, 'Fetching schedules', error);
        }
    }
);

app.put('/api/admin/schedules/:id', authenticateToken, authorizeRole(['admin', 'super_admin']), async (req, res) => {
    const { available_date, weekday, start_time, end_time } = req.body || {};
    const recurring = weekday !== undefined && weekday !== null;
    if (!accountIdIsValid(req.params.id) || !isValidTime(start_time) || !isValidTime(end_time)
        || end_time <= start_time || (req.body.is_available !== undefined && typeof req.body.is_available !== 'boolean')) {
        return res.status(400).json({ error: 'Valid start time and later end time are required' });
    }
    if (recurring && (!Number.isInteger(Number(weekday)) || Number(weekday) < 0 || Number(weekday) > 6)) {
        return res.status(400).json({ error: 'Day of the week must be a number from 0 (Sunday) to 6 (Saturday)' });
    }
    if (!recurring && !isValidDateOnly(available_date)) {
        return res.status(400).json({ error: 'Valid date, start time, and later end time are required' });
    }
    try {
        if (recurring) {
            const day = Number(weekday);
            const sample = await pool.query(
                'SELECT (CURRENT_DATE + (($1::int - EXTRACT(DOW FROM CURRENT_DATE)::int + 7) % 7))::text AS sample_date', [day]);
            if (!await validateClinicWindow(pool, sample.rows[0].sample_date, start_time, end_time)) {
                return res.status(400).json({ error: 'Schedule must fall within the configured clinic operating hours for that weekday' });
            }
            const current = await pool.query(
                `SELECT user_id FROM staff_schedules WHERE id=$1 AND ($2::boolean OR user_id=$3)`,
                [Number(req.params.id), req.user.role === 'super_admin', req.user.id]
            );
            if (!current.rows[0]) {
                const exists = await pool.query('SELECT id FROM staff_schedules WHERE id=$1', [Number(req.params.id)]);
                return res.status(exists.rows[0] ? 403 : 404).json({ error: exists.rows[0] ? 'You cannot edit another staff member’s schedule' : 'Schedule not found' });
            }
            const overlap = await pool.query(
                `SELECT 1 FROM staff_schedules
                 WHERE user_id=$1 AND id<>$3 AND is_available = TRUE AND start_time < $5::time AND end_time > $4::time
                   AND ((is_recurring = TRUE AND weekday = $2)
                        OR (is_recurring = FALSE AND EXTRACT(DOW FROM available_date)::int = $2))
                 LIMIT 1`,
                [current.rows[0].user_id, day, Number(req.params.id), start_time, end_time]
            );
            if (overlap.rows.length) return res.status(409).json({ error: 'This weekly schedule overlaps another schedule for the same staff member and day' });
            const affected = await pool.query(
                `SELECT a.id, a.reference_number, a.appointment_date::text AS appointment_date,
                        a.appointment_time::text AS appointment_time, a.status,
                        s.first_name AS student_first_name, s.last_name AS student_last_name
                 FROM appointments a
                 LEFT JOIN appointment_types t ON t.id=a.appointment_type_id
                 LEFT JOIN users s ON s.user_id=a.user_id
                 WHERE a.schedule_id=$1 AND a.status IN ('pending','confirmed','checked_in','in_consultation')
                   AND a.appointment_date >= CURRENT_DATE
                   AND EXTRACT(DOW FROM a.appointment_date)::int = $2
                   AND ($3::boolean=FALSE OR a.appointment_time<$4::time
                        OR CASE WHEN t.duration_minutes IS NULL THEN a.appointment_time >= $5::time
                             ELSE a.appointment_time + (t.duration_minutes * INTERVAL '1 minute') > $5::time
                                  OR MOD(EXTRACT(EPOCH FROM (a.appointment_time-$4::time))::int, t.duration_minutes * 60)<>0 END)
                 ORDER BY a.appointment_date, a.appointment_time, a.id`,
                [Number(req.params.id), day, req.body.is_available ?? true, start_time, end_time]
            );
            if (affected.rows.length) return res.status(409).json({
                error: `This change would affect ${affected.rows.length} appointment${affected.rows.length === 1 ? '' : 's'}. Review them and propose alternatives before editing the schedule.`,
                affected_appointments: affected.rows
            });
            const { rows } = await pool.query(`UPDATE staff_schedules SET available_date=NULL, weekday=$1, is_recurring=TRUE, start_time=$2, end_time=$3,
                    is_available=COALESCE($4, is_available)
                WHERE id=$5 AND ($6::boolean OR user_id=$7) RETURNING *`,
            [day, start_time, end_time, req.body.is_available ?? null, Number(req.params.id), req.user.role === 'super_admin', req.user.id]);
            if (!rows[0]) {
                const exists = await pool.query('SELECT id FROM staff_schedules WHERE id=$1', [Number(req.params.id)]);
                return res.status(exists.rows[0] ? 403 : 404).json({ error: exists.rows[0] ? 'You cannot edit another staff member’s schedule' : 'Schedule not found' });
            }
            await logActivity(req.user.id, req.user.role, 'schedule_updated', { schedule_id: rows[0].id, weekday: day, is_recurring: true });
            return res.json({ message: 'Weekly schedule updated successfully', schedule: rows[0] });
        }

        const futureDate = await pool.query('SELECT $1::date >= CURRENT_DATE AS valid', [available_date]);
        if (!futureDate.rows[0].valid) return res.status(400).json({ error: 'Schedule date must be today or later' });
        if (!await validateClinicWindow(pool, available_date, start_time, end_time)) {
            return res.status(400).json({ error: 'Schedule must fall within the configured clinic operating hours' });
        }
        const current = await pool.query(
            `SELECT user_id FROM staff_schedules WHERE id=$1 AND ($2::boolean OR user_id=$3)`,
            [Number(req.params.id), req.user.role === 'super_admin', req.user.id]
        );
        if (!current.rows[0]) {
            const exists = await pool.query('SELECT id FROM staff_schedules WHERE id=$1', [Number(req.params.id)]);
            return res.status(exists.rows[0] ? 403 : 404).json({ error: exists.rows[0] ? 'You cannot edit another staff member’s schedule' : 'Schedule not found' });
        }
        const overlap = await pool.query(
            `SELECT 1 FROM staff_schedules
             WHERE user_id=$1 AND id<>$3 AND is_available = TRUE AND start_time < $5::time AND end_time > $4::time
               AND (available_date=$2::date OR (is_recurring = TRUE AND weekday = EXTRACT(DOW FROM $2::date)::int))
             LIMIT 1`,
            [current.rows[0].user_id, available_date, Number(req.params.id), start_time, end_time]
        );
        if (overlap.rows.length) return res.status(409).json({ error: 'This schedule overlaps another schedule for the same staff member' });
        const affected = await pool.query(
            `SELECT a.id, a.reference_number, a.appointment_date::text AS appointment_date,
                    a.appointment_time::text AS appointment_time, a.status,
                    s.first_name AS student_first_name, s.last_name AS student_last_name
             FROM appointments a
             LEFT JOIN appointment_types t ON t.id=a.appointment_type_id
             LEFT JOIN users s ON s.user_id=a.user_id
             WHERE a.schedule_id=$1 AND a.status IN ('pending','confirmed','checked_in','in_consultation')
               AND ($2::boolean=FALSE OR a.appointment_date<>$3::date OR a.appointment_time<$4::time
                    OR CASE WHEN t.duration_minutes IS NULL THEN a.appointment_time >= $5::time
                         ELSE a.appointment_time + (t.duration_minutes * INTERVAL '1 minute') > $5::time
                              OR MOD(EXTRACT(EPOCH FROM (a.appointment_time-$4::time))::int, t.duration_minutes * 60)<>0 END)
             ORDER BY a.appointment_date, a.appointment_time, a.id`,
            [Number(req.params.id), req.body.is_available ?? true, available_date, start_time, end_time]
        );
        if (affected.rows.length) return res.status(409).json({
            error: `This change would affect ${affected.rows.length} appointment${affected.rows.length === 1 ? '' : 's'}. Review them and propose alternatives before editing the schedule.`,
            affected_appointments: affected.rows
        });
        const { rows } = await pool.query(`UPDATE staff_schedules SET available_date=$1, weekday=NULL, is_recurring=FALSE, start_time=$2, end_time=$3,
                is_available=COALESCE($4, is_available)
            WHERE id=$5 AND ($6::boolean OR user_id=$7) RETURNING *`,
        [available_date, start_time, end_time, req.body.is_available ?? null, Number(req.params.id), req.user.role === 'super_admin', req.user.id]);
        if (!rows[0]) {
            const exists = await pool.query('SELECT id FROM staff_schedules WHERE id=$1', [Number(req.params.id)]);
            return res.status(exists.rows[0] ? 403 : 404).json({ error: exists.rows[0] ? 'You cannot edit another staff member’s schedule' : 'Schedule not found' });
        }
        await logActivity(req.user.id, req.user.role, 'schedule_updated', { schedule_id: rows[0].id, available_date });
        res.json({ message: 'Schedule updated successfully', schedule: rows[0] });
    } catch (error) {
        handleError(res, 'Updating schedule', error);
    }
});

app.patch('/api/admin/schedules/:id/availability', authenticateToken, authorizeRole(['admin', 'super_admin']), async (req, res) => {
    if (!accountIdIsValid(req.params.id) || typeof req.body?.is_available !== 'boolean') return res.status(400).json({ error: 'Availability must be true or false' });
    try {
        if (!req.body.is_available) {
            const affected = await pool.query(
                `SELECT a.id, a.reference_number, a.appointment_date::text AS appointment_date,
                        a.appointment_time::text AS appointment_time, a.status,
                        s.first_name AS student_first_name, s.last_name AS student_last_name
                 FROM appointments a LEFT JOIN users s ON s.user_id=a.user_id
                 WHERE a.schedule_id=$1 AND a.status IN ('pending','confirmed','checked_in','in_consultation')
                 ORDER BY a.appointment_date, a.appointment_time, a.id`, [Number(req.params.id)]
            );
            if (affected.rows.length) return res.status(409).json({
                error: `This schedule has ${affected.rows.length} appointment${affected.rows.length === 1 ? '' : 's'} that need review. Record an exception and contact affected students first.`,
                affected_appointments: affected.rows
            });
        }
        const { rows } = await pool.query(`UPDATE staff_schedules SET is_available=$1 WHERE id=$2 AND ($3::boolean OR user_id=$4) RETURNING *`,
            [req.body.is_available, Number(req.params.id), req.user.role === 'super_admin', req.user.id]);
        if (!rows[0]) {
            const exists = await pool.query('SELECT id FROM staff_schedules WHERE id=$1', [Number(req.params.id)]);
            return res.status(exists.rows[0] ? 403 : 404).json({ error: exists.rows[0] ? 'You cannot change another staff member’s schedule' : 'Schedule not found' });
        }
        await logActivity(req.user.id, req.user.role, 'schedule_availability_updated', { schedule_id: rows[0].id, is_available: rows[0].is_available });
        res.json({ message: 'Schedule availability updated', schedule: rows[0] });
    } catch (error) {
        handleError(res, 'Updating schedule availability', error);
    }
});

// ========================================
// ADMIN: PATIENT RECORDS PAGE STATS
// ========================================

app.get(
    '/api/admin/patient-records/stats',
    authenticateToken,
    authorizeRole(['admin', 'super_admin']),
    async (req, res) => {
        try {
            const { rows } = await pool.query(`
                SELECT
                    (SELECT COUNT(*)::int
                     FROM users
                     WHERE role = 'student') AS "totalStudents",

                    (SELECT COUNT(DISTINCT user_id)::int
                     FROM patient_records) AS "withRecords",

                    (SELECT COUNT(*)::int
                     FROM users
                     WHERE role = 'student'
                       AND created_at >= DATE_TRUNC('month', CURRENT_DATE)
                       AND created_at < DATE_TRUNC('month', CURRENT_DATE)
                                         + INTERVAL '1 month'
                    ) AS "newThisMonth"
            `);

            res.json({
                ...rows[0],
                activeConditions: 0
            });
        } catch (error) {
            handleError(res, 'Fetching patient record stats', error);
        }
    }
);

// ========================================
// ADMIN: PATIENT RECORDS STUDENT LIST
// ========================================

app.get(
    '/api/admin/patient-records/students',
    authenticateToken,
    authorizeRole(['admin', 'super_admin']),
    async (req, res) => {
        try {
            const { rows } = await pool.query(`
                SELECT
                    s.user_id AS id,
                    s.student_number,
                    CONCAT_WS(' ', s.first_name, s.last_name)
                        AS full_name,
                    s.course,
                    s.year_level,
                    s.contact_number,
                    MAX(r.visit_date) AS last_visit,
                    COUNT(r.id)::int AS record_count
                FROM users s
                LEFT JOIN patient_records r
                    ON r.user_id = s.user_id
                WHERE s.role = 'student'
                GROUP BY
                    s.user_id,
                    s.student_number,
                    s.first_name,
                    s.last_name,
                    s.course,
                    s.year_level,
                    s.contact_number
                ORDER BY s.first_name ASC, s.last_name ASC
            `);

            await auditClinicalRecordRead(pool, {
                actorId: req.user.id, actorRole: req.user.role, resource: 'patient_record_students',
                subjectType: 'student', subjectIds: rows.map(row => row.id)
            });
            res.json(rows);
        } catch (error) {
            handleError(res, 'Fetching patient record students', error);
        }
    }
);

// ========================================
// ADMIN: PATIENT RECORDS ACTIVITY
// ========================================

app.get(
    '/api/admin/patient-records/activity',
    authenticateToken,
    authorizeRole(['admin', 'super_admin']),
    async (req, res) => {
        try {
            const { rows } = await pool.query(`
                SELECT id, actor_id, actor_role, action, created_at
                FROM activity_logs
                WHERE action IN (
                    'patient_record_created',
                    'student_registered',
                    'consultation_saved'
                )
                ORDER BY created_at DESC
                LIMIT 10
            `);

            res.json(rows);
        } catch (error) {
            handleError(res, 'Fetching patient record activity', error);
        }
    }
);

// ========================================
// ADMIN: STUDENT APPOINTMENT HISTORY
// ========================================

app.get(
    '/api/admin/patient-records/:id/history',
    authenticateToken,
    authorizeRole(['admin', 'super_admin']),
    async (req, res) => {
        if (!accountIdIsValid(req.params.id)) return res.status(400).json({ error: 'Student ID is invalid' });
        try {
            const { rows } = await pool.query(
                `SELECT
                    a.id, pr.id AS record_id,
                    a.reference_number,
                    a.appointment_date,
                    a.appointment_time,
                    a.reason,
                    a.status,
                    a.additional_information,
                    a.created_at AS appointment_created_at,
                    a.updated_at AS appointment_updated_at,
                    t.name AS appointment_type_name,
                    COALESCE(att.status, 'not_checked_in') AS attendance_status,
                    att.checked_in_at,
                    ad.first_name AS admin_first_name,
                    ad.last_name AS admin_last_name,
                    pr.diagnosis_notes,
                    pr.consultation_notes,
                    pr.chief_complaint,
                    pr.history_of_present_illness,
                    pr.relevant_medical_history,
                    pr.vital_signs,
                    pr.clinical_assessment,
                    pr.diagnosis,
                    pr.treatment,
                    pr.medication_information,
                    pr.instructions,
                    pr.follow_up_recommendation,
                    pr.record_status,
                    pr.finalized_at,
                    pr.created_at AS record_created_at
                 FROM appointments a
                 LEFT JOIN staff_schedules ss ON a.schedule_id = ss.id
                 LEFT JOIN users ad ON ss.user_id = ad.user_id
                 LEFT JOIN appointment_types t ON t.id = a.appointment_type_id
                 LEFT JOIN appointment_attendance att ON att.appointment_id = a.id
                 LEFT JOIN patient_records pr ON a.id = pr.appointment_id
                 WHERE a.user_id = $1
                 ORDER BY a.appointment_date DESC, a.appointment_time DESC`,
                [req.params.id]
            );

            await auditClinicalRecordRead(pool, {
                actorId: req.user.id, actorRole: req.user.role, resource: 'student_appointment_history',
                subjectType: 'patient_record', subjectIds: rows.map(row => row.record_id).filter(Boolean),
                studentId: Number(req.params.id)
            });
            res.json(rows);
        } catch (error) {
            handleError(res, 'Fetching student appointment history', error);
        }
    }
);

app.get('/api/admin/students', authenticateToken, authorizeRole(['admin', 'super_admin']), async (req, res) => {
    try {
        const { rows } = await pool.query(
            "SELECT user_id as id, CONCAT(first_name, ' ', last_name) as full_name, student_number as school_id FROM users WHERE role = 'student' ORDER BY first_name ASC"
        );
        await auditClinicalRecordRead(pool, {
            actorId: req.user.id, actorRole: req.user.role, resource: 'student_list',
            subjectType: 'student', subjectIds: rows.map(row => row.id)
        });
        res.json(rows);
    } catch (err) {
        console.error("Error fetching students:", err);
        res.status(500).json({ error: 'Failed to fetch students list' });
    }
});

app.get('/api/admin/patient-records/:studentId/documents', authenticateToken, authorizeRole(['admin', 'super_admin']), async (req, res) => {
    if (!accountIdIsValid(req.params.studentId)) return res.status(400).json({ error: 'Student ID is invalid' });
    try {
        const student = await pool.query("SELECT user_id FROM users WHERE user_id=$1 AND role='student'", [Number(req.params.studentId)]);
        if (!student.rows[0]) return res.status(404).json({ error: 'Student not found' });
        const { rows } = await pool.query(
            `SELECT d.id, d.student_id, d.appointment_id, d.file_name, d.mime_type,
                    octet_length(d.file_data)::int AS size_bytes, d.uploaded_at,
                    u.first_name AS uploaded_by_first_name, u.last_name AS uploaded_by_last_name
             FROM patient_documents d JOIN users u ON u.user_id=d.uploaded_by
             WHERE d.student_id=$1 ORDER BY d.uploaded_at DESC, d.id DESC`, [Number(req.params.studentId)]
        );
        await auditClinicalRecordRead(pool, { actorId: req.user.id, actorRole: req.user.role,
            resource: 'patient_documents.list', subjectType: 'patient_document', subjectIds: rows.map(row => row.id),
            studentId: Number(req.params.studentId) });
        res.json(rows);
    } catch (error) { handleError(res, 'Fetching patient documents', error); }
});

app.post('/api/admin/patient-records/:studentId/documents', authenticateToken, authorizeRole(['admin', 'super_admin']), async (req, res) => {
    if (!accountIdIsValid(req.params.studentId)) return res.status(400).json({ error: 'Student ID is invalid' });
    const contentLength = Number(req.get('content-length'));
    if (!Number.isSafeInteger(contentLength) || contentLength < 1) return res.status(411).json({ error: 'Document content length is required' });
    if (contentLength > MAX_PATIENT_DOCUMENT_BYTES) return res.status(413).json({ error: 'Patient documents must be 5 MB or smaller' });
    let fileName;
    try { fileName = decodeURIComponent(req.get('x-document-name') || ''); }
    catch { return res.status(400).json({ error: 'Document file name is invalid' }); }
    const appointmentId = req.get('x-appointment-id');
    if (appointmentId && !accountIdIsValid(appointmentId)) return res.status(400).json({ error: 'Appointment ID is invalid' });
    try {
        const chunks = [];
        let received = 0;
        for await (const chunk of req) {
            received += chunk.length;
            if (received <= MAX_PATIENT_DOCUMENT_BYTES) chunks.push(chunk);
        }
        if (received !== contentLength || received > MAX_PATIENT_DOCUMENT_BYTES) return res.status(413).json({ error: 'Document size is invalid or exceeds 5 MB' });
        const fileData = Buffer.concat(chunks);
        const validation = validatePatientDocument({ name: fileName, contentType: req.get('content-type'), data: fileData });
        if (!validation.valid) return res.status(400).json({ error: validation.error });
        const student = await pool.query("SELECT user_id FROM users WHERE user_id=$1 AND role='student'", [Number(req.params.studentId)]);
        if (!student.rows[0]) return res.status(404).json({ error: 'Student not found' });
        if (appointmentId) {
            const appointment = await pool.query('SELECT id FROM appointments WHERE id=$1 AND user_id=$2', [Number(appointmentId), Number(req.params.studentId)]);
            if (!appointment.rows[0]) return res.status(400).json({ error: 'Appointment does not belong to this student' });
        }
        const { rows } = await insertPatientDocument(pool, { studentId: Number(req.params.studentId),
            appointmentId: appointmentId ? Number(appointmentId) : null, name: validation.name,
            mimeType: validation.mimeType, data: fileData, uploadedBy: req.user.id });
        await logActivity(req.user.id, req.user.role, 'patient_document_uploaded', { student_id: Number(req.params.studentId), document_id: rows[0].id });
        res.status(201).json(rows[0]);
    } catch (error) { handleError(res, 'Uploading patient document', error); }
});

app.get('/api/admin/patient-documents/:id/download', authenticateToken, authorizeRole(['admin', 'super_admin']), async (req, res) => {
    if (!accountIdIsValid(req.params.id)) return res.status(400).json({ error: 'Document ID is invalid' });
    try {
        const { rows } = await pool.query('SELECT id, student_id, file_name, mime_type, file_data FROM patient_documents WHERE id=$1', [Number(req.params.id)]);
        const document = rows[0];
        if (!document) return res.status(404).json({ error: 'Patient document not found' });
        await auditClinicalRecordRead(pool, { actorId: req.user.id, actorRole: req.user.role,
            resource: 'patient_document.download', subjectType: 'patient_document', subjectIds: [document.id], studentId: document.student_id });
        res.attachment(document.file_name);
        res.set('Content-Type', document.mime_type);
        res.set('X-Content-Type-Options', 'nosniff');
        res.send(document.file_data);
    } catch (error) { handleError(res, 'Downloading patient document', error); }
});

app.delete('/api/admin/patient-documents/:id', authenticateToken, authorizeRole(['admin', 'super_admin']), async (req, res) => {
    if (!accountIdIsValid(req.params.id)) return res.status(400).json({ error: 'Document ID is invalid' });
    try {
        const { rows } = await pool.query('DELETE FROM patient_documents WHERE id=$1 RETURNING id, student_id', [Number(req.params.id)]);
        if (!rows[0]) return res.status(404).json({ error: 'Patient document not found' });
        await logActivity(req.user.id, req.user.role, 'patient_document_deleted', { student_id: rows[0].student_id, document_id: rows[0].id });
        res.json({ deleted: true, id: rows[0].id });
    } catch (error) { handleError(res, 'Deleting patient document', error); }
});

app.get(
    '/api/admin/records',
    authenticateToken,
    authorizeRole(['admin', 'super_admin']),
    async (req, res) => {
        try {
            const { rows } = await pool.query(
                `SELECT
                    r.*,
                    s.student_number,
                    s.first_name AS student_first_name,
                    s.last_name AS student_last_name,
                    s.email AS student_email
                 FROM patient_records r
                 JOIN users s
                    ON r.user_id = s.user_id
                 ORDER BY r.visit_date DESC`
            );

            await auditClinicalRecordRead(pool, {
                actorId: req.user.id, actorRole: req.user.role, resource: 'patient_records.list',
                subjectType: 'patient_record', subjectIds: rows.map(row => row.id)
            });
            res.json(
                rows.map(row => ({
                    ...row,
                    student_name:
                        `${row.student_first_name} ${row.student_last_name}`.trim(),
                    school_id: row.student_number
                }))
            );
        } catch (error) {
            handleError(res, 'Fetching patient records', error);
        }
    }
);

// ========================================
// ADMIN: TRANSACTIONAL CONSULTATION WORKFLOW & RECORD CREATION
// ========================================

app.post(
    '/api/admin/records',
    authenticateToken,
    authorizeRole(['admin', 'super_admin']),
    async (req, res) => {
        const {
            user_id,
            appointment_id,
            visit_date,
            diagnosis_notes,
            consultation_notes,
            chief_complaint,
            history_of_present_illness,
            relevant_medical_history,
            vital_signs = {},
            clinical_assessment,
            diagnosis,
            treatment,
            medication_information,
            instructions,
            follow_up_recommendation,
            finalize
        } = req.body || {};

        const targetUserId = user_id;

        if (!accountIdIsValid(String(targetUserId ?? '')) || !accountIdIsValid(String(appointment_id ?? '')) || !isValidDateOnly(visit_date)
            || (diagnosis_notes !== undefined && diagnosis_notes !== null && typeof diagnosis_notes !== 'string')
            || (consultation_notes !== undefined && consultation_notes !== null && typeof consultation_notes !== 'string')
            || [chief_complaint, history_of_present_illness, relevant_medical_history, clinical_assessment, diagnosis,
                treatment, medication_information, instructions, follow_up_recommendation]
                .some(value => value !== undefined && value !== null && (typeof value !== 'string' || value.length > 10000))
            || !vital_signs || typeof vital_signs !== 'object' || Array.isArray(vital_signs)
            || (finalize !== undefined && typeof finalize !== 'boolean')) {
            return res.status(400).json({
                error: 'Student, appointment, and visit date are required'
            });
        }

        const client = await pool.connect();
        try {
            await client.query('BEGIN');


            const apptCheck = await client.query(
                `SELECT id, user_id, status FROM appointments WHERE id = $1 AND user_id = $2 FOR UPDATE`,
                [appointment_id, targetUserId]
            );

            if (apptCheck.rows.length === 0) {
                await client.query('ROLLBACK');
                return res.status(400).json({ error: 'Invalid appointment mapping.' });
            }

            if (!['confirmed', 'checked_in', 'in_consultation', 'completed'].includes(String(apptCheck.rows[0].status).toLowerCase())) {
                await client.query('ROLLBACK');
                return res.status(409).json({ error: 'Clinical documentation can only be saved for an active consultation' });
            }

            if (finalize && !['in_consultation', 'completed'].includes(String(apptCheck.rows[0].status).toLowerCase())) {
                await client.query('ROLLBACK');
                return res.status(409).json({ error: 'Start the consultation before finalizing its clinical record' });
            }

            const existingRecord = await client.query('SELECT record_status FROM patient_records WHERE appointment_id=$1 FOR UPDATE', [appointment_id]);
            if (existingRecord.rows[0]?.record_status === 'finalized') {
                await client.query('ROLLBACK');
                return res.status(409).json({ error: 'This record is finalized. Use the audited amendment workflow to correct it.' });
            }

            const recordRes = await client.query(
                `INSERT INTO patient_records
                    (user_id, appointment_id, visit_date, diagnosis_notes, consultation_notes, chief_complaint,
                     history_of_present_illness, relevant_medical_history, vital_signs, clinical_assessment, diagnosis,
                     treatment, medication_information, instructions, follow_up_recommendation, provider_id,
                     record_status, finalized_at, finalized_by)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11, $12, $13, $14, $15, $16::integer,
                         CASE WHEN $17 THEN 'finalized' ELSE 'draft' END,
                         CASE WHEN $17 THEN CURRENT_TIMESTAMP ELSE NULL END,
                         CASE WHEN $17::boolean THEN $16::integer ELSE NULL::integer END)
                 ON CONFLICT (appointment_id) DO UPDATE SET
                    diagnosis_notes=EXCLUDED.diagnosis_notes, consultation_notes=EXCLUDED.consultation_notes,
                    visit_date=EXCLUDED.visit_date, chief_complaint=EXCLUDED.chief_complaint,
                    history_of_present_illness=EXCLUDED.history_of_present_illness,
                    relevant_medical_history=EXCLUDED.relevant_medical_history, vital_signs=EXCLUDED.vital_signs,
                    clinical_assessment=EXCLUDED.clinical_assessment, diagnosis=EXCLUDED.diagnosis,
                    treatment=EXCLUDED.treatment, medication_information=EXCLUDED.medication_information,
                    instructions=EXCLUDED.instructions, follow_up_recommendation=EXCLUDED.follow_up_recommendation,
                    provider_id=EXCLUDED.provider_id, record_status=EXCLUDED.record_status,
                    finalized_at=EXCLUDED.finalized_at, finalized_by=EXCLUDED.finalized_by
                 WHERE patient_records.record_status='draft'
                 RETURNING *`,
                [
                    targetUserId,
                    appointment_id,
                    visit_date,
                    diagnosis_notes || null,
                    consultation_notes || null,
                    chief_complaint || null,
                    history_of_present_illness || null,
                    relevant_medical_history || null,
                    JSON.stringify(vital_signs),
                    clinical_assessment || null,
                    diagnosis || diagnosis_notes || null,
                    treatment || null,
                    medication_information || null,
                    instructions || null,
                    follow_up_recommendation || null,
                    req.user.id,
                    Boolean(finalize)
                ]
            );

            if (!recordRes.rows[0]) {
                await client.query('ROLLBACK');
                return res.status(409).json({ error: 'This record is finalized. Use the audited amendment workflow to correct it.' });
            }

            if (finalize) {
                await client.query(
                    `UPDATE appointments SET status = 'completed', updated_at = CURRENT_TIMESTAMP WHERE id = $1`,
                    [appointment_id]
                );
                if (String(apptCheck.rows[0].status).toLowerCase() !== 'completed') {
                    await recordAppointmentEvent(client, {
                        appointmentId: Number(appointment_id),
                        previousStatus: apptCheck.rows[0].status,
                        newStatus: 'completed',
                        actorId: req.user.id,
                        actorRole: req.user.role
                    });
                }
                const queued = await client.query("SELECT id, status FROM clinic_waiting_queue WHERE appointment_id=$1 AND status IN ('waiting','called','in_consultation') FOR UPDATE", [appointment_id]);
                if (queued.rows[0]) {
                    await client.query("UPDATE clinic_waiting_queue SET status='completed' WHERE id=$1", [queued.rows[0].id]);
                    await client.query(
                        `INSERT INTO clinic_waiting_queue_history (queue_entry_id, previous_status, new_status, actor_id, actor_role)
                         VALUES ($1, $2, 'completed', $3, $4)`, [queued.rows[0].id, queued.rows[0].status, req.user.id, req.user.role]
                    );
                }
                await createNotification(client, {
                    userId: apptCheck.rows[0].user_id, appointmentId: Number(appointment_id), type: 'record_finalized',
                    title: 'Consultation record available', message: 'Your clinic consultation record is available in Medical Records.',
                    dedupeKey: `record:${recordRes.rows[0].id}:finalized:user:${apptCheck.rows[0].user_id}`
                });
            }

            await client.query(`INSERT INTO activity_logs (actor_id, actor_role, action, details)
                VALUES ($1, $2, 'consultation_saved', $3)`,
            [req.user.id, req.user.role, JSON.stringify({
                record_id: recordRes.rows[0].id,
                appointment_id,
                finalized: !!finalize
            })]);

            await client.query('COMMIT');

            res.status(201).json({
                message: finalize ? 'Consultation record finalized' : 'Consultation draft saved',
                record: recordRes.rows[0]
            });
        } catch (error) {
            await client.query('ROLLBACK');
            handleError(res, 'Saving consultation record', error);
        } finally {
            client.release();
        }
    }
);

app.get('/api/admin/records/:id/amendments', authenticateToken, authorizeRole(['admin', 'super_admin']), async (req, res) => {
    if (!accountIdIsValid(req.params.id)) return res.status(400).json({ error: 'Record ID is invalid' });
    try {
        const record = await pool.query('SELECT user_id FROM patient_records WHERE id=$1', [Number(req.params.id)]);
        const { rows } = await pool.query(
            `SELECT id, record_id, previous_values, amended_values, reason, amended_by, created_at
             FROM patient_record_amendments WHERE record_id=$1 ORDER BY created_at, id`, [Number(req.params.id)]
        );
        await auditClinicalRecordRead(pool, {
            actorId: req.user.id, actorRole: req.user.role, resource: 'patient_record.amendments',
            subjectType: 'patient_record', subjectIds: [Number(req.params.id)], studentId: record.rows[0]?.user_id || null
        });
        res.json(rows);
    } catch (error) {
        handleError(res, 'Fetching clinical record amendments', error);
    }
});

app.patch('/api/admin/records/:id/amend', authenticateToken, authorizeRole(['admin', 'super_admin']), async (req, res) => {
    if (!accountIdIsValid(req.params.id)) {
        return res.status(400).json({ error: 'Record ID is invalid' });
    }
    const { values, reason } = req.body || {};
    const fields = ['diagnosis_notes', 'consultation_notes', 'chief_complaint', 'history_of_present_illness',
        'relevant_medical_history', 'vital_signs', 'clinical_assessment', 'diagnosis', 'treatment',
        'medication_information', 'instructions', 'follow_up_recommendation'];
    if (!values || typeof values !== 'object' || Array.isArray(values) || Object.keys(values).length === 0
        || Object.keys(values).some(key => !fields.includes(key)) || typeof reason !== 'string' || !hasText(reason) || reason.trim().length > 1000
        || Object.entries(values).some(([key, value]) => key === 'vital_signs'
            ? !value || typeof value !== 'object' || Array.isArray(value)
            : value !== null && (typeof value !== 'string' || value.length > 10000))) {
        return res.status(400).json({ error: 'Provide clinical fields to amend and a non-empty reason' });
    }
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const current = await client.query("SELECT * FROM patient_records WHERE id=$1 AND record_status='finalized' FOR UPDATE", [Number(req.params.id)]);
        if (!current.rows[0]) {
            await client.query('ROLLBACK');
            return res.status(404).json({ error: 'Finalized clinical record not found' });
        }
        const previousValues = Object.fromEntries(Object.keys(values).map(key => [key, current.rows[0][key]]));
        const setClause = Object.keys(values).map((key, index) => `${key}=$${index + 1}${key === 'vital_signs' ? '::jsonb' : ''}`).join(', ');
        const params = Object.keys(values).map(key => key === 'vital_signs' ? JSON.stringify(values[key]) : values[key]);
        const { rows } = await client.query(
            `UPDATE patient_records SET ${setClause} WHERE id=$${params.length + 1} RETURNING *`, [...params, Number(req.params.id)]
        );
        await client.query(
            `INSERT INTO patient_record_amendments (record_id, previous_values, amended_values, reason, amended_by)
             VALUES ($1, $2, $3, $4, $5)`,
            [rows[0].id, JSON.stringify(previousValues), JSON.stringify(values), reason.trim(), req.user.id]
        );
        await client.query(
            `INSERT INTO activity_logs (actor_id, actor_role, action, details) VALUES ($1, $2, 'patient_record_amended', $3)`,
            [req.user.id, req.user.role, JSON.stringify({ record_id: rows[0].id, field_names: Object.keys(values), reason: reason.trim() })]
        );
        await client.query('COMMIT');
        res.json({ record: rows[0] });
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        handleError(res, 'Amending clinical record', error);
    } finally {
        client.release();
    }
});

// ========================================
// STUDENT: VIEW OWN MEDICAL RECORDS
// ========================================

app.post('/api/appointments/:id/follow-ups', authenticateToken, authorizeRole(['student']), async (req, res) => {
    if (!accountIdIsValid(req.params.id) || (req.body?.requested_date && !isValidDateOnly(req.body.requested_date))) {
        return res.status(400).json({ error: 'Provide a valid completed appointment and optional requested date' });
    }
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const appointment = await client.query(
            `SELECT a.id, a.status, r.id AS record_id, r.follow_up_recommendation
             FROM appointments a JOIN patient_records r ON r.appointment_id=a.id
             WHERE a.id=$1 AND a.user_id=$2 AND a.status='completed' AND r.record_status='finalized' FOR SHARE OF a, r`,
            [Number(req.params.id), req.user.id]
        );
        if (!appointment.rows[0]) {
            await client.query('ROLLBACK');
            return res.status(404).json({ error: 'Completed appointment record not found' });
        }
        const { rows } = await client.query(
            `INSERT INTO appointment_follow_ups (appointment_id, record_id, requested_by, recommendation, requested_date)
             VALUES ($1, $2, $3, $4, $5) RETURNING *`,
            [appointment.rows[0].id, appointment.rows[0].record_id, req.user.id,
                appointment.rows[0].follow_up_recommendation, req.body?.requested_date || null]
        );
        const admins = await client.query("SELECT user_id FROM users WHERE role='admin' AND is_active=TRUE");
        for (const admin of admins.rows) await createNotification(client, {
            userId: admin.user_id, appointmentId: appointment.rows[0].id, type: 'follow_up_requested',
            title: 'Follow-up appointment requested', message: 'A student requested follow-up care. Review the request in Appointments.',
            dedupeKey: `follow-up:${rows[0].id}:admin:${admin.user_id}`
        });
        await client.query('COMMIT');
        res.status(201).json({ follow_up: rows[0] });
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        if (error.code === '23505') return res.status(409).json({ error: 'A follow-up request is already open for this appointment' });
        handleError(res, 'Requesting follow-up', error);
    } finally {
        client.release();
    }
});

app.get('/api/student/follow-ups', authenticateToken, authorizeRole(['student']), async (req, res) => {
    try {
        const { rows } = await pool.query(
            `SELECT f.id, f.appointment_id, f.record_id, f.recommendation, f.requested_date, f.status,
                    f.related_appointment_id, f.review_reason, f.created_at, a.reference_number
             FROM appointment_follow_ups f JOIN appointments a ON a.id=f.appointment_id
             WHERE f.requested_by=$1 ORDER BY f.created_at DESC, f.id DESC`, [req.user.id]
        );
        res.json(rows);
    } catch (error) {
        handleError(res, 'Fetching follow-up requests', error);
    }
});

app.patch('/api/appointments/:appointmentId/follow-ups/:id/cancel', authenticateToken, authorizeRole(['student']), async (req, res) => {
    if (!accountIdIsValid(req.params.appointmentId) || !accountIdIsValid(req.params.id)) return res.status(400).json({ error: 'Follow-up request is invalid' });
    try {
        const { rows } = await pool.query(
            `UPDATE appointment_follow_ups SET status='cancelled', updated_at=CURRENT_TIMESTAMP
             WHERE id=$1 AND appointment_id=$2 AND requested_by=$3 AND status='requested' RETURNING *`,
            [Number(req.params.id), Number(req.params.appointmentId), req.user.id]
        );
        if (!rows[0]) return res.status(404).json({ error: 'Open follow-up request not found' });
        res.json({ follow_up: rows[0] });
    } catch (error) {
        handleError(res, 'Cancelling follow-up request', error);
    }
});

app.get('/api/admin/follow-ups', authenticateToken, authorizeRole(['admin', 'super_admin']), async (req, res) => {
    const status = req.query.status;
    if (status && !['requested', 'scheduled', 'declined', 'completed', 'cancelled'].includes(status)) return res.status(400).json({ error: 'Follow-up status filter is invalid' });
    try {
        const { rows } = await pool.query(
            `SELECT f.*, a.reference_number, a.appointment_date::text AS original_appointment_date,
                    a.reason AS original_reason, a.status AS original_status,
                    t.name AS appointment_type_name,
                    s.student_number, concat_ws(' ', s.first_name, s.last_name) AS student_name
             FROM appointment_follow_ups f JOIN appointments a ON a.id=f.appointment_id
             JOIN users s ON s.user_id=f.requested_by
             LEFT JOIN appointment_types t ON t.id=a.appointment_type_id
             WHERE ($1::varchar IS NULL OR f.status=$1)
             ORDER BY (f.status='requested') DESC, f.created_at, f.id`, [status || null]
        );
        await auditClinicalRecordRead(pool, {
            actorId: req.user.id, actorRole: req.user.role, resource: 'appointment_follow_ups',
            subjectType: 'appointment_follow_up', subjectIds: rows.map(row => row.id)
        });
        res.json(rows);
    } catch (error) {
        handleError(res, 'Fetching follow-up requests', error);
    }
});

app.patch('/api/admin/follow-ups/:id', authenticateToken, authorizeRole(['admin', 'super_admin']), async (req, res) => {
    const { status, related_appointment_id, reason, schedule_id, appointment_date, appointment_time } = req.body || {};
    // Accepting a follow-up assigns the schedule: staff pick a clinic
    // schedule (schedule_id, with optional preferred date/time) and the
    // follow-up appointment is booked on it. Linking an existing pending/
    // confirmed appointment of the student remains supported.
    const assigningSchedule = accountIdIsValid(String(schedule_id ?? ''));
    if (!accountIdIsValid(req.params.id) || !['scheduled', 'declined'].includes(status)
        || (status === 'scheduled' && !assigningSchedule && !accountIdIsValid(String(related_appointment_id ?? '')))
        || (status === 'scheduled' && assigningSchedule && appointment_date !== undefined && !isValidDateOnly(appointment_date))
        || (status === 'scheduled' && assigningSchedule && appointment_time !== undefined && !isValidTime(appointment_time))
        || (reason !== undefined && (typeof reason !== 'string' || reason.length > 1000))
        || (status === 'declined' && !hasText(reason))) {
        return res.status(400).json({ error: 'Choose scheduled with a clinic schedule (or an existing appointment), or declined with a reason' });
    }
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const current = await client.query("SELECT * FROM appointment_follow_ups WHERE id=$1 AND status='requested' FOR UPDATE", [Number(req.params.id)]);
        if (!current.rows[0]) {
            await client.query('ROLLBACK');
            return res.status(404).json({ error: 'Open follow-up request not found' });
        }
        let createdAppointment = null;
        if (status === 'scheduled' && assigningSchedule) {
            const followUp = current.rows[0];
            const original = await client.query(
                `SELECT user_id, appointment_type_id FROM appointments WHERE id=$1`, [followUp.appointment_id]
            );
            const scheduleResult = await client.query(
                `SELECT ss.id, ss.user_id AS staff_id, ss.available_date::text AS available_date,
                        ss.weekday, ss.is_recurring, ss.start_time::text AS start_time,
                        ss.end_time::text AS end_time, ss.is_available, u.is_active AS staff_is_active
                 FROM staff_schedules ss JOIN users u ON u.user_id=ss.user_id WHERE ss.id=$1 FOR SHARE OF ss`,
                [Number(schedule_id)]
            );
            const schedule = scheduleResult.rows[0];
            const typeResult = original.rows[0] ? await client.query(
                `SELECT duration_minutes, capacity_per_slot, scheduling_restrictions FROM appointment_types WHERE id=$1`,
                [original.rows[0].appointment_type_id]
            ) : { rows: [] };
            if (!original.rows[0] || !schedule || !schedule.is_available || !schedule.staff_is_active || !typeResult.rows[0]) {
                await client.query('ROLLBACK');
                return res.status(400).json({ error: 'Choose an available clinic schedule to assign to this follow-up' });
            }
            // Only the logged-in staff member's own schedules are available
            // for assignment (super_admin keeps the clinic-wide list).
            if (req.user.role !== 'super_admin' && String(schedule.staff_id) !== String(req.user.id)) {
                await client.query('ROLLBACK');
                return res.status(403).json({ error: 'You can only assign your own clinic schedules to this follow-up' });
            }
            const type = typeResult.rows[0];
            const { rows: [{ today }] } = await client.query('SELECT CURRENT_DATE::text AS today');
            const parseDateOnly = value => {
                const [y, m, d] = String(value).slice(0, 10).split('-').map(Number);
                return new Date(Date.UTC(y, m - 1, d));
            };
            const formatDateOnly = dateObj => dateObj.toISOString().slice(0, 10);
            let adjustedDate;
            if (schedule.is_recurring === true) {
                const targetWeekday = Number(schedule.weekday);
                const cursor = parseDateOnly(isValidDateOnly(appointment_date) ? appointment_date : today);
                cursor.setUTCDate(cursor.getUTCDate() + ((targetWeekday - cursor.getUTCDay() + 7) % 7));
                while (formatDateOnly(cursor) < today) cursor.setUTCDate(cursor.getUTCDate() + 7);
                adjustedDate = formatDateOnly(cursor);
            } else {
                adjustedDate = schedule.available_date;
            }
            if (!adjustedDate || adjustedDate < today) {
                await client.query('ROLLBACK');
                return res.status(409).json({ error: 'The assigned clinic schedule is in the past. Choose an upcoming schedule' });
            }
            const restrictionError = scheduleRestrictionError(type.scheduling_restrictions, {
                date: adjustedDate, staffId: schedule.staff_id, today
            });
            if (restrictionError) {
                await client.query('ROLLBACK');
                return res.status(409).json({ error: restrictionError });
            }
            // Nearest available grid slot to the staff-chosen time (defaults
            // to the schedule start), validated like a normal booking.
            const durationSeconds = type.duration_minutes * 60;
            const windowStart = timeToSeconds(schedule.start_time);
            const windowEnd = timeToSeconds(schedule.end_time);
            const requestedSeconds = isValidTime(appointment_time) ? timeToSeconds(appointment_time) : windowStart;
            const candidates = [];
            for (let t = windowStart; t + durationSeconds <= windowEnd; t += durationSeconds) candidates.push(t);
            candidates.sort((a, b) => (Math.abs(a - requestedSeconds) - Math.abs(b - requestedSeconds)) || (a - b));
            let occupancyError = null;
            for (const candidate of candidates) {
                const candidateTime = formatTime(candidate);
                if (!(await validateClinicWindow(client, adjustedDate, candidateTime, formatTime(candidate + durationSeconds)))) {
                    occupancyError = { error: 'That time is outside clinic hours. Choose another schedule or time', status: 409 };
                    continue;
                }
                occupancyError = await validateSlotOccupancy(client, {
                    scheduleId: schedule.id, staffId: schedule.staff_id, userId: followUp.requested_by,
                    appointmentTypeId: original.rows[0].appointment_type_id, date: adjustedDate,
                    time: candidateTime, durationMinutes: type.duration_minutes, capacity: type.capacity_per_slot
                });
                if (!occupancyError) {
                    const { rows: inserted } = await client.query(
                        `INSERT INTO appointments (reference_number, user_id, schedule_id, appointment_type_id,
                            appointment_date, appointment_time, reason, additional_information, status)
                         VALUES ($1, $2, $3, $4, $5::date, $6::time, $7, $8::jsonb, 'confirmed')
                         RETURNING id, reference_number, appointment_date::text AS appointment_date,
                                   appointment_time::text AS appointment_time, status, schedule_id`,
                        [appointmentReference(), followUp.requested_by, schedule.id, original.rows[0].appointment_type_id,
                            adjustedDate, candidateTime,
                            `Follow-up appointment${followUp.recommendation ? `: ${followUp.recommendation}` : ''}`.slice(0, 1000),
                            JSON.stringify({ request_kind: 'follow_up', follow_up_id: followUp.id, original_appointment_id: followUp.appointment_id })]
                    );
                    createdAppointment = inserted[0];
                    await recordAppointmentEvent(client, {
                        appointmentId: createdAppointment.id, previousStatus: null, newStatus: 'confirmed',
                        actorId: req.user.id, actorRole: req.user.role,
                        reason: 'Follow-up request accepted; clinic schedule assigned',
                        metadata: { follow_up_id: followUp.id, original_appointment_id: followUp.appointment_id }
                    });
                    break;
                }
            }
            if (!createdAppointment) {
                await client.query('ROLLBACK');
                return res.status(occupancyError?.status || 409).json({ error: occupancyError?.error || 'No available slot remains on the assigned clinic schedule' });
            }
        } else if (status === 'scheduled') {
            const linked = await client.query(
                `SELECT id FROM appointments WHERE id=$1 AND user_id=$2 AND status IN ('pending','confirmed') AND id<>$3`,
                [Number(related_appointment_id), current.rows[0].requested_by, current.rows[0].appointment_id]
            );
            if (!linked.rows[0]) {
                await client.query('ROLLBACK');
                return res.status(400).json({ error: 'Choose an available clinic schedule, or an existing pending or confirmed appointment owned by this student' });
            }
        }
        const { rows } = await client.query(
            `UPDATE appointment_follow_ups SET status=$1, related_appointment_id=$2, reviewed_by=$3,
                review_reason=$4, updated_at=CURRENT_TIMESTAMP WHERE id=$5 RETURNING *`,
            [status, status === 'scheduled' ? (createdAppointment ? createdAppointment.id : Number(related_appointment_id)) : null, req.user.id,
                optionalText(reason), Number(req.params.id)]
        );
        await client.query(
            `INSERT INTO activity_logs (actor_id, actor_role, action, details) VALUES ($1, $2, 'follow_up_reviewed', $3)`,
            [req.user.id, req.user.role, JSON.stringify({ follow_up_id: rows[0].id, appointment_id: rows[0].appointment_id, status, reason: optionalText(reason) })]
        );
        await createNotification(client, {
            userId: rows[0].requested_by, appointmentId: rows[0].related_appointment_id || rows[0].appointment_id, type: `follow_up_${status}`,
            title: status === 'scheduled' ? 'Follow-up appointment scheduled' : 'Follow-up request declined',
            message: status === 'scheduled'
                ? 'The clinic accepted your follow-up request and scheduled an appointment for you. View Appointments for details.'
                : 'The clinic declined your follow-up request.',
            dedupeKey: `follow-up:${rows[0].id}:${status}:student:${rows[0].requested_by}`
        });
        await client.query('COMMIT');
        res.json({ follow_up: rows[0], ...(createdAppointment ? { appointment: createdAppointment } : {}) });
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        handleError(res, 'Reviewing follow-up request', error);
    } finally {
        client.release();
    }
});

app.get('/api/waitlist', authenticateToken, authorizeRole(['student']), async (req, res) => {
    try {
        const { rows } = await pool.query(
            `SELECT w.id, w.appointment_type_id, t.name AS appointment_type_name,
                    w.start_date::text AS start_date, w.end_date::text AS end_date,
                    w.preferred_start_time::text AS preferred_start_time, w.preferred_end_time::text AS preferred_end_time,
                    w.status, w.created_at, o.id AS offer_id, o.status AS offer_status,
                    a.appointment_date::text AS offered_date, a.appointment_time::text AS offered_time
             FROM appointment_waitlists w JOIN appointment_types t ON t.id=w.appointment_type_id
             LEFT JOIN appointment_waitlist_offers o ON o.waitlist_id=w.id AND o.status IN ('notified','accepted')
             LEFT JOIN appointments a ON a.id=o.appointment_id
             WHERE w.user_id=$1 ORDER BY w.created_at DESC, o.created_at DESC`, [req.user.id]
        );
        res.json(rows);
    } catch (error) {
        handleError(res, 'Fetching appointment waitlists', error);
    }
});

app.post('/api/waitlist', authenticateToken, authorizeRole(['student']), async (req, res) => {
    const { appointment_type_id, start_date, end_date, preferred_start_time, preferred_end_time } = req.body || {};
    const rangeDays = isValidDateOnly(start_date) && isValidDateOnly(end_date)
        ? (Date.parse(`${end_date}T00:00:00Z`) - Date.parse(`${start_date}T00:00:00Z`)) / 86400000 : null;
    if (!accountIdIsValid(String(appointment_type_id ?? '')) || rangeDays === null || rangeDays < 0 || rangeDays > 365
        || ((preferred_start_time || preferred_end_time) && (!isValidTime(preferred_start_time) || !isValidTime(preferred_end_time) || preferred_end_time <= preferred_start_time))) {
        return res.status(400).json({ error: 'Choose an active appointment type, a date range up to one year, and a complete optional time range' });
    }
    try {
        const activeType = await pool.query('SELECT id FROM appointment_types WHERE id=$1 AND is_active=TRUE', [Number(appointment_type_id)]);
        if (!activeType.rows[0]) return res.status(400).json({ error: 'Appointment type is not currently available' });
        const { rows } = await pool.query(
            `INSERT INTO appointment_waitlists (user_id, appointment_type_id, start_date, end_date, preferred_start_time, preferred_end_time)
             SELECT $1, $2, $3, $4, $5, $6 WHERE $3::date>=CURRENT_DATE RETURNING *`,
            [req.user.id, Number(appointment_type_id), start_date, end_date, preferred_start_time || null, preferred_end_time || null]
        );
        if (!rows[0]) return res.status(400).json({ error: 'Waitlist dates must start today or later' });
        res.status(201).json({ waitlist: rows[0] });
    } catch (error) {
        if (error.code === '23505') return res.status(409).json({ error: 'An active waitlist entry already exists for this appointment type' });
        handleError(res, 'Joining appointment waitlist', error);
    }
});

app.patch('/api/waitlist/:id/close', authenticateToken, authorizeRole(['student']), async (req, res) => {
    if (!accountIdIsValid(req.params.id)) return res.status(400).json({ error: 'Waitlist entry is invalid' });
    try {
        const { rows } = await pool.query(
            `UPDATE appointment_waitlists SET status='closed', updated_at=CURRENT_TIMESTAMP
             WHERE id=$1 AND user_id=$2 AND status IN ('active','notified') RETURNING *`, [Number(req.params.id), req.user.id]
        );
        if (!rows[0]) return res.status(404).json({ error: 'Open waitlist entry not found' });
        res.json({ waitlist: rows[0] });
    } catch (error) {
        handleError(res, 'Closing appointment waitlist entry', error);
    }
});

app.patch('/api/waitlist-offers/:id', authenticateToken, authorizeRole(['student']), async (req, res) => {
    const { decision } = req.body || {};
    if (!accountIdIsValid(req.params.id) || !['accepted', 'declined'].includes(decision)) return res.status(400).json({ error: 'Choose whether to accept or decline this slot notice' });
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const offer = await client.query(
            `SELECT o.id, o.status, o.waitlist_id, o.appointment_id, w.appointment_type_id,
                    a.appointment_date::text AS appointment_date, a.appointment_time::text AS appointment_time
             FROM appointment_waitlist_offers o JOIN appointment_waitlists w ON w.id=o.waitlist_id
             JOIN appointments a ON a.id=o.appointment_id
             WHERE o.id=$1 AND w.user_id=$2 FOR UPDATE OF o, w`, [Number(req.params.id), req.user.id]
        );
        if (!offer.rows[0] || offer.rows[0].status !== 'notified') {
            await client.query('ROLLBACK');
            return res.status(404).json({ error: 'Open slot notice not found' });
        }
        await client.query('UPDATE appointment_waitlist_offers SET status=$1, responded_at=CURRENT_TIMESTAMP WHERE id=$2', [decision, offer.rows[0].id]);
        if (decision === 'accepted') await client.query("UPDATE appointment_waitlists SET status='closed', updated_at=CURRENT_TIMESTAMP WHERE id=$1", [offer.rows[0].waitlist_id]);
        await client.query('COMMIT');
        res.json({ offer: { id: offer.rows[0].id, status: decision, appointment_id: offer.rows[0].appointment_id,
            appointment_type_id: offer.rows[0].appointment_type_id, date: offer.rows[0].appointment_date,
            time: offer.rows[0].appointment_time }, message: decision === 'accepted'
            ? 'Offer accepted. Continue through regular appointment booking; slot availability will be checked again.' : 'Offer declined.' });
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        handleError(res, 'Responding to waitlist offer', error);
    } finally {
        client.release();
    }
});

app.get(
    '/api/records',
    authenticateToken,
    authorizeRole(['student']),
    async (req, res) => {
        try {
            const { rows } = await pool.query(
                `SELECT
                    r.id,
                    r.visit_date,
                    r.diagnosis_notes,
                    r.consultation_notes,
                    r.created_at,
                    r.appointment_id
                 FROM patient_records r
                 JOIN appointments a ON a.id=r.appointment_id
                 WHERE r.user_id = $1 AND r.record_status='finalized' AND a.status='completed'
                 ORDER BY r.visit_date DESC`,
                [req.user.id]
            );

            res.json(rows);
        } catch (error) {
            handleError(res, 'Fetching student medical records', error);
        }
    }
);

// ========================================
// ADMIN: SEARCH STUDENT BY STUDENT NUMBER
// ========================================

app.get(
    '/api/admin/users/search/:studentId',
    authenticateToken,
    authorizeRole(['admin', 'super_admin']),
    async (req, res) => {
        try {
            const { rows } = await pool.query(
                `SELECT
                    user_id AS id,
                    student_number,
                    first_name,
                    last_name,
                    email,
                    course,
                    year_level,
                    section,
                    contact_number
                 FROM users
                 WHERE student_number = $1 AND role = 'student'`,
                [req.params.studentId]
            );

            if (rows.length === 0) {
                return res.status(404).json({
                    error: 'Student not found'
                });
            }

            await auditClinicalRecordRead(pool, {
                actorId: req.user.id, actorRole: req.user.role, resource: 'student_search',
                subjectType: 'student', subjectIds: [rows[0].id], studentId: rows[0].id
            });

            res.json({
                ...rows[0],
                id: rows[0].id,
                full_name: fullName(rows[0])
            });
        } catch (error) {
            handleError(res, 'Searching for student', error);
        }
    }
);

// ========================================
// SUPER ADMIN: DASHBOARD COUNTS
// ========================================

app.get(
    '/api/super-admin/dashboard',
    authenticateToken,
    authorizeRole(['super_admin']),
    async (req, res) => {
        try {
            const expectedAppointmentStatuses = [
                'pending', 'confirmed', 'checked_in', 'in_consultation',
                'completed', 'cancelled', 'rejected', 'no_show'
            ];
            const [accounts, statuses, records, logs] = await Promise.all([
                pool.query(`SELECT COUNT(*) FILTER (WHERE role='student')::int AS students,
                    COUNT(*) FILTER (WHERE role='admin')::int AS admins,
                    COUNT(*) FILTER (WHERE role='super_admin')::int AS super_admins,
                    COUNT(*)::int AS total, COUNT(*) FILTER (WHERE is_active)::int AS active,
                    COUNT(*) FILTER (WHERE NOT is_active)::int AS inactive FROM users`),
                pool.query('SELECT status, COUNT(*)::int AS count FROM appointments GROUP BY status ORDER BY status'),
                pool.query(`SELECT COUNT(r.id)::int AS total, COUNT(a.id)::int AS associated_with_appointments
                    FROM patient_records r LEFT JOIN appointments a ON a.id=r.appointment_id`),
                pool.query('SELECT COUNT(*)::int AS count FROM activity_logs')
            ]);
            const counts = accounts.rows[0];
            const appointmentCounts = new Map(statuses.rows.map(row => [row.status, row.count]));
            const byStatus = expectedAppointmentStatuses.map(status => ({ status, count: appointmentCounts.get(status) || 0 }));
            const unexpectedStatuses = statuses.rows.filter(row => !expectedAppointmentStatuses.includes(row.status));
            res.json({
                accounts: { students: { total: counts.students }, admins: { total: counts.admins },
                    superAdmins: { total: counts.super_admins }, total: counts.total, active: counts.active, inactive: counts.inactive },
                appointments: {
                    total: statuses.rows.reduce((total, row) => total + row.count, 0),
                    byStatus,
                    unexpectedStatuses
                },
                patientRecords: records.rows[0],
                totalActivityLogs: logs.rows[0].count
            });
        } catch (error) {
            handleError(res, 'Fetching Super Admin dashboard', error);
        }
    }
);

app.get(
    '/api/super-admin/dashboard/analytics',
    authenticateToken,
    authorizeRole(['super_admin']),
    async (req, res) => {
        const period = req.query.period ?? '30d';
        if (!['7d', '30d'].includes(period)) {
            return res.status(400).json({ error: 'Period must be 7d or 30d' });
        }

        const days = Number.parseInt(period, 10);
        const expectedStatuses = [
            'pending', 'confirmed', 'checked_in', 'in_consultation',
            'completed', 'cancelled', 'rejected', 'no_show'
        ];
        try {
            const [statuses, trend] = await Promise.all([
                pool.query('SELECT status, COUNT(*)::int AS count FROM appointments GROUP BY status ORDER BY status'),
                pool.query(`SELECT TO_CHAR(days.day::date, 'YYYY-MM-DD') AS date, COUNT(a.id)::int AS count
                    FROM generate_series(CURRENT_DATE - (($1::int - 1) * INTERVAL '1 day'), CURRENT_DATE, INTERVAL '1 day') days(day)
                    LEFT JOIN appointments a ON a.appointment_date=days.day::date
                    GROUP BY days.day ORDER BY days.day`, [days])
            ]);
            const counts = new Map(statuses.rows.map(row => [row.status, row.count]));
            const statusDistribution = expectedStatuses.map(status => ({ status, count: counts.get(status) || 0 }));
            const unexpectedStatuses = statuses.rows.filter(row => !expectedStatuses.includes(row.status));
            statusDistribution.push(...unexpectedStatuses);
            res.json({
                period,
                distributionScope: 'all_appointments',
                statusDistribution,
                unexpectedStatuses,
                dailyAppointments: trend.rows
            });
        } catch (error) {
            handleError(res, 'Fetching Super Admin appointment analytics', error);
        }
    }
);

// ========================================
// SUPER ADMIN: VIEW STUDENTS
// ========================================

const accountEmailIsValid = (value) => typeof value === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());
const accountIdIsValid = (value) => /^\d+$/.test(value) && Number(value) > 0;

const accountListQuery = (req, role) => {
    const values = [role];
    const filters = ['role = $1'];
    const add = (sql, value) => { values.push(value); filters.push(sql.replace('?', `$${values.length}`)); };
    const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
    if (search) {
        values.push(`%${search}%`);
        const parameter = `$${values.length}`;
        filters.push(role === 'student'
            ? `(first_name ILIKE ${parameter} OR last_name ILIKE ${parameter} OR concat_ws(' ', first_name, last_name) ILIKE ${parameter} OR email ILIKE ${parameter} OR student_number ILIKE ${parameter})`
            : role === 'admin'
                ? `(first_name ILIKE ${parameter} OR last_name ILIKE ${parameter} OR concat_ws(' ', first_name, last_name) ILIKE ${parameter} OR email ILIKE ${parameter} OR position ILIKE ${parameter})`
                : `(first_name ILIKE ${parameter} OR last_name ILIKE ${parameter} OR concat_ws(' ', first_name, last_name) ILIKE ${parameter} OR email ILIKE ${parameter})`);
    }
    if (['active', 'inactive'].includes(req.query.status)) add('is_active = ?', req.query.status === 'active');
    if (role === 'student') {
        if (hasText(req.query.course)) add('course ILIKE ?', req.query.course.trim());
        if (hasText(req.query.year_level)) add('year_level ILIKE ?', req.query.year_level.trim());
    } else if (role === 'admin' && hasText(req.query.position)) add('position ILIKE ?', req.query.position.trim());
    return { values, where: filters.join(' AND ') };
};

const sendManagedAccountList = (role) => async (req, res) => {
    try {
        const { values, where } = accountListQuery(req, role);
        const { rows } = await pool.query(
            `SELECT user_id AS id, student_number, first_name, last_name, email, course, year_level, section,
                    position, contact_number, is_active, created_by, created_at, updated_at,
                    (SELECT NULLIF(BTRIM(CONCAT_WS(' ', creator.first_name, creator.last_name)), '')
                     FROM users creator WHERE creator.user_id=users.created_by) AS creator_name
             FROM users WHERE ${where} ORDER BY created_at DESC`, values);
        res.json(rows.map(row => ({ ...row, role, name: fullName(row), account_status: row.is_active ? 'active' : 'inactive' })));
    } catch (error) {
        handleError(res, `Fetching ${role} accounts`, error);
    }
};

const getManagedAccount = (role) => async (req, res) => {
    if (!accountIdIsValid(req.params.id)) return res.status(400).json({ error: 'Account ID is invalid' });
    try {
        const { rows } = await pool.query(
            `SELECT u.user_id AS id, u.first_name, u.last_name, u.email, u.student_number, u.course, u.year_level,
                    u.section, u.position, u.contact_number, u.is_active, u.created_at, u.updated_at, u.created_by,
                    CASE WHEN creator.user_id IS NULL THEN NULL ELSE concat_ws(' ', creator.first_name, creator.last_name) END AS creator_name
             FROM users u LEFT JOIN users creator ON creator.user_id = u.created_by
             WHERE u.user_id = $1 AND u.role = $2`, [Number(req.params.id), role]);
        if (!rows[0]) return res.status(404).json({ error: 'Account not found' });
        res.json({ ...rows[0], role, name: fullName(rows[0]), account_status: rows[0].is_active ? 'active' : 'inactive' });
    } catch (error) {
        handleError(res, `Fetching ${role} profile`, error);
    }
};

const updateManagedAccount = (role) => async (req, res) => {
    if (!accountIdIsValid(req.params.id)) return res.status(400).json({ error: 'Account ID is invalid' });
    const body = req.body || {};
    const required = ['first_name', 'last_name', 'email'];
    if (required.some(key => !hasText(body[key])) || !accountEmailIsValid(body.email)) {
        return res.status(400).json({ error: 'First name, last name, and a valid email address are required' });
    }
    if (role === 'student' && !hasText(body.student_number)) return res.status(400).json({ error: 'Student number is required' });
    const values = [body.first_name.trim(), body.last_name.trim(), body.email.trim().toLowerCase()];
    let assignments = 'first_name=$1, last_name=$2, email=$3';
    if (role === 'student') {
        values.push(body.student_number.trim(), optionalText(body.course), optionalText(body.year_level), optionalText(body.section), optionalText(body.contact_number));
        assignments += ', student_number=$4, course=$5, year_level=$6, section=$7, contact_number=$8';
    } else if (role === 'admin') {
        values.push(optionalText(body.position), optionalText(body.contact_number));
        assignments += ', position=$4, contact_number=$5';
    } else {
        values.push(optionalText(body.contact_number));
        assignments += ', contact_number=$4';
    }
    values.push(Number(req.params.id));
    const idParameter = `$${values.length}`;
    let client;
    try {
        client = await pool.connect();
        await client.query('BEGIN');
        const existing = await client.query('SELECT user_id, email FROM users WHERE user_id=$1 AND role=$2 FOR UPDATE', [Number(req.params.id), role]);
        if (!existing.rows[0]) {
            await client.query('ROLLBACK');
            return res.status(404).json({ error: 'Account not found' });
        }
        const updated = await client.query(
            `UPDATE users SET ${assignments}, updated_at=CURRENT_TIMESTAMP
             WHERE user_id=${idParameter} AND role='${role}'
             RETURNING user_id AS id, first_name, last_name, email, student_number, course, year_level, section,
                       position, contact_number, is_active, created_by, created_at, updated_at`, values);
        await client.query(`INSERT INTO activity_logs (actor_id, actor_role, action, details) VALUES ($1, $2, $3, $4)`,
            [req.user.id, req.user.role, `${role}_updated`, JSON.stringify({ user_id: updated.rows[0].id })]);
        await client.query('COMMIT');
        res.json({ ...updated.rows[0], role, name: fullName(updated.rows[0]), account_status: updated.rows[0].is_active ? 'active' : 'inactive' });
    } catch (error) {
        await client?.query('ROLLBACK').catch(() => {});
        if (error.code === '23505') return res.status(409).json({ error: role === 'student' ? 'Email or student number is already registered' : 'Email is already registered' });
        handleError(res, `Updating ${role} account`, error);
    } finally {
        client?.release();
    }
};

app.get('/api/super-admin/students', authenticateToken, authorizeRole(['super_admin']), sendManagedAccountList('student'));
app.get('/api/super-admin/students/:id', authenticateToken, authorizeRole(['super_admin']), getManagedAccount('student'));
app.put('/api/super-admin/students/:id', authenticateToken, authorizeRole(['super_admin']), updateManagedAccount('student'));
app.get('/api/super-admin/admins', authenticateToken, authorizeRole(['super_admin']), sendManagedAccountList('admin'));
app.get('/api/super-admin/admins/:id', authenticateToken, authorizeRole(['super_admin']), getManagedAccount('admin'));
app.put('/api/super-admin/admins/:id', authenticateToken, authorizeRole(['super_admin']), updateManagedAccount('admin'));
app.get('/api/super-admin/super-admins', authenticateToken, authorizeRole(['super_admin']), sendManagedAccountList('super_admin'));
app.get('/api/super-admin/super-admins/:id', authenticateToken, authorizeRole(['super_admin']), getManagedAccount('super_admin'));
app.put('/api/super-admin/super-admins/:id', authenticateToken, authorizeRole(['super_admin']), updateManagedAccount('super_admin'));

// ========================================
// SUPER ADMIN: VIEW STUDENTS AND ADMINS
// ========================================

app.get(
    '/api/super-admin/users',
    authenticateToken,
    authorizeRole(['super_admin']),
    async (req, res) => {
        try {
            const { rows } = await pool.query(
                `SELECT
                    user_id AS id,
                    student_number,
                    first_name,
                    last_name,
                    email,
                    role,
                    position,
                    contact_number,
                    is_active,
                    created_by,
                    created_at
                 FROM users
                 WHERE role IN ('student', 'admin', 'super_admin')
                 ORDER BY created_at DESC`
            );

            const accounts = rows.map(row => ({
                ...row,
                name: fullName(row),
                full_name: fullName(row),
                account_status: row.is_active ? 'active' : 'inactive'
            }));

            res.json(accounts);
        } catch (error) {
            handleError(res, 'Fetching accounts', error);
        }
    }
);

// ========================================
// SUPER ADMIN: CREATE ADMIN ACCOUNT
// ========================================

app.post(
    '/api/super-admin/admins',
    authenticateToken,
    authorizeRole(['super_admin']),
    async (req, res) => {
        const {
            first_name,
            last_name,
            full_name: providedFullName,
            email,
            password,
            position,
            contact_number
        } = req.body || {};

        const names = (hasText(first_name) && hasText(last_name))
            ? {
                first_name: first_name.trim(),
                last_name: last_name.trim()
            }
            : (() => {
                const parts = (hasText(providedFullName) ? providedFullName.trim() : '')
                    .split(/\s+/)
                    .filter(Boolean);

                return {
                    first_name: parts.shift() || '',
                    last_name: parts.join(' ')
                };
            })();

        if (
            !hasText(names.first_name) ||
            !hasText(names.last_name) ||
            !hasText(email) ||
            !accountEmailIsValid(email) ||
            typeof password !== 'string' ||
            password.length < 8 ||
            password !== req.body.password_confirmation
        ) {
            return res.status(400).json({
                error: 'First name, last name, email, and a password of at least 8 characters are required'
            });
        }

        let client;
        try {
            const hashedPassword = await bcrypt.hash(password, 10);
            client = await pool.connect();
            await client.query('BEGIN');
            const { rows } = await client.query(
                `INSERT INTO users
                    (
                        first_name,
                        last_name,
                        email,
                        password_hash,
                        role,
                        position,
                        contact_number,
                        created_by,
                        is_active
                    )
                 VALUES ($1, $2, $3, $4, 'admin', $5, $6, $7, TRUE)
                 RETURNING
                    user_id,
                    first_name,
                    last_name,
                    email,
                    role,
                    position,
                    contact_number,
                    is_active,
                    created_by,
                    created_at`,
                [
                    names.first_name,
                    names.last_name,
                    email.trim().toLowerCase(),
                    hashedPassword,
                    optionalText(position),
                    optionalText(contact_number),
                    req.user.id
                ]
            );

            await client.query(
                `INSERT INTO activity_logs (actor_id, actor_role, action, details) VALUES ($1, $2, 'admin_created', $3)`,
                [req.user.id, req.user.role, JSON.stringify({ user_id: rows[0].user_id, email: rows[0].email })]
            );
            await client.query('COMMIT');

            res.status(201).json({
                message: 'Clinic staff account created successfully',
                admin: {
                    ...rows[0],
                    id: rows[0].user_id,
                    name: fullName(rows[0])
                },
                user: {
                    ...rows[0],
                    id: rows[0].user_id,
                    full_name: fullName(rows[0])
                }
            });
        } catch (error) {
            await client?.query('ROLLBACK').catch(() => {});
            if (error.code === '23505') {
                return res.status(409).json({
                    error: 'Email is already registered'
                });
            }

            handleError(res, 'Creating admin account', error);
        } finally {
            client?.release();
        }
    }
);

app.post('/api/super-admin/super-admins', authenticateToken, authorizeRole(['super_admin']), async (req, res) => {
    const { first_name, last_name, email, password, password_confirmation, contact_number } = req.body || {};
    if (!hasText(first_name) || !hasText(last_name) || !accountEmailIsValid(email)
        || typeof password !== 'string' || password.length < 8 || password !== password_confirmation) {
        return res.status(400).json({ error: 'First name, last name, valid email, matching password confirmation, and a password of at least 8 characters are required' });
    }
    let client;
    try {
        const passwordHash = await bcrypt.hash(password, 10);
        client = await pool.connect();
        await client.query('BEGIN');
        const { rows } = await client.query(
            `INSERT INTO users (first_name, last_name, email, password_hash, role, contact_number, is_active, created_by)
             VALUES ($1, $2, $3, $4, 'super_admin', $5, TRUE, $6)
             RETURNING user_id AS id, first_name, last_name, email, role, contact_number, is_active, created_by, created_at, updated_at`,
            [first_name.trim(), last_name.trim(), email.trim().toLowerCase(), passwordHash, optionalText(contact_number), req.user.id]);
        await client.query(`INSERT INTO activity_logs (actor_id, actor_role, action, details)
            VALUES ($1, $2, 'super_admin_created', $3)`,
        [req.user.id, req.user.role, JSON.stringify({ user_id: rows[0].id, email: rows[0].email })]);
        await client.query('COMMIT');
        res.status(201).json({ message: 'Super Admin account created successfully', user: { ...rows[0], name: fullName(rows[0]) } });
    } catch (error) {
        await client?.query('ROLLBACK').catch(() => {});
        if (error.code === '23505') return res.status(409).json({ error: 'Email is already registered' });
        handleError(res, 'Creating Super Admin account', error);
    } finally {
        client?.release();
    }
});

// ========================================
// SUPER ADMIN: UPDATE USER STATUS
// ========================================

app.patch(
    '/api/super-admin/users/:id/status',
    authenticateToken,
    authorizeRole(['super_admin']),
    async (req, res) => {
        const { account_status } = req.body || {};

        if (!['active', 'inactive'].includes(account_status) || !/^\d+$/.test(req.params.id)) {
            return res.status(400).json({
                error: 'Status must be active or inactive'
            });
        }

        try {
            if (Number(req.params.id) === req.user.id && account_status === 'inactive') {
                return res.status(400).json({ error: 'You cannot deactivate your own account' });
            }
            const client = await pool.connect();
            let account;
            try {
                await client.query('BEGIN');
                await client.query('SELECT pg_advisory_xact_lock($1, $2)', [24791, 1]);
                const found = await client.query('SELECT user_id, first_name, last_name, email, role, is_active FROM users WHERE user_id=$1 FOR UPDATE', [Number(req.params.id)]);
                account = found.rows[0];
                if (!account) {
                    await client.query('ROLLBACK');
                    return res.status(404).json({ error: 'Account not found' });
                }
                if (account_status === 'inactive' && account.is_active && account.role === 'super_admin') {
                    const activeCount = await client.query("SELECT COUNT(*)::int AS count FROM users WHERE role='super_admin' AND is_active=TRUE");
                    if (activeCount.rows[0].count <= 1) {
                        await client.query('ROLLBACK');
                        return res.status(409).json({ error: 'The last active Super Admin cannot be deactivated' });
                    }
                }
                const updated = await client.query(`UPDATE users SET is_active=$1, updated_at=CURRENT_TIMESTAMP
                    WHERE user_id=$2 RETURNING user_id AS id, first_name, last_name, email, role, is_active`,
                    [account_status === 'active', account.user_id]);
                account = updated.rows[0];
                await client.query(`INSERT INTO activity_logs (actor_id, actor_role, action, details)
                    VALUES ($1, $2, 'account_status_updated', $3)`, [req.user.id, req.user.role,
                    JSON.stringify({ account_id: account.id, role: account.role, account_status })]);
                await client.query('COMMIT');
            } catch (error) {
                await client.query('ROLLBACK').catch(() => {});
                throw error;
            } finally {
                client.release();
            }

            res.json({
                message: 'Account status updated',
                user: {
                    ...account,
                    full_name: fullName(account),
                    account_status
                }
            });
        } catch (error) {
            handleError(res, 'Updating account status', error);
        }
    }
);

// ========================================
// ADMIN & SUPER ADMIN: ACTIVITY LOGS
// ========================================

const getActivityLogs = async (req, res) => {
    try {
        const { rows } = await pool.query(
            `SELECT l.id, l.actor_id, l.actor_role, l.action, l.details, l.created_at,
                    COALESCE(NULLIF(BTRIM(CONCAT_WS(' ', u.first_name, u.last_name)), ''),
                        CASE WHEN l.actor_role='system' THEN 'System' ELSE 'Former Account' END) AS actor_name
             FROM activity_logs l LEFT JOIN users u ON u.user_id=l.actor_id
             WHERE l.actor_role <> 'super_admin'
             ORDER BY l.created_at DESC LIMIT 100`
        );

        const formatActionDescription = (action, details) => {
            switch (action) {
                case 'login': return 'User logged in';
                case 'student_registered': return `Student registered: ${details?.student_number || ''}`.trim();
                case 'appointment_booked': return `New appointment booked (ID: ${details?.appointment_id || ''})`.trim();
                case 'appointment_status_updated': return `Appointment status updated to ${details?.status || ''}`.trim();
                case 'appointment_cancelled': return `Appointment cancelled (ID: ${details?.appointment_id || ''})`.trim();
                case 'appointment_rescheduled': return `Appointment rescheduled to ${details?.appointment_date || ''}`.trim();
                case 'schedule_created': return `Staff availability added for ${details?.available_date || ''}`.trim();
                case 'consultation_saved': return `Consultation record documented (Appointment #${details?.appointment_id || ''})`.trim();
                case 'admin_created': return `Staff account created: ${details?.email || ''}`.trim();
                case 'account_status_updated': return `Account status changed to ${details?.account_status || ''}`.trim();
                default: return action.replace(/_/g, ' ');
            }
        };

        const formatted = rows.map(({ details, ...row }) => ({ ...row, description: formatActionDescription(row.action, details) }));

        res.json(formatted);
    } catch (error) {
        handleError(res, 'Fetching activity logs', error);
    }
};

app.get(
    '/api/admin/activity-logs',
    authenticateToken,
    authorizeRole(['admin', 'super_admin']),
    getActivityLogs
);

app.get(
    '/api/super-admin/activity-logs',
    authenticateToken,
    authorizeRole(['super_admin']),
    async (req, res) => {
        const requestedLimit = req.query.limit ?? '15';
        if (typeof requestedLimit !== 'string' || !/^\d+$/.test(requestedLimit)
            || Number(requestedLimit) < 1 || Number(requestedLimit) > 100) {
            return res.status(400).json({ error: 'Limit must be between 1 and 100' });
        }
        try {
            const { rows } = await pool.query(`WITH events AS (
                SELECT 'log-' || l.id::text AS id, l.actor_id, l.actor_role,
                    COALESCE(NULLIF(BTRIM(CONCAT_WS(' ', actor.first_name, actor.last_name)), ''),
                        CASE WHEN l.actor_role='system' THEN 'System' ELSE 'Former Account' END) AS actor_name,
                    l.action, l.details, l.created_at,
                    target.user_id AS target_id,
                    NULLIF(BTRIM(CONCAT_WS(' ', target.first_name, target.last_name)), '') AS target_name,
                    target.email AS target_email, target.role AS target_role, target.is_active AS target_is_active
                FROM (SELECT * FROM activity_logs ORDER BY created_at DESC, id DESC LIMIT $1) l
                LEFT JOIN users actor ON actor.user_id=l.actor_id
                LEFT JOIN users target ON target.user_id::text=COALESCE(l.details->>'account_id', l.details->>'user_id')
                    OR (l.action='student_registered' AND target.student_number=l.details->>'student_number')
                    OR (l.action='super_admin_bootstrapped' AND target.email=l.details->>'email')
                UNION ALL
                SELECT 'registration-' || account.user_id::text, account.created_by,
                    COALESCE(creator.role, 'system'),
                    COALESCE(NULLIF(BTRIM(CONCAT_WS(' ', creator.first_name, creator.last_name)), ''), 'System'),
                    'account_registered', jsonb_build_object('target_role', account.role), account.created_at,
                    account.user_id, NULLIF(BTRIM(CONCAT_WS(' ', account.first_name, account.last_name)), ''),
                    account.email, account.role, account.is_active
                FROM users account
                LEFT JOIN users creator ON creator.user_id=account.created_by
                WHERE NOT EXISTS (
                    SELECT 1 FROM activity_logs logged
                    WHERE (account.role='student' AND logged.action='student_registered'
                            AND logged.details->>'student_number'=account.student_number)
                       OR (account.role='admin' AND logged.action='admin_created'
                            AND logged.details->>'user_id'=account.user_id::text)
                       OR (account.role='super_admin' AND logged.action='super_admin_bootstrapped'
                            AND (logged.details->>'user_id'=account.user_id::text OR logged.details->>'email'=account.email))
                )
            )
            SELECT id, actor_id, actor_role, actor_name, action, details, created_at,
                target_id, target_name, target_email, target_role, target_is_active
            FROM events ORDER BY created_at DESC, id DESC LIMIT $1`, [Number(requestedLimit)]);

            const categories = {
                student_registered: 'account_registration', account_registered: 'account_registration',
                super_admin_bootstrapped: 'account_registration', admin_created: 'administrative',
                account_status_updated: 'administrative', schedule_created: 'administrative',
                appointment_booked: 'appointment', appointment_status_updated: 'appointment',
                appointment_cancelled: 'appointment', appointment_rescheduled: 'appointment',
                consultation_saved: 'patient_record'
            };
            const formatted = rows.map(row => {
                const details = row.details && typeof row.details === 'object' && !Array.isArray(row.details) ? row.details : {};
                const targetLabel = row.target_name || row.target_email || details.email || 'Account';
                const appointment = details.appointment_id ? ` (#${details.appointment_id})` : '';
                let description;
                switch (row.action) {
                    case 'student_registered': description = `Student account registered: ${targetLabel}`; break;
                    case 'account_registered': description = `${row.target_role || 'Account'} account registered: ${targetLabel}`; break;
                    case 'admin_created': description = `Clinic staff account created: ${targetLabel}`; break;
                    case 'super_admin_bootstrapped': description = `Super Admin account created: ${targetLabel}`; break;
                    case 'account_status_updated': description = `Account ${details.account_status === 'active' ? 'activated' : details.account_status === 'inactive' ? 'deactivated' : 'status updated'}: ${targetLabel}`; break;
                    case 'appointment_booked': description = `Appointment booked${appointment}`; break;
                    case 'appointment_status_updated': description = `Appointment status changed to ${details.status || 'updated'}${appointment}`; break;
                    case 'appointment_cancelled': description = `Appointment cancelled${appointment}`; break;
                    case 'appointment_rescheduled': description = `Appointment rescheduled${appointment}`; break;
                    case 'consultation_saved': description = `Patient record saved${appointment}`; break;
                    case 'schedule_created': description = 'Staff schedule created'; break;
                    case 'login': description = 'Account signed in'; break;
                    default: description = row.action.replace(/_/g, ' ');
                }
                const safeRow = { ...row };
                delete safeRow.details;
                return {
                    ...safeRow,
                    target_status: row.target_is_active === null ? null : row.target_is_active ? 'active' : 'inactive',
                    category: categories[row.action] || 'system',
                    description
                };
            });
            res.json(formatted);
        } catch (error) {
            handleError(res, 'Fetching Super Admin activity logs', error);
        }
    }
);

const processAppointmentAutomations = async () => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const lock = await client.query("SELECT pg_try_advisory_xact_lock(hashtext('ccars-appointment-automation'), 1) AS acquired");
        if (!lock.rows[0].acquired) {
            await client.query('ROLLBACK');
            return;
        }
        const policyResult = await client.query('SELECT * FROM clinic_appointment_policy WHERE id=1 FOR SHARE');
        const policy = policyResult.rows[0];
        if (policy?.pending_expiration_minutes) {
            const pending = await client.query(
                `SELECT id, user_id, status, appointment_type_id, appointment_date, appointment_time
                 FROM appointments WHERE status='pending'
                   AND created_at <= CURRENT_TIMESTAMP::timestamp - ($1::int * INTERVAL '1 minute')
                 ORDER BY created_at, id LIMIT 100 FOR UPDATE SKIP LOCKED`, [policy.pending_expiration_minutes]
            );
            for (const appointment of pending.rows) {
                const { rows } = await client.query(
                    `UPDATE appointments SET status='cancelled', updated_at=CURRENT_TIMESTAMP WHERE id=$1 RETURNING *`, [appointment.id]
                );
                await recordAppointmentEvent(client, { appointmentId: appointment.id, previousStatus: 'pending', newStatus: 'cancelled',
                    actorRole: 'system', reason: 'Pending request expired under clinic policy' });
                if (appointment.user_id) await createNotification(client, {
                    userId: appointment.user_id, appointmentId: appointment.id, type: 'appointment_request_expired',
                    title: 'Appointment request expired', message: 'Your pending request expired under the clinic appointment policy. You may submit a new request.',
                    dedupeKey: `appointment:${appointment.id}:expired:user:${appointment.user_id}`
                });
                await notifyWaitlistForReleasedSlot(client, rows[0]);
                await removeFromWaitingQueue(client, { appointmentId: appointment.id, actorRole: 'system', reason: 'Pending appointment expired' });
            }
        }
        if (policy?.reminder_offsets_minutes?.length && policy.clinic_timezone) {
            const due = await client.query(
                `SELECT a.id, a.user_id, a.appointment_date::text AS appointment_date,
                        a.appointment_time::text AS appointment_time, a.status,
                        t.name AS type_name, t.description AS type_description,
                        staff.first_name, staff.last_name,
                        COALESCE(ack.required_documents_snapshot, policy.required_documents, '[]'::jsonb) AS required_documents,
                        offsets.minutes
                 FROM appointments a JOIN appointment_types t ON t.id=a.appointment_type_id
                 LEFT JOIN staff_schedules ss ON ss.id=a.schedule_id LEFT JOIN users staff ON staff.user_id=ss.user_id
                 LEFT JOIN appointment_consent_acknowledgments ack ON ack.appointment_id=a.id
                 LEFT JOIN clinic_appointment_consent_policy policy ON policy.id=1
                 CROSS JOIN unnest($1::smallint[]) AS offsets(minutes)
                 WHERE a.status='confirmed' AND a.user_id IS NOT NULL
                   AND (((a.appointment_date+a.appointment_time) AT TIME ZONE $2)
                        - make_interval(mins=>offsets.minutes)) <= CURRENT_TIMESTAMP
                   AND (((a.appointment_date+a.appointment_time) AT TIME ZONE $2)
                        - make_interval(mins=>offsets.minutes)) > CURRENT_TIMESTAMP - INTERVAL '7 days'
                 ORDER BY a.id, offsets.minutes`, [policy.reminder_offsets_minutes, policy.clinic_timezone]
            );
            for (const appointment of due.rows) {
                const reminder = buildBookingNotification({ appointment,
                    appointmentType: { name: appointment.type_name, description: appointment.type_description },
                    staff: appointment, requiredDocuments: appointment.required_documents || [] });
                await createNotification(client, {
                    userId: appointment.user_id, appointmentId: appointment.id, type: 'appointment_reminder',
                    title: 'Appointment reminder', message: `Reminder. ${reminder.message}`,
                    dedupeKey: `appointment:${appointment.id}:reminder:${appointment.minutes}:user:${appointment.user_id}`
                });
            }
        }
        await client.query('COMMIT');
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        console.error('Appointment automation failed:', error.message);
    } finally { client.release(); }
};

const processNotificationEmailOutbox = async () => {
    if (!isNotificationEmailEnabled()) return;
    const { rows } = await pool.query(
        `WITH ready AS (
            SELECT id FROM notification_email_outbox
            WHERE sent_at IS NULL AND attempts < 10 AND available_at <= CURRENT_TIMESTAMP
              AND (locked_until IS NULL OR locked_until < CURRENT_TIMESTAMP)
            ORDER BY available_at, id LIMIT 20 FOR UPDATE SKIP LOCKED
         )
         UPDATE notification_email_outbox outbox
         SET locked_until=CURRENT_TIMESTAMP + INTERVAL '2 minutes'
         FROM ready WHERE outbox.id=ready.id
         RETURNING outbox.id, outbox.recipient_email, outbox.subject, outbox.body, outbox.attempts`
    );
    for (const email of rows) {
        try {
            await sendNotificationEmail({ to: email.recipient_email, subject: email.subject, text: email.body });
            await pool.query('UPDATE notification_email_outbox SET sent_at=CURRENT_TIMESTAMP, locked_until=NULL, last_error=NULL WHERE id=$1', [email.id]);
        } catch (error) {
            const attempts = email.attempts + 1;
            const delayMinutes = Math.min(1440, 2 ** Math.min(attempts, 10));
            await pool.query(
                `UPDATE notification_email_outbox SET attempts=$2, available_at=CURRENT_TIMESTAMP + ($3::int * INTERVAL '1 minute'),
                    locked_until=NULL, last_error=$4 WHERE id=$1`,
                [email.id, attempts, delayMinutes, String(error.message || 'SMTP delivery failed').slice(0, 500)]
            );
        }
    }
};

// JSON 404 for unmatched API routes (instead of Express's HTML error page,
// which breaks frontend response.json() handling and hides the real URL).
app.use('/api', (req, res) => {
    res.status(404).json({ error: 'API endpoint not found' });
});

// ========================================
// START SERVER
// ========================================

const waitForDatabase = async () => {
    const maxAttempts = Number(process.env.DB_CONNECT_RETRIES) || 5;
    let lastError;

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        try {
            await pool.query('SELECT 1');
            return;
        } catch (error) {
            lastError = error;
            if (attempt < maxAttempts) {
                const delayMs = Math.min(1000 * 2 ** (attempt - 1), 10000);
                console.error(
                    `PostgreSQL connection attempt ${attempt}/${maxAttempts} failed (${error.message}); retrying in ${delayMs}ms...`
                );
                await new Promise(resolve => setTimeout(resolve, delayMs));
            }
        }
    }

    throw lastError;
};

try {
    await waitForDatabase();

    console.log(
        `PostgreSQL connection successful: ${hasDatabaseUrl ? '(DATABASE_URL)' : `${process.env.DB_HOST}:${process.env.DB_PORT || 5432}/${process.env.DB_NAME}`}`
    );

    if (process.env.NOTIFICATION_EMAIL_ENABLED === 'true' && !isNotificationEmailEnabled()) {
        console.error('Notification email is enabled but SMTP settings are incomplete; queued appointment emails will not be created.');
    }

    const automationTimer = setInterval(() => { void processAppointmentAutomations(); }, 60_000);
    automationTimer.unref();
    const notificationEmailTimer = setInterval(() => { void processNotificationEmailOutbox().catch(error => console.error('Notification email delivery failed:', error.message)); }, 30_000);
    notificationEmailTimer.unref();
    void processAppointmentAutomations();
    void processNotificationEmailOutbox();

    // Bind explicitly to 0.0.0.0 (Render requires this; HOST overrides).
    const server = app.listen(PORT, HOST, () => {
        console.log(`CCARS Backend running on ${HOST}:${PORT}`);
    });

    // Drain HTTP connections and end the pool on SIGTERM/SIGINT (deploys and
    // restarts) instead of dropping in-flight requests.
    const shutdown = (signal) => {
        console.log(`Received ${signal}; shutting down...`);
        const forceExit = setTimeout(() => process.exit(1), 10000);
        forceExit.unref();
        server.close(async () => {
            await pool.end().catch(() => {});
            process.exit(0);
        });
    };
    process.on('SIGTERM', () => shutdown('SIGTERM'));
    process.on('SIGINT', () => shutdown('SIGINT'));
} catch (error) {
    console.error(
        'PostgreSQL connection failed:',
        error.message
    );

    process.exit(1);
}
