import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
    ArrowLeft,
    Play,
    RotateCw,
    Square,
    Skull,
    Copy,
    Terminal,
    FolderOpen,
    Users,
    Image as ImageIcon,
    Package,
    Boxes,
    Globe,
    Archive,
    Calendar,
    Database,
    UserPlus,
    Settings,
} from 'lucide-react';
import { apiRequest, copyToClipboard } from '../api';
import { SoftwareBlock } from './BiomeBlocks';
import { useToast } from './Toast';
import { sfx } from '../soundEngine';
import { ConsoleTab } from './server/ConsoleTab';
import { FilesTab } from './server/FilesTab';
import { MotdIconTab } from './server/MotdIconTab';
import { NetworkMinekubeTab } from './server/NetworkMinekubeTab';
import {
    PlayersTab,
    PluginsTab,
    SoftwareTab,
    BackupsTab,
    SchedulesTab,
    DatabasesTab,
    SubusersTab,
    StartupSettingsTab,
} from './server/ServerExtraTabs';

type TabKey =
    | 'console'
    | 'files'
    | 'players'
    | 'motd'
    | 'plugins'
    | 'software'
    | 'network'
    | 'backups'
    | 'schedules'
    | 'databases'
    | 'users'
    | 'settings';

const TABS: Array<{ key: TabKey; label: string; icon: React.ReactNode }> = [
    { key: 'console', label: 'Console', icon: <Terminal size={13.5} /> },
    { key: 'files', label: 'Files', icon: <FolderOpen size={13.5} /> },
    { key: 'players', label: 'Players', icon: <Users size={13.5} /> },
    { key: 'motd', label: 'MOTD & Icon', icon: <ImageIcon size={13.5} /> },
    { key: 'plugins', label: 'Mods & Plugins', icon: <Package size={13.5} /> },
    { key: 'software', label: 'Software', icon: <Boxes size={13.5} /> },
    { key: 'network', label: 'Network & Connect', icon: <Globe size={13.5} /> },
    { key: 'backups', label: 'Backups', icon: <Archive size={13.5} /> },
    { key: 'schedules', label: 'Schedules', icon: <Calendar size={13.5} /> },
    { key: 'databases', label: 'Databases', icon: <Database size={13.5} /> },
    { key: 'users', label: 'Subusers', icon: <UserPlus size={13.5} /> },
    { key: 'settings', label: 'Startup', icon: <Settings size={13.5} /> },
];

const MAX_LOG_LINES = 1500;

interface Props {
    serverId: string;
    onBack: () => void;
}

