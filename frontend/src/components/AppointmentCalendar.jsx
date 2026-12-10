import { ChevronLeft, ChevronRight } from 'lucide-react';
import { addDays, formatHourLabel, formatRangeLabel, toDateKey } from './calendarUtils';
import './AppointmentCalendar.css';

const HOUR_PX = 56;
const DAY_NAMES = ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'];

// Greedy interval partitioning so overlapping events sit side by side
// instead of hiding each other.
const layoutDayEvents = (events) => {
    const sorted = [...events].sort((a, b) => a.startMinutes - b.startMinutes || (b.durationMinutes || 30) - (a.durationMinutes || 30));
    const columns = [];
    return sorted.map(event => {
        const start = event.startMinutes;
        const end = start + (event.durationMinutes || 30);
        let column = columns.findIndex(col => col.end <= start);
        if (column === -1) { columns.push({ end }); column = columns.length - 1; }
        else columns[column] = { end };
        return { ...event, column, columnCount: 1 };
    }).map((event, index, laidOut) => ({
        ...event,
        columnCount: laidOut.filter(other => other.startMinutes < event.startMinutes + (other.durationMinutes || 30)
            && event.startMinutes < other.startMinutes + (other.durationMinutes || 30)).length > 1
            ? Math.max(...laidOut.filter(other => other.startMinutes < event.startMinutes + (other.durationMinutes || 30)
                && event.startMinutes < other.startMinutes + (other.durationMinutes || 30)).map(other => other.column)) + 1
            : 1,
        _index: index
    }));
};

export default function AppointmentCalendar({ title, weekStart, onPrevWeek, onNextWeek, hourStart, hourEnd, eventsByDate, leftPanel, legend }) {
    const todayKey = toDateKey(new Date());
    const days = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));
    const hours = [];
    for (let hour = hourStart; hour < hourEnd; hour += 1) hours.push(hour);
    const rangeHeight = (hourEnd - hourStart) * HOUR_PX;

    return (
        <div className="cc-page">
            <div className="cc-main">
                <h1 className="cc-title">{title}</h1>
                <div className="cc-rangebar">
                    <button type="button" className="cc-navbtn" onClick={onPrevWeek} aria-label="Previous week"><ChevronLeft size={18} /></button>
                    <div className="cc-range-label">{formatRangeLabel(weekStart)}</div>
                    <button type="button" className="cc-navbtn" onClick={onNextWeek} aria-label="Next week"><ChevronRight size={18} /></button>
                    {legend}
                </div>
                <div className="cc-body">
                    {leftPanel}
                    <div className="cc-calendar-scroll">
                        <div className="cc-calendar">
                            <div className="cc-gutter">
                                <div className="cc-dayhead-spacer" />
                                <div className="cc-hours" style={{ height: rangeHeight }}>
                                    {hours.map(hour => (
                                        <div key={hour} className="cc-hourlabel" style={{ top: (hour - hourStart) * HOUR_PX }}>{formatHourLabel(hour)}</div>
                                    ))}
                                </div>
                            </div>
                            {days.map((day, dayIndex) => {
                                const key = toDateKey(day);
                                const laidOut = layoutDayEvents(eventsByDate.get(key) || []);
                                const isToday = key === todayKey;
                                return (
                                    <div key={key} className={`cc-day${isToday ? ' cc-day-today' : ''}`}>
                                        <div className={`cc-dayhead${isToday ? ' cc-dayhead-today' : ''}`}>{DAY_NAMES[dayIndex]} {day.getDate()}</div>
                                        <div className="cc-daybody" style={{ height: rangeHeight, backgroundSize: `100% ${HOUR_PX}px` }}>
                                            {hours.map(hour => <div key={hour} className="cc-hourline" style={{ top: (hour - hourStart) * HOUR_PX }} />)}
                                            {laidOut.map(event => {
                                                const top = Math.max(0, (event.startMinutes - hourStart * 60) / 60 * HOUR_PX);
                                                const widthPct = 100 / Math.max(1, event.columnCount);
                                                const durationHeight = Math.max(28, (event.durationMinutes || 30) / 60 * HOUR_PX - 4);
                                                // Grow the card when its text needs more room than the
                                                // time slot provides, so titles/times are never clipped.
                                                const charsPerLine = Math.max(8, Math.floor(((108 / Math.max(1, event.columnCount)) - 18) / 6.5));
                                                const linesFor = (text) => Math.max(1, Math.ceil(String(text || '').length / charsPerLine));
                                                const contentHeight = 12
                                                    + linesFor(event.title) * 17
                                                    + (event.timeLabel ? linesFor(event.timeLabel) * 15 : 0)
                                                    + (event.subtitle ? linesFor(event.subtitle) * 15 : 0);
                                                const height = Math.max(durationHeight, contentHeight, 42);
                                                return (
                                                    <button
                                                        type="button"
                                                        key={event.key}
                                                        className={`cc-event cc-event--${event.state || 'confirmed'}${event.urgent ? ' cc-event-urgent' : ''}`}
                                                        style={{ top, height, left: `calc(${event.column * widthPct}% + 5px)`, width: `calc(${widthPct}% - 10px)` }}
                                                        onClick={event.onClick}
                                                        title={`${event.title}${event.subtitle ? ` — ${event.subtitle}` : ''}`}
                                                    >
                                                        <span className="cc-event-title">{event.title}</span>
                                                        {event.timeLabel && <span className="cc-event-sub">{event.timeLabel}</span>}
                                                        {event.subtitle && <span className="cc-event-sub">{event.subtitle}</span>}
                                                    </button>
                                                );
                                            })}
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                    </div>
                </div>
            </div>
        </div>
    );
}
