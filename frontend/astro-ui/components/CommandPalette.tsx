import React, { useEffect, useState } from 'react';
import { Command, Palette, Volume2, VolumeX, LayoutDashboard, Shield, Search } from 'lucide-react';
import { ASTRO_THEMES, ThemeId } from '../themes';
import { sfx } from '../soundEngine';

interface Props {
    open: boolean;
    onClose: () => void;
    isAdmin: boolean;
    onNavigate: (route: string) => void;
    onSelectTheme: (id: ThemeId) => void;
    sfxEnabled: boolean;
    onToggleSfx: () => void;
}

export const CommandPalette: React.FC<Props> = ({
    open,
    onClose,
    isAdmin,
    onNavigate,
    onSelectTheme,
    sfxEnabled,
    onToggleSfx,
}) => {
    const [q, setQ] = useState('');

    useEffect(() => {
        if (!open) setQ('');
    }, [open]);

    if (!open) return null;

    const actions = [
        { label: 'Go to Dashboard', hint: 'View all servers', icon: LayoutDashboard, run: () => onNavigate('/') },
        ...(isAdmin
            ? [{ label: 'Open Admin & Multi-Node Center', hint: 'Approvals, Nodes, Create Server', icon: Shield, run: () => onNavigate('/admin') }]
            : []),
        {
            label: sfxEnabled ? 'Mute Sound Effects' : 'Enable Sound Effects',
            hint: 'Toggle procedural UI audio',
            icon: sfxEnabled ? VolumeX : Volume2,
            run: () => onToggleSfx(),
        },
        ...ASTRO_THEMES.map((t) => ({
            label: `Switch Theme: ${t.name}`,
            hint: t.tagline,
            icon: Palette,
            run: () => onSelectTheme(t.id),
        })),
    ].filter((a) => !q.trim() || a.label.toLowerCase().includes(q.toLowerCase()) || a.hint.toLowerCase().includes(q.toLowerCase()));

    return (
        <div
            onClick={onClose}
            style={{
                position: 'fixed',
                inset: 0,
                background: 'rgba(2, 6, 23, 0.72)',
                backdropFilter: 'blur(8px)',
                zIndex: 120,
                display: 'grid',
                placeItems: 'start center',
                paddingTop: '12vh',
            }}
        >
            <div
                className="ac-card"
                onClick={(e) => e.stopPropagation()}
                style={{ width: 'min(560px, 92vw)', padding: 14, boxShadow: '0 25px 70px rgba(0,0,0,0.7)' }}
            >
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '4px 8px 12px', borderBottom: '1px solid var(--ac-border)' }}>
                    <Search size={16} color="var(--ac-accent-2)" />
                    <input
                        autoFocus
                        value={q}
                        onChange={(e) => setQ(e.target.value)}
                        placeholder="Type a command, theme, or destination..."
                        style={{
                            flex: 1,
                            background: 'transparent',
                            border: 'none',
                            outline: 'none',
                            color: 'var(--ac-text)',
                            fontSize: 14,
                        }}
                    />
                    <span className="ac-badge">ESC</span>
                </div>

                <div style={{ display: 'grid', gap: 6, marginTop: 10, maxHeight: 340, overflowY: 'auto' }}>
                    {actions.map((a) => (
                        <button
                            key={a.label}
                            type="button"
                            className="ac-btn"
                            onMouseEnter={() => sfx.playHover()}
                            onClick={() => {
                                sfx.playClick();
                                a.run();
                                onClose();
                            }}
                            style={{ justifyContent: 'space-between', width: '100%', padding: '10px 12px' }}
                        >
                            <span style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                                <a.icon size={15} color="var(--ac-accent-2)" />
                                <span>{a.label}</span>
                            </span>
                            <span style={{ fontSize: 11.5, color: 'var(--ac-muted)' }}>{a.hint}</span>
                        </button>
                    ))}
                    {actions.length === 0 && (
                        <div style={{ padding: 18, textAlign: 'center', fontSize: 13, color: 'var(--ac-muted)' }}>
                            <Command size={16} style={{ marginRight: 6 }} /> No matching actions
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
};
