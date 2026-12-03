import React, { useEffect, useState } from 'react';
import { Sparkles, LogOut, Shield, LayoutDashboard } from 'lucide-react';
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

            <div style={{ position: 'relative', zIndex: 2, minHeight: '100vh', display: 'flex', flexDirection: 'column' }}>
                {/* Top Navbar */}
                <header
                    className="ac-glass"
                    style={{
                        position: 'sticky',
                        top: 0,
                        zIndex: 50,
                        borderTop: 'none',
                        borderLeft: 'none',
                        borderRight: 'none',
                        padding: '11px 22px',
                    }}
                >
                    <div
                        style={{
                            maxWidth: 1320,
                            margin: '0 auto',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: 12,
                            flexWrap: 'wrap',
                        }}
                    >
                        <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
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
                                    gap: 10,
                                    padding: 0,
                                }}
                            >
                                <span
                                    style={{
                                        width: 34,
                                        height: 34,
                                        borderRadius: 10,
                                        background: 'linear-gradient(135deg, var(--ac-accent), var(--ac-accent-2))',
                                        display: 'grid',
                                        placeItems: 'center',
                                        boxShadow: '0 0 18px var(--ac-glow)',
                                        overflow: 'hidden',
                                    }}
                                >
                                    {siteLogo ? (
                                        <img src={siteLogo} alt={siteName} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                                    ) : (
                                        <Sparkles size={18} color="#fff" />
                                    )}
                                </span>
                                <span className="ac-display" style={{ fontSize: 17, fontWeight: 800 }}>
                                    {siteName}
                                </span>
                            </button>

                            <nav style={{ display: 'flex', gap: 6 }}>
                                <button
                                    type="button"
                                    className={`ac-btn ${!isAdminRoute && !serverMatch ? 'ac-btn-primary' : ''}`}
                                    style={{ padding: '6px 11px', fontSize: 12.5 }}
                                    onClick={() => {
                                        sfx.playClick();
                                        navigate('/');
                                    }}
                                >
                                    <LayoutDashboard size={14} /> Servers
                                </button>
                                {Boolean(user.root_admin) && (
                                    <button
                                        type="button"
                                        className={`ac-btn ${isAdminRoute ? 'ac-btn-primary' : ''}`}
                                        style={{ padding: '6px 11px', fontSize: 12.5 }}
                                        onClick={() => {
                                            sfx.playClick();
                                            navigate('/admin');
                                        }}
                                    >
                                        <Shield size={14} /> Admin
                                    </button>
                                )}
                            </nav>
                        </div>

                        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                            <ThemeBar
                                themeId={themeId}
                                onSelectTheme={handleSelectTheme}
                                sfxEnabled={sfxEnabled}
                                onToggleSfx={handleToggleSfx}
                                sfxVolume={sfxVolume}
                                onChangeVolume={handleVolume}
                                onOpenPalette={() => setPaletteOpen(true)}
                            />
                            <span className="ac-badge">{user.username}</span>
                            {Boolean(user.super_admin) && (
                                <span
                                    className="ac-badge"
                                    style={{
                                        background: 'linear-gradient(135deg, #f59e0b, #ef4444)',
                                        color: '#fff',
                                        borderColor: '#fde047',
                                        boxShadow: '0 0 14px rgba(245, 158, 11, 0.5)',
                                    }}
                                >
                                    SUPER ADMIN
                                </span>
                            )}
                            <button
                                type="button"
                                className="ac-btn ac-btn-danger"
                                style={{ padding: '7px 11px', fontSize: 12 }}
                                onClick={() => void handleLogout()}
                            >
                                <LogOut size={14} /> Logout
                            </button>
                        </div>
                    </div>
                </header>

                {/* Main Content */}
                <main style={{ flex: 1, maxWidth: 1320, width: '100%', margin: '22px auto', padding: '0 20px 40px' }}>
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
        </>
    );
};
