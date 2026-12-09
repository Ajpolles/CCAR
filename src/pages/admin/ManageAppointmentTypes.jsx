import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { AuthContext } from '../../context/AuthContext';
import { apiFetch } from '../../services/api';
import { BarChart3, CalendarDays, Clock, Eye, FileText, Pencil, Plus, Power, Search, Settings, Stethoscope, X } from 'lucide-react';
import './AppointmentTypes.css';

const initialForm = { name: '', description: '', duration_minutes: 30, capacity_per_slot: 1, requires_approval: true };

export default function ManageAppointmentTypes() {
    const { user } = useContext(AuthContext);
    const navigate = useNavigate();
    const [types, setTypes] = useState([]);
    const [form, setForm] = useState(initialForm);
    const [error, setError] = useState('');
    const [message, setMessage] = useState('');
    const [saving, setSaving] = useState(false);
    const [editingId, setEditingId] = useState(null);
    const [search, setSearch] = useState('');
    const [statusFilter, setStatusFilter] = useState('all');
    const [currentPage, setCurrentPage] = useState(1);
    const [viewType, setViewType] = useState(null);
    // Not edited on this page; retained verbatim so editing a type never wipes backend-enforced settings.
    const [preservedSettings, setPreservedSettings] = useState({ required_information: [], scheduling_restrictions: {} });
    const [now, setNow] = useState(() => Date.now());
    const formRef = useRef(null);

    const itemsPerPage = 5;

    useEffect(() => {
        const timer = setInterval(() => setNow(Date.now()), 60000);
        return () => clearInterval(timer);
    }, []);

    const loadTypes = useCallback(async () => {
        const response = await apiFetch('/api/admin/appointment-types', { headers: { Authorization: `Bearer ${user?.token}` } });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || 'Could not load appointment types.');
        setTypes(Array.isArray(data) ? data : []);
    }, [user?.token]);

    useEffect(() => {
        let active = true;
        Promise.resolve().then(loadTypes).catch(reason => {
            if (active) setError(reason.message || 'Could not load appointment types.');
        });
        return () => { active = false; };
    }, [loadTypes]);

    const saveType = async event => {
        event.preventDefault();
        setSaving(true);
        setError('');
        setMessage('');
        try {
            const response = await apiFetch(editingId ? `/api/admin/appointment-types/${editingId}` : '/api/admin/appointment-types', {
                method: editingId ? 'PUT' : 'POST',
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${user?.token}` },
                body: JSON.stringify({
                    ...form,
                    duration_minutes: Number(form.duration_minutes),
                    capacity_per_slot: Number(form.capacity_per_slot),
                    required_information: preservedSettings.required_information,
                    scheduling_restrictions: preservedSettings.scheduling_restrictions
                })
            });
            const data = await response.json();
            if (!response.ok) throw new Error(data.error || 'Could not save appointment type.');
            setForm(initialForm);
            setPreservedSettings({ required_information: [], scheduling_restrictions: {} });
            setEditingId(null);
            setMessage(editingId ? 'Appointment type updated.' : 'Appointment type created inactive. Review it before making it bookable.');
            await loadTypes();
        } catch (reason) {
            setError(reason.message || 'Could not save appointment type.');
        } finally {
            setSaving(false);
        }
    };

    const editType = type => {
        setEditingId(type.id);
        setViewType(null);
        setForm({
            name: type.name,
            description: type.description || '',
            duration_minutes: type.duration_minutes,
            capacity_per_slot: type.capacity_per_slot,
            requires_approval: type.requires_approval
        });
        setPreservedSettings({
            required_information: type.required_information || [],
            scheduling_restrictions: type.scheduling_restrictions || {}
        });
        setError('');
        setMessage('');
        formRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    };

    const toggleType = async type => {
        setError('');
        setMessage('');
        try {
            const response = await apiFetch(`/api/admin/appointment-types/${type.id}`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${user?.token}` },
                body: JSON.stringify({ is_active: !type.is_active })
            });
            const data = await response.json();
            if (!response.ok) throw new Error(data.error || 'Could not update appointment type.');
            await loadTypes();
        } catch (reason) {
            setError(reason.message || 'Could not update appointment type.');
        }
    };

    const filteredTypes = useMemo(() => {
        const q = search.trim().toLowerCase();
        return types.filter(type => {
            const matchesSearch = !q || `${type.name} ${type.description || ''}`.toLowerCase().includes(q);
            const matchesStatus = statusFilter === 'all' || (statusFilter === 'active' ? type.is_active : !type.is_active);
            return matchesSearch && matchesStatus;
        });
    }, [types, search, statusFilter]);

    const totalPages = Math.max(1, Math.ceil(filteredTypes.length / itemsPerPage));
    const safePage = Math.min(currentPage, totalPages);
    const pageRows = filteredTypes.slice((safePage - 1) * itemsPerPage, safePage * itemsPerPage);
    const rangeStart = filteredTypes.length ? (safePage - 1) * itemsPerPage + 1 : 0;
    const rangeEnd = Math.min(safePage * itemsPerPage, filteredTypes.length);
    const typeCode = (id) => `AT-${String(id).padStart(3, '0')}`;

    return (
        <div className="dashboard-container at-page">
            <div className="at-header">
                <div className="at-title-row">
                    <div className="at-title-icon"><Stethoscope size={26} /></div>
                    <div>
                        <h1>Appointment Type</h1>
                        <p>Manage and organize appointment types for consultations.</p>
                    </div>
                </div>
                <span className="staff-date-badge">
                    <CalendarDays size={16} />
                    {new Date(now).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })} · {new Date(now).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}
                </span>
            </div>

            {error && <p className="alert alert-error" role="alert">{error}</p>}
            {message && <p className="alert alert-success" role="status">{message}</p>}

            <section className="at-card" ref={formRef} aria-label={editingId ? 'Edit appointment type' : 'Add appointment type'}>
                <h2 className="at-section-title"><Plus size={19} /> {editingId ? 'Edit Appointment Type' : 'Add Appointment Type'}</h2>
                <form className="at-add-form" onSubmit={saveType}>
                    <div className="at-add-row">
                        <div className="at-field">
                            <label htmlFor="type-name">Type Name *</label>
                            <input id="type-name" required maxLength={120} placeholder="e.g. Consultation, Follow-up, Check-up" value={form.name} onChange={event => setForm({ ...form, name: event.target.value })} />
                        </div>
                        <div className="at-field">
                            <label htmlFor="type-description">Description (Optional)</label>
                            <input id="type-description" maxLength={1000} placeholder="Brief description…" value={form.description} onChange={event => setForm({ ...form, description: event.target.value })} />
                        </div>
                        <div className="at-field at-field-narrow">
                            <label htmlFor="type-duration">Duration (minutes)</label>
                            <input id="type-duration" type="number" min="5" max="480" required value={form.duration_minutes} onChange={event => setForm({ ...form, duration_minutes: event.target.value })} />
                        </div>
                        <div className="at-field at-field-narrow">
                            <label htmlFor="type-capacity">Capacity per slot</label>
                            <input id="type-capacity" type="number" min="1" max="100" required value={form.capacity_per_slot} onChange={event => setForm({ ...form, capacity_per_slot: event.target.value })} />
                        </div>
                        <div className="at-approval-field">
                            <span className="at-field-label-wrapped" aria-hidden="true">Approval</span>
                            <label className="at-approval">
                                <input type="checkbox" checked={form.requires_approval} onChange={event => setForm({ ...form, requires_approval: event.target.checked })} /> Requires staff approval
                            </label>
                        </div>
                        <button type="submit" className="at-add-btn" disabled={saving}>
                            <Plus size={18} /> {saving ? 'Saving…' : editingId ? 'Save Changes' : 'Add Type'}
                        </button>
                        {editingId && <button type="button" className="pr-btn-secondary at-cancel-btn" disabled={saving} onClick={() => { setEditingId(null); setForm(initialForm); setPreservedSettings({ required_information: [], scheduling_restrictions: {} }); }}>Cancel edit</button>}
                    </div>
                </form>
            </section>

            <section className="at-card" aria-labelledby="appointment-types-list-title">
                <div className="staff-panel-head">
                    <h2 id="appointment-types-list-title" className="at-section-title"><CalendarDays size={19} /> Appointment Types</h2>
                    <span style={{ display: 'inline-flex', gap: 8, flexWrap: 'wrap' }}>
                        <label className="at-search" style={{ flex: '1 1 200px' }}>
                            <Search size={16} />
                            <input aria-label="Search appointment types" placeholder="Search types…" value={search} onChange={event => { setSearch(event.target.value); setCurrentPage(1); }} />
                        </label>
                        <select className="at-filter-select" aria-label="Filter by status" value={statusFilter} onChange={event => { setStatusFilter(event.target.value); setCurrentPage(1); }}>
                            <option value="all">All Status</option>
                            <option value="active">Active</option>
                            <option value="inactive">Inactive</option>
                        </select>
                    </span>
                </div>
                <div className="at-table-wrap">
                    <table className="at-table">
                        <thead><tr><th>ID</th><th>Type Name</th><th>Description</th><th>Status</th><th>Actions</th></tr></thead>
                        <tbody>
                            {pageRows.length === 0 ? <tr><td colSpan="5" className="pr-empty">No appointment types found.</td></tr> : pageRows.map(type => (
                                <tr key={type.id}>
                                    <td>{typeCode(type.id)}</td>
                                    <td>
                                        <span className="at-type-name">{type.name}</span>
                                        <div className="at-type-sub">{type.duration_minutes} min · Capacity {type.capacity_per_slot} · {type.requires_approval ? 'Approval required' : 'Auto-confirm'}</div>
                                    </td>
                                    <td>{type.description || 'No description'}</td>
                                    <td>{type.is_active ? <span className="at-status at-status-active">● Active</span> : <span className="at-status at-status-inactive">● Inactive</span>}</td>
                                    <td>
                                        <span className="at-actions">
                                            <button type="button" className="at-icon-btn" aria-label={`View ${type.name}`} title="View" onClick={() => setViewType(type)}><Eye size={16} /></button>
                                            <button type="button" className="at-icon-btn" aria-label={`Edit ${type.name}`} title="Edit" onClick={() => editType(type)}><Pencil size={16} /></button>
                                            <button type="button" className="at-icon-btn" aria-label={type.is_active ? `Deactivate ${type.name}` : `Activate ${type.name}`} title={type.is_active ? 'Deactivate (hide from booking)' : 'Activate (bookable)'} onClick={() => toggleType(type)}><Power size={16} /></button>
                                        </span>
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
                <div className="at-pagination">
                    <span>Showing {rangeStart}–{rangeEnd} of {filteredTypes.length} appointment types</span>
                    <span className="at-page-controls">
                        <button type="button" className="at-page-btn" aria-label="Previous page" disabled={safePage <= 1} onClick={() => setCurrentPage(p => Math.max(p - 1, 1))}>&lt;</button>
                        {Array.from({ length: totalPages }, (_, i) => i + 1).slice(0, 7).map(page => (
                            <button type="button" key={page} className={`at-page-btn${page === safePage ? ' at-page-btn-active' : ''}`} onClick={() => setCurrentPage(page)}>{page}</button>
                        ))}
                        {totalPages > 7 && <span>…</span>}
                        <button type="button" className="at-page-btn" aria-label="Next page" disabled={safePage >= totalPages} onClick={() => setCurrentPage(p => Math.min(p + 1, totalPages))}>&gt;</button>
                    </span>
                </div>
            </section>

            <div className="at-bottom-grid">
                <section className="at-card" aria-label="Quick actions">
                    <h2 className="at-section-title">Quick Actions</h2>
                    <div className="at-quick-grid">
                        <button type="button" className="at-quick-tile" onClick={() => navigate('/admin/appointments')}><CalendarDays size={24} /><span>View Appointments</span></button>
                        <button type="button" className="at-quick-tile" onClick={() => navigate('/admin/reports')}><BarChart3 size={24} /><span>View Reports</span></button>
                        <button type="button" className="at-quick-tile" onClick={() => navigate('/admin/clinic-availability')}><Settings size={24} /><span>Manage Settings</span></button>
                    </div>
                </section>
                <section className="at-card at-notes" aria-label="Notes">
                    <h2 className="at-section-title"><FileText size={19} /> Notes</h2>
                    <p><Clock size={16} /> Appointment types help you categorize and manage different consultation services. Inactive types are hidden from student booking; existing appointments keep their history.</p>
                </section>
            </div>

            {viewType && (
                <div className="at-modal-overlay" onClick={event => { if (event.target === event.currentTarget) setViewType(null); }}>
                    <div className="at-modal" role="dialog" aria-modal="true" aria-labelledby="view-type-title">
                        <div className="at-modal-head">
                            <h2 id="view-type-title" style={{ margin: 0, fontSize: '1.15rem' }}>{viewType.name}</h2>
                            <button type="button" className="at-modal-close" aria-label="Close appointment type details" onClick={() => setViewType(null)}><X size={18} /></button>
                        </div>
                        <dl className="at-fields">
                            <div><dt>ID</dt><dd>{typeCode(viewType.id)}</dd></div>
                            <div><dt>Status</dt><dd>{viewType.is_active ? 'Active' : 'Inactive'}</dd></div>
                            <div><dt>Description</dt><dd>{viewType.description || 'No description'}</dd></div>
                            <div><dt>Duration</dt><dd>{viewType.duration_minutes} minutes</dd></div>
                            <div><dt>Capacity per slot</dt><dd>{viewType.capacity_per_slot}</dd></div>
                            <div><dt>Approval</dt><dd>{viewType.requires_approval ? 'Staff approval required' : 'Auto-confirm'}</dd></div>
                        </dl>
                        <div className="at-modal-actions">
                            <button type="button" className="at-add-btn" onClick={() => editType(viewType)}>Edit Type</button>
                            <button type="button" className="pr-btn-secondary" onClick={() => setViewType(null)}>Close</button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
}
