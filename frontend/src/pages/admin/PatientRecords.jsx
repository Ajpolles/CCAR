import { apiFetch } from '../../services/api';
import { formatStatusLabel } from '../../utils/statusLabel';
import { useEffect, useState, useContext, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { AuthContext } from '../../context/AuthContext';
import {
    Activity, CalendarDays, CheckCircle, Clock, Eye, FileText, HeartPulse, Search, Settings, Users, X
} from 'lucide-react';
import './PatientRecords.css';

const formatTime = (timeString) => {
    if (!timeString) return '—';
    const [hours, minutes] = String(timeString).split(':').map(Number);
    if (Number.isNaN(hours)) return '—';
    const date = new Date();
    date.setHours(hours, minutes || 0, 0, 0);
    return date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
};

const initials = (name) => String(name || '?').split(/\s+/).map(part => part.charAt(0)).slice(0, 2).join('').toUpperCase();

export default function PatientRecords() {
    const { user } = useContext(AuthContext);
    const token = user?.token;
    const navigate = useNavigate();

    const [stats, setStats] = useState({ totalStudents: 0, withRecords: 0, newThisMonth: 0 });
    const [students, setStudents] = useState([]);
    const [filteredStudents, setFilteredStudents] = useState([]);
    const [activities, setActivities] = useState([]);
    const [completedVisits, setCompletedVisits] = useState(0);
    const [ongoingCount, setOngoingCount] = useState(0);
    const [loading, setLoading] = useState(true);
    const [now, setNow] = useState(() => new Date());

    const [searchId, setSearchId] = useState('');
    const [courseFilter, setCourseFilter] = useState('All Courses');
    const [yearFilter, setYearFilter] = useState('All Year Levels');
    const [currentPage, setCurrentPage] = useState(1);

    // Read-only History Modal State
    const [selectedStudent, setSelectedStudent] = useState(null);
    const [studentHistory, setStudentHistory] = useState([]);
    const [isHistoryModalOpen, setIsHistoryModalOpen] = useState(false);
    const [historyLoading, setHistoryLoading] = useState(false);
    const [selectedHistoryAppt, setSelectedHistoryAppt] = useState(null);
    const [patientDocuments, setPatientDocuments] = useState([]);
    const [documentsError, setDocumentsError] = useState('');
    const [uploadingDocument, setUploadingDocument] = useState(false);

    const itemsPerPage = 8;

    useEffect(() => {
        const timer = setInterval(() => setNow(new Date()), 60000);
        return () => clearInterval(timer);
    }, []);

    const fetchRecordsData = useCallback(async () => {
        if (!token) return;
        setLoading(true);
        try {
            const headers = { Authorization: `Bearer ${token}` };
            const [statsRes, studentsRes, activityRes, appointmentsRes] = await Promise.all([
                apiFetch('/api/admin/patient-records/stats', { headers }),
                apiFetch('/api/admin/patient-records/students', { headers }),
                apiFetch('/api/admin/patient-records/activity', { headers }),
                apiFetch('/api/admin/appointments', { headers }).catch(() => null)
            ]);

            if (statsRes?.ok) setStats(await statsRes.json());
            if (studentsRes?.ok) {
                const data = await studentsRes.json();
                setStudents(data);
                setFilteredStudents(data);
            }
            if (activityRes?.ok) setActivities(await activityRes.json());
            if (appointmentsRes?.ok) {
                const rows = await appointmentsRes.json().catch(() => []);
                if (Array.isArray(rows)) {
                    setCompletedVisits(rows.filter(item => String(item.status || '').toLowerCase() === 'completed').length);
                    setOngoingCount(rows.filter(item => String(item.status || '').toLowerCase() === 'in_consultation').length);
                }
            }
        } catch (error) {
            console.error('Failed to fetch data:', error);
        } finally {
            setLoading(false);
        }
    }, [token]);

    useEffect(() => {
        // These requests synchronize the records page with the backend.
        // eslint-disable-next-line react-hooks/set-state-in-effect
        fetchRecordsData();
    }, [fetchRecordsData]);

    const handleSearch = () => {
        let filtered = [...students];
        const q = searchId.trim().toLowerCase();
        if (q) filtered = filtered.filter(s =>
            String(s.student_number ?? '').toLowerCase().includes(q)
            || String(s.full_name ?? '').toLowerCase().includes(q)
            || String(s.contact_number ?? '').toLowerCase().includes(q));
        if (courseFilter !== 'All Courses') filtered = filtered.filter(s => s.course === courseFilter);
        if (yearFilter !== 'All Year Levels') filtered = filtered.filter(s => s.year_level === yearFilter);
        setFilteredStudents(filtered);
        setCurrentPage(1);
    };

    const handleClear = () => {
        setSearchId('');
        setCourseFilter('All Courses');
        setYearFilter('All Year Levels');
        setFilteredStudents(students);
        setCurrentPage(1);
    };

    // Opens Read-Only History Modal
    const handleViewDetails = async (student) => {
        setSelectedStudent(student);
        setSelectedHistoryAppt(null);
        setIsHistoryModalOpen(true);
        setHistoryLoading(true);
        try {
            const headers = { Authorization: `Bearer ${user?.token}` };
            const [res, docsRes] = await Promise.all([
                apiFetch(`/api/admin/patient-records/${student.id}/history`, { headers }),
                apiFetch(`/api/admin/patient-records/${student.id}/documents`, { headers })
            ]);
            setStudentHistory(res.ok ? await res.json() : []);
            setPatientDocuments(docsRes.ok ? await docsRes.json() : []);
            setDocumentsError(docsRes.ok ? '' : (await docsRes.json()).error || 'Patient documents are unavailable.');
        } catch {
            setStudentHistory([]);
            setPatientDocuments([]);
            setDocumentsError('Patient documents are unavailable.');
        } finally {
            setHistoryLoading(false);
        }
    };

    useEffect(() => {
        if (!isHistoryModalOpen && !selectedHistoryAppt) return;
        const onKey = (event) => {
            if (event.key !== 'Escape') return;
            if (selectedHistoryAppt) setSelectedHistoryAppt(null);
            else setIsHistoryModalOpen(false);
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [isHistoryModalOpen, selectedHistoryAppt]);

    // A request that is still pending staff review is not history yet:
    // keep it out of the appointment history and show "No history" instead.
    const visibleHistory = studentHistory.filter(appt => String(appt.status || '').toLowerCase() !== 'pending');

    const uploadPatientDocument = async event => {
        const file = event.target.files?.[0];
        event.target.value = '';
        if (!file || !selectedStudent) return;
        setDocumentsError('');
        setUploadingDocument(true);
        try {
            const response = await apiFetch(`/api/admin/patient-records/${selectedStudent.id}/documents`, {
                method: 'POST',
                headers: { Authorization: `Bearer ${user?.token}`, 'Content-Type': file.type,
                    'X-Document-Name': encodeURIComponent(file.name) },
                body: file
            });
            const data = await response.json();
            if (!response.ok) throw new Error(data.error || 'Could not upload patient document.');
            setPatientDocuments(items => [data, ...items]);
        } catch (error) { setDocumentsError(error.message); }
        finally { setUploadingDocument(false); }
    };

    const downloadPatientDocument = async document => {
        try {
            const response = await apiFetch(`/api/admin/patient-documents/${document.id}/download`, { headers: { Authorization: `Bearer ${user?.token}` } });
            if (!response.ok) throw new Error((await response.json()).error || 'Could not download patient document.');
            const url = URL.createObjectURL(await response.blob());
            const link = window.document.createElement('a');
            link.href = url;
            link.download = document.file_name;
            link.click();
            URL.revokeObjectURL(url);
        } catch (error) { setDocumentsError(error.message); }
    };

    const deletePatientDocument = async document => {
        try {
            const response = await apiFetch(`/api/admin/patient-documents/${document.id}`, {
                method: 'DELETE', headers: { Authorization: `Bearer ${user?.token}` }
            });
            const data = await response.json();
            if (!response.ok) throw new Error(data.error || 'Could not delete patient document.');
            setPatientDocuments(items => items.filter(item => item.id !== document.id));
        } catch (error) { setDocumentsError(error.message); }
    };

    const totalPages = Math.ceil(filteredStudents.length / itemsPerPage);
    const paginatedStudents = filteredStudents.slice((currentPage - 1) * itemsPerPage, currentPage * itemsPerPage);
    const rangeStart = filteredStudents.length ? (currentPage - 1) * itemsPerPage + 1 : 0;
    const rangeEnd = Math.min(currentPage * itemsPerPage, filteredStudents.length);

    const activityIcon = (activity) => {
        const text = String(activity.action_type || activity.action || '').toLowerCase();
        if (text.includes('complet') || text.includes('final')) return <span className="pr-activity-icon pr-activity-icon-green"><CheckCircle size={16} /></span>;
        if (text.includes('cancel') || text.includes('reject')) return <span className="pr-activity-icon pr-activity-icon-red"><Activity size={16} /></span>;
        return <span className="pr-activity-icon"><FileText size={16} /></span>;
    };

    const statCards = [
        { label: 'Total Patients', value: stats.totalStudents, sub: `${stats.newThisMonth || 0} new this month`, icon: <Users size={24} />, bg: '#e8f1fe', color: '#2f54d8' },
        { label: 'With Medical Records', value: stats.withRecords, sub: 'Patients with records on file', icon: <FileText size={24} />, bg: '#e3eefc', color: '#0b4fd6' },
        { label: 'Completed Visits', value: completedVisits, sub: 'Completed appointments', icon: <CheckCircle size={24} />, bg: '#e3eefc', color: '#0b4fd6' },
        { label: 'Ongoing Treatment', value: ongoingCount, sub: 'Currently in consultation', icon: <HeartPulse size={24} />, bg: '#fdeeda', color: '#b45309' }
    ];

    return (
        <div className="patient-records-container">
            <div className="pr-header">
                <div className="pr-title-row">
                    <div className="pr-title-icon"><FileText size={26} /></div>
                    <div>
                        <h1>Patient Records</h1>
                        <p>View and manage patient information and medical history.</p>
                    </div>
                </div>
                <span className="pr-date-badge">
                    <CalendarDays size={16} />
                    {now.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })} · {now.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}
                </span>
            </div>

            <div className="pr-stats">
                {statCards.map(card => (
                    <div key={card.label} className="pr-stat-card">
                        <span className="pr-stat-icon" style={{ background: card.bg, color: card.color }}>{card.icon}</span>
                        <span>
                            <span className="pr-stat-value">{loading ? '…' : card.value}</span>
                            <div className="pr-stat-label">{card.label}</div>
                            <div className="pr-stat-sub">{card.sub}</div>
                        </span>
                    </div>
                ))}
            </div>

            <section className="pr-table-card" aria-label="Patient records">
                <div className="pr-toolbar">
                    <label className="pr-search">
                        <Search size={16} />
                        <input type="text" aria-label="Search by name, ID, or contact" placeholder="Search by name, ID, or contact…" value={searchId} onChange={e => setSearchId(e.target.value)} onKeyDown={e => e.key === 'Enter' && handleSearch()} />
                    </label>
                    <select className="pr-filter-select" aria-label="Filter by course" value={courseFilter} onChange={e => setCourseFilter(e.target.value)}>
                        <option value="All Courses">All Courses</option><option value="BSCS">BSCS</option><option value="BSIT">BSIT</option><option value="BSN">BSN</option><option value="BSCE">BSCE</option><option value="BSBA">BSBA</option><option value="ACT-AD">ACT-AD</option>
                    </select>
                    <select className="pr-filter-select" aria-label="Filter by year level" value={yearFilter} onChange={e => setYearFilter(e.target.value)}>
                        <option value="All Year Levels">All Year Levels</option><option value="1st Year">1st Year</option><option value="2nd Year">2nd Year</option><option value="3rd Year">3rd Year</option><option value="4th Year">4th Year</option>
                    </select>
                    <button type="button" className="pr-btn-primary" onClick={handleSearch}>Search</button>
                    <button type="button" className="pr-btn-secondary" onClick={handleClear}>Clear</button>
                </div>

                <div className="pr-table-wrap">
                    <table className="pr-table">
                        <thead>
                            <tr>
                                <th>Patient ID</th>
                                <th>Name</th>
                                <th>Course / Year</th>
                                <th>Contact Information</th>
                                <th>Last Visit</th>
                                <th>Status</th>
                                <th>Actions</th>
                            </tr>
                        </thead>
                        <tbody>
                            {loading ? (<tr><td colSpan="7" className="pr-empty">Loading students…</td></tr>) : paginatedStudents.length > 0 ? (
                                paginatedStudents.map(student => (
                                    <tr key={student.id}>
                                        <td><strong>{student.student_number || '—'}</strong></td>
                                        <td>
                                            <span className="pr-patient-cell">
                                                <span className="pr-avatar">{initials(student.full_name)}</span>
                                                {student.full_name || '—'}
                                            </span>
                                        </td>
                                        <td>{student.course || '—'} - {student.year_level || '—'}</td>
                                        <td>{student.contact_number || '—'}</td>
                                        <td>{student.last_visit ? new Date(student.last_visit).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : 'No visits'}</td>
                                        <td>
                                            {Number(student.record_count) > 0
                                                ? <span className="pr-status pr-status-active">● With Records ({student.record_count})</span>
                                                : <span className="pr-status pr-status-none">No Records</span>}
                                        </td>
                                        <td>
                                            <button type="button" className="pr-icon-btn" aria-label={`View history for ${student.full_name || 'student'}`} title="View History" onClick={() => handleViewDetails(student)}><Eye size={16} /></button>
                                        </td>
                                    </tr>
                                ))
                            ) : (<tr><td colSpan="7" className="pr-empty">No students found.</td></tr>)}
                        </tbody>
                    </table>
                </div>
                <div className="pr-pagination">
                    <span>Showing {rangeStart}–{rangeEnd} of {filteredStudents.length} patients</span>
                    <div className="pr-page-controls">
                        <button type="button" className="pr-page-btn" aria-label="Previous page" disabled={currentPage <= 1} onClick={() => setCurrentPage(p => Math.max(p - 1, 1))}>&lt;</button>
                        {Array.from({ length: totalPages }, (_, i) => i + 1).slice(0, 7).map(page => (
                            <button type="button" key={page} className={`pr-page-btn${page === currentPage ? ' pr-page-btn-active' : ''}`} onClick={() => setCurrentPage(page)}>{page}</button>
                        ))}
                        {totalPages > 7 && <span>…</span>}
                        <button type="button" className="pr-page-btn" aria-label="Next page" disabled={totalPages === 0 || currentPage >= totalPages} onClick={() => setCurrentPage(p => Math.min(p + 1, totalPages))}>&gt;</button>
                    </div>
                </div>
            </section>

            <div className="pr-bottom-grid">
                <section className="pr-panel" aria-label="Recent activity">
                    <div className="pr-panel-head">
                        <h2><Clock size={18} /> Recent Activity</h2>
                    </div>
                    <div className="pr-activity">
                        {activities.length > 0 ? activities.slice(0, 6).map(activity => (
                            <div key={activity.id} className="pr-activity-row">
                                {activityIcon(activity)}
                                <span>
                                    <strong style={{ textTransform: 'capitalize' }}>{String(activity.action_type || activity.action || 'System Event').replace(/_/g, ' ')}</strong>
                                </span>
                                <span className="pr-activity-time">{activity.created_at ? `${formatTime(String(activity.created_at).slice(11, 19))}` : '—'}</span>
                            </div>
                        )) : (<p className="pr-empty">No recent activity.</p>)}
                    </div>
                </section>

                <section className="pr-panel" aria-label="Quick actions">
                    <div className="pr-panel-head"><h2>Quick Actions</h2></div>
                    <div className="pr-quick-grid">
                        <button type="button" className="pr-quick-tile" onClick={() => navigate('/admin/appointments')}><CalendarDays size={24} /><span>Appointments</span></button>
                        <button type="button" className="pr-quick-tile" onClick={() => navigate('/admin/records')}><Users size={24} /><span>Patient Records</span></button>
                        <button type="button" className="pr-quick-tile" onClick={() => navigate('/admin/clinic-availability')}><Settings size={24} /><span>Clinic Availability</span></button>
                    </div>
                </section>
            </div>

            {/* --- Read-Only Student Medical History Modal --- */}
            {isHistoryModalOpen && (
                <div className="pr-modal-overlay" onClick={event => { if (event.target === event.currentTarget) setIsHistoryModalOpen(false); }}>
                    <div className="pr-modal-content" role="dialog" aria-modal="true" aria-labelledby="patient-history-title">
                        <div className="pr-modal-head">
                            <h2 id="patient-history-title"><FileText size={20} style={{ verticalAlign: -4, marginRight: 8 }} />Student Medical History</h2>
                            <button type="button" className="pr-modal-close" aria-label="Close medical history" onClick={() => setIsHistoryModalOpen(false)}><X size={18} /></button>
                        </div>

                        <div className="pr-subtitle-grid">
                            <div><strong>Name:</strong> {selectedStudent?.full_name || '—'}</div>
                            <div><strong>Student Number:</strong> {selectedStudent?.student_number || '—'}</div>
                            <div><strong>Course / Year:</strong> {selectedStudent?.course} - {selectedStudent?.year_level}</div>
                            <div><strong>Total Recorded Visits:</strong> {visibleHistory.length}</div>
                        </div>

                        <div className="pr-table-wrap">
                            <table className="pr-table" style={{ minWidth: 560 }}>
                                <thead>
                                    <tr>
                                        <th>Visit Date &amp; Time</th>
                                        <th>Reason &amp; Findings</th>
                                        <th>Status</th>
                                        <th>Details</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {historyLoading ? (
                                        <tr><td colSpan="4" className="pr-empty">Loading medical history…</td></tr>
                                    ) : visibleHistory.length > 0 ? (
                                        visibleHistory.map(appt => (
                                            <tr key={appt.id} className="pr-history-row" onClick={() => setSelectedHistoryAppt(appt)}>
                                                <td>
                                                    <div style={{ fontWeight: '600' }}>{appt.appointment_date ? new Date(appt.appointment_date).toLocaleDateString() : '—'}</div>
                                                    <div style={{ fontSize: '0.85em', color: '#8a93b8' }}>{formatTime(appt.appointment_time)}</div>
                                                </td>
                                                <td>
                                                    <div style={{ marginBottom: '6px' }}><strong>Reason:</strong> {appt.reason || '—'}</div>
                                                    {(appt.diagnosis_notes || appt.consultation_notes) ? (
                                                        <div className="pr-history-note">
                                                            {appt.diagnosis_notes && <div><strong>Diagnosis / Findings:</strong> {appt.diagnosis_notes}</div>}
                                                            {appt.consultation_notes && <div><strong>Consultation Notes:</strong> {appt.consultation_notes}</div>}
                                                        </div>
                                                    ) : (
                                                        <div style={{ fontSize: '0.85em', fontStyle: 'italic', color: '#8a93b8' }}>No consultation records documented yet.</div>
                                                    )}
                                                </td>
                                                <td>
                                                    <span className={`status-badge badge-${(appt.status || 'unknown').toLowerCase()}`}>
                                                        {formatStatusLabel(appt.status)}
                                                    </span>
                                                </td>
                                                <td>
                                                    <button type="button" className="pr-view-btn" aria-label={`View appointment details for ${appt.appointment_date || 'visit'}`} onClick={(event) => { event.stopPropagation(); setSelectedHistoryAppt(appt); }}>
                                                        <Eye size={14} /> View details
                                                    </button>
                                                </td>
                                            </tr>
                                        ))
                                    ) : (
                                        <tr><td colSpan="4" className="pr-empty">No history</td></tr>
                                    )}
                                </tbody>
                            </table>
                        </div>
                        <section className="pr-docs" aria-label="Patient documents">
                            <h4>Patient documents</h4>
                            <p>PDF and image documents up to 5 MB are stored with this patient record. Downloads and reads are audited.</p>
                            {documentsError && <p role="alert" style={{ color: '#b91c1c' }}>{documentsError}</p>}
                            <label>Upload document<input type="file" accept="application/pdf,image/png,image/jpeg,image/webp" onChange={uploadPatientDocument} disabled={uploadingDocument} /></label>
                            {uploadingDocument && <p role="status">Uploading document…</p>}
                            {patientDocuments.length ? <ul>{patientDocuments.map(document => <li key={document.id}>
                                <button type="button" onClick={() => downloadPatientDocument(document)}>{document.file_name}</button>
                                <span> · {Math.ceil(document.size_bytes / 1024)} KB · {new Date(document.uploaded_at).toLocaleDateString()}</span>
                                <button type="button" onClick={() => { if (window.confirm(`Delete ${document.file_name}?`)) deletePatientDocument(document); }} style={{ marginLeft: 8 }}>Delete</button>
                            </li>)}</ul> : <p>No patient documents uploaded.</p>}
                        </section>
                    </div>
                </div>
            )}

            {/* --- Appointment History Detail Modal/Card --- */}
            {selectedHistoryAppt && (
                <div className="pr-modal-overlay pr-detail-overlay" onClick={event => { if (event.target === event.currentTarget) setSelectedHistoryAppt(null); }}>
                    <div className="pr-modal-content" role="dialog" aria-modal="true" aria-labelledby="history-detail-title">
                        <div className="pr-modal-head">
                            <h2 id="history-detail-title"><FileText size={20} style={{ verticalAlign: -4, marginRight: 8 }} />Appointment History Details</h2>
                            <button type="button" className="pr-modal-close" aria-label="Close appointment details" onClick={() => setSelectedHistoryAppt(null)}><X size={18} /></button>
                        </div>

                        <div className="pr-subtitle-grid">
                            <div><strong>Patient:</strong> {selectedStudent?.full_name || '—'}</div>
                            <div><strong>Student Number:</strong> {selectedStudent?.student_number || '—'}</div>
                            <div><strong>Course / Year:</strong> {selectedStudent?.course || '—'} - {selectedStudent?.year_level || '—'}</div>
                            <div><strong>Contact:</strong> {selectedStudent?.contact_number || '—'}</div>
                        </div>

                        <dl className="pr-detail-grid">
                            <div><dt>Reference Number</dt><dd>{selectedHistoryAppt.reference_number || `#${selectedHistoryAppt.id}`}</dd></div>
                            <div><dt>Status</dt><dd><span className={`status-badge badge-${(selectedHistoryAppt.status || 'unknown').toLowerCase()}`}>{formatStatusLabel(selectedHistoryAppt.status)}</span></dd></div>
                            <div><dt>Appointment Date</dt><dd>{selectedHistoryAppt.appointment_date ? new Date(selectedHistoryAppt.appointment_date).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }) : '—'}</dd></div>
                            <div><dt>Appointment Time</dt><dd>{formatTime(selectedHistoryAppt.appointment_time)}</dd></div>
                            <div><dt>Appointment Type</dt><dd>{selectedHistoryAppt.appointment_type_name || 'Clinic appointment'}</dd></div>
                            <div><dt>Healthcare Provider</dt><dd>{`${selectedHistoryAppt.admin_first_name || ''} ${selectedHistoryAppt.admin_last_name || ''}`.trim() || '—'}</dd></div>
                            <div><dt>Attendance</dt><dd>{selectedHistoryAppt.attendance_status ? formatStatusLabel(selectedHistoryAppt.attendance_status) : '—'}{selectedHistoryAppt.checked_in_at ? ` · ${new Date(selectedHistoryAppt.checked_in_at).toLocaleString('en-US')}` : ''}</dd></div>
                            <div><dt>Record Status</dt><dd>{selectedHistoryAppt.record_status ? formatStatusLabel(selectedHistoryAppt.record_status) : '—'}</dd></div>
                            <div className="pr-detail-wide"><dt>Reason for Visit</dt><dd>{selectedHistoryAppt.reason || '—'}</dd></div>
                            {selectedHistoryAppt.additional_information?.urgency === 'urgent' && <div className="pr-detail-wide"><dt>Urgency</dt><dd>Urgent concern</dd></div>}
                            {selectedHistoryAppt.chief_complaint && <div className="pr-detail-wide"><dt>Chief Complaint</dt><dd>{selectedHistoryAppt.chief_complaint}</dd></div>}
                            {selectedHistoryAppt.history_of_present_illness && <div className="pr-detail-wide"><dt>History of Present Illness</dt><dd>{selectedHistoryAppt.history_of_present_illness}</dd></div>}
                            {selectedHistoryAppt.relevant_medical_history && <div className="pr-detail-wide"><dt>Relevant Medical History</dt><dd>{selectedHistoryAppt.relevant_medical_history}</dd></div>}
                            {selectedHistoryAppt.vital_signs && typeof selectedHistoryAppt.vital_signs === 'object' && Object.keys(selectedHistoryAppt.vital_signs).length > 0 && (
                                <div className="pr-detail-wide"><dt>Vital Signs</dt><dd>{Object.entries(selectedHistoryAppt.vital_signs).map(([key, value]) => `${formatStatusLabel(key)}: ${value}`).join(' · ')}</dd></div>
                            )}
                            {selectedHistoryAppt.clinical_assessment && <div className="pr-detail-wide"><dt>Clinical Assessment</dt><dd>{selectedHistoryAppt.clinical_assessment}</dd></div>}
                            <div className="pr-detail-wide"><dt>Diagnosis / Findings</dt><dd>{selectedHistoryAppt.diagnosis_notes || selectedHistoryAppt.diagnosis || 'No consultation records documented yet.'}</dd></div>
                            <div className="pr-detail-wide"><dt>Consultation Notes</dt><dd>{selectedHistoryAppt.consultation_notes || '—'}</dd></div>
                            {selectedHistoryAppt.treatment && <div className="pr-detail-wide"><dt>Treatment</dt><dd>{selectedHistoryAppt.treatment}</dd></div>}
                            {selectedHistoryAppt.medication_information && <div className="pr-detail-wide"><dt>Medication Information</dt><dd>{selectedHistoryAppt.medication_information}</dd></div>}
                            {selectedHistoryAppt.instructions && <div className="pr-detail-wide"><dt>Instructions</dt><dd>{selectedHistoryAppt.instructions}</dd></div>}
                            {selectedHistoryAppt.follow_up_recommendation && <div className="pr-detail-wide"><dt>Follow-up Recommendation</dt><dd>{selectedHistoryAppt.follow_up_recommendation}</dd></div>}
                            {selectedHistoryAppt.finalized_at && <div><dt>Finalized At</dt><dd>{new Date(selectedHistoryAppt.finalized_at).toLocaleString('en-US')}</dd></div>}
                            {selectedHistoryAppt.appointment_created_at && <div><dt>Booked At</dt><dd>{new Date(selectedHistoryAppt.appointment_created_at).toLocaleString('en-US')}</dd></div>}
                        </dl>

                        <button type="button" className="pr-btn-secondary" onClick={() => setSelectedHistoryAppt(null)}>Close</button>
                    </div>
                </div>
            )}
        </div>
    );
}
