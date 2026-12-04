import React, { useEffect, useMemo, useState } from 'react';
import { Search, LayoutDashboard, Shield, User, Server, Palette, X } from 'lucide-react';
import { ASTRO_THEMES, ThemeId } from '../themes';

interface Props {
    open: boolean;
    onClose: () => void;
    onNavigate: (path: string) => void;
    onSelectTheme: (id: ThemeId) => void;
    isAdmin: boolean;
    servers: Array<{ identifier: string; name: string; node?: string; status?: string }>;
}

export const CommandPalette: React.FC<Props> = ({
    open,
    onClose,
    onNavigate,
    onSelectTheme,
    isAdmin,
    servers,
}) => {
    const [q, setQ] = useState('');

    useEffect(() => {
        if (open) setQ('');
    }, [open]);

    useEffect(() => {
        if (!open) return;
        const onKey = (e: KeyboardEvent) => {
            if (e.key === 'Escape') onClose();
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [open, onClose]);

    const actions = useMemo(() => {
        const list: Array<{ id: string; group: string; label: string; hint?: string; icon: React.ReactNode; run: () => void }> = [
            {
                id: 'nav-dash',
                group: 'Navigation',
                label: 'Server Fleet Dashboard',
                hint: '/',
                icon: <LayoutDashboard size={15} />,
                run: () => onNavigate('/'),
            },
            {
                id: 'nav-account',
                group: 'Navigation',
                label: 'Account, Security & API Keys',
                hint: '/account',
                icon: <User size={15} />,
                run: () => onNavigate('/account'),
            },
        ];
        if (isAdmin) {
            list.push({
                id: 'nav-admin',
                group: 'Navigation',
                label: 'Admin Control Plane',
                hint: '/admin',
                icon: <Shield size={15} />,
                run: () => onNavigate('/admin'),
            });
        }
        for (const s of servers) {
            list.push({
                id: `srv-${s.identifier}`,
                group: 'Servers',
                label: s.name,
                hint: s.node || s.identifier,
                icon: <Server size={15} />,
                run: () => onNavigate(`/server/${s.identifier}`),
            });
        }
        for (const t of ASTRO_THEMES) {
            list.push({
                id: `theme-${t.id}`,
                group: 'Biome Themes',
                label: `Theme: ${t.name}`,
                hint: t.biome,
                icon: <Palette size={15} style={{ color: t.accent }} />,
                run: () => onSelectTheme(t.id),
            });
        }
        const needle = q.trim().toLowerCase();
        if (!needle) return list;
        return list.filter(
            (a) =>
                a.label.toLowerCase().includes(needle) ||
                a.group.toLowerCase().includes(needle) ||
                (a.hint || '').toLowerCase().includes(needle)
        );
    }, [q, isAdmin, servers, onNavigate, onSelectTheme]);

    if (!open) return null;

    return (
        <div className="ac-modal-overlay" onClick={onClose} style={{ alignItems: 'flex-start', paddingTop: '12vh' }}>
            <div className="ac-modal" style={{ maxWidth: 520 }} onClick={(e) => e.stopPropagation()}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '12px 16px', borderBottom: '1px solid var(--ac-border)' }}>
                    <Search size={17} style={{ color: 'var(--ac-accent)', flexShrink: 0 }} />
                    <input
                        autoFocus
                        value={q}
                        onChange={(e) => setQ(e.target.value)}
                        onKeyDown={(e) => {
                            if (e.key === 'Enter' && actions.length > 0) {
                                actions[0].run();
                                onClose();
                            }
                        }}
                        placeholder="Jump to server, view, or biome theme…"
                        style={{
                            flex: 1,
                            background: 'transparent',
                            border: 0,
                            outline: 'none',
                            color: 'var(--ac-text)',
                            fontSize: 14,
                            fontFamily: 'inherit',
                        }}
                    />
                    <button type="button" className="ac-btn ac-btn-ghost ac-btn-xs" onClick={onClose}>
                        <X size={14} />
                    </button>
                </div>
                <div style={{ maxHeight: 360, overflowY: 'auto', padding: 8 }}>
                    {actions.length === 0 ? (
                        <div style={{ padding: 28, textAlign: 'center', color: 'var(--ac-muted)', fontSize: 13 }}>
                            No matching commands or servers.
                        </div>
                    ) : (
                        actions.map((a) => (
                            <button
                                key={a.id}
                                type="button"
                                onClick={() => {
                                    a.run();
                                    onClose();
                                }}
                                className="ac-nav-item"
                                style={{ justifyContent: 'space-between', padding: '9px 12px' }}
                            >
                                <span style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                                    <span style={{ color: 'var(--ac-muted)', display: 'flex' }}>{a.icon}</span>
                                    <span style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', color: 'var(--ac-text)' }}>
                                        {a.label}
                                    </span>
                                </span>
                                <span className="ac-kbd">{a.hint}</span>
                            </button>
                        ))
                    )}
                </div>
            </div>
        </div>
    );
};
