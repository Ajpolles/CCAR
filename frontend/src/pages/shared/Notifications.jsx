import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
    Bell, CalendarCheck, CalendarClock, CalendarDays, CheckCircle2, Clock3, FileText, MessageSquare, X, XCircle
} from 'lucide-react';
import { AuthContext } from '../../context/AuthContext';
import { apiFetch } from '../../services/api';
import '../student/Dashboard.css';
import './Notifications.css';

const formatListDateTime = (value) => {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    return date.toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
};

// Screenshot timestamp style: "Today, 10:45 AM" / "Yesterday, 2:15 PM" / "Nov 20, 2026 • 4:30 PM".
const formatRelativeTime = (value) => {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    const time = date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
    const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    const dayDiff = Math.round((startOfDay(new Date()) - startOfDay(date)) / 86400000);
    if (dayDiff === 0) return `Today, ${time}`;
    if (dayDiff === 1) return `Yesterday, ${time}`;
    const day = date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
    return `${day} • ${time}`;
};

const formatLongDate = (value) => {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '—';
    return date.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
};

const formatTime = (value) => {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '—';
    return date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
};

const humanizeType = (type) => {
    const label = String(type || '').replace(/_/g, ' ').trim();
    return label ? label.charAt(0).toUpperCase() + label.slice(1) : 'Notification';
};

// Icon/tint follows the event kind; anything unknown stays on the blue bell/calendar.
const notificationTone = (type) => {
    const value = String(type || '').toLowerCase();
    if (value.includes('information')) return { tone: 'amber', Icon: MessageSquare };
    if (value.includes('cancel') || value.includes('reject') || value.includes('expired') || value.includes('no_show')) return { tone: 'red', Icon: XCircle };
    if (value.includes('record')) return { tone: 'green', Icon: FileText };
    if (value.includes('confirm') || value.includes('approv') || value.includes('complet') || value.includes('finalized') || value.includes('provided')) return { tone: 'green', Icon: CheckCircle2 };
    if (value.includes('remind') || value.includes('waitlist') || value.includes('pending')) return { tone: 'blue', Icon: Clock3 };
    if (value.includes('reschedul') || value.includes('schedule')) return { tone: 'blue', Icon: CalendarClock };
    if (value.includes('appointment') || value.includes('booking') || value.includes('advance')) return { tone: 'blue', Icon: CalendarCheck };
    return { tone: 'blue', Icon: Bell };
};

// Filter tabs from the reference design: appointment-related events vs clinic notices.
const isAppointmentNotification = (notification) => (
    /appointment|booking|schedule|reschedule|waitlist|follow_up|advance|reminder/.test(String(notification.type || '').toLowerCase())
);

// Consultation-record notifications (e.g. record_finalized) point the
// student at My Health Records, not their appointment schedule.
const isRecordNotification = (notification) => (
    /record/.test(String(notification?.type || '').toLowerCase())
);

const recordPathFor = (notification) => (
    notification?.appointment_id != null
        ? `/student/records?appointment_id=${notification.appointment_id}`
        : '/student/records'
);

const FILTERS = [
    { id: 'all', label: 'All' },
    { id: 'unread', label: 'Unread' },
    { id: 'appointments', label: 'Appointments' },
    { id: 'notices', label: 'Clinic Notices' }
];

