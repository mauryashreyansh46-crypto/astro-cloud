import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
    Play,
    Square,
    Copy,
    Search,
    RefreshCw,
    Server,
    Cpu,
    HardDrive,
    Activity,
    Globe,
    Plus,
    ExternalLink,
    AlertTriangle,
    Layers,
} from 'lucide-react';
import { apiRequest, copyToClipboard } from '../api';
import { formatBytes, formatMb } from '../themes';
import { SoftwareBlock, McSignalBars } from './BiomeBlocks';
import { useToast } from './Toast';
import { sfx } from '../soundEngine';

export interface ServerSummary {
    identifier: string;
    uuid: string;
    name: string;
    description?: string;
    node: string;
    status: string | null;
    is_suspended: boolean;
    is_installing: boolean;
    limits: { memory: number; disk: number; cpu: number };
    allocations: Array<{ ip: string; ip_alias?: string | null; port: number; is_default: boolean }>;
    software?: string;
    minekub_endpoint?: string | null;
    custom_domain?: string | null;
    cf_tunnel_hostname?: string | null;
}

interface LiveStat {
    current_state: string;
    cpu_absolute: number;
    memory_bytes: number;
    disk_bytes: number;
    tps?: number;
}

interface Props {
    isAdmin: boolean;
    onOpenServer: (identifier: string) => void;
    onOpenAdminCreate: () => void;
    onServersLoaded?: (list: ServerSummary[]) => void;
}

