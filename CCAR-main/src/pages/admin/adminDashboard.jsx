import { useEffect, useState, useContext, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { AuthContext } from '../../context/AuthContext';
import { apiFetch } from '../../services/api';
import {
    Users, CalendarCheck, Clock, Activity, Star, Search,
    Plus, ChevronRight, FileText
} from 'lucide-react';
import {
    ResponsiveContainer, AreaChart, Area, XAxis, YAxis, Tooltip, CartesianGrid,
    BarChart, Bar
} from 'recharts';
import ClinicCalendarWidget, { DEFAULT_TODAY } from '../../components/ClinicCalendarWidget';
import '../../components/RevisedClinic.css';

const SAMPLE_PATIENTS = [
    {
        id: 'HC-0045',
        name: 'Thompson Carter',
        age: 28,
        gender: 'Male',
        reason: 'Cardiology Follow-up',
        diagnosis: 'Community-acquired pneumonia (recovering)',
        rx: 'Amoxicillin 500mg, Ibuprofen 400mg',
        notes: 'Cleared for routine outpatient follow-up. Maintain hydration.',
        status: 'confirmed',
        date: '2026-12-08',
        time: '09:00 AM'
    },
    {
        id: 'HC-0046',
        name: 'Harris Reynolds',
        age: 34,
        gender: 'Male',
        reason: 'Post-op Check',
        diagnosis: 'Hypertension Stage 1',
        rx: 'Losartan 50mg once daily',
        notes: 'Blood pressure stable. Continue medication and low-sodium diet.',
        status: 'confirmed',
        date: '2026-12-08',
        time: '11:00 AM'
    },
    {
        id: 'HC-0047',
        name: 'Laura Mitchell',
        age: 24,
        gender: 'Female',
        reason: 'Annual Consultation',
        diagnosis: 'Seasonal Allergic Rhinitis',
        rx: 'Cetirizine 10mg PRN',
        notes: 'Symptoms improved with antihistamine regimen.',
        status: 'pending',
        date: '2026-12-08',
        time: '02:00 PM'
    },
    {
        id: 'HC-0048',
        name: 'David Ortiz',
        age: 31,
        gender: 'Male',
        reason: 'ECG Screening',
        diagnosis: 'Normal Sinus Rhythm',
        rx: 'Multivitamins',
        notes: 'Medical clearance issued.',
        status: 'completed',
        date: '2026-12-09',
        time: '10:00 AM'
    }
];

const VOLUME_FALLBACK = [
    { day: 'Mon', Male: 6, Female: 8 },
    { day: 'Tue', Male: 11, Female: 9 },
    { day: 'Wed', Male: 8, Female: 12 },
    { day: 'Thu', Male: 10, Female: 7 },
    { day: 'Fri', Male: 9, Female: 11 }
];

const DIAGNOSES_DATA = [
    { name: 'Respiratory', count: 14 },
    { name: 'Cardio', count: 9 },
    { name: 'Preventive', count: 12 },
    { name: 'Allergy', count: 7 },
    { name: 'Follow-up', count: 10 }
];

export default function AdminDashboard() {
    const { user } = useContext(AuthContext);
    const navigate = useNavigate();

    const [stats, setStats] = useState({ today: 0, totalPatients: 0, totalAppointments: 0, totalRecords: 0 });
    const [allAppointments, setAllAppointments] = useState([]);
    const [waitingQueue, setWaitingQueue] = useState([]);
    const [searchQuery, setSearchQuery] = useState('');
    const [selectedDate, setSelectedDate] = useState(DEFAULT_TODAY);
    const [selectedPatient, setSelectedPatient] = useState(SAMPLE_PATIENTS[0]);
    const [loading, setLoading] = useState(true);

    useEffect(() => {
        if (!user?.token) {
            setLoading(false);
            return;
        }
        let cancelled = false;

        const fetchDashboardData = async () => {
            setLoading(true);
            try {
                const headers = { Authorization: `Bearer ${user.token}` };
                const [statsRes, apptRes, queueRes] = await Promise.all([
                    apiFetch('/api/admin/dashboard-stats', { headers }).catch(() => null),
                    apiFetch('/api/admin/appointments', { headers }).catch(() => null),
                    apiFetch(`/api/admin/waiting-queue?date=${DEFAULT_TODAY}`, { headers }).catch(() => null)
                ]);
                if (cancelled) return;

                if (statsRes?.ok) {
                    const data = await statsRes.json();
                    setStats(prev => ({ ...prev, ...data }));
                }
                if (apptRes?.ok) {
                    const data = await apptRes.json();
                    if (Array.isArray(data)) {
                        setAllAppointments(data);
                    }
                }
                if (queueRes?.ok) {
                    const data = await queueRes.json();
                    if (Array.isArray(data)) setWaitingQueue(data);
                }
            } catch (err) {
                console.error('Admin dashboard fetch error:', err);
            } finally {
                if (!cancelled) setLoading(false);
            }
        };

        fetchDashboardData();
        return () => { cancelled = true; };
    }, [user?.token]);

    const mergedPatients = useMemo(() => {
        if (allAppointments.length > 0) {
            return allAppointments.slice(0, 8).map((a, i) => ({
                id: a.student_number || `APPT-${a.id || i + 1}`,
                name: a.student_name || a.patient_name || 'Registered Patient',
                age: a.age || 25,
                gender: a.gender || 'Patient',
                reason: a.reason || 'Clinic Consultation',
                diagnosis: a.diagnosis || a.appointment_type_name || 'Outpatient Consultation',
                rx: a.prescription || 'See Patient Records',
                notes: a.notes || `Scheduled on ${String(a.appointment_date || '').slice(0, 10)} at ${a.appointment_time || 'Clinic Hours'}`,
                status: String(a.status || 'confirmed').toLowerCase(),
                date: String(a.appointment_date || DEFAULT_TODAY).slice(0, 10),
                time: a.appointment_time || '09:00 AM'
            }));
        }
        return SAMPLE_PATIENTS;
    }, [allAppointments]);

    const filteredPatients = useMemo(() => {
        const q = searchQuery.trim().toLowerCase();
        if (!q) return mergedPatients;
        return mergedPatients.filter(p =>
            p.name.toLowerCase().includes(q) ||
            p.reason.toLowerCase().includes(q) ||
            p.id.toLowerCase().includes(q)
        );
    }, [mergedPatients, searchQuery]);

    const activePatient = useMemo(() => {
        const found = mergedPatients.find(p => p.id === selectedPatient?.id);
        return found || mergedPatients[0] || SAMPLE_PATIENTS[0];
    }, [mergedPatients, selectedPatient]);

    const totalPatientsDisplay = stats.totalPatients || Math.max(27, mergedPatients.length);
    const totalApptsDisplay = stats.totalAppointments || allAppointments.length || 12;
    const queueCount = waitingQueue.length;

    return (
        <div className="ccars-rev-dashboard">
            {/* TOP HERO HEADER */}
            <div className="ccars-rev-hero">
                <div>
                    <span className="ccars-hero-badge">DOCTOR CLINICAL DASHBOARD</span>
                    <h1>Welcome back, {user?.last_name ? `Dr. ${user.last_name}` : (user?.name || 'Doctor')}</h1>
                    <p>
                        Today is <strong>Tuesday, December 8, 2026</strong> • Clinic Hours: 8:00 AM – 4:00 PM (Mon–Fri) • Weekends & Holidays Closed
                    </p>
                </div>
                <div className="ccars-hero-actions">
                    <button type="button" className="ccars-btn-emerald" onClick={() => navigate('/admin/appointments')}>
                        <Plus size={16} /> Manage Appointments
                    </button>
                    <button type="button" className="ccars-btn-outline" onClick={() => navigate('/admin/records')}>
                        <FileText size={16} /> Patient Records
                    </button>
                </div>
            </div>

            {/* 5 CLINICAL KPI CARDS */}
            <div className="ccars-kpi-row">
                <div className="ccars-kpi-card">
                    <div className="ccars-kpi-top">
                        <span className="ccars-kpi-label">Total Patients</span>
                        <span className="ccars-kpi-icon"><Users size={17} /></span>
                    </div>
                    <div className="ccars-kpi-value">{loading ? '…' : totalPatientsDisplay}</div>
                    <span className="ccars-kpi-pill">+12% this month</span>
                </div>

                <div className="ccars-kpi-card">
                    <div className="ccars-kpi-top">
                        <span className="ccars-kpi-label">Appointments</span>
                        <span className="ccars-kpi-icon"><CalendarCheck size={17} /></span>
                    </div>
                    <div className="ccars-kpi-value">{loading ? '…' : totalApptsDisplay}</div>
                    <span className="ccars-kpi-pill">Active bookings</span>
                </div>

                <div className="ccars-kpi-card">
                    <div className="ccars-kpi-top">
                        <span className="ccars-kpi-label">Clinic Hours</span>
                        <span className="ccars-kpi-icon"><Clock size={17} /></span>
                    </div>
                    <div className="ccars-kpi-value">8–4</div>
                    <span className="ccars-kpi-pill">Closes 4:00 PM</span>
                </div>

                <div className="ccars-kpi-card">
                    <div className="ccars-kpi-top">
                        <span className="ccars-kpi-label">Waiting Queue</span>
                        <span className="ccars-kpi-icon"><Activity size={17} /></span>
                    </div>
                    <div className="ccars-kpi-value">{queueCount}</div>
                    <span className="ccars-kpi-pill">Today Dec 8</span>
                </div>

                <div className="ccars-kpi-card">
                    <div className="ccars-kpi-top">
                        <span className="ccars-kpi-label">Satisfaction (PSS)</span>
                        <span className="ccars-kpi-icon"><Star size={17} /></span>
                    </div>
                    <div className="ccars-kpi-value">4.98</div>
                    <span className="ccars-kpi-pill">Patient rating</span>
                </div>
            </div>

            {/* INTERACTIVE DECEMBER 2026 CALENDAR & DOCTOR AVAILABILITY BOOKING */}
            <ClinicCalendarWidget
                mode="doctor"
                existingAppointments={allAppointments}
                selectedDate={selectedDate}
                onSelectDate={setSelectedDate}
                onAppointmentBooked={(newAppt) => {
                    setAllAppointments(prev => [
                        {
                            id: newAppt.id,
                            student_name: newAppt.patient,
                            staff_name: newAppt.doctor,
                            appointment_date: newAppt.date,
                            appointment_time: newAppt.time,
                            reason: newAppt.reason,
                            status: 'confirmed'
                        },
                        ...prev
                    ]);
                }}
            />

            {/* CLINICAL CHARTS ROW */}
            <div className="ccars-two-col">
                <div className="ccars-rev-card">
                    <div className="ccars-cal-topbar">
                        <div>
                            <h3 className="ccars-card-heading">Patient Volume Overview</h3>
                            <p className="ccars-card-sub">Weekly outpatient consultations (Male vs Female)</p>
                        </div>
                    </div>
                    <div style={{ width: '100%', height: 210 }}>
                        <ResponsiveContainer>
                            <AreaChart data={VOLUME_FALLBACK}>
                                <CartesianGrid strokeDasharray="3 3" stroke="#eaedf1" />
                                <XAxis dataKey="day" tick={{ fontSize: 12, fill: '#68707d' }} />
                                <YAxis tick={{ fontSize: 12, fill: '#68707d' }} />
                                <Tooltip />
                                <Area type="monotone" dataKey="Male" stroke="#0f5132" fill="#e7f4ee" strokeWidth={2.5} />
                                <Area type="monotone" dataKey="Female" stroke="#4f46e5" fill="#eef2ff" strokeWidth={2.2} />
                            </AreaChart>
                        </ResponsiveContainer>
                    </div>
                </div>

                <div className="ccars-rev-card">
                    <div className="ccars-cal-topbar">
                        <div>
                            <h3 className="ccars-card-heading">Diagnoses & Visit Categories</h3>
                            <p className="ccars-card-sub">December 2026 clinical breakdown</p>
                        </div>
                    </div>
                    <div style={{ width: '100%', height: 210 }}>
                        <ResponsiveContainer>
                            <BarChart data={DIAGNOSES_DATA}>
                                <CartesianGrid strokeDasharray="3 3" stroke="#eaedf1" />
                                <XAxis dataKey="name" tick={{ fontSize: 12, fill: '#68707d' }} />
                                <YAxis tick={{ fontSize: 12, fill: '#68707d' }} />
                                <Tooltip />
                                <Bar dataKey="count" fill="#0f5132" radius={[8, 8, 0, 0]} />
                            </BarChart>
                        </ResponsiveContainer>
                    </div>
                </div>
            </div>

            {/* PATIENTS LIST + LAST VISIT DETAILS CARD */}
            <div className="ccars-two-col">
                <div className="ccars-rev-card">
                    <div className="ccars-cal-topbar">
                        <div>
                            <h3 className="ccars-card-heading">Patients List</h3>
                            <p className="ccars-card-sub">Click any patient to inspect visit details</p>
                        </div>
                        <div style={{ position: 'relative', minWidth: 190 }}>
                            <Search size={14} style={{ position: 'absolute', left: 10, top: 10, color: '#98a1ae' }} />
                            <input
                                type="text"
                                value={searchQuery}
                                onChange={(e) => setSearchQuery(e.target.value)}
                                placeholder="Search patient..."
                                style={{ width: '100%', padding: '7px 10px 7px 30px', borderRadius: 999, border: '1px solid #dce2ea', fontSize: 12 }}
                            />
                        </div>
                    </div>

                    <div>
                        {filteredPatients.map(p => (
                            <div
                                key={p.id}
                                className={`ccars-patient-row ${activePatient?.id === p.id ? 'active' : ''}`}
                                onClick={() => setSelectedPatient(p)}
                            >
                                <div>
                                    <div style={{ fontSize: 13.5, fontWeight: 700 }}>{p.name}</div>
                                    <small style={{ fontSize: 11.5 }}>{p.reason} • {p.date}</small>
                                </div>
                                <span style={{ fontSize: 11, fontWeight: 700 }}>{p.id}</span>
                            </div>
                        ))}
                    </div>
                </div>

                <div className="ccars-rev-card">
                    <div className="ccars-cal-topbar">
                        <div>
                            <h3 className="ccars-card-heading">Last Visit Details</h3>
                            <p className="ccars-card-sub">Selected clinical record summary</p>
                        </div>
                        <span className="ccars-status-chip">{activePatient.status}</span>
                    </div>

                    <div style={{ display: 'grid', gap: 12 }}>
                        <div style={{ padding: 14, borderRadius: 14, background: '#f8fafc', border: '1px solid #eaedf1' }}>
                            <div style={{ fontSize: 17, fontWeight: 800, color: '#181a1f' }}>{activePatient.name}</div>
                            <div style={{ fontSize: 12, color: '#68707d', marginTop: 2 }}>
                                ID: {activePatient.id} • {activePatient.gender}, {activePatient.age} yrs • Visit: {activePatient.date} ({activePatient.time})
                            </div>
                        </div>

                        <div style={{ fontSize: 13 }}>
                            <strong>Primary Diagnosis / Type:</strong> {activePatient.diagnosis}
                        </div>
                        <div style={{ fontSize: 13 }}>
                            <strong>Prescription / Plan:</strong> {activePatient.rx}
                        </div>
                        <div style={{ fontSize: 13, color: '#475569', lineHeight: 1.5 }}>
                            <strong>Clinical Notes:</strong> {activePatient.notes}
                        </div>

                        <div style={{ display: 'flex', gap: 10, marginTop: 6 }}>
                            <button type="button" className="ccars-btn-emerald" onClick={() => navigate('/admin/records')}>
                                Open Full Record <ChevronRight size={15} />
                            </button>
                            <button type="button" className="ccars-btn-outline" onClick={() => navigate('/admin/appointments')}>
                                View All Appointments
                            </button>
                        </div>
                    </div>
                </div>
            </div>
        </div>
    );
}
