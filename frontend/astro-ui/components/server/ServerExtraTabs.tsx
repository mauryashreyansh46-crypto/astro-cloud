import React, { useCallback, useEffect, useState } from 'react';
import {
    Users,
    Crown,
    Ban,
    UserMinus,
    RefreshCw,
    Search,
    Download,
    Package,
    Archive,
    RotateCcw,
    Trash2,
    Lock,
    Unlock,
    Calendar,
    Play,
    Plus,
    Database,
    KeyRound,
    Copy,
    UserPlus,
    Settings,
    Cpu,
    AlertTriangle,
    Save,
    CheckCircle2,
} from 'lucide-react';
import { apiRequest, copyToClipboard } from '../../api';
import { formatBytes } from '../../themes';
import { SoftwareBlock } from '../BiomeBlocks';
import { ConfirmModal, useToast } from '../Toast';

/* ======================== 1. PLAYERS TAB ======================== */
export const PlayersTab: React.FC<{ serverId: string }> = ({ serverId }) => {
    const toast = useToast();
    const [snap, setSnap] = useState<any>({ online: [], max: 20, ops: [], whitelist: [], banned: [] });
    const [loading, setLoading] = useState(true);
    const [targetName, setTargetName] = useState('');
    const [reason, setReason] = useState('');
    const [busy, setBusy] = useState(false);

    const load = useCallback(async () => {
        setLoading(true);
        try {
            const res = await apiRequest<any>(`/api/client/servers/${serverId}/players`);
            setSnap({
                online: Array.isArray(res?.online) ? res.online : Array.isArray(res?.players) ? res.players : [],
                max: Number(res?.max || res?.maxPlayers || 20),
                ops: Array.isArray(res?.ops) ? res.ops : [],
                whitelist: Array.isArray(res?.whitelist) ? res.whitelist : [],
                banned: Array.isArray(res?.banned) ? res.banned : [],
            });
        } catch (err: any) {
            toast.error(err?.message || 'Failed to load player roster.');
        } finally {
            setLoading(false);
        }
    }, [serverId, toast]);

    useEffect(() => {
        void load();
        const t = setInterval(() => {
            if (!document.hidden) void load();
        }, 12_000);
        return () => clearInterval(t);
    }, [load]);

    const runAction = async (action: string, player: string, extra?: string) => {
        const clean = player.trim();
        if (!clean) return;
        setBusy(true);
        try {
            await apiRequest(`/api/client/servers/${serverId}/players/action`, {
                method: 'POST',
                body: JSON.stringify({
                    action,
                    player: clean,
                    reason: extra || reason || undefined,
                    ...(action === 'gamemode' && extra ? { gamemode: extra } : {}),
                    ...(action === 'tp' && extra ? { target: extra } : {}),
                    ...(action === 'msg' && (extra || reason) ? { message: extra || reason } : {}),
                }),
            });
            toast.success(`Executed ${action} on ${clean}`);
            setTimeout(() => void load(), 800);
        } catch (err: any) {
            toast.error(err?.message || `Action ${action} failed.`);
        } finally {
            setBusy(false);
        }
    };

    const nameOf = (x: any) => (typeof x === 'string' ? x : x?.name || x?.username || 'Player');

    return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            {/* Quick Action Bar */}
            <div className="ac-card ac-card-pad">
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <Users size={17} style={{ color: 'var(--ac-accent)' }} />
                        <h2 className="ac-h2">Quick Player Command</h2>
                    </div>
                    <button type="button" className="ac-btn ac-btn-xs" onClick={() => void load()} disabled={loading}>
                        <RefreshCw size={12} className={loading ? 'ac-spin' : ''} /> Refresh
                    </button>
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                    <input
                        className="ac-input ac-input-sm"
                        style={{ flex: '1 1 180px' }}
                        value={targetName}
                        onChange={(e) => setTargetName(e.target.value)}
                        placeholder="Player username (e.g. Steve)"
                    />
                    <input
                        className="ac-input ac-input-sm"
                        style={{ flex: '1 1 180px' }}
                        value={reason}
                        onChange={(e) => setReason(e.target.value)}
                        placeholder="Reason / message (optional)"
                    />
                    <button type="button" className="ac-btn ac-btn-xs ac-btn-success" disabled={busy || !targetName.trim()} onClick={() => void runAction('op', targetName)}>
                        <Crown size={12} /> OP
                    </button>
                    <button type="button" className="ac-btn ac-btn-xs" disabled={busy || !targetName.trim()} onClick={() => void runAction('deop', targetName)}>
                        DeOP
                    </button>
                    <button type="button" className="ac-btn ac-btn-xs" disabled={busy || !targetName.trim()} onClick={() => void runAction('whitelist-add', targetName)}>
                        Whitelist +
                    </button>
                    <button type="button" className="ac-btn ac-btn-xs ac-btn-warn" disabled={busy || !targetName.trim()} onClick={() => void runAction('kick', targetName)}>
                        <UserMinus size={12} /> Kick
                    </button>
                    <button type="button" className="ac-btn ac-btn-xs ac-btn-danger" disabled={busy || !targetName.trim()} onClick={() => void runAction('ban', targetName)}>
                        <Ban size={12} /> Ban
                    </button>
                </div>
            </div>

            {/* Online Players */}
            <div className="ac-card">
                <div className="ac-panel-header">
                    <h2 className="ac-h2">Online Players ({snap.online.length} / {snap.max})</h2>
                </div>
                <div className="ac-card-pad">
                    {snap.online.length === 0 ? (
                        <div className="ac-muted" style={{ textAlign: 'center', padding: 20, fontSize: 13 }}>
                            No players currently online.
                        </div>
                    ) : (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                            {snap.online.map((p: any) => {
                                const name = nameOf(p);
                                return (
                                    <div
                                        key={name}
                                        style={{
                                            display: 'flex',
                                            flexWrap: 'wrap',
                                            alignItems: 'center',
                                            justifyContent: 'space-between',
                                            gap: 10,
                                            padding: '10px 12px',
                                            borderRadius: 10,
                                            background: 'rgba(255,255,255,0.03)',
                                            border: '1px solid var(--ac-border)',
                                        }}
                                    >
                                        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                                            <div className="ac-avatar" style={{ width: 30, height: 30, fontSize: 12 }}>
                                                {name.slice(0, 2).toUpperCase()}
                                            </div>
                                            <div>
                                                <div style={{ fontWeight: 600 }}>{name}</div>
                                                <div style={{ fontSize: 11, color: '#4ade80' }}>Online</div>
                                            </div>
                                        </div>
                                        <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                                            <button type="button" className="ac-btn ac-btn-xs" onClick={() => void runAction('op', name)}>OP</button>
                                            <button type="button" className="ac-btn ac-btn-xs" onClick={() => void runAction('gamemode-creative', name)}>Creative</button>
                                            <button type="button" className="ac-btn ac-btn-xs" onClick={() => void runAction('gamemode-survival', name)}>Survival</button>
                                            <button type="button" className="ac-btn ac-btn-xs ac-btn-warn" onClick={() => void runAction('kick', name)}>Kick</button>
                                            <button type="button" className="ac-btn ac-btn-xs ac-btn-danger" onClick={() => void runAction('ban', name)}>Ban</button>
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                    )}
                </div>
            </div>

            <div className="ac-grid-3">
                {[
                    { title: 'Operators (OP)', list: snap.ops, removeAction: 'deop', label: 'DeOP' },
                    { title: 'Whitelist', list: snap.whitelist, removeAction: 'whitelist-remove', label: 'Remove' },
                    { title: 'Banned', list: snap.banned, removeAction: 'pardon', label: 'Unban' },
                ].map((col) => (
                    <div key={col.title} className="ac-card">
                        <div className="ac-panel-header">
                            <h3 className="ac-h3">{col.title} ({col.list.length})</h3>
                        </div>
                        <div className="ac-card-pad" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                            {col.list.length === 0 ? (
                                <span className="ac-muted" style={{ fontSize: 12 }}>Empty</span>
                            ) : (
                                col.list.map((item: any) => {
                                    const n = nameOf(item);
                                    return (
                                        <div key={n} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12.5 }}>
                                            <span className="ac-mono">{n}</span>
                                            <button type="button" className="ac-btn ac-btn-xs" onClick={() => void runAction(col.removeAction, n)}>
                                                {col.label}
                                            </button>
                                        </div>
                                    );
                                })
                            )}
                        </div>
                    </div>
                ))}
            </div>
        </div>
    );
};

/* ======================== 2. MODRINTH PLUGINS/MODS TAB ======================== */
export const PluginsTab: React.FC<{ serverId: string }> = ({ serverId }) => {
    const toast = useToast();
    const [query, setQuery] = useState('');
    const [results, setResults] = useState<any[]>([]);
    const [loading, setLoading] = useState(false);
    const [installing, setInstalling] = useState<Record<string, boolean>>({});
    const [versionsByProj, setVersionsByProj] = useState<Record<string, any[]>>({});
    const [selectedVersion, setSelectedVersion] = useState<Record<string, string>>({});
    const [loadingVers, setLoadingVers] = useState<Record<string, boolean>>({});

    const loadVersions = async (id: string) => {
        if (versionsByProj[id]) return;
        setLoadingVers((m) => ({ ...m, [id]: true }));
        try {
            const res = await apiRequest<any>(`/api/client/servers/${serverId}/plugins/versions?projectId=${encodeURIComponent(id)}`);
            const list = res?.versions || [];
            setVersionsByProj((m) => ({ ...m, [id]: list }));
            if (list[0]?.id) setSelectedVersion((m) => ({ ...m, [id]: list[0].id }));
        } catch (err: any) {
            toast.error(err?.message || 'Failed to load versions.');
        } finally {
            setLoadingVers((m) => ({ ...m, [id]: false }));
        }
    };

    const search = useCallback(
        async (q = '') => {
            setLoading(true);
            try {
                const res = await apiRequest<any>(
                    `/api/client/servers/${serverId}/plugins/search?q=${encodeURIComponent(q)}&limit=18`
                );
                setResults(res?.hits || res?.results || res?.data || []);
            } catch (err: any) {
                toast.error(err?.message || 'Modrinth search failed.');
            } finally {
                setLoading(false);
            }
        },
        [serverId, toast]
    );

    useEffect(() => {
        void search('');
    }, [search]);

    const install = async (p: any) => {
        const id = p.project_id || p.id || p.slug;
        const versionId = selectedVersion[id];
        setInstalling((m) => ({ ...m, [id]: true }));
        try {
            await apiRequest(`/api/client/servers/${serverId}/plugins/install`, {
                method: 'POST',
                body: JSON.stringify({
                    projectId: id,
                    slug: p.slug,
                    title: p.title,
                    ...(versionId ? { versionId } : {}),
                }),
            });
            toast.success(`Installed ${p.title}! Restart server to load.`);
        } catch (err: any) {
            toast.error(err?.message || `Failed to install ${p.title}.`);
        } finally {
            setInstalling((m) => ({ ...m, [id]: false }));
        }
    };

    return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            <form
                onSubmit={(e) => {
                    e.preventDefault();
                    void search(query);
                }}
                style={{ display: 'flex', gap: 8 }}
            >
                <div style={{ position: 'relative', flex: 1 }}>
                    <Search size={15} style={{ position: 'absolute', left: 11, top: '50%', transform: 'translateY(-50%)', color: 'var(--ac-muted)' }} />
                    <input
                        className="ac-input"
                        style={{ paddingLeft: 35 }}
                        value={query}
                        onChange={(e) => setQuery(e.target.value)}
                        placeholder="Search Modrinth plugins & mods (e.g. ViaVersion, EssentialsX, LuckPerms, Lithium)…"
                    />
                </div>
                <button type="submit" className="ac-btn ac-btn-primary" disabled={loading}>
                    {loading ? 'Searching…' : 'Search'}
                </button>
            </form>

            <div className="ac-grid-3">
                {results.map((p) => {
                    const id = p.project_id || p.id || p.slug;
                    return (
                        <div key={id} className="ac-card ac-card-pad" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                                {p.icon_url ? (
                                    <img
                                        src={p.icon_url}
                                        alt=""
                                        width={38}
                                        height={38}
                                        style={{ width: 38, height: 38, borderRadius: 9, objectFit: 'cover', flexShrink: 0, background: '#111' }}
                                    />
                                ) : (
                                    <div style={{ width: 38, height: 38, borderRadius: 9, background: 'var(--ac-accent-soft)', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                                        <Package size={18} style={{ color: 'var(--ac-accent)' }} />
                                    </div>
                                )}
                                <div style={{ minWidth: 0 }}>
                                    <div style={{ fontWeight: 700, fontSize: 14, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                        {p.title}
                                    </div>
                                    <div style={{ fontSize: 11.5, color: 'var(--ac-muted)' }}>
                                        by {p.author || 'Modrinth'} • {Number(p.downloads || 0).toLocaleString()} DLs
                                    </div>
                                </div>
                            </div>
                            <p style={{ margin: 0, fontSize: 12, color: 'var(--ac-muted)', lineHeight: 1.45, flex: 1 }}>
                                {(p.description || '').slice(0, 120)}
                            </p>
                            {versionsByProj[id] && versionsByProj[id].length > 0 && (
                                <select
                                    className="ac-select ac-input-sm ac-mono"
                                    style={{ fontSize: 11 }}
                                    value={selectedVersion[id] || ''}
                                    onChange={(e) => setSelectedVersion((m) => ({ ...m, [id]: e.target.value }))}
                                >
                                    {versionsByProj[id].map((v: any) => (
                                        <option key={v.id} value={v.id}>
                                            {v.version_number} ({(v.game_versions || []).slice(0, 2).join(', ') || 'any'})
                                        </option>
                                    ))}
                                </select>
                            )}
                            <div style={{ display: 'flex', gap: 6 }}>
                                <button
                                    type="button"
                                    className="ac-btn ac-btn-primary ac-btn-sm"
                                    style={{ flex: 1 }}
                                    disabled={installing[id]}
                                    onClick={() => void install(p)}
                                >
                                    <Download size={13} /> {installing[id] ? 'Installing…' : selectedVersion[id] ? 'Install Selected' : 'Install Latest'}
                                </button>
                                {!versionsByProj[id] && (
                                    <button
                                        type="button"
                                        className="ac-btn ac-btn-sm"
                                        disabled={loadingVers[id]}
                                        onClick={() => void loadVersions(id)}
                                        title="Pick specific Minecraft version"
                                    >
                                        {loadingVers[id] ? '…' : 'Versions'}
                                    </button>
                                )}
                            </div>
                        </div>
                    );
                })}
            </div>
        </div>
    );
};

/* ======================== 3. SOFTWARE SWITCHER TAB ======================== */
const FALLBACK_SOFTWARE_CATALOG = [
    { id: 'paper', name: 'PaperMC', category: 'plugins', description: 'High-performance Spigot fork with async chunk loading & full plugin support.' },
    { id: 'purpur', name: 'Purpur', category: 'plugins', description: 'Drop-in Paper fork with extra gameplay features & low-lag tuning.' },
    { id: 'leaf', name: 'Leaf', category: 'plugins', description: 'Ultra-optimized Paper/Purpur fork built for low CPU & high TPS.' },
    { id: 'pufferfish', name: 'Pufferfish', category: 'plugins', description: 'Lightweight performance-focused Paper fork for SMPs.' },
    { id: 'folia', name: 'Folia', category: 'plugins', description: 'Regionized multithreaded Paper fork for huge player counts.' },
    { id: 'spigot', name: 'Spigot', category: 'plugins', description: 'Classic Bukkit/Spigot server compiled with official BuildTools.' },
    { id: 'vanilla', name: 'Vanilla', category: 'vanilla', description: 'Official unmodded Mojang Minecraft server.' },
    { id: 'fabric', name: 'Fabric', category: 'mods', description: 'Fast, lightweight modern mod loader (Lithium, Sodium, Cobblemon).' },
    { id: 'quilt', name: 'Quilt', category: 'mods', description: 'Modern Fabric-compatible mod loader with extra tooling.' },
    { id: 'forge', name: 'Forge', category: 'mods', description: 'Classic Forge mod loader for popular modpacks.' },
    { id: 'neoforge', name: 'NeoForge', category: 'mods', description: 'Next-gen Forge fork for modern 1.20.4–1.21+ modpacks.' },
    { id: 'arclight', name: 'Arclight', category: 'hybrid', description: 'Run Forge / NeoForge / Fabric mods together with Bukkit/Paper plugins.' },
    { id: 'mohist', name: 'Mohist', category: 'hybrid', description: 'Hybrid Forge mods + Spigot/Bukkit plugins server core.' },
    { id: 'velocity', name: 'Velocity', category: 'proxy', description: 'Modern high-speed PaperMC proxy for linking multi-server networks.' },
    { id: 'bungeecord', name: 'BungeeCord', category: 'proxy', description: 'Classic SpigotMC proxy for lobby + SMP networks.' },
];

export const SoftwareTab: React.FC<{ serverId: string }> = ({ serverId }) => {
    const toast = useToast();
    const [catalog, setCatalog] = useState<any[]>([]);
    const [current, setCurrent] = useState<any>(null);
    const [category, setCategory] = useState<'all' | 'plugins' | 'mods' | 'hybrid' | 'proxy' | 'vanilla'>('all');
    const [selectedSw, setSelectedSw] = useState('paper');
    const [versions, setVersions] = useState<string[]>([]);
    const [loadingVersions, setLoadingVersions] = useState(false);
    const [selectedVer, setSelectedVer] = useState('');
    const [wipeFiles, setWipeFiles] = useState(false);
    const [busy, setBusy] = useState(false);

    const loadCurrent = useCallback(async () => {
        const [catRes, curRes] = await Promise.allSettled([
            apiRequest<any>('/api/client/minecraft/catalog'),
            apiRequest<any>(`/api/client/servers/${serverId}/software`),
        ]);
        let foundList: any[] = [];
        if (catRes.status === 'fulfilled') {
            const v = catRes.value;
            const raw = v?.softwares || v?.software || v?.catalog || (Array.isArray(v) ? v : []);
            if (Array.isArray(raw)) foundList = raw.filter((item) => item && typeof item === 'object' && item.id);
        }
        if (curRes.status === 'fulfilled' && curRes.value) {
            const cv = curRes.value;
            if (foundList.length === 0 && Array.isArray(cv.softwares)) {
                foundList = cv.softwares.filter((item: any) => item && typeof item === 'object' && item.id);
            }
            setCurrent({
                software: cv.currentSoftware || cv.software || 'paper',
                version: cv.currentVersion || cv.version || 'latest',
                eggName: cv.currentEggName || cv.currentSoftware || 'Paper',
                jarFile: cv.jarFile || 'server.jar',
            });
            const activeSw = String(cv.currentSoftware || cv.software || '').toLowerCase();
            if (activeSw) setSelectedSw(activeSw);
        }
        if (foundList.length > 0) setCatalog(foundList);
    }, [serverId]);

    useEffect(() => {
        void loadCurrent();
    }, [loadCurrent]);

    useEffect(() => {
        if (!selectedSw) return;
        let cancelled = false;
        setVersions([]);
        setLoadingVersions(true);
        void apiRequest<any>(`/api/client/minecraft/versions/${encodeURIComponent(selectedSw)}`)
            .then((r) => {
                if (cancelled) return;
                const list: string[] = r?.versions || (Array.isArray(r) ? r : []);
                setVersions(list);
                setSelectedVer(list[0] || 'latest');
            })
            .catch(() => {
                if (!cancelled) {
                    setVersions([]);
                    setSelectedVer('latest');
                }
            })
            .finally(() => {
                if (!cancelled) setLoadingVersions(false);
            });
        return () => {
            cancelled = true;
        };
    }, [selectedSw]);

    const swItems = catalog.length > 0 ? catalog : FALLBACK_SOFTWARE_CATALOG;
    const visibleItems = category === 'all' ? swItems : swItems.filter((sw) => (sw.category || 'plugins') === category);
    const activeMeta = swItems.find((s) => s.id === selectedSw);

    const installSw = async () => {
        setBusy(true);
        try {
            const out = await apiRequest<any>(`/api/client/servers/${serverId}/software`, {
                method: 'POST',
                body: JSON.stringify({
                    software: selectedSw,
                    mcVersion: selectedVer || 'latest',
                    version: selectedVer || 'latest',
                    wipeWorld: wipeFiles,
                    wipe: wipeFiles,
                }),
            });
            const installedVer = out?.installedMcVersion || selectedVer || 'latest';
            setCurrent((prev: any) => ({
                ...(prev || {}),
                software: selectedSw,
                version: installedVer,
                eggName: activeMeta?.name || selectedSw,
            }));
            toast.success(`Installed ${activeMeta?.name || selectedSw} ${installedVer}! Start your server from Console.`);
            void loadCurrent();
        } catch (err: any) {
            toast.error(err?.message || 'Software switch failed.');
        } finally {
            setBusy(false);
        }
    };

    const catBadgeStyle = (cat: string): React.CSSProperties => {
        const colors: Record<string, { bg: string; fg: string }> = {
            plugins: { bg: 'rgba(16,185,129,0.14)', fg: '#6ee7b7' },
            mods: { bg: 'rgba(245,158,11,0.14)', fg: '#fcd34d' },
            hybrid: { bg: 'rgba(236,72,153,0.14)', fg: '#f9a8d4' },
            proxy: { bg: 'rgba(34,211,238,0.14)', fg: '#67e8f9' },
            vanilla: { bg: 'rgba(74,222,128,0.14)', fg: '#86efac' },
        };
        const c = colors[cat] || colors.plugins;
        return {
            fontSize: 9.5,
            fontWeight: 800,
            textTransform: 'uppercase',
            letterSpacing: '0.05em',
            padding: '2px 6px',
            borderRadius: 6,
            background: c.bg,
            color: c.fg,
        };
    };

    return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            {current && (
                <div className="ac-card ac-card-pad" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                        <SoftwareBlock software={current.software || 'paper'} size={38} />
                        <div>
                            <div style={{ fontSize: 11, color: 'var(--ac-muted)', textTransform: 'uppercase', fontWeight: 700 }}>Current Engine</div>
                            <div className="ac-h2" style={{ textTransform: 'capitalize' }}>
                                {current.eggName || current.software || 'paper'} • <span className="ac-mono">{current.version || 'latest'}</span>
                            </div>
                        </div>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <span className="ac-badge ac-badge-muted">{swItems.length} Engines Available</span>
                        <span className="ac-badge ac-badge-accent">{current.jarFile || 'server.jar'}</span>
                    </div>
                </div>
            )}

            {/* Category Filter Pills */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                {(
                    [
                        ['all', `All (${swItems.length})`],
                        ['plugins', 'Plugins'],
                        ['mods', 'Mods'],
                        ['hybrid', 'Mods + Plugins'],
                        ['proxy', 'Proxies'],
                        ['vanilla', 'Vanilla'],
                    ] as const
                ).map(([key, label]) => (
                    <button
                        key={key}
                        type="button"
                        onClick={() => setCategory(key)}
                        className={`ac-btn ac-btn-sm ${category === key ? 'ac-btn-primary' : ''}`}
                    >
                        {label}
                    </button>
                ))}
            </div>

            <div className="ac-grid-3">
                {visibleItems.map((sw: any) => {
                    const id = String(sw.id || sw.key || sw.name || '').toLowerCase();
                    const active = selectedSw === id;
                    return (
                        <button
                            key={id}
                            type="button"
                            onClick={() => setSelectedSw(id)}
                            className="ac-card ac-card-pad"
                            style={{
                                textAlign: 'left',
                                cursor: 'pointer',
                                display: 'flex',
                                alignItems: 'flex-start',
                                gap: 12,
                                borderColor: active ? 'var(--ac-accent)' : undefined,
                                background: active ? 'var(--ac-accent-soft)' : undefined,
                            }}
                        >
                            <SoftwareBlock software={id} size={34} />
                            <div style={{ flex: 1, minWidth: 0 }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                    <span style={{ fontWeight: 700, fontSize: 14, color: 'var(--ac-text)' }}>{sw.name || id}</span>
                                    {sw.category && <span style={catBadgeStyle(sw.category)}>{sw.category}</span>}
                                </div>
                                <div style={{ fontSize: 11.5, color: 'var(--ac-muted)', marginTop: 3, lineHeight: 1.35 }}>
                                    {sw.description || sw.tagline || 'Minecraft server engine'}
                                </div>
                            </div>
                            {active && <CheckCircle2 size={16} style={{ color: 'var(--ac-accent)', flexShrink: 0, marginTop: 2 }} />}
                        </button>
                    );
                })}
            </div>

            <div className="ac-card ac-card-pad" style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'flex-end', gap: 12 }}>
                <div style={{ flex: '1 1 220px' }}>
                    <label className="ac-label">
                        Minecraft Version for {activeMeta?.name || selectedSw}
                        {loadingVersions ? ' (loading…)' : versions.length ? ` (${versions.length} builds)` : ''}
                    </label>
                    <select
                        className="ac-select ac-mono"
                        value={selectedVer}
                        disabled={loadingVersions}
                        onChange={(e) => setSelectedVer(e.target.value)}
                    >
                        {versions.length === 0 ? (
                            <option value="latest">{loadingVersions ? 'Fetching versions…' : 'latest'}</option>
                        ) : (
                            versions.slice(0, 60).map((v) => <option key={v} value={v}>{v}</option>)
                        )}
                    </select>
                </div>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 7, fontSize: 12.5, color: '#fca5a5', cursor: 'pointer', height: 38 }}>
                    <input type="checkbox" checked={wipeFiles} onChange={(e) => setWipeFiles(e.target.checked)} />
                    Wipe world &amp; existing files (leave unchecked to keep your world!)
                </label>
                <button type="button" className="ac-btn ac-btn-primary" disabled={busy || loadingVersions} onClick={() => void installSw()}>
                    <Download size={14} /> {busy ? 'Installing…' : `Install ${activeMeta?.name || selectedSw}`}
                </button>
            </div>
        </div>
    );
};

/* ======================== 4. BACKUPS TAB ======================== */
export const BackupsTab: React.FC<{ serverId: string }> = ({ serverId }) => {
    const toast = useToast();
    const [list, setList] = useState<any[]>([]);
    const [name, setName] = useState('');
    const [busy, setBusy] = useState(false);
    const [restoreId, setRestoreId] = useState<string | null>(null);
    const [deleteId, setDeleteId] = useState<string | null>(null);

    const load = useCallback(async () => {
        try {
            const res = await apiRequest<any>(`/api/client/servers/${serverId}/backups`);
            setList((res?.data || []).map((d: any) => d.attributes || d));
        } catch (err: any) {
            toast.error(err?.message || 'Failed to load backups.');
        }
    }, [serverId, toast]);

    useEffect(() => {
        void load();
    }, [load]);

    const create = async (e: React.FormEvent) => {
        e.preventDefault();
        setBusy(true);
        try {
            await apiRequest(`/api/client/servers/${serverId}/backups`, {
                method: 'POST',
                body: JSON.stringify({ name: name.trim() || `Backup ${new Date().toISOString().slice(0, 16)}` }),
            });
            setName('');
            toast.success('Backup created!');
            await load();
        } catch (err: any) {
            toast.error(err?.message || 'Backup failed.');
        } finally {
            setBusy(false);
        }
    };

    const download = async (uuid: string) => {
        try {
            const res = await apiRequest<any>(`/api/client/servers/${serverId}/backups/${uuid}/download`);
            const url = res?.attributes?.url || res?.url;
            if (url) window.open(url, '_blank');
        } catch (err: any) {
            toast.error(err?.message || 'Download failed.');
        }
    };

    const toggleLock = async (uuid: string) => {
        try {
            await apiRequest(`/api/client/servers/${serverId}/backups/${uuid}/lock`, { method: 'POST' });
            await load();
        } catch (err: any) {
            toast.error(err?.message || 'Could not toggle lock.');
        }
    };

    return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            <form onSubmit={create} className="ac-card ac-card-pad" style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
                <Archive size={17} style={{ color: 'var(--ac-accent)' }} />
                <input
                    className="ac-input ac-input-sm"
                    style={{ flex: '1 1 220px' }}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Backup label (e.g. Before Nether Reset)"
                />
                <button type="submit" className="ac-btn ac-btn-primary ac-btn-sm" disabled={busy}>
                    <Plus size={14} /> {busy ? 'Archiving…' : 'Create Backup'}
                </button>
            </form>

            <div className="ac-card">
                <div className="ac-table-wrap">
                    <table className="ac-table">
                        <thead>
                            <tr>
                                <th>Name</th>
                                <th>Size</th>
                                <th>Status</th>
                                <th>Created</th>
                                <th style={{ textAlign: 'right' }}>Actions</th>
                            </tr>
                        </thead>
                        <tbody>
                            {list.length === 0 ? (
                                <tr>
                                    <td colSpan={5} style={{ textAlign: 'center', color: 'var(--ac-muted)', padding: 30 }}>
                                        No backups yet.
                                    </td>
                                </tr>
                            ) : (
                                list.map((b) => (
                                    <tr key={b.uuid}>
                                        <td style={{ fontWeight: 600 }}>
                                            {b.is_locked && <Lock size={12} style={{ marginRight: 6, color: '#fbbf24' }} />}
                                            {b.name}
                                        </td>
                                        <td className="ac-mono" style={{ fontSize: 12 }}>{formatBytes(b.bytes)}</td>
                                        <td>
                                            <span className={`ac-badge ${b.is_successful ? 'ac-badge-running' : 'ac-badge-starting'}`}>
                                                {b.is_successful ? 'Ready' : b.completed_at ? 'Failed' : 'In Progress'}
                                            </span>
                                        </td>
                                        <td style={{ fontSize: 12, color: 'var(--ac-muted)' }}>
                                            {b.created_at ? new Date(b.created_at).toLocaleString() : '—'}
                                        </td>
                                        <td style={{ textAlign: 'right' }}>
                                            <div style={{ display: 'inline-flex', gap: 5 }}>
                                                <button type="button" className="ac-btn ac-btn-xs" onClick={() => void toggleLock(b.uuid)} title="Lock/Unlock">
                                                    {b.is_locked ? <Unlock size={12} /> : <Lock size={12} />}
                                                </button>
                                                <button type="button" className="ac-btn ac-btn-xs" onClick={() => void download(b.uuid)} title="Download">
                                                    <Download size={12} />
                                                </button>
                                                <button type="button" className="ac-btn ac-btn-xs ac-btn-warn" onClick={() => setRestoreId(b.uuid)} title="Restore">
                                                    <RotateCcw size={12} /> Restore
                                                </button>
                                                {!b.is_locked && (
                                                    <button type="button" className="ac-btn ac-btn-xs ac-btn-danger" onClick={() => setDeleteId(b.uuid)} title="Delete">
                                                        <Trash2 size={12} />
                                                    </button>
                                                )}
                                            </div>
                                        </td>
                                    </tr>
                                ))
                            )}
                        </tbody>
                    </table>
                </div>
            </div>

            <ConfirmModal
                open={Boolean(restoreId)}
                title="Restore backup?"
                message="The server will stop and files will be overwritten with this archive. Continue?"
                confirmLabel="Restore Backup"
                onConfirm={async () => {
                    if (!restoreId) return;
                    try {
                        await apiRequest(`/api/client/servers/${serverId}/backups/${restoreId}/restore`, {
                            method: 'POST',
                            body: JSON.stringify({ truncate: true }),
                        });
                        toast.success('Backup restored cleanly!');
                    } catch (err: any) {
                        toast.error(err?.message || 'Restore failed.');
                    } finally {
                        setRestoreId(null);
                    }
                }}
                onCancel={() => setRestoreId(null)}
            />

            <ConfirmModal
                open={Boolean(deleteId)}
                title="Delete backup?"
                message="Permanently delete this backup archive?"
                confirmLabel="Delete"
                onConfirm={async () => {
                    if (!deleteId) return;
                    try {
                        await apiRequest(`/api/client/servers/${serverId}/backups/${deleteId}`, { method: 'DELETE' });
                        toast.success('Backup deleted.');
                        await load();
                    } catch (err: any) {
                        toast.error(err?.message || 'Delete failed.');
                    } finally {
                        setDeleteId(null);
                    }
                }}
                onCancel={() => setDeleteId(null)}
            />
        </div>
    );
};

