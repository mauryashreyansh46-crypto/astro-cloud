import React, { useEffect, useState } from 'react';
import { Sparkles, LogOut, Shield, LayoutDashboard, Terminal, Command, Blocks } from 'lucide-react';
import { apiRequest } from './api';
import { sfx } from './soundEngine';
import { applyThemeCssVars, getThemeById, ThemeId } from './themes';
import { ThemeCanvas } from './components/ThemeCanvas';
import { ThemeBar } from './components/ThemeBar';
import { AuthView } from './components/AuthView';
import { DashboardView } from './components/DashboardView';
import { ServerWorkspace } from './components/ServerWorkspace';
import { AdminView } from './components/AdminView';
import { CommandPalette } from './components/CommandPalette';

declare global {
    interface Window {
        PterodactylUser?: any;
        SiteConfiguration?: { name?: string; logo?: string; locale?: string };
    }
}

export const App: React.FC = () => {
    const user = window.PterodactylUser || null;
    const siteName = window.SiteConfiguration?.name || 'Astro Cloud';
    const siteLogo = window.SiteConfiguration?.logo || '';

    const [path, setPath] = useState(window.location.pathname);
    const [themeId, setThemeId] = useState<ThemeId>(() => {
        try {
            const saved = localStorage.getItem('astro_theme') as ThemeId | null;
            return getThemeById(saved || user?.theme_preference).id;
        } catch {
            return 'cosmic-nebula';
        }
    });
    const [sfxEnabled, setSfxEnabled] = useState<boolean>(() => sfx.isEnabled());
    const [sfxVolume, setSfxVolume] = useState<number>(() => sfx.getVolume());
    const [paletteOpen, setPaletteOpen] = useState(false);

    useEffect(() => {
        applyThemeCssVars(getThemeById(themeId));
    }, [themeId]);

    useEffect(() => {
        if (!user) return;
        void apiRequest<any>('/api/client/preferences')
            .then((prefs) => {
                if (prefs?.theme) {
                    const valid = getThemeById(prefs.theme).id;
                    setThemeId(valid);
                    localStorage.setItem('astro_theme', valid);
                }
                if (typeof prefs?.sfxEnabled === 'boolean') {
                    setSfxEnabled(prefs.sfxEnabled);
                    sfx.setEnabled(prefs.sfxEnabled);
                }
                if (typeof prefs?.sfxVolume === 'number') {
                    setSfxVolume(prefs.sfxVolume);
                    sfx.setVolume(prefs.sfxVolume);
                }
            })
            .catch(() => {});
    }, []);

    useEffect(() => {
        const onPop = () => setPath(window.location.pathname);
        const onKeyDown = (e: KeyboardEvent) => {
            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
                e.preventDefault();
                sfx.playClick();
                setPaletteOpen((v) => !v);
            } else if (e.key === 'Escape') {
                setPaletteOpen(false);
            }
        };
        window.addEventListener('popstate', onPop);
        window.addEventListener('keydown', onKeyDown);
        return () => {
            window.removeEventListener('popstate', onPop);
            window.removeEventListener('keydown', onKeyDown);
        };
    }, []);

    const navigate = (nextPath: string) => {
        window.history.pushState({}, '', nextPath);
        setPath(nextPath);
    };

    const handleSelectTheme = (id: ThemeId) => {
        setThemeId(id);
        sfx.playThemeSwitch(id);
        try {
            localStorage.setItem('astro_theme', id);
        } catch {
            // ignore
        }
        if (user) {
            void apiRequest('/api/client/preferences', {
                method: 'PUT',
                body: JSON.stringify({ theme: id, sfxEnabled, sfxVolume }),
            }).catch(() => {});
        }
    };

    const handleToggleSfx = () => {
        const next = !sfxEnabled;
        setSfxEnabled(next);
        sfx.setEnabled(next);
        if (user) {
            void apiRequest('/api/client/preferences', {
                method: 'PUT',
                body: JSON.stringify({ theme: themeId, sfxEnabled: next, sfxVolume }),
            }).catch(() => {});
        }
    };

    const handleVolume = (v: number) => {
        setSfxVolume(v);
        sfx.setVolume(v);
    };

    const handleLogout = async () => {
        sfx.playClick();
        await apiRequest('/auth/logout', { method: 'POST' }).catch(() => {});
        window.location.href = '/auth/login';
    };

    if (!user || path.startsWith('/auth')) {
        return (
            <>
                <ThemeCanvas themeId={themeId} />
                <AuthView
                    siteName={siteName}
                    siteLogo={siteLogo}
                    themeId={themeId}
                    onSelectTheme={handleSelectTheme}
                    sfxEnabled={sfxEnabled}
                    onToggleSfx={handleToggleSfx}
                    sfxVolume={sfxVolume}
                    onChangeVolume={handleVolume}
                />
            </>
        );
    }

    const serverMatch = path.match(/^\/server\/([^/]+)/);
    const isAdminRoute = path.startsWith('/admin');

    return (
        <>
            <ThemeCanvas themeId={themeId} />
            <CommandPalette
                open={paletteOpen}
                onClose={() => setPaletteOpen(false)}
                isAdmin={Boolean(user.root_admin)}
                onNavigate={navigate}
                onSelectTheme={handleSelectTheme}
                sfxEnabled={sfxEnabled}
                onToggleSfx={handleToggleSfx}
            />

            <div className="ac-shell">
                {/* Left Obsidian Command Sidebar */}
                <aside className="ac-sidebar">
                    <div style={{ display: 'grid', gap: 18 }}>
                        {/* Brand Header with Isometric Minecraft Emerald Block */}
                        <button
                            type="button"
                            onClick={() => {
                                sfx.playClick();
                                navigate('/');
                            }}
                            style={{
                                background: 'none',
                                border: 'none',
                                color: 'var(--ac-text)',
                                cursor: 'pointer',
                                display: 'flex',
                                alignItems: 'center',
                                gap: 12,
                                padding: '4px 6px',
                                textAlign: 'left',
                            }}
                        >
                            <span
                                style={{
                                    width: 40,
                                    height: 40,
                                    borderRadius: 11,
                                    background: 'linear-gradient(135deg, var(--ac-accent), var(--ac-accent-2))',
                                    display: 'grid',
                                    placeItems: 'center',
                                    boxShadow: '0 0 22px var(--ac-glow), inset 0 1px 0 rgba(255,255,255,0.28)',
                                    overflow: 'hidden',
                                    flexShrink: 0,
                                }}
                            >
                                {siteLogo ? (
                                    <img src={siteLogo} alt={siteName} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                                ) : (
                                    <svg width="22" height="22" viewBox="0 0 24 24" fill="none">
                                        <path d="M12 2L21 7V17L12 22L3 17V7L12 2Z" fill="rgba(255,255,255,0.2)" stroke="#fff" strokeWidth="1.7" strokeLinejoin="round" />
                                        <path d="M12 22V12M12 12L21 7M12 12L3 7" stroke="#fff" strokeWidth="1.7" strokeLinejoin="round" />
                                    </svg>
                                )}
                            </span>
                            <div>
                                <div className="ac-display" style={{ fontSize: 17, fontWeight: 700, lineHeight: 1.15 }}>
                                    {siteName}
                                </div>
                                <div className="ac-pixel" style={{ fontSize: 9.5, color: 'var(--ac-accent-2)', marginTop: 2 }}>
                                    MC CLOUD PANEL
                                </div>
                            </div>
                        </button>

                        {/* Primary Menu */}
                        <div style={{ display: 'grid', gap: 4 }}>
                            <div className="ac-pixel" style={{ fontSize: 10, color: 'var(--ac-muted)', padding: '0 10px 4px', opacity: 0.7 }}>
                                WORKSPACE
                            </div>
                            <button
                                type="button"
                                className={`ac-nav-item ${!isAdminRoute && !serverMatch ? 'active' : ''}`}
                                onClick={() => {
                                    sfx.playClick();
                                    navigate('/');
                                }}
                            >
                                <LayoutDashboard size={16} color="var(--ac-accent-2)" />
                                <span>My Servers</span>
                            </button>
                            {serverMatch && (
                                <button type="button" className="ac-nav-item active">
                                    <Terminal size={16} color="var(--ac-accent-2)" />
                                    <span>Server Console</span>
                                </button>
                            )}
                            <button
                                type="button"
                                className="ac-nav-item"
                                onClick={() => {
                                    sfx.playClick();
                                    setPaletteOpen(true);
                                }}
                            >
                                <Command size={16} color="var(--ac-accent)" />
                                <span>Quick Jump</span>
                                <span className="ac-mono" style={{ marginLeft: 'auto', fontSize: 10.5, opacity: 0.65 }}>
                                    Ctrl+K
                                </span>
                            </button>
                        </div>

                        {/* Admin Menu */}
                        {Boolean(user.root_admin) && (
                            <div style={{ display: 'grid', gap: 4 }}>
                                <div className="ac-pixel" style={{ fontSize: 10, color: 'var(--ac-muted)', padding: '0 10px 4px', opacity: 0.7 }}>
                                    ADMINISTRATION
                                </div>
                                <button
                                    type="button"
                                    className={`ac-nav-item ${isAdminRoute ? 'active' : ''}`}
                                    onClick={() => {
                                        sfx.playClick();
                                        navigate('/admin');
                                    }}
                                >
                                    <Shield size={16} color="#f59e0b" />
                                    <span>Admin &amp; Multi-Node</span>
                                </button>
                            </div>
                        )}
                    </div>

                    {/* Sidebar User Card */}
                    <div className="ac-card" style={{ padding: 12, display: 'grid', gap: 10 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                            <div
                                style={{
                                    width: 34,
                                    height: 34,
                                    borderRadius: 9,
                                    background: 'linear-gradient(135deg, var(--ac-accent), var(--ac-accent-2))',
                                    display: 'grid',
                                    placeItems: 'center',
                                    fontWeight: 800,
                                    fontSize: 14,
                                    color: '#fff',
                                    flexShrink: 0,
                                }}
                            >
                                {String(user.username || 'A')[0].toUpperCase()}
                            </div>
                            <div style={{ minWidth: 0 }}>
                                <div style={{ fontSize: 13.5, fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                    {user.username}
                                </div>
                                <div style={{ display: 'flex', gap: 4, marginTop: 2, flexWrap: 'wrap' }}>
                                    {Boolean(user.super_admin) ? (
                                        <span className="ac-pixel" style={{ fontSize: 9, color: '#fde047' }}>
                                            ★ SUPER ADMIN
                                        </span>
                                    ) : Boolean(user.root_admin) ? (
                                        <span className="ac-pixel" style={{ fontSize: 9, color: 'var(--ac-accent-2)' }}>
                                            ADMIN
                                        </span>
                                    ) : (
                                        <span className="ac-pixel" style={{ fontSize: 9, color: 'var(--ac-muted)' }}>
                                            PLAYER
                                        </span>
                                    )}
                                </div>
                            </div>
                        </div>
                        <button
                            type="button"
                            className="ac-btn ac-btn-danger"
                            style={{ width: '100%', padding: '7px 10px', fontSize: 12 }}
                            onClick={() => void handleLogout()}
                        >
                            <LogOut size={14} /> Sign Out
                        </button>
                    </div>
                </aside>

                {/* Right Workspace Column */}
                <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
                    <header
                        className="ac-glass"
                        style={{
                            position: 'sticky',
                            top: 0,
                            zIndex: 35,
                            borderTop: 'none',
                            borderLeft: 'none',
                            borderRight: 'none',
                            padding: '10px 24px',
                        }}
                    >
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                <Blocks size={16} color="var(--ac-accent-2)" />
                                <span className="ac-display" style={{ fontSize: 14, fontWeight: 700 }}>
                                    {isAdminRoute ? 'Admin & Infrastructure Control' : serverMatch ? `Instance Console • ${serverMatch[1]}` : 'Server Fleet Overview'}
                                </span>
                            </div>
                            <ThemeBar
                                themeId={themeId}
                                onSelectTheme={handleSelectTheme}
                                sfxEnabled={sfxEnabled}
                                onToggleSfx={handleToggleSfx}
                                sfxVolume={sfxVolume}
                                onChangeVolume={handleVolume}
                                onOpenPalette={() => setPaletteOpen(true)}
                            />
                        </div>
                    </header>

                    <main style={{ flex: 1, maxWidth: 1360, width: '100%', margin: '22px auto', padding: '0 24px 48px' }}>
                        {isAdminRoute && Boolean(user.root_admin) ? (
                            <AdminView onBack={() => navigate('/')} onOpenServer={(id) => navigate(`/server/${id}`)} />
                        ) : serverMatch ? (
                            <ServerWorkspace identifier={serverMatch[1]} onBack={() => navigate('/')} />
                        ) : (
                            <DashboardView
                                user={user}
                                onOpenServer={(id) => navigate(`/server/${id}`)}
                                onOpenAdmin={() => navigate('/admin')}
                            />
                        )}
                    </main>
                </div>
            </div>
        </>
    );
};
