import React, { useCallback, useEffect, useState } from 'react';
import {
    LayoutDashboard,
    Shield,
    User,
    LogOut,
    Command,
    Menu,
    X,
    Server,
    AlertTriangle,
} from 'lucide-react';
import { apiRequest } from './api';
import { sfx } from './soundEngine';
import { applyThemeCssVars, getThemeById, ThemeId } from './themes';
import { AstroLogoMark } from './components/BiomeBlocks';
import { ThemeCanvas } from './components/ThemeCanvas';
import { ThemeBar } from './components/ThemeBar';
import { ToastProvider } from './components/Toast';
import { AuthView } from './components/AuthView';
import { DashboardView, ServerSummary } from './components/DashboardView';
import { ServerWorkspace } from './components/ServerWorkspace';
import { AccountView } from './components/AccountView';
import { AdminView } from './components/AdminView';
import { CommandPalette } from './components/CommandPalette';

declare global {
    interface Window {
        PterodactylUser?: any;
        SiteConfiguration?: {
            name?: string;
            logo?: string;
            tagline?: string;
            consolePrefix?: string;
            supportUrl?: string;
            defaultTheme?: string;
            locale?: string;
        };
    }
}

const ShellApp: React.FC = () => {
    const user = window.PterodactylUser || null;
    const isAdmin = Boolean(user?.root_admin || user?.super_admin);

    const [siteName, setSiteName] = useState(window.SiteConfiguration?.name || 'Astro Cloud');
    const [siteLogo, setSiteLogo] = useState(window.SiteConfiguration?.logo || '');
    const [path, setPath] = useState(window.location.pathname);
    const [mobileMenu, setMobileMenu] = useState(false);
    const [paletteOpen, setPaletteOpen] = useState(false);
    const [sessionExpired, setSessionExpired] = useState(false);
    const [adminInitialTab, setAdminInitialTab] = useState<'overview' | 'servers'>('overview');
    const [knownServers, setKnownServers] = useState<ServerSummary[]>([]);

    const [themeId, setThemeId] = useState<ThemeId>(() => {
        try {
            const saved = localStorage.getItem('astro_theme');
            return getThemeById(saved || user?.theme_preference || window.SiteConfiguration?.defaultTheme || 'aurora-borealis').id;
        } catch {
            return 'aurora-borealis';
        }
    });

    const [perfMode, setPerfMode] = useState<boolean>(() => {
        try {
            return localStorage.getItem('astro_perf_mode') === '1';
        } catch {
            return false;
        }
    });

    const [sfxEnabled, setSfxEnabled] = useState<boolean>(() => sfx.isEnabled());

    useEffect(() => {
        applyThemeCssVars(getThemeById(themeId));
    }, [themeId]);

    useEffect(() => {
        document.documentElement.classList.toggle('ac-perf-mode', perfMode);
        try {
            localStorage.setItem('astro_perf_mode', perfMode ? '1' : '0');
        } catch {}
    }, [perfMode]);

    // Sync user's saved theme & audio preferences from backend once
    useEffect(() => {
        if (!user) return;
        void apiRequest<any>('/api/client/preferences')
            .then((res) => {
                const rawTheme = res?.theme || res?.theme_preference;
                if (rawTheme) {
                    const resolved = getThemeById(rawTheme).id;
                    setThemeId(resolved);
                    try { localStorage.setItem('astro_theme', resolved); } catch {}
                }
                if (typeof res?.sfxEnabled === 'boolean') {
                    setSfxEnabled(res.sfxEnabled);
                    sfx.setEnabled(res.sfxEnabled);
                }
                if (typeof res?.sfxVolume === 'number' && !Number.isNaN(res.sfxVolume)) {
                    sfx.setVolume(res.sfxVolume);
                }
            })
            .catch(() => {});
    }, [user]);

    // Popstate routing + Ctrl/Cmd+K palette + 401 session-expired listener
    useEffect(() => {
        const onPop = () => setPath(window.location.pathname);
        const onKey = (e: KeyboardEvent) => {
            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
                e.preventDefault();
                setPaletteOpen((v) => !v);
            }
        };
        const onExpired = () => setSessionExpired(true);

        window.addEventListener('popstate', onPop);
        window.addEventListener('keydown', onKey);
        window.addEventListener('astro:auth-expired', onExpired);
        return () => {
            window.removeEventListener('popstate', onPop);
            window.removeEventListener('keydown', onKey);
            window.removeEventListener('astro:auth-expired', onExpired);
        };
    }, []);

    const navigate = useCallback((nextPath: string) => {
        setMobileMenu(false);
        if (window.location.pathname !== nextPath) {
            window.history.pushState({}, '', nextPath);
        }
        setPath(nextPath);
        window.scrollTo({ top: 0, behavior: 'auto' });
    }, []);

    const handleSelectTheme = useCallback(
        (id: ThemeId) => {
            const t = getThemeById(id);
            setThemeId(t.id);
            try { localStorage.setItem('astro_theme', t.id); } catch {}
            sfx.playClick();
            if (user) {
                void apiRequest('/api/client/preferences', {
                    method: 'PUT',
                    body: JSON.stringify({ theme: t.id, sfxEnabled, sfxVolume: sfx.getVolume() }),
                }).catch(() => {});
            }
        },
        [user, sfxEnabled]
    );

    const handleToggleSfx = useCallback(() => {
        const next = !sfxEnabled;
        setSfxEnabled(next);
        sfx.setEnabled(next);
        if (user) {
            void apiRequest('/api/client/preferences', {
                method: 'PUT',
                body: JSON.stringify({ theme: themeId, sfxEnabled: next, sfxVolume: sfx.getVolume() }),
            }).catch(() => {});
        }
    }, [sfxEnabled, themeId, user]);

    const handleLogout = async () => {
        try {
            await apiRequest('/auth/logout', { method: 'POST' });
        } catch {}
        window.location.href = '/auth/login';
    };

    const isAuthRoute = path.startsWith('/auth');
    if (!user || isAuthRoute) {
        return (
            <>
                <div className="ac-backdrop" />
                <ThemeCanvas themeId={themeId} disabled={perfMode} />
                <AuthView
                    siteName={siteName}
                    siteLogo={siteLogo}
                    themeId={themeId}
                    onSelectTheme={handleSelectTheme}
                    sfxEnabled={sfxEnabled}
                    onToggleSfx={handleToggleSfx}
                    perfMode={perfMode}
                    onTogglePerfMode={() => setPerfMode((v) => !v)}
                />
            </>
        );
    }

    const serverMatch = path.match(/^\/server\/([^/]+)/);
    let activeServerId: string | null = null;
    if (serverMatch) {
        try {
            activeServerId = decodeURIComponent(serverMatch[1]);
        } catch {
            activeServerId = serverMatch[1];
        }
    }
    const isAdminRoute = path.startsWith('/admin') && isAdmin;
    const isAccountRoute = path.startsWith('/account');

    const breadcrumb = activeServerId
        ? knownServers.find((s) => s.identifier === activeServerId)?.name || `Server ${activeServerId}`
        : isAdminRoute
        ? 'Admin Panel'
        : isAccountRoute
        ? 'Account & Security'
        : 'Server Fleet';

    return (
        <>
            <div className="ac-backdrop" />
            <ThemeCanvas themeId={themeId} disabled={perfMode} />

            <div className="ac-shell">
                <div className={`ac-mobile-scrim ${mobileMenu ? 'open' : ''}`} onClick={() => setMobileMenu(false)} />

                {/* Sidebar Rail */}
                <aside className={`ac-sidebar ${mobileMenu ? 'open' : ''}`}>
                    <div className="ac-brand" onClick={() => navigate('/')}>
                        <AstroLogoMark size={32} logoUrl={siteLogo} />
                        <div style={{ minWidth: 0, flex: 1 }}>
                            <div className="ac-brand-title">{siteName}</div>
                            <div className="ac-brand-tag">{window.SiteConfiguration?.tagline || 'v4.2 OBSIDIAN'}</div>
                        </div>
                        <button
                            type="button"
                            className="ac-btn ac-btn-ghost ac-btn-icon ac-menu-btn"
                            onClick={(e) => {
                                e.stopPropagation();
                                setMobileMenu(false);
                            }}
                            aria-label="Close navigation"
                        >
                            <X size={16} />
                        </button>
                    </div>

                    <nav className="ac-nav" aria-label="Main navigation">
                        <div className="ac-nav-label">Workspace</div>
                        <button
                            type="button"
                            className={`ac-nav-item ${!activeServerId && !isAdminRoute && !isAccountRoute ? 'active' : ''}`}
                            onClick={() => navigate('/')}
                        >
                            <LayoutDashboard size={16} />
                            <span>Server Fleet</span>
                        </button>
                        <button
                            type="button"
                            className={`ac-nav-item ${isAccountRoute ? 'active' : ''}`}
                            onClick={() => navigate('/account')}
                        >
                            <User size={16} />
                            <span>Account & API</span>
                        </button>
                        {isAdmin && (
                            <button
                                type="button"
                                className={`ac-nav-item ${isAdminRoute ? 'active' : ''}`}
                                onClick={() => {
                                    setAdminInitialTab('overview');
                                    navigate('/admin');
                                }}
                            >
                                <Shield size={16} />
                                <span>Admin Panel</span>
                            </button>
                        )}

                        {knownServers.length > 0 && (
                            <>
                                <div className="ac-nav-label">Quick Jump ({knownServers.length})</div>
                                {knownServers.slice(0, 10).map((s) => (
                                    <button
                                        key={s.identifier}
                                        type="button"
                                        className={`ac-nav-item ${activeServerId === s.identifier ? 'active' : ''}`}
                                        onClick={() => navigate(`/server/${s.identifier}`)}
                                        style={{ padding: '7px 12px', fontSize: 12.8 }}
                                    >
                                        <Server size={13.5} style={{ flexShrink: 0 }} />
                                        <span style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                            {s.name}
                                        </span>
                                    </button>
                                ))}
                            </>
                        )}
                    </nav>

                    <div className="ac-sidebar-footer">
                        <div className="ac-user-pill" onClick={() => navigate('/account')}>
                            <div className="ac-avatar">
                                {String(user.username || user.email || 'U').slice(0, 2).toUpperCase()}
                            </div>
                            <div style={{ minWidth: 0, flex: 1 }}>
                                <div style={{ fontSize: 13, fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                    {user.username}
                                </div>
                                <div style={{ fontSize: 11, color: 'var(--ac-muted)' }}>
                                    {user.super_admin ? 'Super Admin' : user.root_admin ? 'Administrator' : 'Member'}
                                </div>
                            </div>
                        </div>
                        <button type="button" className="ac-btn ac-btn-ghost ac-btn-sm" onClick={() => void handleLogout()} style={{ justifyContent: 'flex-start' }}>
                            <LogOut size={14} /> Sign Out
                        </button>
                    </div>
                </aside>

                {/* Main Viewport */}
                <div className="ac-main">
                    <header className="ac-topbar">
                        <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                            <button
                                type="button"
                                className="ac-btn ac-btn-icon ac-btn-sm ac-menu-btn"
                                onClick={() => setMobileMenu(true)}
                                aria-label="Open navigation"
                            >
                                <Menu size={16} />
                            </button>
                            <div style={{ fontFamily: 'var(--ac-font-display)', fontWeight: 700, fontSize: 14.5, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                {breadcrumb}
                            </div>
                        </div>

                        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                            <button
                                type="button"
                                className="ac-btn ac-btn-sm"
                                onClick={() => setPaletteOpen(true)}
                                style={{ gap: 8, color: 'var(--ac-muted)' }}
                                title="Quick Command Palette (Ctrl+K)"
                            >
                                <Command size={13} />
                                <span className="ac-hide-xs" style={{ fontSize: 12 }}>Jump…</span>
                                <span className="ac-kbd ac-hide-xs">Ctrl K</span>
                            </button>
                            <ThemeBar
                                themeId={themeId}
                                onSelectTheme={handleSelectTheme}
                                sfxEnabled={sfxEnabled}
                                onToggleSfx={handleToggleSfx}
                                perfMode={perfMode}
                                onTogglePerfMode={() => setPerfMode((v) => !v)}
                            />
                        </div>
                    </header>

                    {sessionExpired && (
                        <div
                            style={{
                                margin: '14px 24px 0',
                                padding: '10px 14px',
                                borderRadius: 10,
                                background: 'rgba(239,68,68,0.14)',
                                border: '1px solid rgba(239,68,68,0.45)',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'space-between',
                                gap: 12,
                                fontSize: 13,
                            }}
                        >
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                                <AlertTriangle size={16} style={{ color: '#f87171' }} />
                                Your session expired. Please sign in again to continue.
                            </span>
                            <button type="button" className="ac-btn ac-btn-danger ac-btn-xs" onClick={() => { window.location.href = '/auth/login'; }}>
                                Sign In Again
                            </button>
                        </div>
                    )}

                    <main className="ac-content">
                        {activeServerId ? (
                            <ServerWorkspace serverId={activeServerId} onBack={() => navigate('/')} />
                        ) : isAdminRoute ? (
                            <AdminView
                                user={user}
                                initialTab={adminInitialTab}
                                onOpenServer={(id) => navigate(`/server/${id}`)}
                                onSiteUpdated={(n, l) => {
                                    setSiteName(n);
                                    if (l !== undefined) setSiteLogo(l);
                                }}
                            />
                        ) : isAccountRoute ? (
                            <AccountView user={user} />
                        ) : (
                            <DashboardView
                                isAdmin={isAdmin}
                                onOpenServer={(id) => navigate(`/server/${id}`)}
                                onOpenAdminCreate={() => {
                                    setAdminInitialTab('servers');
                                    navigate('/admin');
                                }}
                                onServersLoaded={setKnownServers}
                            />
                        )}
                    </main>
                </div>
            </div>

            <CommandPalette
                open={paletteOpen}
                onClose={() => setPaletteOpen(false)}
                onNavigate={navigate}
                onSelectTheme={handleSelectTheme}
                isAdmin={isAdmin}
                servers={knownServers.map((s) => ({ identifier: s.identifier, name: s.name, node: s.node }))}
            />
        </>
    );
};

export const App: React.FC = () => (
    <ToastProvider>
        <ShellApp />
    </ToastProvider>
);