/* ======================== 5. SCHEDULES TAB ======================== */
export const SchedulesTab: React.FC<{ serverId: string }> = ({ serverId }) => {
    const toast = useToast();
    const [items, setItems] = useState<any[]>([]);
    const [name, setName] = useState('');
    const [minute, setMinute] = useState('0');
    const [hour, setHour] = useState('*/6');
    const [taskAction, setTaskAction] = useState<'command' | 'power' | 'backup'>('command');
    const [taskPayload, setTaskPayload] = useState('save-all');

    const load = useCallback(async () => {
        try {
            const res = await apiRequest<any>(`/api/client/servers/${serverId}/schedules`);
            setItems((res?.data || []).map((d: any) => d.attributes || d));
        } catch (err: any) {
            toast.error(err?.message || 'Failed to load schedules.');
        }
    }, [serverId, toast]);

    useEffect(() => {
        void load();
    }, [load]);

    const create = async (e: React.FormEvent) => {
        e.preventDefault();
        try {
            const res = await apiRequest<any>(`/api/client/servers/${serverId}/schedules`, {
                method: 'POST',
                body: JSON.stringify({
                    name: name.trim() || 'Auto Task',
                    minute,
                    hour,
                    day_of_week: '*',
                    month: '*',
                    day_of_month: '*',
                    is_active: true,
                    only_when_online: true,
                }),
            });
            const schedId = res?.attributes?.id || res?.id;
            if (schedId) {
                await apiRequest(`/api/client/servers/${serverId}/schedules/${schedId}/tasks`, {
                    method: 'POST',
                    body: JSON.stringify({ action: taskAction, payload: taskPayload, time_offset: 0 }),
                });
            }
            setName('');
            toast.success('Schedule & initial task created!');
            await load();
        } catch (err: any) {
            toast.error(err?.message || 'Could not create schedule.');
        }
    };

    const runNow = async (id: number) => {
        try {
            await apiRequest(`/api/client/servers/${serverId}/schedules/${id}/execute`, { method: 'POST' });
            toast.success('Schedule triggered!');
        } catch (err: any) {
            toast.error(err?.message || 'Execution failed.');
        }
    };

    const remove = async (id: number) => {
        try {
            await apiRequest(`/api/client/servers/${serverId}/schedules/${id}`, { method: 'DELETE' });
            toast.success('Schedule deleted.');
            await load();
        } catch (err: any) {
            toast.error(err?.message || 'Delete failed.');
        }
    };

    return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            <form onSubmit={create} className="ac-card ac-card-pad" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <Calendar size={16} style={{ color: 'var(--ac-accent)' }} />
                    <h2 className="ac-h2">Create Cron Schedule</h2>
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 10 }}>
                    <div>
                        <label className="ac-label">Schedule Name</label>
                        <input className="ac-input ac-input-sm" required value={name} onChange={(e) => setName(e.target.value)} placeholder="Daily Save & Restart" />
                    </div>
                    <div>
                        <label className="ac-label">Cron Minute</label>
                        <input className="ac-input ac-input-sm ac-mono" value={minute} onChange={(e) => setMinute(e.target.value)} />
                    </div>
                    <div>
                        <label className="ac-label">Cron Hour</label>
                        <input className="ac-input ac-input-sm ac-mono" value={hour} onChange={(e) => setHour(e.target.value)} />
                    </div>
                    <div>
                        <label className="ac-label">Task Action</label>
                        <select className="ac-select ac-input-sm" value={taskAction} onChange={(e) => setTaskAction(e.target.value as any)}>
                            <option value="command">Send Command</option>
                            <option value="power">Power Action</option>
                            <option value="backup">Create Backup</option>
                        </select>
                    </div>
                    <div>
                        <label className="ac-label">Payload</label>
                        <input
                            className="ac-input ac-input-sm ac-mono"
                            value={taskPayload}
                            onChange={(e) => setTaskPayload(e.target.value)}
                            placeholder={taskAction === 'power' ? 'restart' : 'save-all'}
                        />
                    </div>
                </div>
                <button type="submit" className="ac-btn ac-btn-primary ac-btn-sm" style={{ alignSelf: 'flex-start' }}>
                    <Plus size={14} /> Add Schedule
                </button>
            </form>

            <div className="ac-card">
                <div className="ac-table-wrap">
                    <table className="ac-table">
                        <thead>
                            <tr>
                                <th>Name</th>
                                <th>Cron</th>
                                <th>Status</th>
                                <th>Next Run</th>
                                <th style={{ textAlign: 'right' }}>Actions</th>
                            </tr>
                        </thead>
                        <tbody>
                            {items.length === 0 ? (
                                <tr><td colSpan={5} style={{ textAlign: 'center', color: 'var(--ac-muted)', padding: 28 }}>No automated schedules yet.</td></tr>
                            ) : (
                                items.map((s) => (
                                    <tr key={s.id}>
                                        <td style={{ fontWeight: 600 }}>{s.name}</td>
                                        <td className="ac-mono" style={{ fontSize: 12 }}>
                                            {s.cron?.minute} {s.cron?.hour} {s.cron?.day_of_month} {s.cron?.month} {s.cron?.day_of_week}
                                        </td>
                                        <td>
                                            <span className={`ac-badge ${s.is_active ? 'ac-badge-running' : 'ac-badge-offline'}`}>
                                                {s.is_processing ? 'Running' : s.is_active ? 'Active' : 'Paused'}
                                            </span>
                                        </td>
                                        <td style={{ fontSize: 12, color: 'var(--ac-muted)' }}>
                                            {s.next_run_at ? new Date(s.next_run_at).toLocaleString() : '—'}
                                        </td>
                                        <td style={{ textAlign: 'right' }}>
                                            <div style={{ display: 'inline-flex', gap: 5 }}>
                                                <button type="button" className="ac-btn ac-btn-xs ac-btn-success" onClick={() => void runNow(s.id)}>
                                                    <Play size={11} /> Run
                                                </button>
                                                <button type="button" className="ac-btn ac-btn-xs ac-btn-danger" onClick={() => void remove(s.id)}>
                                                    <Trash2 size={11} />
                                                </button>
                                            </div>
                                        </td>
                                    </tr>
                                ))
                            )}
                        </tbody>
                    </table>
                </div>
            </div>
        </div>
    );
};

