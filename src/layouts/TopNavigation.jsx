import { NavLink } from 'react-router-dom';
import { Bell, HeartPulse, LogOut, Mail } from 'lucide-react';
import './TopNavigation.css';

const initials = (name) => String(name || '?').split(/\s+/).map(part => part.charAt(0)).slice(0, 2).join('').toUpperCase();

// Shared horizontal top navigation (screenshot design) for Student and Staff
// shells. Role-specific destinations/labels come from the `items` prop; every
// control rendered here performs a real action supplied by the parent layout.
export default function TopNavigation({
    logoLabel, onLogo, items = [], searchNode = null,
    unreadCount = 0, onMessages, onNotifications,
    userName, userSubtitle, onProfile, onLogout
}) {
    return (
        <nav className="topnav" aria-label="Primary">
            <button type="button" className="topnav-logo" aria-label={logoLabel} onClick={onLogo}>
                <HeartPulse size={22} />
            </button>
            <div className="topnav-items">
                {items.map(item => (
                    <NavLink
                        key={item.label}
                        to={item.to}
                        className={({ isActive }) => `topnav-navlink${(item.active ?? isActive) ? ' topnav-navlink-active' : ''}`}
                    >{item.label}</NavLink>
                ))}
            </div>
            {searchNode}
            <div className="topnav-actions">
                {onMessages && (
                    <button type="button" className="topnav-iconbtn" aria-label="Messages" onClick={onMessages}><Mail size={18} /></button>
                )}
                {onNotifications && (
                    <button
                        type="button"
                        className="topnav-iconbtn"
                        aria-label={unreadCount ? `Notifications, ${unreadCount} unread` : 'Notifications'}
                        onClick={onNotifications}
                    >
                        <Bell size={18} />
                        {unreadCount > 0 && <span className="topnav-unread-dot">{unreadCount > 9 ? '9+' : unreadCount}</span>}
                    </button>
                )}
                {onProfile && (
                    <button type="button" className="topnav-userchip" onClick={onProfile}>
                        <span className="topnav-userchip-avatar">{initials(userName)}</span>
                        <span className="topnav-userchip-text"><strong>{userName || 'Account'}</strong><small>{userSubtitle}</small></span>
                    </button>
                )}
                {onLogout && (
                    <button type="button" className="topnav-iconbtn" aria-label="Sign out" onClick={onLogout}><LogOut size={18} /></button>
                )}
            </div>
        </nav>
    );
}
