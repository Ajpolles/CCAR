import { useState } from 'react';
import { Star } from 'lucide-react';
import '../../components/RevisedClinic.css';

export default function Reviews() {
    const [doctor, setDoctor] = useState('Dr. Michael Reynolds — Cardiologist');
    const [rating, setRating] = useState(5);
    const [comment, setComment] = useState('');
    const [reviews, setReviews] = useState([
        {
            id: 1,
            doctor: 'Dr. Michael Reynolds — Cardiologist',
            rating: 5,
            comment: 'Very thorough consultation and smooth appointment booking experience.',
            date: 'Dec 2, 2026'
        }
    ]);

    const handleSubmit = (e) => {
        e.preventDefault();
        if (!comment.trim()) return;
        setReviews(prev => [
            { id: Date.now(), doctor, rating: Number(rating), comment: comment.trim(), date: 'Dec 8, 2026' },
            ...prev
        ]);
        setComment('');
    };

    return (
        <div className="ccars-rev-dashboard">
            <div className="ccars-rev-hero">
                <div>
                    <span className="ccars-hero-badge">PATIENT FEEDBACK</span>
                    <h1>Doctor & Clinic Reviews</h1>
                    <p>Share your experience with our physicians and clinic services.</p>
                </div>
            </div>

            <div className="ccars-two-col">
                <section className="ccars-rev-card">
                    <h3 className="ccars-card-heading" style={{ marginBottom: 14 }}>
                        <Star size={18} color="#d97706" /> Submit a Review
                    </h3>
                    <form onSubmit={handleSubmit} className="ccars-booking-form">
                        <div className="ccars-form-field">
                            <label>Attending Physician</label>
                            <select value={doctor} onChange={e => setDoctor(e.target.value)}>
                                <option>Dr. Michael Reynolds — Cardiologist</option>
                                <option>Dr. Elena Santos — General Medicine</option>
                                <option>Dr. David Patel — Internal Medicine</option>
                            </select>
                        </div>
                        <div className="ccars-form-field">
                            <label>Rating</label>
                            <select value={rating} onChange={e => setRating(e.target.value)}>
                                <option value={5}>★★★★★ (5/5 — Excellent)</option>
                                <option value={4}>★★★★☆ (4/5 — Very Good)</option>
                                <option value={3}>★★★☆☆ (3/5 — Good)</option>
                                <option value={2}>★★☆☆☆ (2/5 — Fair)</option>
                                <option value={1}>★☆☆☆☆ (1/5 — Needs Improvement)</option>
                            </select>
                        </div>
                        <div className="ccars-form-field">
                            <label>Your Feedback</label>
                            <textarea
                                rows={4}
                                value={comment}
                                onChange={e => setComment(e.target.value)}
                                placeholder="Write your feedback about your consultation..."
                            />
                        </div>
                        <button type="submit" className="ccars-btn-emerald">Submit Review</button>
                    </form>
                </section>

                <section className="ccars-rev-card">
                    <h3 className="ccars-card-heading" style={{ marginBottom: 14 }}>My Submitted Reviews</h3>
                    <div style={{ display: 'grid', gap: 12 }}>
                        {reviews.map(r => (
                            <article key={r.id} style={{ border: '1px solid #eaedf1', borderRadius: 14, padding: 14, background: '#f8fafc' }}>
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                                    <strong style={{ fontSize: 13.5 }}>{r.doctor}</strong>
                                    <span style={{ color: '#d97706', fontWeight: 700 }}>{'★'.repeat(r.rating)}</span>
                                </div>
                                <p style={{ margin: '6px 0', fontSize: 13, color: '#475569', lineHeight: 1.5 }}>{r.comment}</p>
                                <small style={{ color: '#98a1ae' }}>{r.date}</small>
                            </article>
                        ))}
                    </div>
                </section>
            </div>
        </div>
    );
}