/* ======================== 6. DATABASES TAB ======================== */
export const DatabasesTab: React.FC<{ serverId: string }> = ({ serverId }) => {
    const toast = useToast();
    const [dbs, setDbs] = useState<any[]>([]);
    const [dbName, setDbName] = useState('');
    const [remote, setRemote] = useState('%');

    const load = useCallback(async () => {
        try {
            const res = await apiRequest<any>(`/api/client/servers/${serverId}/databases?include=password`);
            setDbs((res?.data || []).map((d: any) => d.attributes || d));
        } catch (err: any) {
            toast.error(err?.message || 'Failed to load databases.');
        }
    }, [serverId, toast]);

    useEffect(() => {
        void load();
    }, [load]);

    const create = async (e: React.FormEvent) => {
        e.preventDefault();
        try {
            await apiRequest(`/api/client/servers/${serverId}/databases`, {
                method: 'POST',
                body: JSON.stringify({ database: dbName.trim(), remote: remote.trim() || '%' }),
            });
            setDbName('');
            toast.success('Database created!');
            await load();
        } catch (err: any) {
            toast.error(err?.message || 'Failed to create database.');
        }
    };

    const rotate = async (id: string) => {
        try {
            await apiRequest(`/api/client/servers/${serverId}/databases/${id}/rotate-password`, { method: 'POST' });
            toast.success('Database password rotated!');
            await load();
        } catch (err: any) {
            toast.error(err?.message || 'Rotate failed.');
        }
    };

    const remove = async (id: string) => {
        try {
            await apiRequest(`/api/client/servers/${serverId}/databases/${id}`, { method: 'DELETE' });
            toast.success('Database deleted.');
            await load();
        } catch (err: any) {
            toast.error(err?.message || 'Delete failed.');
        }
    };

    return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            <form onSubmit={create} className="ac-card ac-card-pad" style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
                <Database size={16} style={{ color: 'var(--ac-accent)' }} />
                <input className="ac-input ac-input-sm" style={{ flex: '1 1 180px' }} required value={dbName} onChange={(e) => setDbName(e.target.value)} placeholder="Database suffix (e.g. luckperms)" />
                <input className="ac-input ac-input-sm ac-mono" style={{ width: 140 }} value={remote} onChange={(e) => setRemote(e.target.value)} placeholder="%" />
                <button type="submit" className="ac-btn ac-btn-primary ac-btn-sm"><Plus size={14} /> Create DB</button>
            </form>
            <div className="ac-card">
                <div className="ac-table-wrap">
                    <table className="ac-table">
                        <thead>
                            <tr><th>Name</th><th>Endpoint</th><th>Username</th><th>Password</th><th style={{ textAlign: 'right' }}>Actions</th></tr>
                        </thead>
                        <tbody>
                            {dbs.length === 0 ? (
                                <tr><td colSpan={5} style={{ textAlign: 'center', color: 'var(--ac-muted)', padding: 28 }}>No databases allocated.</td></tr>
                            ) : (
                                dbs.map((d) => {
                                    const pw = d.relationships?.password?.attributes?.password || '';
                                    return (
                                        <tr key={d.id}>
                                            <td className="ac-mono" style={{ fontWeight: 600 }}>{d.name}</td>
                                            <td className="ac-mono" style={{ fontSize: 12 }}>{d.host?.address}:{d.host?.port}</td>
                                            <td className="ac-mono" style={{ fontSize: 12 }}>{d.username}</td>
                                            <td>
                                                {pw ? (
                                                    <button type="button" className="ac-btn ac-btn-xs ac-mono" onClick={() => void copyToClipboard(pw).then(() => toast.success('Password copied!'))}>
                                                        <Copy size={11} /> Copy
                                                    </button>
                                                ) : '••••••'}
                                            </td>
                                            <td style={{ textAlign: 'right' }}>
                                                <div style={{ display: 'inline-flex', gap: 5 }}>
                                                    <button type="button" className="ac-btn ac-btn-xs" onClick={() => void rotate(d.id)} title="Rotate password"><KeyRound size={11} /></button>
                                                    <button type="button" className="ac-btn ac-btn-xs ac-btn-danger" onClick={() => void remove(d.id)} title="Delete"><Trash2 size={11} /></button>
                                                </div>
                                            </td>
                                        </tr>
                                    );
                                })
                            )}
                        </tbody>
                    </table>
                </div>
            </div>
        </div>
    );
};