export const ServerWorkspace: React.FC<Props> = ({ serverId, onBack }) => {
    const toast = useToast();
    const [tab, setTab] = useState<TabKey>('console');
    const [server, setServer] = useState<any>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);

    const [state, setState] = useState('offline');
    const [cpu, setCpu] = useState(0);
    const [memoryBytes, setMemoryBytes] = useState(0);
    const [diskBytes, setDiskBytes] = useState(0);
    const [uptimeMs, setUptimeMs] = useState(0);
    const [tps, setTps] = useState(20.0);
    const [cpuHistory, setCpuHistory] = useState<number[]>([]);
    const [ramHistory, setRamHistory] = useState<number[]>([]);

    const [logs, setLogs] = useState<string[]>([]);
    const [wsConnected, setWsConnected] = useState(false);
    const [wsReconnecting, setWsReconnecting] = useState(false);
    const [powerBusy, setPowerBusy] = useState(false);

    const [onlineMode, setOnlineMode] = useState<boolean | null>(null);
    const [onlineModeBusy, setOnlineModeBusy] = useState(false);

    const wsRef = useRef<WebSocket | null>(null);
    const pendingLogsRef = useRef<string[]>([]);
    const flushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    const enqueueLog = useCallback((line: string) => {
        pendingLogsRef.current.push(line);
        if (flushTimerRef.current) return;
        // 50ms log batching prevents main-thread lag during rapid Minecraft startup output
        flushTimerRef.current = setTimeout(() => {
            const batch = pendingLogsRef.current.splice(0, pendingLogsRef.current.length);
            flushTimerRef.current = null;
            if (!batch.length) return;
            setLogs((prev) => {
                const combined = prev.concat(batch);
                return combined.length > MAX_LOG_LINES ? combined.slice(combined.length - MAX_LOG_LINES) : combined;
            });
        }, 50);
    }, []);

    // Load server details + online mode + initial resources
    useEffect(() => {
        let cancelled = false;
        setLoading(true);
        setError(null);
        setLogs([]);
        setCpuHistory([]);
        setRamHistory([]);

        void Promise.allSettled([
            apiRequest<any>(`/api/client/servers/${serverId}`),
            apiRequest<any>(`/api/client/servers/${serverId}/resources`),
            apiRequest<any>(`/api/client/servers/${serverId}/online-mode`),
        ]).then(([srvRes, resRes, omRes]) => {
            if (cancelled) return;
            if (srvRes.status === 'rejected') {
                setError(srvRes.reason?.message || 'Unable to load server.');
                setLoading(false);
                return;
            }
            const a = srvRes.value?.attributes || srvRes.value;
            setServer(a);
            if (resRes.status === 'fulfilled') {
                const rAttr = resRes.value?.attributes || resRes.value || {};
                const r = rAttr.resources || {};
                setState(rAttr.current_state || 'offline');
                setCpu(Number(r.cpu_absolute || 0));
                setMemoryBytes(Number(r.memory_bytes || 0));
                setDiskBytes(Number(r.disk_bytes || 0));
                setUptimeMs(Number(r.uptime || 0));
                if (r.tps !== undefined) setTps(Number(r.tps));
            }
            if (omRes.status === 'fulfilled' && typeof omRes.value?.onlineMode === 'boolean') {
                setOnlineMode(omRes.value.onlineMode);
            }
            setLoading(false);
        });

        return () => {
            cancelled = true;
        };
    }, [serverId]);

    // Resilient WebSocket connection with exponential backoff auto-reconnect
    useEffect(() => {
        let disposed = false;
        let attempt = 0;
        let retryTimer: ReturnType<typeof setTimeout> | null = null;

        const connect = async () => {
            if (disposed) return;
            try {
                const wsMeta = await apiRequest<any>(`/api/client/servers/${serverId}/websocket`);
                if (disposed) return;
                const rawUrl = wsMeta?.data?.socket || '';
                const token = wsMeta?.data?.token || '';
                if (!rawUrl || !token) return;

                // Always use relative host protocol so proxied HTTPS live previews work cleanly
                const resolvedUrl = rawUrl.startsWith('ws')
                    ? rawUrl.replace(/^ws(s?):\/\/[^/]+/, `${window.location.protocol === 'https:' ? 'wss' : 'ws'}://${window.location.host}`)
                    : `${window.location.protocol === 'https:' ? 'wss' : 'ws'}://${window.location.host}${rawUrl}`;

                const ws = new WebSocket(resolvedUrl);
                wsRef.current = ws;

                ws.onopen = () => {
                    attempt = 0;
                    ws.send(JSON.stringify({ event: 'auth', args: [token] }));
                };

                ws.onmessage = (evt) => {
                    try {
                        const msg = JSON.parse(String(evt.data));
                        const event = msg?.event;
                        const arg = msg?.args?.[0];

                        if (event === 'auth success') {
                            setWsConnected(true);
                            setWsReconnecting(false);
                            ws.send(JSON.stringify({ event: 'send logs', args: [null] }));
                            ws.send(JSON.stringify({ event: 'send stats', args: [null] }));
                        } else if (event === 'console output' || event === 'install output' || event === 'daemon message') {
                            if (typeof arg === 'string') enqueueLog(arg);
                        } else if (event === 'status') {
                            if (typeof arg === 'string') setState(arg);
                        } else if (event === 'stats') {
                            const s = typeof arg === 'string' ? JSON.parse(arg) : arg;
                            if (!s) return;
                            if (s.state) setState(s.state);
                            const nextCpu = Number(s.cpu_absolute || 0);
                            const nextMem = Number(s.memory_bytes || 0);
                            setCpu(nextCpu);
                            setMemoryBytes(nextMem);
                            if (s.disk_bytes !== undefined) setDiskBytes(Number(s.disk_bytes));
                            if (s.uptime !== undefined) setUptimeMs(Number(s.uptime));
                            if (s.tps !== undefined) setTps(Number(s.tps));
                            setCpuHistory((h) => [...h.slice(-29), nextCpu]);
                            setRamHistory((h) => [...h.slice(-29), nextMem / (1024 * 1024)]);
                        } else if (event === 'token expiring' || event === 'token expired') {
                            void apiRequest<any>(`/api/client/servers/${serverId}/websocket`)
                                .then((fresh) => {
                                    if (ws.readyState === WebSocket.OPEN && fresh?.data?.token) {
                                        ws.send(JSON.stringify({ event: 'auth', args: [fresh.data.token] }));
                                    }
                                })
                                .catch(() => {});
                        }
                    } catch {
                        // ignore malformed frame
                    }
                };

                ws.onclose = () => {
                    setWsConnected(false);
                    if (disposed) return;
                    attempt++;
                    setWsReconnecting(true);
                    const wait = Math.min(20_000, 1200 * Math.pow(1.6, Math.min(attempt, 6)));
                    retryTimer = setTimeout(() => void connect(), wait);
                };

                ws.onerror = () => {
                    // handled via onclose
                };
            } catch {
                if (disposed) return;
                attempt++;
                setWsReconnecting(true);
                const wait = Math.min(20_000, 2000 * Math.pow(1.6, Math.min(attempt, 5)));
                retryTimer = setTimeout(() => void connect(), wait);
            }
        };

        void connect();

        return () => {
            disposed = true;
            if (retryTimer) clearTimeout(retryTimer);
            if (flushTimerRef.current) clearTimeout(flushTimerRef.current);
            try { wsRef.current?.close(1000, 'Navigating away'); } catch {}
            wsRef.current = null;
        };
    }, [serverId, enqueueLog]);

    const sendPower = async (signal: 'start' | 'restart' | 'stop' | 'kill') => {
        sfx.playClick();
        setPowerBusy(true);
        try {
            await apiRequest(`/api/client/servers/${serverId}/power`, {
                method: 'POST',
                body: JSON.stringify({ signal }),
            });
            toast.info(`Sent ${signal} signal.`);
        } catch (err: any) {
            toast.error(err?.message || `Power action ${signal} failed.`);
        } finally {
            setPowerBusy(false);
        }
    };

    const sendCommand = (command: string) => {
        const ws = wsRef.current;
        if (ws && ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ event: 'send command', args: [command] }));
            return;
        }
        void apiRequest(`/api/client/servers/${serverId}/command`, {
            method: 'POST',
            body: JSON.stringify({ command }),
        }).catch((err: any) => toast.error(err?.message || 'Failed to send command.'));
    };

    const toggleOnlineMode = async () => {
        if (onlineMode === null) return;
        const next = !onlineMode;
        setOnlineModeBusy(true);
        try {
            await apiRequest(`/api/client/servers/${serverId}/online-mode`, {
                method: 'POST',
                body: JSON.stringify({ onlineMode: next }),
            });
            setOnlineMode(next);
            toast.success(
                next
                    ? 'Switched to Premium (online-mode=true) & synced Minekube Connect! Restart server.'
                    : 'Switched to Cracked / Offline (online-mode=false, allow-offline-mode-players: true)! Restart server.'
            );
        } catch (err: any) {
            toast.error(err?.message || 'Failed to toggle online-mode.');
        } finally {
            setOnlineModeBusy(false);
        }
    };

    if (loading) {
        return <div className="ac-card ac-card-pad" style={{ padding: 48, textAlign: 'center', color: 'var(--ac-muted)' }}>Loading server workspace…</div>;
    }

    if (error || !server) {
        return (
            <div className="ac-card ac-card-pad" style={{ padding: 40, textAlign: 'center' }}>
                <h2 className="ac-h2" style={{ marginBottom: 8 }}>Unable to open server</h2>
                <p className="ac-muted" style={{ marginBottom: 18 }}>{error || 'Server not found.'}</p>
                <button type="button" className="ac-btn" onClick={onBack}><ArrowLeft size={14} /> Back to Fleet</button>
            </div>
        );
    }

    const allocs = (server.relationships?.allocations?.data || []).map((a: any) => a.attributes || a);
    const primaryAlloc = allocs.find((a: any) => a.is_default) || allocs[0];
    const displayAddr =
        server.custom_domain ||
        server.cf_tunnel_hostname ||
        (server.minekub_endpoint
            ? server.minekub_endpoint.includes('.')
                ? server.minekub_endpoint
                : `${server.minekub_endpoint}.play.minekube.net`
            : null) ||
        (primaryAlloc ? `${primaryAlloc.ip_alias || (primaryAlloc.ip === '0.0.0.0' ? window.location.hostname : primaryAlloc.ip)}:${primaryAlloc.port}` : 'Unassigned');

    const isRunning = state === 'running';
    const isStarting = state === 'starting' || state === 'stopping';
    const isSuspended = Boolean(server.is_suspended || server.status === 'suspended');
    const badgeClass = isSuspended
        ? 'ac-badge-danger'
        : isRunning
        ? 'ac-badge-running'
        : isStarting
        ? 'ac-badge-starting'
        : 'ac-badge-offline';

    return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            {/* Top Workspace Hero Header */}
            <div className="ac-card ac-card-pad" style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 14 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 13, minWidth: 0 }}>
                    <button type="button" className="ac-btn ac-btn-icon ac-btn-sm" onClick={onBack} title="Back to Server Fleet">
                        <ArrowLeft size={15} />
                    </button>
                    <SoftwareBlock software={server.software || server.invocation || 'paper'} size={42} />
                    <div style={{ minWidth: 0 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 9, flexWrap: 'wrap' }}>
                            <h1 className="ac-h1" style={{ fontSize: 20 }}>{server.name}</h1>
                            <span className={`ac-badge ${badgeClass}`} style={{ textTransform: 'uppercase', fontSize: 10 }}>
                                <span className={`ac-dot ${isRunning ? 'ac-dot-pulse' : ''}`} />
                                {isSuspended ? 'suspended' : state}
                            </span>
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginTop: 4, fontSize: 12, color: 'var(--ac-muted)' }}>
                            <span>{server.node || 'Local Node'}</span>
                            <span>•</span>
                            <button
                                type="button"
                                onClick={() => void copyToClipboard(displayAddr).then(() => toast.success(`Copied ${displayAddr}`))}
                                style={{
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: 5,
                                    background: 'rgba(255,255,255,0.05)',
                                    border: '1px solid var(--ac-border)',
                                    borderRadius: 6,
                                    padding: '1px 7px',
                                    color: 'var(--ac-accent-2)',
                                    cursor: 'pointer',
                                    fontSize: 11.5,
                                }}
                                className="ac-mono"
                            >
                                {displayAddr} <Copy size={10.5} />
                            </button>
                        </div>
                    </div>
                </div>

                {/* Power Controls */}
                <div style={{ display: 'flex', gap: 7, flexWrap: 'wrap' }}>
                    <button
                        type="button"
                        className="ac-btn ac-btn-success ac-btn-sm"
                        disabled={powerBusy || isRunning || isStarting || isSuspended}
                        onClick={() => void sendPower('start')}
                    >
                        <Play size={13} /> Start
                    </button>
                    <button
                        type="button"
                        className="ac-btn ac-btn-warn ac-btn-sm"
                        disabled={powerBusy || (!isRunning && !isStarting) || isSuspended}
                        onClick={() => void sendPower('restart')}
                    >
                        <RotateCw size={13} /> Restart
                    </button>
                    <button
                        type="button"
                        className="ac-btn ac-btn-danger ac-btn-sm"
                        disabled={powerBusy || state === 'offline'}
                        onClick={() => void sendPower('stop')}
                    >
                        <Square size={12} /> Stop
                    </button>
                    {(isRunning || isStarting) && (
                        <button
                            type="button"
                            className="ac-btn ac-btn-danger ac-btn-sm"
                            disabled={powerBusy}
                            onClick={() => void sendPower('kill')}
                            title="Force Kill JVM (SIGKILL)"
                        >
                            <Skull size={13} /> Kill
                        </button>
                    )}
                </div>
            </div>

            {/* 12-Tab Horizontal Strip */}
            <div className="ac-tabs" role="tablist">
                {TABS.map((t) => (
                    <button
                        key={t.key}
                        type="button"
                        role="tab"
                        aria-selected={tab === t.key}
                        className={`ac-tab ${tab === t.key ? 'active' : ''}`}
                        onClick={() => {
                            sfx.playClick();
                            setTab(t.key);
                        }}
                    >
                        {t.icon}
                        <span>{t.label}</span>
                    </button>
                ))}
            </div>

            {/* Active Tab Content */}
            {tab === 'console' && (
                <ConsoleTab
                    logs={logs}
                    onClearLogs={() => setLogs([])}
                    onSendCommand={sendCommand}
                    wsConnected={wsConnected}
                    wsReconnecting={wsReconnecting}
                    state={state}
                    cpu={cpu}
                    memoryBytes={memoryBytes}
                    memoryLimitMb={Number(server.limits?.memory || 0)}
                    diskBytes={diskBytes}
                    diskLimitMb={Number(server.limits?.disk || 0)}
                    uptimeMs={uptimeMs}
                    tps={tps}
                    cpuHistory={cpuHistory}
                    ramHistory={ramHistory}
                    onlineMode={onlineMode}
                    onlineModeBusy={onlineModeBusy}
                    onToggleOnlineMode={() => void toggleOnlineMode()}
                    canConsole={!isSuspended}
                />
            )}
            {tab === 'files' && <FilesTab serverId={serverId} />}
            {tab === 'players' && <PlayersTab serverId={serverId} />}
            {tab === 'motd' && <MotdIconTab serverId={serverId} serverName={server.name} />}
            {tab === 'plugins' && <PluginsTab serverId={serverId} />}
            {tab === 'software' && <SoftwareTab serverId={serverId} />}
            {tab === 'network' && <NetworkMinekubeTab serverId={serverId} />}
            {tab === 'backups' && <BackupsTab serverId={serverId} />}
            {tab === 'schedules' && <SchedulesTab serverId={serverId} />}
            {tab === 'databases' && <DatabasesTab serverId={serverId} />}
            {tab === 'users' && <SubusersTab serverId={serverId} />}
            {tab === 'settings' && (
                <StartupSettingsTab
                    serverId={serverId}
                    serverName={server.name}
                    serverDesc={server.description || ''}
                    onRenamed={(n) => setServer((prev: any) => ({ ...prev, name: n }))}
                />
            )}
        </div>
    );
};
