import React, { useEffect, useState } from 'react';
import {
    Server,
    Play,
    Square,
    Cpu,
    HardDrive,
    Activity,
    Globe,
    Copy,
    Check,
    Search,
    RefreshCw,
    Shield,
    Sparkles,
    Terminal,
} from 'lucide-react';
import { apiRequest } from '../api';
import { sfx } from '../soundEngine';

interface Props {
    user: any;
    onOpenServer: (identifier: string) => void;
    onOpenAdmin: () => void;
}

interface ServerStatsMap {
    [uuid: string]: {
        state: string;
        memory_bytes: number;
        cpu_absolute: number;
        disk_bytes: number;
        uptime: number;
    };
}

function formatBytes(bytes: number): string {
    if (!bytes) return '0 B';
    const units = ['B', 'KiB', 'MiB', 'GiB'];
    let i = 0;
    let v = bytes;
    while (v >= 1024 && i < units.length - 1) {
        v /= 1024;
        i++;
    }
    return `${v.toFixed(i >= 2 ? 2 : 0)} ${units[i]}`;
}

export const DashboardView: React.FC<Props> = ({ user, onOpenServer, onOpenAdmin }) => {
    const [servers, setServers] = useState<any[]>([]);
    const [statsMap, setStatsMap] = useState<ServerStatsMap>({});
    const [loading, setLoading] = useState(true);
    const [query, setQuery] = useState('');
    const [showAllAdmin, setShowAllAdmin] = useState(Boolean(user?.root_admin));
    const [copiedId, setCopiedId] = useState<string | null>(null);

    const loadServers = async () => {
        try {
            const url = user?.root_admin && showAllAdmin ? '/api/client?type=admin-all' : '/api/client';
            const res = await apiRequest<any>(url);
            const list = res?.data || [];
            setServers(list);
            setLoading(false);

            // Fetch live stats asynchronously so UI renders immediately
            const entries = await Promise.all(
                list.map(async (item: any) => {
                    const attr = item.attributes;
                    try {
                        const r = await apiRequest<any>(`/api/client/servers/${attr.identifier}/resources`);
                        return [
                            attr.uuid,
                            {
                                state: r.attributes?.current_state || 'offline',
                                memory_bytes: r.attributes?.resources?.memory_bytes || 0,
                                cpu_absolute: r.attributes?.resources?.cpu_absolute || 0,
                                disk_bytes: r.attributes?.resources?.disk_bytes || 0,
                                uptime: r.attributes?.resources?.uptime || 0,
                            },
                        ] as const;
                    } catch {
                        return [attr.uuid, { state: 'offline', memory_bytes: 0, cpu_absolute: 0, disk_bytes: 0, uptime: 0 }] as const;
                    }
                })
            );
            const next: ServerStatsMap = {};
            for (const [k, v] of entries) next[k] = v;
            setStatsMap(next);
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => {
        void loadServers();
        const timer = setInterval(() => void loadServers(), 7000);
        return () => clearInterval(timer);
    }, [showAllAdmin]);

    const handleQuickPower = async (e: React.MouseEvent, identifier: string, signal: 'start' | 'stop') => {
        e.stopPropagation();
        if (signal === 'start') sfx.playServerStart();
        else sfx.playServerStop();
        try {
            await apiRequest(`/api/client/servers/${identifier}/power`, {
                method: 'POST',
                body: JSON.stringify({ signal }),
            });
            setTimeout(() => void loadServers(), 900);
        } catch {
            sfx.playError();
        }
    };

    const copyAddr = (e: React.MouseEvent, id: string, addr: string) => {
        e.stopPropagation();
        sfx.playClick();
        navigator.clipboard?.writeText(addr);
        setCopiedId(id);
        setTimeout(() => setCopiedId(null), 1600);
    };

    const filtered = servers.filter((s) => {
        const a = s.attributes;
        const q = query.trim().toLowerCase();
        if (!q) return true;
        return (
            a.name.toLowerCase().includes(q) ||
            a.identifier.toLowerCase().includes(q) ||
            (a.node || '').toLowerCase().includes(q)
        );
    });

    const onlineCount = Object.values(statsMap).filter((s) => s.state === 'running').length;

    return (
        <div className="ac-animate-in" style={{ display: 'grid', gap: 20 }}>
            {/* Animated Welcome Banner */}
            <div
                className="ac-card"
                style={{
                    padding: '22px 24px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    flexWrap: 'wrap',
                    gap: 16,
                    background:
                        'linear-gradient(125deg, color-mix(in srgb, var(--ac-accent) 22%, var(--ac-surface)), color-mix(in srgb, var(--ac-accent-2) 16%, var(--ac-surface)))',
                }}
            >
                <div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
                        <span className="ac-badge">
                            <Sparkles size={11} color="var(--ac-accent-2)" /> ASTRO CLOUD DASHBOARD
                        </span>
                        <span className="ac-badge" style={{ borderColor: 'rgba(16,185,129,0.45)', color: '#6ee7b7' }}>
                            {onlineCount} / {servers.length} ONLINE
                        </span>
                    </div>
                    <h1 className="ac-display" style={{ margin: '0 0 4px', fontSize: 24 }}>
                        Welcome, {user?.name_first || user?.username}
                    </h1>
                    <p style={{ margin: 0, fontSize: 13, color: 'var(--ac-muted)' }}>
                        Select any server to launch live console, player management, software switcher, or Minekube Connect.
                    </p>
                </div>

                <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                    {Boolean(user?.root_admin) && (
                        <button
                            type="button"
                            className="ac-btn ac-btn-primary"
                            onClick={() => {
                                sfx.playClick();
                                onOpenAdmin();
                            }}
                            onMouseEnter={() => sfx.playHover()}
                        >
                            <Shield size={15} /> Admin &amp; Multi-Node Center
                        </button>
                    )}
                    <button
                        type="button"
                        className="ac-btn"
                        onClick={() => {
                            sfx.playClick();
                            void loadServers();
                        }}
                    >
                        <RefreshCw size={15} /> Refresh
                    </button>
                </div>
            </div>

            {/* 4-Card Bento Fleet Stats Strip */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: 12 }}>
                {[
                    { label: 'TOTAL INSTANCES', value: String(servers.length), sub: 'Hosted Minecraft Nodes', color: 'var(--ac-accent-2)' },
                    { label: 'ONLINE BEACONS', value: `${onlineCount}`, sub: 'Live & Accepting Players', color: '#10b981' },
                    {
                        label: 'ALLOCATED RAM',
                        value: `${(servers.reduce((acc, s) => acc + Number(s.attributes?.limits?.memory || 0), 0) / 1024).toFixed(1)} GiB`,
                        sub: 'Cluster Memory Pool',
                        color: 'var(--ac-accent)',
                    },
                    {
                        label: 'ACTIVE NODES',
                        value: String(new Set(servers.map((s) => s.attributes?.node || 'Local Node')).size || 1),
                        sub: 'Multi-VPS Mesh',
                        color: '#f59e0b',
                    },
                ].map((stat) => (
                    <div key={stat.label} className="ac-card" style={{ padding: '14px 16px', display: 'grid', gap: 4, borderLeft: `3px solid ${stat.color}` }}>
                        <div className="ac-pixel" style={{ fontSize: 10, color: 'var(--ac-muted)' }}>
                            {stat.label}
                        </div>
                        <div className="ac-display" style={{ fontSize: 24, fontWeight: 700, color: stat.color }}>
                            {stat.value}
                        </div>
                        <div style={{ fontSize: 11.5, color: 'var(--ac-muted)' }}>{stat.sub}</div>
                    </div>
                ))}
            </div>

            {/* Filter Toolbar */}
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
                <div style={{ position: 'relative', flex: '1 1 260px', maxWidth: 420 }}>
                    <Search
                        size={15}
                        style={{ position: 'absolute', left: 12, top: '50%', transform: 'translateY(-50%)', color: 'var(--ac-muted)' }}
                    />
                    <input
                        className="ac-input"
                        style={{ paddingLeft: 36 }}
                        placeholder="Filter servers by name, ID, or node..."
                        value={query}
                        onChange={(e) => setQuery(e.target.value)}
                    />
                </div>

                {Boolean(user?.root_admin) && (
                    <button
                        type="button"
                        className={`ac-btn ${showAllAdmin ? 'ac-btn-primary' : ''}`}
                        onClick={() => {
                            sfx.playClick();
                            setShowAllAdmin((v) => !v);
                        }}
                    >
                        {showAllAdmin ? 'Showing All Servers (Admin)' : 'Showing My Servers'}
                    </button>
                )}
            </div>

            {/* Server Cards */}
            {loading ? (
                <div className="ac-card" style={{ padding: 40, textAlign: 'center', color: 'var(--ac-muted)' }}>
                    Loading Astro Cloud instances...
                </div>
            ) : filtered.length === 0 ? (
                <div className="ac-card" style={{ padding: 44, textAlign: 'center' }}>
                    <Server size={38} color="var(--ac-accent-2)" style={{ marginBottom: 10, opacity: 0.8 }} />
                    <h3 className="ac-display" style={{ margin: '0 0 6px' }}>
                        No Servers Found
                    </h3>
                    <p style={{ color: 'var(--ac-muted)', fontSize: 13.5, margin: '0 0 18px' }}>
                        {user?.root_admin
                            ? 'Create your first Minecraft server from the Admin & Multi-Node Center.'
                            : 'Ask an Astro Cloud Administrator to assign a server to your account.'}
                    </p>
                    {Boolean(user?.root_admin) && (
                        <button
                            type="button"
                            className="ac-btn ac-btn-primary"
                            onClick={() => {
                                sfx.playClick();
                                onOpenAdmin();
                            }}
                        >
                            Create Server in Admin Center
                        </button>
                    )}
                </div>
            ) : (
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(340px, 1fr))', gap: 16 }}>
                    {filtered.map((item, idx) => {
                        const a = item.attributes;
                        const st = statsMap[a.uuid] || { state: 'offline', memory_bytes: 0, cpu_absolute: 0, disk_bytes: 0, uptime: 0 };
                        const primaryAlloc = a.relationships?.allocations?.data?.[0]?.attributes;
                        const address = primaryAlloc ? `${primaryAlloc.ip_alias || primaryAlloc.ip}:${primaryAlloc.port}` : 'Unassigned';
                        const isRunning = st.state === 'running';
                        const isTransition = st.state === 'starting' || st.state === 'stopping';
                        const statusColor = isRunning ? '#10b981' : isTransition ? '#f59e0b' : '#64748b';
                        const memLimitBytes = a.limits?.memory ? a.limits.memory * 1024 * 1024 : 0;
                        const memPct = memLimitBytes > 0 ? Math.min(100, Math.round((st.memory_bytes / memLimitBytes) * 100)) : 25;

                        return (
                            <div
                                key={a.uuid}
                                className="ac-card ac-card-interactive"
                                onClick={() => {
                                    sfx.playClick();
                                    onOpenServer(a.identifier);
                                }}
                                onMouseEnter={() => sfx.playHover()}
                                style={{
                                    padding: 20,
                                    cursor: 'pointer',
                                    animationDelay: `${idx * 0.05}s`,
                                    position: 'relative',
                                    overflow: 'hidden',
                                    borderTop: `3px solid ${statusColor}`,
                                }}
                            >
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10, marginBottom: 14 }}>
                                    <div>
                                        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                            <span
                                                className={isRunning ? 'ac-beacon-online' : ''}
                                                style={{
                                                    width: 10,
                                                    height: 10,
                                                    borderRadius: '50%',
                                                    background: statusColor,
                                                    boxShadow: `0 0 12px ${statusColor}`,
                                                }}
                                            />
                                            <span className="ac-display" style={{ fontSize: 17, fontWeight: 700 }}>
                                                {a.name}
                                            </span>
                                        </div>
                                        <div className="ac-mono" style={{ fontSize: 11.5, color: 'var(--ac-muted)', marginTop: 3 }}>
                                            {a.identifier} • Node: {a.node || 'Local Node'}
                                        </div>
                                    </div>

                                    <span className="ac-badge" style={{ color: statusColor, borderColor: statusColor }}>
                                        {st.state}
                                    </span>
                                </div>

                                {/* Live Telemetry Bars */}
                                <div style={{ display: 'grid', gap: 8, marginBottom: 14 }}>
                                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12 }}>
                                        <span style={{ color: 'var(--ac-muted)', display: 'flex', alignItems: 'center', gap: 5 }}>
                                            <Activity size={13} color="var(--ac-accent-2)" /> CPU
                                        </span>
                                        <span className="ac-mono">{st.cpu_absolute.toFixed(1)}%</span>
                                    </div>
                                    <div className="ac-xp-bar">
                                        <div
                                            className="ac-xp-fill"
                                            style={{
                                                width: `${Math.min(100, st.cpu_absolute)}%`,
                                                background: 'linear-gradient(90deg, var(--ac-accent), var(--ac-accent-2))',
                                            }}
                                        />
                                    </div>

                                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12 }}>
                                        <span style={{ color: 'var(--ac-muted)', display: 'flex', alignItems: 'center', gap: 5 }}>
                                            <Cpu size={13} color="var(--ac-accent)" /> Memory
                                        </span>
                                        <span className="ac-mono">
                                            {formatBytes(st.memory_bytes)} / {a.limits?.memory ? `${a.limits.memory} MiB` : 'Unlimited'}
                                        </span>
                                    </div>
                                    <div className="ac-xp-bar">
                                        <div
                                            className="ac-xp-fill"
                                            style={{
                                                width: `${isRunning ? memPct : 0}%`,
                                                background: 'linear-gradient(90deg, var(--ac-accent-2), #10b981)',
                                            }}
                                        />
                                    </div>
                                </div>

                                {/* Footer Controls */}
                                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                                    <button
                                        type="button"
                                        className="ac-btn"
                                        style={{ padding: '5px 10px', fontSize: 11.5 }}
                                        onClick={(e) => copyAddr(e, a.identifier, address)}
                                    >
                                        <Globe size={12} color="var(--ac-accent-2)" />
                                        <span className="ac-mono">{address}</span>
                                        {copiedId === a.identifier ? <Check size={12} color="#10b981" /> : <Copy size={12} />}
                                    </button>

                                    <div style={{ display: 'flex', gap: 6 }}>
                                        {!isRunning ? (
                                            <button
                                                type="button"
                                                className="ac-btn ac-btn-success"
                                                style={{ padding: '6px 10px', fontSize: 12 }}
                                                onClick={(e) => handleQuickPower(e, a.identifier, 'start')}
                                            >
                                                <Play size={13} /> Start
                                            </button>
                                        ) : (
                                            <button
                                                type="button"
                                                className="ac-btn ac-btn-danger"
                                                style={{ padding: '6px 10px', fontSize: 12 }}
                                                onClick={(e) => handleQuickPower(e, a.identifier, 'stop')}
                                            >
                                                <Square size={13} /> Stop
                                            </button>
                                        )}
                                        <button type="button" className="ac-btn" style={{ padding: '6px 10px', fontSize: 12 }}>
                                            <Terminal size={13} /> Open
                                        </button>
                                    </div>
                                </div>
                            </div>
                        );
                    })}
                </div>
            )}
        </div>
    );
};