/* ======================== 7. SUBUSERS TAB ======================== */
const COMMON_PERMS = [
    'websocket.connect',
    'control.console',
    'control.start',
    'control.stop',
    'control.restart',
    'file.read',
    'file.read-content',
    'file.create',
    'file.update',
    'file.delete',
    'file.archive',
    'backup.read',
    'backup.create',
    'backup.download',
    'backup.restore',
    'schedule.read',
    'allocation.read',
    'startup.read',
];

export const SubusersTab: React.FC<{ serverId: string }> = ({ serverId }) => {
    const toast = useToast();
    const [users, setUsers] = useState<any[]>([]);
    const [email, setEmail] = useState('');
    const [perms, setPerms] = useState<Set<string>>(new Set(['websocket.connect', 'control.console', 'control.start', 'control.stop', 'file.read']));

    const load = useCallback(async () => {
        try {
            const res = await apiRequest<any>(`/api/client/servers/${serverId}/users`);
            setUsers((res?.data || []).map((d: any) => d.attributes || d));
        } catch (err: any) {
            toast.error(err?.message || 'Failed to load subusers.');
        }
    }, [serverId, toast]);

    useEffect(() => {
        void load();
    }, [load]);

    const invite = async (e: React.FormEvent) => {
        e.preventDefault();
        try {
            await apiRequest(`/api/client/servers/${serverId}/users`, {
                method: 'POST',
                body: JSON.stringify({ email: email.trim(), permissions: Array.from(perms) }),
            });
            setEmail('');
            toast.success('Subuser added!');
            await load();
        } catch (err: any) {
            toast.error(err?.message || 'Failed to invite subuser.');
        }
    };

    const remove = async (uuid: string) => {
        try {
            await apiRequest(`/api/client/servers/${serverId}/users/${uuid}`, { method: 'DELETE' });
            toast.success('Subuser removed.');
            await load();
        } catch (err: any) {
            toast.error(err?.message || 'Failed to remove subuser.');
        }
    };

    return (
        <div className="ac-grid-2">
            <form onSubmit={invite} className="ac-card ac-card-pad" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <UserPlus size={16} style={{ color: 'var(--ac-accent)' }} />
                    <h2 className="ac-h2">Invite Subuser</h2>
                </div>
                <div>
                    <label className="ac-label">Registered User Email</label>
                    <input className="ac-input" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="mod@example.com" />
                </div>
                <div>
                    <label className="ac-label">Permissions ({perms.size} selected — strict RBAC enforced)</label>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 6, maxHeight: 220, overflowY: 'auto', padding: 8, borderRadius: 8, background: 'rgba(0,0,0,0.28)', border: '1px solid var(--ac-border)' }}>
                        {COMMON_PERMS.map((p) => (
                            <label key={p} style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5, cursor: 'pointer' }} className="ac-mono">
                                <input
                                    type="checkbox"
                                    checked={perms.has(p)}
                                    onChange={(e) => {
                                        const next = new Set(perms);
                                        if (e.target.checked) next.add(p);
                                        else next.delete(p);
                                        setPerms(next);
                                    }}
                                />
                                {p}
                            </label>
                        ))}
                    </div>
                </div>
                <button type="submit" className="ac-btn ac-btn-primary ac-btn-sm" style={{ alignSelf: 'flex-start' }}>
                    Add Subuser
                </button>
            </form>

            <div className="ac-card">
                <div className="ac-panel-header"><h2 className="ac-h2">Shared Access ({users.length})</h2></div>
                <div className="ac-card-pad" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    {users.length === 0 ? (
                        <span className="ac-muted" style={{ fontSize: 13 }}>No subusers added yet.</span>
                    ) : (
                        users.map((u) => (
                            <div key={u.uuid} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '10px 12px', borderRadius: 10, background: 'rgba(255,255,255,0.03)', border: '1px solid var(--ac-border)' }}>
                                <div>
                                    <div style={{ fontWeight: 600 }}>{u.username}</div>
                                    <div style={{ fontSize: 11.5, color: 'var(--ac-muted)' }}>
                                        {u.email} • {(u.permissions || []).length} permissions
                                    </div>
                                </div>
                                <button type="button" className="ac-btn ac-btn-xs ac-btn-danger" onClick={() => void remove(u.uuid)}>
                                    <Trash2 size={12} />
                                </button>
                            </div>
                        ))
                    )}
                </div>
            </div>
        </div>
    );
};