export const DashboardView: React.FC<Props> = ({
    isAdmin,
    onOpenServer,
    onOpenAdminCreate,
    onServersLoaded,
}) => {
    const toast = useToast();
    const [servers, setServers] = useState<ServerSummary[]>([]);
    const [stats, setStats] = useState<Record<string, LiveStat>>({});
    const [loading, setLoading] = useState(true);
    const [refreshing, setRefreshing] = useState(false);
    const [search, setSearch] = useState('');
    const [filter, setFilter] = useState<'all' | 'running' | 'offline' | 'suspended'>('all');
    const [powerBusy, setPowerBusy] = useState<Record<string, boolean>>({});
    const [showAllAdmin, setShowAllAdmin] = useState(isAdmin);

    const loadServers = useCallback(
        async (quiet = false) => {
            if (!quiet) setLoading(true);
            else setRefreshing(true);
            try {
                const url = isAdmin && showAllAdmin ? '/api/client?type=admin-all&per_page=100' : '/api/client?per_page=100';
                const res = await apiRequest<any>(url);
                const rows: ServerSummary[] = (res?.data || []).map((item: any) => {
                    const a = item.attributes || item;
                    const allocs = (a.relationships?.allocations?.data || []).map((al: any) => al.attributes || al);
                    return {
                        identifier: a.identifier,
                        uuid: a.uuid,
                        name: a.name,
                        description: a.description,
                        node: a.node || 'Local Node',
                        status: a.status,
                        is_suspended: Boolean(a.is_suspended || a.status === 'suspended'),
                        is_installing: Boolean(a.is_installing || a.status === 'installing'),
                        limits: {
                            memory: Number(a.limits?.memory || 0),
                            disk: Number(a.limits?.disk || 0),
                            cpu: Number(a.limits?.cpu || 0),
                        },
                        allocations: allocs,
                        software: a.software || a.egg_name || a.invocation || 'paper',
                        minekub_endpoint: a.minekub_endpoint || null,
                        custom_domain: a.custom_domain || null,
                        cf_tunnel_hostname: a.cf_tunnel_hostname || null,
                    };
                });
                setServers(rows);
                onServersLoaded?.(rows);

                // Fetch live telemetry concurrently (capped gracefully)
                const settled = await Promise.allSettled(
                    rows.slice(0, 24).map(async (srv) => {
                        const r = await apiRequest<any>(`/api/client/servers/${srv.identifier}/resources`);
                        const attr = r?.attributes || r || {};
                        const resObj = attr.resources || {};
                        return [
                            srv.identifier,
                            {
                                current_state: String(attr.current_state || 'offline'),
                                cpu_absolute: Number(resObj.cpu_absolute || 0),
                                memory_bytes: Number(resObj.memory_bytes || 0),
                                disk_bytes: Number(resObj.disk_bytes || 0),
                                tps: resObj.tps !== undefined ? Number(resObj.tps) : undefined,
                            } as LiveStat,
                        ] as const;
                    })
                );
                const nextStats: Record<string, LiveStat> = {};
                for (const item of settled) {
                    if (item.status === 'fulfilled') {
                        nextStats[item.value[0]] = item.value[1];
                    }
                }
                setStats((prev) => ({ ...prev, ...nextStats }));
            } catch (err: any) {
                if (!quiet) toast.error(err?.message || 'Failed to load server list.');
            } finally {
                setLoading(false);
                setRefreshing(false);
            }
        },
        [isAdmin, showAllAdmin, onServersLoaded, toast]
    );

    useEffect(() => {
        void loadServers(false);
        const timer = setInterval(() => {
            if (!document.hidden) void loadServers(true);
        }, 12_000);
        return () => clearInterval(timer);
    }, [loadServers]);

    const sendPower = async (e: React.MouseEvent, srv: ServerSummary, signal: 'start' | 'stop') => {
        e.stopPropagation();
        sfx.playClick();
        setPowerBusy((p) => ({ ...p, [srv.identifier]: true }));
        try {
            await apiRequest(`/api/client/servers/${srv.identifier}/power`, {
                method: 'POST',
                body: JSON.stringify({ signal }),
            });
            toast.success(`${signal === 'start' ? 'Starting' : 'Stopping'} ${srv.name}…`);
            setTimeout(() => void loadServers(true), 1200);
        } catch (err: any) {
            toast.error(err?.message || `Failed to ${signal} server.`);
        } finally {
            setPowerBusy((p) => ({ ...p, [srv.identifier]: false }));
        }
    };

    const getPrimaryAddress = (srv: ServerSummary) => {
        if (srv.custom_domain) return srv.custom_domain;
        if (srv.cf_tunnel_hostname) return srv.cf_tunnel_hostname;
        if (srv.minekub_endpoint) {
            return srv.minekub_endpoint.includes('.') ? srv.minekub_endpoint : `${srv.minekub_endpoint}.play.minekube.net`;
        }
        const def = srv.allocations.find((a) => a.is_default) || srv.allocations[0];
        if (!def) return 'Unassigned';
        const host = def.ip_alias || (def.ip === '0.0.0.0' ? window.location.hostname : def.ip);
        return `${host}:${def.port}`;
    };

    const kpis = useMemo(() => {
        let online = 0;
        let totalRamBytes = 0;
        let totalDiskBytes = 0;
        const nodes = new Set<string>();
        for (const s of servers) {
            nodes.add(s.node);
            const st = stats[s.identifier];
            if (st?.current_state === 'running' || st?.current_state === 'starting') online++;
            if (st) {
                totalRamBytes += st.memory_bytes || 0;
                totalDiskBytes += st.disk_bytes || 0;
            }
        }
        return { total: servers.length, online, totalRamBytes, totalDiskBytes, nodeCount: nodes.size };
    }, [servers, stats]);

    const filtered = useMemo(() => {
        const needle = search.trim().toLowerCase();
        return servers.filter((s) => {
            const st = stats[s.identifier]?.current_state || 'offline';
            if (filter === 'running' && st !== 'running' && st !== 'starting') return false;
            if (filter === 'offline' && (st === 'running' || st === 'starting' || s.is_suspended)) return false;
            if (filter === 'suspended' && !s.is_suspended) return false;
            if (!needle) return true;
            return (
                s.name.toLowerCase().includes(needle) ||
                s.node.toLowerCase().includes(needle) ||
                s.identifier.toLowerCase().includes(needle) ||
                getPrimaryAddress(s).toLowerCase().includes(needle)
            );
        });
    }, [servers, stats, search, filter]);

    return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
            {/* Header Row */}
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                <div>
                    <h1 className="ac-h1">Server Fleet</h1>
                    <p className="ac-muted" style={{ margin: '4px 0 0', fontSize: 13 }}>
                        Manage your Minecraft servers across local and remote tunnelled VPS nodes.
                    </p>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    {isAdmin && (
                        <button
                            type="button"
                            className={`ac-btn ac-btn-sm ${showAllAdmin ? 'ac-badge-accent' : ''}`}
                            onClick={() => setShowAllAdmin((v) => !v)}
                        >
                            <Layers size={14} />
                            {showAllAdmin ? 'All Users' : 'My Servers'}
                        </button>
                    )}
                    <button
                        type="button"
                        className="ac-btn ac-btn-sm"
                        onClick={() => void loadServers(true)}
                        disabled={refreshing}
                    >
                        <RefreshCw size={14} className={refreshing ? 'ac-spin' : ''} />
                        Refresh
                    </button>
                    {isAdmin && (
                        <button type="button" className="ac-btn ac-btn-primary ac-btn-sm" onClick={onOpenAdminCreate}>
                            <Plus size={15} />
                            New Server
                        </button>
                    )}
                </div>
            </div>

            {/* KPI Telemetry Strip */}
            <div className="ac-grid-kpi">
                {[
                    {
                        label: 'Online Realms',
                        value: `${kpis.online} / ${kpis.total}`,
                        sub: kpis.online > 0 ? 'Active telemetry' : 'All instances idle',
                        icon: <Activity size={17} style={{ color: '#4ade80' }} />,
                    },
                    {
                        label: 'Active Memory',
                        value: formatBytes(kpis.totalRamBytes),
                        sub: 'Live RSS across fleet',
                        icon: <Cpu size={17} style={{ color: 'var(--ac-accent)' }} />,
                    },
                    {
                        label: 'Storage Footprint',
                        value: formatBytes(kpis.totalDiskBytes),
                        sub: 'Worlds, plugins & logs',
                        icon: <HardDrive size={17} style={{ color: 'var(--ac-accent-2)' }} />,
                    },
                    {
                        label: 'Cluster Nodes',
                        value: `${kpis.nodeCount || 1}`,
                        sub: 'Local & reverse WS agents',
                        icon: <Globe size={17} style={{ color: '#c084fc' }} />,
                    },
                ].map((k, i) => (
                    <div key={i} className="ac-card ac-card-pad" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                            <span style={{ fontSize: 11.5, fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.06em', color: 'var(--ac-muted)' }}>
                                {k.label}
                            </span>
                            {k.icon}
                        </div>
                        <div className="ac-mono" style={{ fontSize: 23, fontWeight: 700, letterSpacing: '-0.02em', lineHeight: 1.15 }}>
                            {k.value}
                        </div>
                        <div style={{ fontSize: 11.5, color: 'var(--ac-muted)' }}>{k.sub}</div>
                    </div>
                ))}
            </div>

            {/* Search & Filter Toolbar */}
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                <div style={{ position: 'relative', flex: '1 1 260px', maxWidth: 420 }}>
                    <Search size={15} style={{ position: 'absolute', left: 11, top: '50%', transform: 'translateY(-50%)', color: 'var(--ac-muted)' }} />
                    <input
                        className="ac-input ac-input-sm"
                        style={{ paddingLeft: 34 }}
                        value={search}
                        onChange={(e) => setSearch(e.target.value)}
                        placeholder="Search by server name, node, or address…"
                    />
                </div>
                <div className="ac-tabs" style={{ padding: 3 }}>
                    {(['all', 'running', 'offline', 'suspended'] as const).map((key) => (
                        <button
                            key={key}
                            type="button"
                            className={`ac-tab ${filter === key ? 'active' : ''}`}
                            style={{ padding: '5px 11px', fontSize: 12, textTransform: 'capitalize' }}
                            onClick={() => setFilter(key)}
                        >
                            {key}
                        </button>
                    ))}
                </div>
            </div>

            {/* Server Cards Grid */}
            {loading ? (
                <div className="ac-grid-servers">
                    {[1, 2, 3].map((n) => (
                        <div key={n} className="ac-card ac-card-pad" style={{ height: 196, opacity: 0.45 }} />
                    ))}
                </div>
            ) : filtered.length === 0 ? (
                <div className="ac-card" style={{ padding: '56px 24px', textAlign: 'center' }}>
                    <Server size={36} style={{ color: 'var(--ac-muted)', opacity: 0.55, marginBottom: 12 }} />
                    <h3 className="ac-h2" style={{ marginBottom: 6 }}>
                        {servers.length === 0 ? 'No Minecraft servers yet' : 'No servers match your filter'}
                    </h3>
                    <p className="ac-muted" style={{ fontSize: 13, maxWidth: 380, margin: '0 auto 18px' }}>
                        {servers.length === 0
                            ? isAdmin
                                ? 'Create your first Paper, Purpur, Fabric, or Velocity server from the Admin Control Plane.'
                                : 'Ask an administrator to deploy or share a Minecraft server with your account.'
                            : 'Try clearing the search query or switching status tabs.'}
                    </p>
                    {isAdmin && servers.length === 0 && (
                        <button type="button" className="ac-btn ac-btn-primary" onClick={onOpenAdminCreate}>
                            <Plus size={16} /> Create First Server
                        </button>
                    )}
                </div>
            ) : (
                <div className="ac-grid-servers">
                    {filtered.map((srv) => {
                        const st = stats[srv.identifier];
                        const state = srv.is_suspended
                            ? 'suspended'
                            : srv.is_installing
                            ? 'installing'
                            : st?.current_state || 'offline';
                        const isRunning = state === 'running';
                        const isStarting = state === 'starting' || state === 'stopping' || state === 'installing';
                        const addr = getPrimaryAddress(srv);
                        const ramLimitBytes = srv.limits.memory > 0 ? srv.limits.memory * 1024 * 1024 : 0;
                        const ramPct = ramLimitBytes > 0 && st ? Math.min(100, (st.memory_bytes / ramLimitBytes) * 100) : isRunning ? 18 : 0;
                        const cpuPct = st ? Math.min(100, srv.limits.cpu > 0 ? (st.cpu_absolute / srv.limits.cpu) * 100 : st.cpu_absolute) : 0;
                        const badgeClass = srv.is_suspended
                            ? 'ac-badge-danger'
                            : isRunning
                            ? 'ac-badge-running'
                            : isStarting
                            ? 'ac-badge-starting'
                            : 'ac-badge-offline';

                        return (
                            <div
                                key={srv.identifier}
                                className="ac-card ac-card-hover"
                                onClick={() => {
                                    sfx.playClick();
                                    onOpenServer(srv.identifier);
                                }}
                                style={{ padding: 18, cursor: 'pointer', display: 'flex', flexDirection: 'column', gap: 14 }}
                            >
                                {/* Card Top */}
                                <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 10 }}>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0 }}>
                                        <SoftwareBlock software={srv.software} size={38} />
                                        <div style={{ minWidth: 0 }}>
                                            <div style={{ fontFamily: 'var(--ac-font-display)', fontWeight: 700, fontSize: 15.5, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                                {srv.name}
                                            </div>
                                            <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5, color: 'var(--ac-muted)', marginTop: 2 }}>
                                                <span>{srv.node}</span>
                                                <span>•</span>
                                                <span className="ac-mono">{srv.identifier}</span>
                                            </div>
                                        </div>
                                    </div>
                                    <span className={`ac-badge ${badgeClass}`} style={{ textTransform: 'uppercase', fontSize: 10 }}>
                                        <span className={`ac-dot ${isRunning ? 'ac-dot-pulse' : ''}`} />
                                        {state}
                                    </span>
                                </div>

                                {/* Clickable Address Bar */}
                                <button
                                    type="button"
                                    onClick={(e) => {
                                        e.stopPropagation();
                                        void copyToClipboard(addr).then((ok) => {
                                            if (ok) toast.success(`Copied ${addr}`);
                                        });
                                    }}
                                    style={{
                                        display: 'flex',
                                        alignItems: 'center',
                                        justifyContent: 'space-between',
                                        gap: 8,
                                        width: '100%',
                                        padding: '7px 10px',
                                        borderRadius: 8,
                                        background: 'rgba(3, 7, 10, 0.58)',
                                        border: '1px solid var(--ac-border)',
                                        color: 'var(--ac-text)',
                                        cursor: 'pointer',
                                        textAlign: 'left',
                                    }}
                                    title="Click to copy server address"
                                >
                                    <span className="ac-mono" style={{ fontSize: 12, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                        {addr}
                                    </span>
                                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7, flexShrink: 0, color: 'var(--ac-muted)' }}>
                                        <McSignalBars online={isRunning} />
                                        <Copy size={12.5} />
                                    </span>
                                </button>

                                {/* Telemetry Meters */}
                                <div className="ac-grid-2" style={{ gap: 10 }}>
                                    <div>
                                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, color: 'var(--ac-muted)', marginBottom: 4 }}>
                                            <span>CPU</span>
                                            <span className="ac-mono" style={{ color: 'var(--ac-text)' }}>
                                                {st ? `${st.cpu_absolute.toFixed(1)}%` : '—'}
                                            </span>
                                        </div>
                                        <div className="ac-meter">
                                            <div className="ac-meter-fill" style={{ width: `${cpuPct}%` }} />
                                        </div>
                                    </div>
                                    <div>
                                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, color: 'var(--ac-muted)', marginBottom: 4 }}>
                                            <span>RAM</span>
                                            <span className="ac-mono" style={{ color: 'var(--ac-text)' }}>
                                                {st ? formatBytes(st.memory_bytes, 0) : '—'} / {formatMb(srv.limits.memory)}
                                            </span>
                                        </div>
                                        <div className="ac-meter">
                                            <div className="ac-meter-fill" style={{ width: `${ramPct}%` }} />
                                        </div>
                                    </div>
                                </div>

                                {/* Footer Actions */}
                                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', paddingTop: 6, borderTop: '1px solid rgba(255,255,255,0.05)' }}>
                                    <span style={{ fontSize: 11.5, color: 'var(--ac-muted)' }} className="ac-mono">
                                        Disk {st ? formatBytes(st.disk_bytes, 1) : '—'}
                                        {st?.tps !== undefined && isRunning ? ` • ${st.tps.toFixed(1)} TPS` : ''}
                                    </span>
                                    <div style={{ display: 'flex', gap: 6 }}>
                                        {srv.is_suspended ? (
                                            <span style={{ fontSize: 11.5, color: '#fca5a5', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                                                <AlertTriangle size={12} /> Suspended
                                            </span>
                                        ) : isRunning || isStarting ? (
                                            <button
                                                type="button"
                                                className="ac-btn ac-btn-xs ac-btn-danger"
                                                disabled={powerBusy[srv.identifier]}
                                                onClick={(e) => void sendPower(e, srv, 'stop')}
                                            >
                                                <Square size={11} /> Stop
                                            </button>
                                        ) : (
                                            <button
                                                type="button"
                                                className="ac-btn ac-btn-xs ac-btn-success"
                                                disabled={powerBusy[srv.identifier]}
                                                onClick={(e) => void sendPower(e, srv, 'start')}
                                            >
                                                <Play size={11} /> Start
                                            </button>
                                        )}
                                        <button type="button" className="ac-btn ac-btn-xs">
                                            Open <ExternalLink size={11} />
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