export default function Notifications() {
    const { user } = useContext(AuthContext);
    const navigate = useNavigate();
    const token = user?.token;
    const [notifications, setNotifications] = useState([]);
    const [unreadCount, setUnreadCount] = useState(0);
    const [offset, setOffset] = useState(0);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const [selected, setSelected] = useState(null);
    const [filter, setFilter] = useState('all');
    const closeButtonRef = useRef(null);
    const lastTriggerRef = useRef(null);
    const pageSize = 20;

    const homePath = user?.role === 'admin' ? '/admin/dashboard'
        : user?.role === 'super_admin' ? '/super-admin/dashboard'
            : '/student/dashboard';
    const appointmentsPath = user?.role === 'admin' ? '/admin/appointments' : '/student/appointments?tab=schedule';

    const loadNotifications = useCallback(async () => {
        setLoading(true);
        setError('');
        try {
            const response = await apiFetch(`/api/notifications?limit=${pageSize}&offset=${offset}`, {
                headers: { Authorization: `Bearer ${token}` }
            });
            const data = await response.json();
            if (!response.ok) throw new Error(data.error || 'Could not load notifications.');
            setNotifications(data.notifications);
            setUnreadCount(data.unread_count);
        } catch (err) {
            setError(err.message || 'Could not load notifications.');
        } finally {
            setLoading(false);
        }
    }, [offset, token]);

    useEffect(() => {
        // Fetch notifications when the page or selected page changes.
        // eslint-disable-next-line react-hooks/set-state-in-effect
        loadNotifications();
    }, [loadNotifications]);

    const markRead = async (notification) => {
        try {
            const response = await apiFetch(`/api/notifications/${notification.id}/read`, {
                method: 'PATCH', headers: { Authorization: `Bearer ${token}` }
            });
            const data = await response.json();
            if (!response.ok) throw new Error(data.error || 'Could not update notification.');
            setNotifications(items => items.map(item => item.id === notification.id ? data.notification : item));
            setUnreadCount(count => Math.max(0, count - (notification.is_read ? 0 : 1)));
            return data.notification;
        } catch (err) {
            setError(err.message || 'Could not update notification.');
            return null;
        }
    };

    const markAllRead = async () => {
        try {
            const response = await apiFetch('/api/notifications/read-all', {
                method: 'PATCH', headers: { Authorization: `Bearer ${token}` }
            });
            const data = await response.json();
            if (!response.ok) throw new Error(data.error || 'Could not mark notifications as read.');
            setNotifications(items => items.map(item => ({ ...item, is_read: true, read_at: item.read_at || new Date().toISOString() })));
            setUnreadCount(0);
            setSelected(current => current ? { ...current, is_read: true, read_at: current.read_at || new Date().toISOString() } : current);
        } catch (err) {
            setError(err.message || 'Could not mark notifications as read.');
        }
    };

    const closeDetails = useCallback(() => {
        setSelected(null);
        // Return focus to the row (or control) that opened the dialog.
        lastTriggerRef.current?.focus?.();
    }, []);

    // Opening a notification marks it read; merely listing/opening the page does not.
    const openNotification = async (notification) => {
        lastTriggerRef.current = document.activeElement;
        setSelected(notification);
        if (!notification.is_read) {
            const updated = await markRead(notification);
            if (updated) setSelected(updated);
        }
    };

    // Modal behaviour: Escape closes, body scroll locks, focus starts on Close.
    useEffect(() => {
        if (!selected) return undefined;
        const onKeyDown = (event) => { if (event.key === 'Escape') closeDetails(); };
        document.addEventListener('keydown', onKeyDown);
        const previousOverflow = document.body.style.overflow;
        document.body.style.overflow = 'hidden';
        closeButtonRef.current?.focus?.();
        return () => {
            document.removeEventListener('keydown', onKeyDown);
            document.body.style.overflow = previousOverflow;
        };
    }, [selected, closeDetails]);

    const changePage = (nextOffset) => {
        setSelected(null);
        setOffset(nextOffset);
    };

    const counts = useMemo(() => ({
        all: notifications.length,
        unread: notifications.filter(item => !item.is_read).length,
        appointments: notifications.filter(isAppointmentNotification).length,
        notices: notifications.filter(item => !isAppointmentNotification(item)).length
    }), [notifications]);

    const visibleNotifications = useMemo(() => notifications.filter((notification) => {
        if (filter === 'unread') return !notification.is_read;
        if (filter === 'appointments') return isAppointmentNotification(notification);
        if (filter === 'notices') return !isAppointmentNotification(notification);
        return true;
    }), [notifications, filter]);

    const selectedTone = selected ? notificationTone(selected.type) : null;
    const totalShown = offset + notifications.length;

    return (
        <main className="dashboard-container ntf-page">
            <section className="ntf-panel" aria-label="Notifications">
                <div className="ntf-panel-head">
                    <span className="ntf-head-icon" aria-hidden="true"><Bell size={19} /></span>
                    <h1>Notifications</h1>
                    <div className="ntf-head-actions">
                        <button type="button" className="ntf-mark-all" onClick={markAllRead} disabled={unreadCount === 0}>
                            Mark all as read
                        </button>
                        <button type="button" className="ntf-panel-close" onClick={() => navigate(homePath)} aria-label="Close notifications">
                            <X size={17} />
                        </button>
                    </div>
                </div>

                <div className="ntf-status-row" aria-label="Notification summary">
                    <span className="ntf-status-pill is-unread"><span className="ntf-status-dot" aria-hidden="true" />{unreadCount} Unread</span>
                    <span className="ntf-status-pill">{totalShown} Total</span>
                </div>

                <div className="ntf-tabs" role="tablist" aria-label="Filter notifications">
                    {FILTERS.map(item => (
                        <button
                            key={item.id}
                            type="button"
                            role="tab"
                            aria-selected={filter === item.id}
                            className={`ntf-tab${filter === item.id ? ' is-active' : ''}`}
                            onClick={() => setFilter(item.id)}
                        >
                            {item.label}{item.id === 'all' || item.id === 'unread' ? ` (${counts[item.id]})` : ''}
                        </button>
                    ))}
                </div>

                <div className="ntf-panel-body">
                    {error && (
                        <div className="ntf-error" role="alert">
                            <span>{error}</span>
                            <button type="button" onClick={loadNotifications} disabled={loading}>Retry</button>
                        </div>
                    )}
                    {loading ? (
                        <div role="status" className="ntf-state">
                            <span className="ntf-spinner" aria-hidden="true" />
                            <p>Loading notifications…</p>
                        </div>
                    ) : visibleNotifications.length === 0 ? (
                        <div className="ntf-state">
                            <span className="ntf-empty-icon" aria-hidden="true"><Bell size={22} /></span>
                            <h2>{filter === 'all' ? 'No notifications yet' : 'Nothing here'}</h2>
                            <p>
                                {filter === 'all'
                                    ? 'Updates from the clinic — appointments, schedules, and reminders — will appear here.'
                                    : 'No notifications match this filter.'}
                            </p>
                        </div>
                    ) : (
                        <ul className="ntf-list">
                            {visibleNotifications.map(notification => {
                                const { tone, Icon } = notificationTone(notification.type);
                                const isRecord = user?.role === 'student' && isRecordNotification(notification);
                                const actionLabel = String(notification.type || '').toLowerCase().includes('information_requested')
                                    ? 'Answer Question'
                                    : isRecord ? 'View record'
                                        : notification.appointment_id != null ? 'View appointment' : null;
                                const actionPath = isRecord ? recordPathFor(notification) : appointmentsPath;
                                return (
                                    <li key={notification.id} className={`ntf-card-item${notification.is_read ? ' is-read' : ' is-unread'}`}>
                                        <button
                                            type="button"
                                            className="ntf-open"
                                            onClick={() => openNotification(notification)}
                                            aria-label={`Open notification: ${notification.title}`}
                                            aria-haspopup="dialog"
                                        >
                                            <span className="ntf-icon-col">
                                                <span className={`ntf-icon ntf-icon-${tone}`} aria-hidden="true"><Icon size={18} /></span>
                                                {!notification.is_read && <span className="ntf-dot" aria-hidden="true" />}
                                            </span>
                                            <span className="ntf-main">
                                                <span className="ntf-title-row">
                                                    <span className="ntf-title">{notification.title}</span>
                                                    {!notification.is_read && <span className="ntf-new">New</span>}
                                                </span>
                                                <span className="ntf-preview">{notification.message}</span>
                                            </span>
                                            <time className="ntf-time" dateTime={notification.created_at}>{formatRelativeTime(notification.created_at)}</time>
                                        </button>
                                        {(actionLabel || !notification.is_read) && (
                                            <span className="ntf-card-actions">
                                                {actionLabel && (
                                                    <button
                                                        type="button"
                                                        className="ntf-action-link"
                                                        onClick={(event) => { event.stopPropagation(); navigate(actionPath); }}
                                                        aria-label={`${actionLabel}: ${notification.title}`}
                                                    >
                                                        {actionLabel} →
                                                    </button>
                                                )}
                                                {!notification.is_read && (
                                                    <button
                                                        type="button"
                                                        className="ntf-mark-read"
                                                        onClick={(event) => { event.stopPropagation(); markRead(notification); }}
                                                        aria-label={`Mark as read: ${notification.title}`}
                                                    >
                                                        Mark as read
                                                    </button>
                                                )}
                                            </span>
                                        )}
                                    </li>
                                );
                            })}
                        </ul>
                    )}
                </div>

                <div className="ntf-panel-footer">
                    <p className="ntf-footer-summary">
                        {unreadCount} unread notification{unreadCount === 1 ? '' : 's'}
                    </p>
                    <div className="ntf-footer-actions">
                        <button type="button" className="ntf-page-btn" disabled={offset === 0 || loading} onClick={() => changePage(Math.max(0, offset - pageSize))}>Newer</button>
                        <button type="button" className="ntf-page-btn" disabled={notifications.length < pageSize || loading} onClick={() => changePage(offset + pageSize)}>Older</button>
                        <button type="button" className="ntf-close-btn" onClick={() => navigate(homePath)}>Close</button>
                    </div>
                </div>
            </section>

            {selected && (
                <div
                    className="ntf-modal-overlay"
                    onClick={event => { if (event.target === event.currentTarget) closeDetails(); }}
                >
                    <div className="ntf-modal" role="dialog" aria-modal="true" aria-labelledby="ntf-detail-title">
                        <div className="ntf-modal-head">
                            <span className="ntf-modal-logo" aria-hidden="true"><selectedTone.Icon size={22} /></span>
                            <h2 id="ntf-detail-title">{selected.title}</h2>
                            <button
                                type="button"
                                className="ntf-modal-close"
                                ref={closeButtonRef}
                                onClick={closeDetails}
                                aria-label="Close notification details"
                            >
                                <X size={18} />
                            </button>
                        </div>
                        <div className="ntf-modal-body">
                            <div className="ntf-chips">
                                <span className={`ntf-chip ntf-chip-status ${selected.is_read ? 'is-read' : 'is-unread'}`}>
                                    {selected.is_read ? 'Read' : 'Unread'}
                                </span>
                                <span className="ntf-chip">{humanizeType(selected.type)}</span>
                                <span className="ntf-chip">Notification #{selected.id}</span>
                                {selected.appointment_id != null && <span className="ntf-chip">Appointment #{selected.appointment_id}</span>}
                            </div>
                            <div className="ntf-info-box">
                                <span><CalendarDays size={17} aria-hidden="true" /> Received {formatLongDate(selected.created_at)}</span>
                                <span><Clock3 size={17} aria-hidden="true" /> {formatTime(selected.created_at)}</span>
                                {selected.is_read && selected.read_at && (
                                    <span><CheckCircle2 size={17} aria-hidden="true" /> Read {formatLongDate(selected.read_at)} at {formatTime(selected.read_at)}</span>
                                )}
                            </div>
                            <div className="ntf-message">
                                <h3>Message</h3>
                                <p>{selected.message}</p>
                            </div>
                            <dl className="ntf-fields">
                                <div><dt>Type</dt><dd>{humanizeType(selected.type)}</dd></div>
                                <div><dt>Status</dt><dd>{selected.is_read ? 'Read' : 'Unread'}</dd></div>
                                <div><dt>Received</dt><dd>{formatListDateTime(selected.created_at)}</dd></div>
                                <div><dt>Read at</dt><dd>{selected.read_at ? formatListDateTime(selected.read_at) : 'Not read yet'}</dd></div>
                                {selected.appointment_id != null && (
                                    <div><dt>Appointment</dt><dd>#{selected.appointment_id}</dd></div>
                                )}
                                <div><dt>Notification ID</dt><dd>#{selected.id}</dd></div>
                            </dl>
                        </div>
                        <div className="ntf-modal-footer">
                            {user?.role === 'student' && isRecordNotification(selected) && (
                                <button
                                    type="button"
                                    className="ntf-mark-read-btn"
                                    onClick={() => navigate(recordPathFor(selected))}
                                >
                                    View record
                                </button>
                            )}
                            {!selected.is_read && (
                                <button
                                    type="button"
                                    className="ntf-mark-read-btn"
                                    onClick={async () => {
                                        const updated = await markRead(selected);
                                        if (updated) setSelected(updated);
                                    }}
                                >
                                    Mark as read
                                </button>
                            )}
                            <button type="button" className="ntf-done-btn" onClick={closeDetails}>Close</button>
                        </div>
                    </div>
                </div>
            )}
        </main>
    );
}