/* ======================== 8. STARTUP & SETTINGS TAB ======================== */
export const StartupSettingsTab: React.FC<{
    serverId: string;
    serverName: string;
    serverDesc?: string;
    onRenamed: (name: string) => void;
}> = ({ serverId, serverName, serverDesc = '', onRenamed }) => {
    const toast = useToast();
    const [startup, setStartup] = useState<any>(null);
    const [vars, setVars] = useState<any[]>([]);
    const [name, setName] = useState(serverName);
    const [desc, setDesc] = useState(serverDesc);
    const [autoStart, setAutoStart] = useState<boolean>(true);
    const [restartPolicy, setRestartPolicy] = useState<'on-failure' | 'always' | 'never'>('on-failure');
    const [autoBusy, setAutoBusy] = useState(false);
    const [reinstallOpen, setReinstallOpen] = useState(false);
    const [busy, setBusy] = useState(false);

    const load = useCallback(async () => {
        try {
            const res = await apiRequest<any>(`/api/client/servers/${serverId}/startup`);
            const meta = res?.meta || {};
            setStartup(meta);
            if (typeof meta.auto_start === 'boolean') setAutoStart(meta.auto_start);
            if (meta.restart_policy === 'always' || meta.restart_policy === 'never' || meta.restart_policy === 'on-failure') {
                setRestartPolicy(meta.restart_policy);
            }
            setVars((res?.data || []).map((d: any) => d.attributes || d));
        } catch (err: any) {
            toast.error(err?.message || 'Failed to load startup settings.');
        }
    }, [serverId, toast]);

    const saveAutoStart = async (nextAuto: boolean, nextPolicy: 'on-failure' | 'always' | 'never') => {
        setAutoBusy(true);
        try {
            await apiRequest(`/api/client/servers/${serverId}/settings/auto-start`, {
                method: 'PUT',
                body: JSON.stringify({ auto_start: nextAuto, restart_policy: nextPolicy }),
            });
            setAutoStart(nextAuto);
            setRestartPolicy(nextPolicy);
            toast.success(`Boot auto-restart ${nextAuto ? 'enabled' : 'disabled'} (${nextPolicy}).`);
        } catch (err: any) {
            toast.error(err?.message || 'Failed to save auto-restart setting.');
        } finally {
            setAutoBusy(false);
        }
    };

    useEffect(() => {
        void load();
    }, [load]);

    const saveVar = async (key: string, value: string) => {
        try {
            await apiRequest(`/api/client/servers/${serverId}/startup/variable`, {
                method: 'PUT',
                body: JSON.stringify({ key, value }),
            });
            toast.success(`Updated ${key}`);
            await load();
        } catch (err: any) {
            toast.error(err?.message || `Failed to update ${key}.`);
        }
    };

    const setJavaImage = async (docker_image: string) => {
        try {
            await apiRequest(`/api/client/servers/${serverId}/settings/docker-image`, {
                method: 'PUT',
                body: JSON.stringify({ docker_image }),
            });
            toast.success('Java runtime updated! Restart server to use it.');
            await load();
        } catch (err: any) {
            toast.error(err?.message || 'Failed to update Java runtime.');
        }
    };

    const rename = async (e: React.FormEvent) => {
        e.preventDefault();
        setBusy(true);
        try {
            await apiRequest(`/api/client/servers/${serverId}/settings/rename`, {
                method: 'POST',
                body: JSON.stringify({ name: name.trim(), description: desc.trim() }),
            });
            onRenamed(name.trim());
            toast.success('Server details updated.');
        } catch (err: any) {
            toast.error(err?.message || 'Rename failed.');
        } finally {
            setBusy(false);
        }
    };

    const images = Object.entries(startup?.docker_images || {
        'Java 21 (Recommended)': 'ghcr.io/pterodactyl/yolks:java_21',
        'Java 17': 'ghcr.io/pterodactyl/yolks:java_17',
        'Java 11': 'ghcr.io/pterodactyl/yolks:java_11',
        'Java 8': 'ghcr.io/pterodactyl/yolks:java_8',
    });

    return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            <div className="ac-card ac-card-pad" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <Cpu size={16} style={{ color: 'var(--ac-accent)' }} />
                    <h2 className="ac-h2">Startup Command & Java Runtime</h2>
                </div>
                <div className="ac-code-box">{startup?.startup_command || 'java -Xms128M -Xmx{{SERVER_MEMORY}}M -jar {{SERVER_JARFILE}}'}</div>
                <div style={{ maxWidth: 360 }}>
                    <label className="ac-label">Java Runtime Profile</label>
                    <select className="ac-select" onChange={(e) => void setJavaImage(e.target.value)} defaultValue="">
                        <option value="" disabled>Select Java version…</option>
                        {images.map(([label, img]) => (
                            <option key={String(img)} value={String(img)}>{label}</option>
                        ))}
                    </select>
                </div>
            </div>

            {vars.length > 0 && (
                <div className="ac-grid-2">
                    {vars.map((v) => (
                        <div key={v.env_variable} className="ac-card ac-card-pad" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                <span style={{ fontWeight: 700, fontSize: 13 }}>{v.name}</span>
                                <span className="ac-kbd">{v.env_variable}</span>
                            </div>
                            <div style={{ fontSize: 11.5, color: 'var(--ac-muted)' }}>{v.description}</div>
                            <div style={{ display: 'flex', gap: 6 }}>
                                <input
                                    className="ac-input ac-input-sm ac-mono"
                                    defaultValue={v.server_value ?? v.default_value ?? ''}
                                    disabled={!v.is_editable}
                                    onBlur={(e) => {
                                        if (e.target.value !== (v.server_value ?? v.default_value ?? '')) {
                                            void saveVar(v.env_variable, e.target.value);
                                        }
                                    }}
                                />
                            </div>
                        </div>
                    ))}
                </div>
            )}

            <div className="ac-card ac-card-pad" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <RotateCcw size={16} style={{ color: 'var(--ac-accent)' }} />
                        <div>
                            <h2 className="ac-h2" style={{ margin: 0 }}>VPS Reboot &amp; Crash Auto-Restart</h2>
                            <div style={{ fontSize: 12, color: 'var(--ac-muted)' }}>
                                Automatically restarts this server if the VPS crashes, stops, or reboots (and when a remote node reconnects).
                            </div>
                        </div>
                    </div>
                    <span className={`ac-badge ${autoStart ? 'ac-badge-success' : 'ac-badge-muted'}`} style={{ fontSize: 10.5 }}>
                        {autoStart ? 'AUTO-START ON' : 'MANUAL ONLY'}
                    </span>
                </div>
                <div className="ac-grid-2" style={{ gap: 12, alignItems: 'center' }}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '10px 12px', borderRadius: 10, background: 'rgba(255,255,255,0.03)', border: '1px solid var(--ac-border)' }}>
                        <div>
                            <div style={{ fontWeight: 600, fontSize: 13 }}>Auto-Start on VPS Boot</div>
                            <div style={{ fontSize: 11.5, color: 'var(--ac-muted)' }}>
                                Restores server automatically if it was running prior to shutdown/crash.
                            </div>
                        </div>
                        <button
                            type="button"
                            disabled={autoBusy}
                            className={`ac-switch ${autoStart ? 'on' : ''}`}
                            onClick={() => void saveAutoStart(!autoStart, restartPolicy)}
                            aria-label="Toggle server auto-start on VPS boot"
                        />
                    </div>
                    <div>
                        <label className="ac-label">Restart Policy</label>
                        <select
                            className="ac-select"
                            disabled={autoBusy}
                            value={restartPolicy}
                            onChange={(e) => void saveAutoStart(autoStart, e.target.value as 'on-failure' | 'always' | 'never')}
                        >
                            <option value="on-failure">On Crash / Reboot (recommended — respects manual Stop)</option>
                            <option value="always">Always Running (auto-start on every boot even if stopped)</option>
                            <option value="never">Never Auto-Restart on Java Crash</option>
                        </select>
                    </div>
                </div>
            </div>

            <div className="ac-grid-2">
                <form onSubmit={rename} className="ac-card ac-card-pad" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <Settings size={16} style={{ color: 'var(--ac-accent-2)' }} />
                        <h2 className="ac-h2">Server Identity</h2>
                    </div>
                    <div>
                        <label className="ac-label">Server Name</label>
                        <input className="ac-input" required value={name} onChange={(e) => setName(e.target.value)} />
                    </div>
                    <div>
                        <label className="ac-label">Description</label>
                        <input className="ac-input" value={desc} onChange={(e) => setDesc(e.target.value)} />
                    </div>
                    <button type="submit" className="ac-btn ac-btn-primary ac-btn-sm" disabled={busy} style={{ alignSelf: 'flex-start' }}>
                        <Save size={13} /> Save Details
                    </button>
                </form>

                <div className="ac-card ac-card-pad" style={{ borderColor: 'rgba(239,68,68,0.32)', display: 'flex', flexDirection: 'column', gap: 10 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, color: '#fca5a5' }}>
                        <AlertTriangle size={16} />
                        <h2 className="ac-h2">Reinstall Server Engine</h2>
                    </div>
                    <p className="ac-muted" style={{ fontSize: 12.5, margin: 0 }}>
                        Re-downloads the server JAR and regenerates default startup configuration. World folders are preserved unless manually deleted in Files.
                    </p>
                    <button type="button" className="ac-btn ac-btn-danger ac-btn-sm" style={{ alignSelf: 'flex-start', marginTop: 'auto' }} onClick={() => setReinstallOpen(true)}>
                        Reinstall Server
                    </button>
                </div>
            </div>

            <ConfirmModal
                open={reinstallOpen}
                title="Reinstall server?"
                message="Your server will be stopped and the active server JAR will be re-installed."
                confirmLabel="Reinstall Now"
                onConfirm={async () => {
                    try {
                        await apiRequest(`/api/client/servers/${serverId}/settings/reinstall`, { method: 'POST' });
                        toast.success('Server reinstall started!');
                    } catch (err: any) {
                        toast.error(err?.message || 'Reinstall failed.');
                    } finally {
                        setReinstallOpen(false);
                    }
                }}
                onCancel={() => setReinstallOpen(false)}
            />
        </div>
    );
};
