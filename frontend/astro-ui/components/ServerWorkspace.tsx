import React, { useEffect, useRef, useState } from 'react';
import {
    Terminal,
    Users,
    Layers,
    Globe,
    Package,
    FolderOpen,
    Archive,
    Settings,
    Play,
    RotateCw,
    Square,
    Skull,
    ArrowLeft,
    Copy,
    Check,
    Send,
    Shield,
    Ban,
    UserCheck,
    Heart,
    Sparkles,
    Download,
    Trash2,
    FileText,
    FolderPlus,
    Upload,
    Save,
    RefreshCw,
    Search,
    Sun,
    Moon,
    CloudRain,
} from 'lucide-react';
import { apiRequest } from '../api';
import { sfx } from '../soundEngine';
import { ConsoleMusicPlayer } from './ConsoleMusicPlayer';

interface Props {
    identifier: string;
    onBack: () => void;
}

type ServerTab = 'console' | 'motd' | 'software' | 'minekube' | 'plugins' | 'files' | 'backups' | 'settings';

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

function stripAnsi(s: string): string {
    return s.replace(/\u001b\[[0-9;]*m/g, '');
}

export const ServerWorkspace: React.FC<Props> = ({ identifier, onBack }) => {
    const [tab, setTab] = useState<ServerTab>('console');
    const [server, setServer] = useState<any>(null);
    const [loading, setLoading] = useState(true);
    const [toast, setToast] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

    // Console & WebSocket
    const [logs, setLogs] = useState<string[]>([]);
    const [cmd, setCmd] = useState('');
    const [powerState, setPowerState] = useState('offline');
    const [stats, setStats] = useState({ memory_bytes: 0, cpu_absolute: 0, disk_bytes: 0, uptime: 0 });
    const consoleEndRef = useRef<HTMLDivElement | null>(null);
    const wsRef = useRef<WebSocket | null>(null);

    // Players
    const [players, setPlayers] = useState<any>({ online: [], maxPlayers: 20, tps: null, ops: [], whitelist: [], whitelistEnabled: false, banned: [], recentEvents: [] });
    const [playerSubTab, setPlayerSubTab] = useState<'online' | 'ops' | 'whitelist' | 'banned'>('online');
    const [manualPlayer, setManualPlayer] = useState('');
    const [broadcastMsg, setBroadcastMsg] = useState('');

    // Software & Version Changer
    const [swData, setSwData] = useState<any>(null);
    const [selectedSw, setSelectedSw] = useState('paper');
    const [swVersions, setSwVersions] = useState<string[]>([]);
    const [selectedVer, setSelectedVer] = useState('latest');
    const [wipeWorld, setWipeWorld] = useState(false);
    const [swInstalling, setSwInstalling] = useState(false);

    // Minekube & Custom IP
    const [minekube, setMinekube] = useState<any>(null);
    const [mkEndpoint, setMkEndpoint] = useState('');
    const [mkBusy, setMkBusy] = useState(false);
    const [customDomain, setCustomDomain] = useState('');
    const [cfToken, setCfToken] = useState('');
    const [cfHost, setCfHost] = useState('');
    const [copiedAddr, setCopiedAddr] = useState<string | null>(null);

    // Modrinth Plugins
    const [pluginQuery, setPluginQuery] = useState('');
    const [pluginHits, setPluginHits] = useState<any[]>([]);
    const [pluginSearching, setPluginSearching] = useState(false);

    // Files
    const [currentDir, setCurrentDir] = useState('/');
    const [files, setFiles] = useState<any[]>([]);
    const [editingFile, setEditingFile] = useState<{ path: string; content: string } | null>(null);

    // Backups
    const [backups, setBackups] = useState<any[]>([]);
    const [backupName, setBackupName] = useState('');

    // Settings
    const [renameVal, setRenameVal] = useState('');

    const notify = (type: 'ok' | 'err', text: string) => {
        if (type === 'ok') sfx.playSuccess();
        else sfx.playError();
        setToast({ type, text });
        setTimeout(() => setToast(null), 4000);
    };

    const loadServer = async () => {
        try {
            const res = await apiRequest<any>(`/api/client/servers/${identifier}`);
            setServer(res.attributes);
            setRenameVal(res.attributes.name || '');
        } finally {
            setLoading(false);
        }
    };

    const loadPlayers = async () => {
        try {
            const snap = await apiRequest<any>(`/api/client/servers/${identifier}/players`);
            setPlayers(snap);
        } catch {
            // ignore
        }
    };

    const loadMinekube = async () => {
        try {
            const mk = await apiRequest<any>(`/api/client/servers/${identifier}/minekube`);
            setMinekube(mk);
            if (mk.customName) setMkEndpoint(mk.customName);
            if (mk.customDomain) setCustomDomain(mk.customDomain);
            if (mk.cfTunnelHostname) setCfHost(mk.cfTunnelHostname);
        } catch {
            // ignore
        }
    };

    useEffect(() => {
        void loadServer();
        void loadPlayers();
        void loadMinekube();
        void apiRequest<any>(`/api/client/servers/${identifier}/resources`)
            .then((r) => {
                const a = r?.attributes;
                if (a?.current_state) setPowerState(a.current_state);
                if (a?.resources) {
                    setStats({
                        memory_bytes: a.resources.memory_bytes || 0,
                        cpu_absolute: a.resources.cpu_absolute || 0,
                        disk_bytes: a.resources.disk_bytes || 0,
                        uptime: a.resources.uptime || 0,
                    });
                }
            })
            .catch(() => {});

        const pTimer = setInterval(() => void loadPlayers(), 5000);
        return () => clearInterval(pTimer);
    }, [identifier]);

    // WebSocket Console Connection
    useEffect(() => {
        let closed = false;
        let statsTimer: any = null;

        const connect = async () => {
            try {
                const res = await apiRequest<any>(`/api/client/servers/${identifier}/websocket`);
                if (closed) return;
                const { token, socket } = res.data;
                const ws = new WebSocket(socket);
                wsRef.current = ws;

                ws.onopen = () => {
                    ws.send(JSON.stringify({ event: 'auth', args: [token] }));
                };
                ws.onmessage = (ev) => {
                    try {
                        const msg = JSON.parse(ev.data);
                        if (msg.event === 'auth success') {
                            ws.send(JSON.stringify({ event: 'send logs' }));
                            ws.send(JSON.stringify({ event: 'send stats' }));
                            statsTimer = setInterval(() => {
                                if (ws.readyState === WebSocket.OPEN) {
                                    ws.send(JSON.stringify({ event: 'send stats' }));
                                }
                            }, 2500);
                        } else if (msg.event === 'console output' || msg.event === 'daemon message' || msg.event === 'daemon error') {
                            const line = stripAnsi(String(msg.args?.[0] || ''));
                            if (line) {
                                setLogs((prev) => [...prev.slice(-350), line]);
                                const mkMatch = line.match(/([a-z0-9][a-z0-9-]*\.play\.minekube\.net)/i);
                                if (mkMatch) {
                                    const detected = mkMatch[1].toLowerCase();
                                    setMinekube((prev: any) => ({ ...(prev || {}), installed: true, enabled: true, endpoint: detected }));
                                }
                                const boreMatch = line.match(/(bore\.pub:\d+)/i);
                                if (boreMatch) {
                                    setMinekube((prev: any) => ({ ...(prev || {}), boreActive: true, boreEndpoint: boreMatch[1].toLowerCase() }));
                                }
                            }
                        } else if (msg.event === 'status') {
                            setPowerState(String(msg.args?.[0] || 'offline'));
                        } else if (msg.event === 'stats') {
                            const st = JSON.parse(String(msg.args?.[0] || '{}'));
                            setStats({
                                memory_bytes: st.memory_bytes || 0,
                                cpu_absolute: st.cpu_absolute || 0,
                                disk_bytes: st.disk_bytes || 0,
                                uptime: st.uptime || 0,
                            });
                            if (st.state) setPowerState(st.state);
                        }
                    } catch {
                        // ignore
                    }
                };
            } catch {
                // fallback
            }
        };

        void connect();
        return () => {
            closed = true;
            if (statsTimer) clearInterval(statsTimer);
            wsRef.current?.close();
        };
    }, [identifier]);

    useEffect(() => {
        const box = consoleEndRef.current?.parentElement;
        if (!box) return;
        const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 140;
        if (nearBottom) {
            box.scrollTop = box.scrollHeight;
        }
    }, [logs]);

    const sendPower = async (signal: 'start' | 'restart' | 'stop' | 'kill') => {
        if (signal === 'start' || signal === 'restart') sfx.playServerStart();
        else sfx.playServerStop();
        try {
            await apiRequest(`/api/client/servers/${identifier}/power`, {
                method: 'POST',
                body: JSON.stringify({ signal }),
            });
            notify('ok', `Power signal "${signal}" sent.`);
        } catch (err: any) {
            notify('err', err.message);
        }
    };

    const sendConsoleCmd = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!cmd.trim()) return;
        sfx.playClick();
        const toSend = cmd.trim();
        setCmd('');
        try {
            await apiRequest(`/api/client/servers/${identifier}/command`, {
                method: 'POST',
                body: JSON.stringify({ command: toSend }),
            });
        } catch (err: any) {
            notify('err', err.message);
        }
    };

    const [motdInput, setMotdInput] = useState('');
    const [iconUrlInput, setIconUrlInput] = useState('');
    const [selectedPlugins, setSelectedPlugins] = useState<string[]>([]);
    const [installProgress, setInstallProgress] = useState<{ active: boolean; current: number; total: number; label: string }>({ active: false, current: 0, total: 0, label: '' });
    const [pluginVersions, setPluginVersions] = useState<Record<string, any[]>>({});
    const [selectedVersionMap, setSelectedVersionMap] = useState<Record<string, string>>({});
    const [onlineMode, setOnlineMode] = useState<boolean>(true);
    useEffect(() => {
        apiRequest<{ onlineMode: boolean }>(`/api/client/servers/${identifier}/online-mode`)
            .then((d) => setOnlineMode(Boolean(d.onlineMode)))
            .catch(() => {});
    }, [identifier]);

    const toggleOnlineMode = async () => {
        const next = !onlineMode;
        try {
            await apiRequest(`/api/client/servers/${identifier}/online-mode`, {
                method: 'POST',
                body: JSON.stringify({ onlineMode: next }),
            });
            setOnlineMode(next);
            const label = next ? 'Online Mode ON (Premium only)' : 'Offline/Cracked Mode ON';
            if (isRunning && window.confirm(`${label} saved! Restart server now to apply immediately?`)) {
                await sendPower('restart');
            } else {
                notify('ok', `${label} saved to server.properties + Minekube. Restart server to apply.`);
            }
        } catch (err: any) {
            notify('err', err.message);
        }
    };

    const runPlayerAction = async (action: string, extra: Record<string, any> = {}) => {
        sfx.playPlayerAction();
        try {
            const res = await apiRequest<any>(`/api/client/servers/${identifier}/players/action`, {
                method: 'POST',
                body: JSON.stringify({ action, ...extra }),
            });
            notify('ok', res.summary || `Executed ${action}`);
            setTimeout(() => void loadPlayers(), 700);
        } catch (err: any) {
            notify('err', err.message);
        }
    };

    // Software tab loaders
    useEffect(() => {
        if (tab !== 'software') return;
        void (async () => {
            const data = await apiRequest<any>(`/api/client/servers/${identifier}/software`);
            setSwData(data);
            setSelectedSw(data.currentSoftware || 'paper');
            setSelectedVer(data.currentVersion || 'latest');
            const v = await apiRequest<any>(`/api/client/minecraft/versions/${data.currentSoftware || 'paper'}`);
            setSwVersions(v.versions || []);
        })();
    }, [tab, identifier]);

    const handleSoftwarePick = async (sw: string) => {
        sfx.playClick();
        setSelectedSw(sw);
        const v = await apiRequest<any>(`/api/client/minecraft/versions/${sw}`);
        setSwVersions(v.versions || []);
        setSelectedVer(v.versions?.[0] || 'latest');
    };

    const applySoftwareChange = async () => {
        setSwInstalling(true);
        sfx.playServerStart();
        try {
            const res = await apiRequest<any>(`/api/client/servers/${identifier}/software`, {
                method: 'POST',
                body: JSON.stringify({
                    software: selectedSw,
                    mcVersion: selectedVer,
                    jarFile: swData?.jarFile || 'server.jar',
                    wipeOldJar: true,
                    wipeWorld,
                }),
            });
            notify('ok', `Installed ${selectedSw.toUpperCase()} (${res.installedMcVersion})!`);
            void loadServer();
        } catch (err: any) {
            notify('err', err.message);
        } finally {
            setSwInstalling(false);
        }
    };

    // Plugins tab
    const searchPlugins = async (q = pluginQuery) => {
        setPluginSearching(true);
        try {
            const res = await apiRequest<any>(`/api/client/servers/${identifier}/plugins/search?q=${encodeURIComponent(q)}`);
            setPluginHits(res.hits || []);
        } catch (err: any) {
            notify('err', err.message);
        } finally {
            setPluginSearching(false);
        }
    };

    useEffect(() => {
        if (tab === 'plugins' && pluginHits.length === 0) {
            void searchPlugins('');
        }
    }, [tab]);

    // Files tab
    const loadFiles = async (dir = currentDir) => {
        try {
            const res = await apiRequest<any>(`/api/client/servers/${identifier}/files/list?directory=${encodeURIComponent(dir)}`);
            setFiles((res.data || []).map((d: any) => d.attributes));
            setCurrentDir(dir);
        } catch (err: any) {
            notify('err', err.message);
        }
    };

    useEffect(() => {
        if (tab === 'files') void loadFiles('/');
        if (tab === 'backups') {
            void apiRequest<any>(`/api/client/servers/${identifier}/backups`).then((r) =>
                setBackups((r.data || []).map((d: any) => d.attributes))
            );
        }
    }, [tab, identifier]);

    if (loading || !server) {
        return (
            <div className="ac-card" style={{ padding: 40, textAlign: 'center', color: 'var(--ac-muted)' }}>
                Connecting to Astro Cloud server...
            </div>
        );
    }

    const primaryAlloc = server.relationships?.allocations?.data?.[0]?.attributes;
    const localAddress = primaryAlloc ? `${primaryAlloc.ip_alias || primaryAlloc.ip}:${primaryAlloc.port}` : '0.0.0.0:25565';
    const isRunning = powerState === 'running';
    const statusColor = isRunning ? '#10b981' : powerState === 'offline' ? '#64748b' : '#f59e0b';

    return (
        <div className="ac-animate-in" style={{ display: 'grid', gap: 16 }}>
            {toast && (
                <div
                    className="ac-card"
                    style={{
                        position: 'fixed',
                        bottom: 22,
                        right: 22,
                        zIndex: 100,
                        padding: '12px 18px',
                        borderColor: toast.type === 'ok' ? '#10b981' : '#ef4444',
                        background: toast.type === 'ok' ? 'rgba(6, 78, 59, 0.92)' : 'rgba(127, 29, 29, 0.92)',
                        boxShadow: '0 14px 36px rgba(0,0,0,0.55)',
                    }}
                >
                    {toast.text}
                </div>
            )}

            {/* Server Header */}
            <div
                className="ac-card"
                style={{
                    padding: '16px 20px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    flexWrap: 'wrap',
                    gap: 14,
                }}
            >
                <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
                    <button
                        type="button"
                        className="ac-btn"
                        onClick={() => {
                            sfx.playClick();
                            onBack();
                        }}
                    >
                        <ArrowLeft size={15} /> Back
                    </button>
                    <div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                            <span
                                style={{
                                    width: 11,
                                    height: 11,
                                    borderRadius: '50%',
                                    background: statusColor,
                                    boxShadow: `0 0 14px ${statusColor}`,
                                }}
                            />
                            <h2 className="ac-display" style={{ margin: 0, fontSize: 20 }}>
                                {server.name}
                            </h2>
                            <span className="ac-badge" style={{ color: statusColor, borderColor: statusColor }}>
                                {powerState}
                            </span>
                        </div>
                        <div className="ac-mono" style={{ fontSize: 12, color: 'var(--ac-muted)', marginTop: 4, display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                            <span>Node: {server.node} • Local: {localAddress}</span>
                            {minekube?.boreEndpoint && (
                                <button
                                    type="button"
                                    className="ac-btn ac-btn-success"
                                    style={{ padding: '3px 10px', fontSize: 11.5 }}
                                    onClick={() => {
                                        sfx.playCopyIp();
                                        navigator.clipboard?.writeText(minekube.boreEndpoint);
                                        setCopiedAddr('bore');
                                        setTimeout(() => setCopiedAddr(null), 1600);
                                    }}
                                    title="Click to copy Cracked + Premium Direct TCP IP (bore.pub)"
                                >
                                    <Globe size={12} />
                                    <span>{minekube.boreEndpoint}</span>
                                    {copiedAddr === 'bore' ? <Check size={12} /> : <Copy size={12} />}
                                </button>
                            )}
                            {minekube?.endpoint && onlineMode && (
                                <button
                                    type="button"
                                    className="ac-btn ac-btn-primary"
                                    style={{ padding: '3px 10px', fontSize: 11.5 }}
                                    onClick={() => {
                                        sfx.playCopyIp();
                                        navigator.clipboard?.writeText(minekube.endpoint);
                                        setCopiedAddr('mk');
                                        setTimeout(() => setCopiedAddr(null), 1600);
                                    }}
                                    title="Click to copy Minekube Public IP"
                                >
                                    <Globe size={12} />
                                    <span>{minekube.endpoint}</span>
                                    {copiedAddr === 'mk' ? <Check size={12} /> : <Copy size={12} />}
                                </button>
                            )}
                            {(minekube?.customDomain || minekube?.cfTunnelHostname) && (
                                <button
                                    type="button"
                                    className="ac-btn ac-btn-success"
                                    style={{ padding: '3px 10px', fontSize: 11.5 }}
                                    onClick={() => {
                                        const dom = minekube.customDomain || minekube.cfTunnelHostname;
                                        sfx.playCopyIp();
                                        navigator.clipboard?.writeText(dom);
                                        setCopiedAddr('custom');
                                        setTimeout(() => setCopiedAddr(null), 1600);
                                    }}
                                    title="Click to copy Custom Domain IP"
                                >
                                    <Sparkles size={12} />
                                    <span>{minekube.customDomain || minekube.cfTunnelHostname}</span>
                                    {copiedAddr === 'custom' ? <Check size={12} /> : <Copy size={12} />}
                                </button>
                            )}
                        </div>
                    </div>
                </div>

                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    <button type="button" className="ac-btn ac-btn-success" disabled={isRunning} onClick={() => void sendPower('start')}>
                        <Play size={14} /> Start
                    </button>
                    <button type="button" className="ac-btn" onClick={() => void sendPower('restart')}>
                        <RotateCw size={14} /> Restart
                    </button>
                    <button type="button" className="ac-btn ac-btn-danger" disabled={powerState === 'offline'} onClick={() => void sendPower('stop')}>
                        <Square size={14} /> Stop
                    </button>
                    <button type="button" className="ac-btn ac-btn-danger" disabled={powerState === 'offline'} onClick={() => void sendPower('kill')}>
                        <Skull size={14} /> Kill
                    </button>
                </div>
            </div>

            {/* Navigation Tabs */}
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                {[
                    { id: 'console', label: 'Console & Players', icon: Terminal },
                    { id: 'motd', label: 'MOTD & Icon', icon: Sparkles },
                    { id: 'software', label: 'Software & Versions', icon: Layers },
                    { id: 'minekube', label: 'Minekube IP', icon: Globe },
                    { id: 'plugins', label: 'Plugins / Mods', icon: Package },
                    { id: 'files', label: 'Files', icon: FolderOpen },
                    { id: 'backups', label: 'Backups', icon: Archive },
                    { id: 'settings', label: 'Settings', icon: Settings },
                ].map((t) => (
                    <button
                        key={t.id}
                        type="button"
                        className={`ac-btn ${tab === t.id ? 'ac-btn-primary' : ''}`}
                        onMouseEnter={() => sfx.playHover()}
                        onClick={() => {
                            sfx.playClick();
                            setTab(t.id as ServerTab);
                        }}
                    >
                        <t.icon size={15} /> {t.label}
                    </button>
                ))}
            </div>

            {/* TAB 1: CONSOLE + LIVE PLAYER MANAGEMENT */}
            {tab === 'console' && (
                <div style={{ display: 'grid', gridTemplateColumns: 'minmax(320px, 1.45fr) minmax(300px, 1fr)', gap: 16 }}>
                    {/* Left: Live Console + Gauges */}
                    <div style={{ display: 'grid', gap: 14 }}>
                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 10 }}>
                            {[
                                { label: 'CPU', val: `${stats.cpu_absolute.toFixed(1)}%` },
                                { label: 'RAM', val: formatBytes(stats.memory_bytes) },
                                { label: 'DISK', val: formatBytes(stats.disk_bytes) },
                                { label: 'TPS', val: players.tps ? `${players.tps[0]}` : isRunning ? '20.0' : '—' },
                            ].map((g) => (
                                <div key={g.label} className="ac-card" style={{ padding: '10px 12px' }}>
                                    <div style={{ fontSize: 10.5, color: 'var(--ac-muted)', fontWeight: 700 }}>{g.label}</div>
                                    <div className="ac-mono" style={{ fontSize: 15, fontWeight: 700, marginTop: 2 }}>
                                        {g.val}
                                    </div>
                                </div>
                            ))}
                        </div>

                        <div className="ac-card" style={{ padding: 14, display: 'flex', flexDirection: 'column', height: 470 }}>
                            <div
                                className="ac-mono"
                                style={{
                                    flex: 1,
                                    overflowY: 'auto',
                                    background: 'rgba(2, 6, 23, 0.78)',
                                    border: '1px solid var(--ac-border)',
                                    borderRadius: 10,
                                    padding: 12,
                                    fontSize: 12,
                                    lineHeight: 1.55,
                                    color: '#e2e8f0',
                                }}
                            >
                                {logs.length === 0 ? (
                                    <div style={{ color: 'var(--ac-muted)' }}>Waiting for Astro Cloud console stream...</div>
                                ) : (
                                    logs.map((line, i) => {
                                        const isErr = /\b(ERROR|FATAL|Exception|Failed)\b|\[stderr\]/i.test(line);
                                        const isWarn = !isErr && /\b(WARN|WARNING)\b/i.test(line);
                                        const color = isErr ? '#f87171' : isWarn ? '#fbbf24' : undefined;
                                        return (
                                            <div key={i} style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word', color }}>
                                                {line}
                                            </div>
                                        );
                                    })
                                )}
                                <div ref={consoleEndRef} />
                            </div>

                            <form onSubmit={sendConsoleCmd} style={{ display: 'flex', gap: 8, marginTop: 10 }}>
                                <input
                                    className="ac-input ac-mono"
                                    value={cmd}
                                    onChange={(e) => setCmd(e.target.value)}
                                    placeholder="Type console command (e.g. list, tps, op Steve, say Hello)..."
                                />
                                <button type="submit" className="ac-btn ac-btn-primary">
                                    <Send size={14} /> Send
                                </button>
                            </form>
                        </div>
                        <ConsoleMusicPlayer />
                    </div>

                    {/* Right: Integrated Player Management */}
                    <div className="ac-card" style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 12 }}>
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                <Users size={18} color="var(--ac-accent-2)" />
                                <span className="ac-display" style={{ fontSize: 15, fontWeight: 700 }}>
                                    Player Manager
                                </span>
                                <span className="ac-badge">
                                    {players.online?.length || 0} / {players.maxPlayers || 20}
                                </span>
                            </div>
                            <button
                                type="button"
                                className="ac-btn"
                                style={{ padding: '5px 9px', fontSize: 11.5 }}
                                onClick={() => void runPlayerAction('refresh')}
                            >
                                <RefreshCw size={12} /> Sync
                            </button>
                        </div>

                        {/* Sub-tabs */}
                        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                            {(['online', 'ops', 'whitelist', 'banned'] as const).map((st) => (
                                <button
                                    key={st}
                                    type="button"
                                    className={`ac-btn ${playerSubTab === st ? 'ac-btn-primary' : ''}`}
                                    style={{ padding: '5px 10px', fontSize: 11.5, textTransform: 'capitalize' }}
                                    onClick={() => {
                                        sfx.playClick();
                                        setPlayerSubTab(st);
                                    }}
                                >
                                    {st}
                                </button>
                            ))}
                        </div>

                        {/* Quick Target Player Action */}
                        <div style={{ display: 'flex', gap: 6 }}>
                            <input
                                className="ac-input"
                                style={{ padding: '7px 10px', fontSize: 12.5 }}
                                placeholder="Player username..."
                                value={manualPlayer}
                                onChange={(e) => setManualPlayer(e.target.value)}
                            />
                            <button
                                type="button"
                                className="ac-btn"
                                style={{ padding: '7px 10px', fontSize: 11.5 }}
                                onClick={() => manualPlayer && void runPlayerAction('op', { player: manualPlayer })}
                            >
                                OP
                            </button>
                            <button
                                type="button"
                                className="ac-btn"
                                style={{ padding: '7px 10px', fontSize: 11.5 }}
                                onClick={() => manualPlayer && void runPlayerAction('whitelist_add', { player: manualPlayer })}
                            >
                                WL+
                            </button>
                            <button
                                type="button"
                                className="ac-btn ac-btn-danger"
                                style={{ padding: '7px 10px', fontSize: 11.5 }}
                                onClick={() => manualPlayer && void runPlayerAction('ban', { player: manualPlayer })}
                            >
                                Ban
                            </button>
                        </div>

                        {/* Player List */}
                        <div style={{ flex: 1, overflowY: 'auto', maxHeight: 280, display: 'grid', gap: 8 }}>
                            {playerSubTab === 'online' &&
                                (players.online?.length ? (
                                    players.online.map((p: any) => (
                                        <div
                                            key={p.name}
                                            className="ac-glass"
                                            style={{ padding: 10, borderRadius: 10, display: 'grid', gap: 8 }}
                                        >
                                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                                                <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
                                                    <img
                                                        src={`https://mc-heads.net/avatar/${encodeURIComponent(p.name)}/28`}
                                                        alt={p.name}
                                                        style={{ width: 28, height: 28, borderRadius: 6 }}
                                                    />
                                                    <div>
                                                        <div style={{ fontWeight: 700, fontSize: 13 }}>{p.name}</div>
                                                        <div className="ac-mono" style={{ fontSize: 10.5, color: 'var(--ac-muted)' }}>
                                                            {p.ip || 'Online'}
                                                        </div>
                                                    </div>
                                                </div>
                                                <div style={{ display: 'flex', gap: 4 }}>
                                                    <button
                                                        type="button"
                                                        className="ac-btn"
                                                        style={{ padding: '4px 7px', fontSize: 11 }}
                                                        onClick={() => void runPlayerAction('heal', { player: p.name })}
                                                        title="Heal"
                                                    >
                                                        <Heart size={12} color="#10b981" />
                                                    </button>
                                                    <button
                                                        type="button"
                                                        className="ac-btn"
                                                        style={{ padding: '4px 7px', fontSize: 11 }}
                                                        onClick={() => void runPlayerAction('op', { player: p.name })}
                                                        title="Give OP"
                                                    >
                                                        <Shield size={12} color="#fbbf24" />
                                                    </button>
                                                    <button
                                                        type="button"
                                                        className="ac-btn ac-btn-danger"
                                                        style={{ padding: '4px 7px', fontSize: 11 }}
                                                        onClick={() => void runPlayerAction('kick', { player: p.name })}
                                                        title="Kick"
                                                    >
                                                        Kick
                                                    </button>
                                                    <button
                                                        type="button"
                                                        className="ac-btn ac-btn-danger"
                                                        style={{ padding: '4px 7px', fontSize: 11 }}
                                                        onClick={() => void runPlayerAction('ban', { player: p.name })}
                                                        title="Ban"
                                                    >
                                                        <Ban size={12} />
                                                    </button>
                                                </div>
                                            </div>
                                            <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                                                {(['survival', 'creative', 'spectator'] as const).map((gm) => (
                                                    <button
                                                        key={gm}
                                                        type="button"
                                                        className="ac-btn"
                                                        style={{ padding: '3px 7px', fontSize: 10.5 }}
                                                        onClick={() => void runPlayerAction('gamemode', { player: p.name, gamemode: gm })}
                                                    >
                                                        {gm}
                                                    </button>
                                                ))}
                                            </div>
                                        </div>
                                    ))
                                ) : (
                                    <div style={{ padding: 20, textAlign: 'center', fontSize: 12.5, color: 'var(--ac-muted)' }}>
                                        No players online right now.
                                    </div>
                                ))}

                            {playerSubTab === 'ops' &&
                                (players.ops?.length ? (
                                    players.ops.map((o: any) => (
                                        <div key={o.name} className="ac-glass" style={{ padding: 9, borderRadius: 9, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                            <span style={{ fontWeight: 600, fontSize: 13 }}>{o.name}</span>
                                            <button type="button" className="ac-btn ac-btn-danger" style={{ padding: '4px 8px', fontSize: 11 }} onClick={() => void runPlayerAction('deop', { player: o.name })}>
                                                DeOP
                                            </button>
                                        </div>
                                    ))
                                ) : (
                                    <div style={{ padding: 16, textAlign: 'center', fontSize: 12.5, color: 'var(--ac-muted)' }}>No operators in ops.json</div>
                                ))}

                            {playerSubTab === 'whitelist' &&
                                (players.whitelist?.length ? (
                                    players.whitelist.map((w: any) => (
                                        <div key={w.name} className="ac-glass" style={{ padding: 9, borderRadius: 9, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                            <span style={{ fontWeight: 600, fontSize: 13 }}>{w.name}</span>
                                            <button type="button" className="ac-btn ac-btn-danger" style={{ padding: '4px 8px', fontSize: 11 }} onClick={() => void runPlayerAction('whitelist_remove', { player: w.name })}>
                                                Remove
                                            </button>
                                        </div>
                                    ))
                                ) : (
                                    <div style={{ padding: 16, textAlign: 'center', fontSize: 12.5, color: 'var(--ac-muted)' }}>Whitelist is empty</div>
                                ))}

                            {playerSubTab === 'banned' &&
                                (players.banned?.length ? (
                                    players.banned.map((b: any) => (
                                        <div key={b.name} className="ac-glass" style={{ padding: 9, borderRadius: 9, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                            <div>
                                                <div style={{ fontWeight: 600, fontSize: 13 }}>{b.name}</div>
                                                <div style={{ fontSize: 11, color: 'var(--ac-muted)' }}>{b.reason || 'Banned'}</div>
                                            </div>
                                            <button type="button" className="ac-btn ac-btn-success" style={{ padding: '4px 8px', fontSize: 11 }} onClick={() => void runPlayerAction('pardon', { player: b.name })}>
                                                <UserCheck size={12} /> Unban
                                            </button>
                                        </div>
                                    ))
                                ) : (
                                    <div style={{ padding: 16, textAlign: 'center', fontSize: 12.5, color: 'var(--ac-muted)' }}>No banned players</div>
                                ))}
                        </div>

                        {/* World & Broadcast Quick Controls */}
                        <div style={{ borderTop: '1px solid var(--ac-border)', paddingTop: 10, display: 'grid', gap: 8 }}>
                            <div style={{ display: 'flex', gap: 6 }}>
                                <input
                                    className="ac-input"
                                    style={{ padding: '6px 10px', fontSize: 12 }}
                                    placeholder="Broadcast announcement (/say)..."
                                    value={broadcastMsg}
                                    onChange={(e) => setBroadcastMsg(e.target.value)}
                                />
                                <button
                                    type="button"
                                    className="ac-btn ac-btn-primary"
                                    style={{ padding: '6px 11px', fontSize: 12 }}
                                    onClick={() => {
                                        if (broadcastMsg.trim()) {
                                            void runPlayerAction('say', { message: broadcastMsg.trim() });
                                            setBroadcastMsg('');
                                        }
                                    }}
                                >
                                    Say
                                </button>
                            </div>
                            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                                <button type="button" className="ac-btn" style={{ padding: '5px 9px', fontSize: 11 }} onClick={() => void runPlayerAction('time', { value: 'day' })}>
                                    <Sun size={12} /> Day
                                </button>
                                <button type="button" className="ac-btn" style={{ padding: '5px 9px', fontSize: 11 }} onClick={() => void runPlayerAction('time', { value: 'night' })}>
                                    <Moon size={12} /> Night
                                </button>
                                <button type="button" className="ac-btn" style={{ padding: '5px 9px', fontSize: 11 }} onClick={() => void runPlayerAction('weather', { value: 'clear' })}>
                                    <CloudRain size={12} /> Clear Weather
                                </button>
                                <button
                                    type="button"
                                    className={`ac-btn ${onlineMode ? 'ac-btn-success' : 'ac-btn-danger'}`}
                                    style={{ padding: '5px 9px', fontSize: 11 }}
                                    onClick={() => void toggleOnlineMode()}
                                    title="Toggle Online Mode (Premium) / Offline Mode (Cracked) in server.properties & Minekube"
                                >
                                    {onlineMode ? 'Online Mode: ON' : 'Offline/Cracked: ON'}
                                </button>
                            </div>
                        </div>
                    </div>
                </div>
            )}

            {/* DEDICATED TAB: MOTD MAKER & SERVER ICON */}
            {tab === 'motd' && (
                <div className="ac-card" style={{ padding: 24, display: 'grid', gap: 18 }}>
                    <div>
                        <h3 className="ac-display" style={{ margin: '0 0 4px', fontSize: 18 }}>
                            MOTD Maker &amp; Server Icon Studio
                        </h3>
                        <p style={{ margin: 0, fontSize: 13, color: 'var(--ac-muted)' }}>
                            Design a custom colored Minecraft MOTD and set your 64x64 server-icon.png via URL or Drag &amp; Drop.
                        </p>
                    </div>

                    {/* Live Minecraft Server List Preview */}
                    <div
                        style={{
                            background: 'linear-gradient(135deg, rgba(15, 23, 42, 0.92), rgba(2, 6, 23, 0.96))',
                            border: '1px solid var(--ac-border)',
                            borderRadius: 12,
                            padding: 14,
                            display: 'flex',
                            alignItems: 'center',
                            gap: 14,
                        }}
                    >
                        <div
                            style={{
                                width: 64,
                                height: 64,
                                borderRadius: 10,
                                background: 'rgba(255,255,255,0.06)',
                                border: '1px solid var(--ac-border)',
                                display: 'grid',
                                placeItems: 'center',
                                fontSize: 22,
                                fontWeight: 800,
                                color: 'var(--ac-accent-2)',
                                flexShrink: 0,
                                overflow: 'hidden',
                            }}
                        >
                            {iconUrlInput ? <img src={iconUrlInput} alt="icon" style={{ width: '100%', height: '100%', objectFit: 'cover' }} /> : 'MC'}
                        </div>
                        <div style={{ minWidth: 0, flex: 1 }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                <span style={{ fontWeight: 700, fontSize: 14 }}>{server?.name || 'Minecraft Server'}</span>
                                <span className="ac-mono" style={{ fontSize: 12, color: '#4ade80' }}>
                                    {players.online?.length || 0}/{players.maxPlayers || 20}
                                </span>
                            </div>
                            <div className="ac-mono" style={{ fontSize: 13, color: '#cbd5e1', marginTop: 4, whiteSpace: 'pre-wrap' }}>
                                {(motdInput || 'A Minecraft Server hosted on Astro Cloud').replace(/\u00A7[0-9a-fk-or]/gi, '')}
                            </div>
                        </div>
                    </div>

                    {/* MOTD Color Palette & Editor */}
                    <div style={{ display: 'grid', gap: 10 }}>
                        <div style={{ fontSize: 13, fontWeight: 600 }}>Color &amp; Formatting Codes</div>
                        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                            {[
                                ['\u00A7a', 'Green', '#4ade80'],
                                ['\u00A7b', 'Aqua', '#22d3ee'],
                                ['\u00A7c', 'Red', '#f87171'],
                                ['\u00A7e', 'Yellow', '#facc15'],
                                ['\u00A76', 'Gold', '#fb923c'],
                                ['\u00A7d', 'Pink', '#f472b6'],
                                ['\u00A75', 'Purple', '#c084fc'],
                                ['\u00A7f', 'White', '#ffffff'],
                                ['\u00A7l', 'Bold', '#e2e8f0'],
                                ['\u00A7r', 'Reset', '#94a3b8'],
                            ].map(([code, label, col]) => (
                                <button
                                    key={code}
                                    type="button"
                                    className="ac-btn"
                                    style={{ padding: '4px 10px', fontSize: 11.5, color: col }}
                                    onClick={() => setMotdInput((prev) => prev + code)}
                                >
                                    {label}
                                </button>
                            ))}
                        </div>
                        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                            <input
                                className="ac-input ac-mono"
                                style={{ flex: 1, minWidth: 240 }}
                                placeholder="Type custom MOTD here..."
                                value={motdInput}
                                onChange={(e) => setMotdInput(e.target.value)}
                            />
                            <button
                                type="button"
                                className="ac-btn ac-btn-primary"
                                onClick={async () => {
                                    try {
                                        await apiRequest(`/api/client/servers/${identifier}/motd`, {
                                            method: 'POST',
                                            body: JSON.stringify({ motd: motdInput }),
                                        });
                                        notify('ok', 'MOTD saved to server.properties! Restart server to apply.');
                                    } catch (err: any) {
                                        notify('err', err.message);
                                    }
                                }}
                            >
                                Save MOTD
                            </button>
                        </div>
                    </div>

                    {/* Server Icon Changer (URL + Drag & Drop) */}
                    <div style={{ display: 'grid', gap: 10 }}>
                        <div style={{ fontSize: 13, fontWeight: 600 }}>Server Icon Changer (server-icon.png)</div>
                        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                            <input
                                className="ac-input"
                                style={{ flex: 1, minWidth: 240 }}
                                placeholder="Paste PNG Image URL (https://.../icon.png)"
                                value={iconUrlInput}
                                onChange={(e) => setIconUrlInput(e.target.value)}
                            />
                            <button
                                type="button"
                                className="ac-btn ac-btn-primary"
                                onClick={async () => {
                                    try {
                                        await apiRequest(`/api/client/servers/${identifier}/icon`, {
                                            method: 'POST',
                                            body: JSON.stringify({ iconUrl: iconUrlInput }),
                                        });
                                        notify('ok', 'server-icon.png saved! Restart server to apply.');
                                    } catch (err: any) {
                                        notify('err', err.message);
                                    }
                                }}
                            >
                                Set Icon from URL
                            </button>
                        </div>
                        <label
                            onDragOver={(e) => e.preventDefault()}
                            onDrop={(e) => {
                                e.preventDefault();
                                const file = e.dataTransfer.files?.[0];
                                if (!file) return;
                                const reader = new FileReader();
                                reader.onload = async () => {
                                    try {
                                        await apiRequest(`/api/client/servers/${identifier}/icon`, {
                                            method: 'POST',
                                            body: JSON.stringify({ iconBase64: String(reader.result || '') }),
                                        });
                                        notify('ok', 'Dragged server-icon.png uploaded! Restart server to apply.');
                                    } catch (err: any) {
                                        notify('err', err.message);
                                    }
                                };
                                reader.readAsDataURL(file);
                            }}
                            style={{
                                border: '1px dashed var(--ac-border)',
                                borderRadius: 10,
                                padding: '18px 14px',
                                textAlign: 'center',
                                fontSize: 13,
                                color: 'var(--ac-muted)',
                                cursor: 'pointer',
                            }}
                        >
                            Drag &amp; Drop PNG Icon here (or click to browse file)
                            <input
                                type="file"
                                accept="image/png,image/*"
                                style={{ display: 'none' }}
                                onChange={(e) => {
                                    const file = e.target.files?.[0];
                                    if (!file) return;
                                    const reader = new FileReader();
                                    reader.onload = async () => {
                                        try {
                                            await apiRequest(`/api/client/servers/${identifier}/icon`, {
                                                method: 'POST',
                                                body: JSON.stringify({ iconBase64: String(reader.result || '') }),
                                            });
                                            notify('ok', 'server-icon.png uploaded! Restart server to apply.');
                                        } catch (err: any) {
                                            notify('err', err.message);
                                        }
                                    };
                                    reader.readAsDataURL(file);
                                }}
                            />
                        </label>
                    </div>
                </div>
            )}

            {/* TAB 2: SOFTWARE & VERSION CHANGER */}
            {tab === 'software' && (
                <div className="ac-card" style={{ padding: 22, display: 'grid', gap: 18 }}>
                    <div>
                        <h3 className="ac-display" style={{ margin: '0 0 4px', fontSize: 18 }}>
                            Software &amp; Version Changer
                        </h3>
                        <p style={{ margin: 0, fontSize: 13, color: 'var(--ac-muted)' }}>
                            Current: <strong>{swData?.currentEggName || 'Paper'}</strong> ({swData?.currentVersion || 'latest'}). Switching automatically updates Java runtime &amp; server JAR.
                        </p>
                    </div>

                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(210px, 1fr))', gap: 10 }}>
                        {(swData?.softwares || []).map((sw: any) => {
                            const active = selectedSw === sw.id;
                            return (
                                <button
                                    key={sw.id}
                                    type="button"
                                    className="ac-card"
                                    onClick={() => void handleSoftwarePick(sw.id)}
                                    onMouseEnter={() => sfx.playHover()}
                                    style={{
                                        padding: 14,
                                        textAlign: 'left',
                                        cursor: 'pointer',
                                        borderColor: active ? 'var(--ac-accent-2)' : undefined,
                                        boxShadow: active ? '0 0 22px var(--ac-glow)' : undefined,
                                    }}
                                >
                                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                                        <span style={{ fontWeight: 700, fontSize: 14 }}>{sw.name}</span>
                                        <span className="ac-badge" style={{ fontSize: 9.5 }}>{sw.category}</span>
                                    </div>
                                    <div style={{ fontSize: 11.5, color: 'var(--ac-muted)', lineHeight: 1.4 }}>{sw.description}</div>
                                </button>
                            );
                        })}
                    </div>

                    <div style={{ display: 'flex', gap: 12, alignItems: 'flex-end', flexWrap: 'wrap' }}>
                        <div style={{ flex: '1 1 240px' }}>
                            <label style={{ display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 6 }}>
                                Minecraft Version ({selectedSw.toUpperCase()})
                            </label>
                            <select className="ac-select" value={selectedVer} onChange={(e) => setSelectedVer(e.target.value)}>
                                <option value="latest">Latest Stable</option>
                                {swVersions.map((v) => (
                                    <option key={v} value={v}>
                                        {v}
                                    </option>
                                ))}
                            </select>
                        </div>

                        <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12.5, paddingBottom: 10, cursor: 'pointer' }}>
                            <input type="checkbox" checked={wipeWorld} onChange={(e) => setWipeWorld(e.target.checked)} />
                            Reset World (recommended when downgrading version)
                        </label>

                        <button
                            type="button"
                            className="ac-btn ac-btn-primary"
                            disabled={swInstalling}
                            onClick={() => void applySoftwareChange()}
                            style={{ padding: '11px 20px' }}
                        >
                            <Sparkles size={15} />
                            {swInstalling ? 'Installing Software & JAR...' : `Install ${selectedSw.toUpperCase()} ${selectedVer}`}
                        </button>
                    </div>
                </div>
            )}

            {/* TAB 3: MINEKUBE CONNECT (NO PLAYIT!) */}
            {tab === 'minekube' && (
                <div className="ac-card" style={{ padding: 24, display: 'grid', gap: 16 }}>
                    <div className="ac-glass" style={{ padding: 14, borderRadius: 12, display: 'grid', gap: 10, borderColor: 'rgba(16,185,129,0.45)' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                            <div>
                                <div style={{ fontWeight: 700, fontSize: 14, color: '#6ee7b7' }}>
                                    Direct Cracked + Premium Public IP (bore.pub TCP Tunnel)
                                </div>
                                <div style={{ fontSize: 12, color: 'var(--ac-muted)' }}>
                                    Works directly in TLauncher, SKlauncher, PojavLauncher &amp; Official MC with NO Mojang session errors!
                                </div>
                            </div>
                            <div style={{ display: 'flex', gap: 8 }}>
                                <button
                                    type="button"
                                    className="ac-btn ac-btn-success"
                                    onClick={async () => {
                                        try {
                                            notify('ok', 'Starting Direct Cracked TCP Tunnel (bore.pub)...');
                                            const r = await apiRequest<any>(`/api/client/servers/${identifier}/minekube/bore`, { method: 'POST' });
                                            await loadMinekube();
                                            notify('ok', r.endpoint ? `Cracked Public IP Ready: ${r.endpoint}` : 'Tunnel started!');
                                        } catch (err: any) {
                                            notify('err', err.message);
                                        }
                                    }}
                                >
                                    Start Cracked IP (bore.pub)
                                </button>
                                {minekube?.boreActive && (
                                    <button
                                        type="button"
                                        className="ac-btn ac-btn-danger"
                                        onClick={async () => {
                                            await apiRequest(`/api/client/servers/${identifier}/minekube/bore`, { method: 'DELETE' });
                                            await loadMinekube();
                                            notify('ok', 'Stopped Cracked TCP Tunnel.');
                                        }}
                                    >
                                        Stop Tunnel
                                    </button>
                                )}
                            </div>
                        </div>
                        {minekube?.boreEndpoint && (
                            <div style={{ fontSize: 13, background: 'rgba(0,0,0,0.35)', padding: '10px 12px', borderRadius: 8 }}>
                                Connect Directly: <code style={{ color: '#4ade80', fontWeight: 700 }}>{minekube.boreEndpoint}</code>
                                <div style={{ fontSize: 11.5, color: 'var(--ac-muted)', marginTop: 4 }}>
                                    Custom Domain (Cloudflare DNS SRV): Service <code>_minecraft</code> • Protocol <code>_tcp</code> • Target <code>bore.pub</code> • Port <code>{String(minekube.boreEndpoint).split(':')[1]}</code>
                                </div>
                            </div>
                        )}
                    </div>

                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
                        <div>
                            <h3 className="ac-display" style={{ margin: '0 0 4px', fontSize: 18 }}>
                                Minekube Connect (Public IP Tunnel)
                            </h3>
                            <p style={{ margin: 0, fontSize: 13, color: 'var(--ac-muted)' }}>
                                Expose your server publicly with zero port-forwarding &amp; automatic Java + Bedrock crossplay.
                            </p>
                        </div>
                        <span className="ac-badge" style={{ borderColor: minekube?.installed ? '#10b981' : 'var(--ac-border)' }}>
                            {minekube?.installed ? 'INSTALLED' : 'NOT INSTALLED'}
                        </span>
                    </div>

                    {minekube?.endpoint && (
                        <div
                            className="ac-glass"
                            style={{
                                padding: 14,
                                borderRadius: 12,
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'space-between',
                                flexWrap: 'wrap',
                                gap: 10,
                            }}
                        >
                            <div>
                                <div style={{ fontSize: 11.5, color: 'var(--ac-muted)' }}>Public Minekube Address</div>
                                <div className="ac-mono" style={{ fontSize: 16, fontWeight: 700, color: 'var(--ac-accent-2)' }}>
                                    {minekube.endpoint}
                                </div>
                                {!onlineMode && (
                                    <div style={{ fontSize: 11.5, color: '#fbbf24', marginTop: 4 }}>
                                        Cracked/Offline players: join <code>cracked.minekube.net</code> and run <code>/browser join {String(minekube.endpoint).replace('.play.minekube.net', '')}</code> — OR start the Direct Cracked TCP Tunnel (<code>bore.pub</code>) below!
                                    </div>
                                )}
                            </div>
                            <button
                                type="button"
                                className="ac-btn ac-btn-primary"
                                onClick={() => {
                                    sfx.playCopyIp();
                                    navigator.clipboard?.writeText(minekube.endpoint);
                                    setCopiedAddr('mk-tab');
                                    setTimeout(() => setCopiedAddr(null), 1600);
                                }}
                            >
                                {copiedAddr === 'mk-tab' ? <Check size={14} /> : <Copy size={14} />}
                                {copiedAddr === 'mk-tab' ? 'Copied!' : 'Copy IP'}
                            </button>
                        </div>
                    )}

                    <div style={{ display: 'flex', gap: 10, alignItems: 'flex-end', flexWrap: 'wrap' }}>
                        <div style={{ flex: '1 1 260px' }}>
                            <label style={{ display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 6 }}>
                                Preferred Endpoint Name (optional)
                            </label>
                            <input
                                className="ac-input"
                                value={mkEndpoint}
                                onChange={(e) => setMkEndpoint(e.target.value)}
                                placeholder="e.g. astro-smp (becomes astro-smp.play.minekube.net)"
                            />
                        </div>
                        <button
                            type="button"
                            className="ac-btn ac-btn-primary"
                            disabled={mkBusy}
                            onClick={async () => {
                                setMkBusy(true);
                                try {
                                    const out = await apiRequest<any>(`/api/client/servers/${identifier}/minekube`, {
                                        method: 'POST',
                                        body: JSON.stringify({ customEndpoint: mkEndpoint }),
                                    });
                                    notify('ok', `Minekube Connect installed (${out.jarFile})! Restart server to connect.`);
                                    void loadMinekube();
                                } catch (err: any) {
                                    notify('err', err.message);
                                } finally {
                                    setMkBusy(false);
                                }
                            }}
                        >
                            <Globe size={14} /> {mkBusy ? 'Installing...' : minekube?.installed ? 'Update Minekube' : 'Install Minekube Connect'}
                        </button>
                        {minekube?.installed && (
                            <button
                                type="button"
                                className="ac-btn ac-btn-danger"
                                onClick={async () => {
                                    await apiRequest(`/api/client/servers/${identifier}/minekube`, { method: 'DELETE' });
                                    notify('ok', 'Minekube Connect removed.');
                                    void loadMinekube();
                                }}
                            >
                                <Trash2 size={14} /> Remove
                            </button>
                        )}
                    </div>

                    {/* Custom IP Section A: Free Cloudflare Domain (No ZeroTrust / No Tunnel) */}
                    <div className="ac-glass" style={{ padding: 16, borderRadius: 12, display: 'grid', gap: 10, marginTop: 8 }}>
                        <div style={{ fontWeight: 700, fontSize: 14 }}>
                            1. Custom Domain (Free Cloudflare Domain — No ZeroTrust Needed)
                        </div>
                        <div style={{ fontSize: 12, color: 'var(--ac-muted)' }}>
                            If you have a free domain in Cloudflare (without ZeroTrust), enter it below and add a{' '}
                            <code className="ac-mono">CNAME</code> record pointing to{' '}
                            <code className="ac-mono" style={{ color: 'var(--ac-accent-2)' }}>
                                {minekube?.endpoint || 'your-server.play.minekube.net'}
                            </code>{' '}
                            (DNS Only / Grey Cloud).
                        </div>
                        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                            <input
                                className="ac-input"
                                style={{ flex: '1 1 240px' }}
                                placeholder="play.yourdomain.com"
                                value={customDomain}
                                onChange={(e) => setCustomDomain(e.target.value)}
                            />
                            <button
                                type="button"
                                className="ac-btn ac-btn-primary"
                                onClick={async () => {
                                    await apiRequest(`/api/client/servers/${identifier}/minekube/custom-domain`, {
                                        method: 'POST',
                                        body: JSON.stringify({ customDomain }),
                                    });
                                    notify('ok', 'Custom Domain saved! Shown in Console header.');
                                    void loadMinekube();
                                }}
                            >
                                Save Custom Domain
                            </button>
                        </div>
                    </div>

                    {/* Custom IP Section B: Cloudflare ZeroTrust Tunnel (With Token) */}
                    <div className="ac-glass" style={{ padding: 16, borderRadius: 12, display: 'grid', gap: 10 }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                            <span style={{ fontWeight: 700, fontSize: 14 }}>
                                2. Custom IP via Cloudflare ZeroTrust Tunnel (With Token)
                            </span>
                            <span className="ac-badge" style={{ borderColor: minekube?.cfTunnelActive ? '#10b981' : undefined }}>
                                {minekube?.cfTunnelActive ? 'TUNNEL ACTIVE' : 'INACTIVE'}
                            </span>
                        </div>
                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 8 }}>
                            <input
                                className="ac-input"
                                placeholder="ZeroTrust Hostname (e.g. mc.yourdomain.com)"
                                value={cfHost}
                                onChange={(e) => setCfHost(e.target.value)}
                            />
                            <input
                                className="ac-input"
                                type="password"
                                placeholder="Cloudflare Tunnel Token (eyJh...)"
                                value={cfToken}
                                onChange={(e) => setCfToken(e.target.value)}
                            />
                        </div>
                        <div style={{ display: 'flex', gap: 8 }}>
                            <button
                                type="button"
                                className="ac-btn ac-btn-primary"
                                onClick={async () => {
                                    await apiRequest(`/api/client/servers/${identifier}/minekube/cf-tunnel`, {
                                        method: 'POST',
                                        body: JSON.stringify({ token: cfToken, hostname: cfHost }),
                                    });
                                    notify('ok', 'Cloudflare ZeroTrust Tunnel started!');
                                    void loadMinekube();
                                }}
                            >
                                Start ZeroTrust Tunnel
                            </button>
                            {minekube?.cfTunnelActive && (
                                <button
                                    type="button"
                                    className="ac-btn ac-btn-danger"
                                    onClick={async () => {
                                        await apiRequest(`/api/client/servers/${identifier}/minekube/cf-tunnel`, { method: 'DELETE' });
                                        notify('ok', 'ZeroTrust Tunnel stopped.');
                                        void loadMinekube();
                                    }}
                                >
                                    Stop Tunnel
                                </button>
                            )}
                        </div>
                    </div>
                </div>
            )}

            {/* TAB 4: MODRINTH PLUGINS / MODS */}
            {tab === 'plugins' && (
                <div className="ac-card" style={{ padding: 22, display: 'grid', gap: 16 }}>
                    <form
                        onSubmit={(e) => {
                            e.preventDefault();
                            void searchPlugins();
                        }}
                        style={{ display: 'flex', gap: 10 }}
                    >
                        <input
                            className="ac-input"
                            placeholder="Search Modrinth plugins or mods (e.g. EssentialsX, LuckPerms, ViaVersion)..."
                            value={pluginQuery}
                            onChange={(e) => setPluginQuery(e.target.value)}
                        />
                        <button type="submit" className="ac-btn ac-btn-primary" disabled={pluginSearching}>
                            <Search size={14} /> {pluginSearching ? 'Searching...' : 'Search'}
                        </button>
                    </form>

                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))', gap: 12 }}>
                        {pluginHits.map((p) => (
                            <div key={p.project_id} className="ac-glass" style={{ padding: 14, borderRadius: 12, display: 'flex', flexDirection: 'column', justifyContent: 'space-between', gap: 10 }}>
                                <div style={{ display: 'flex', gap: 10 }}>
                                    {p.icon_url && <img src={p.icon_url} alt={p.title} style={{ width: 40, height: 40, borderRadius: 8, objectFit: 'cover' }} />}
                                    <div>
                                        <div style={{ fontWeight: 700, fontSize: 14 }}>{p.title}</div>
                                        <div style={{ fontSize: 11, color: 'var(--ac-muted)' }}>by {p.author} • {(p.downloads || 0).toLocaleString()} downloads</div>
                                    </div>
                                </div>
                                <div style={{ fontSize: 12, color: 'var(--ac-muted)', lineHeight: 1.4 }}>{p.description}</div>
                                <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5, color: 'var(--ac-muted)', cursor: 'pointer' }}>
                                    <input
                                        type="checkbox"
                                        checked={selectedPlugins.includes(p.project_id)}
                                        onChange={(e) =>
                                            setSelectedPlugins((prev) =>
                                                e.target.checked ? [...prev, p.project_id] : prev.filter((id) => id !== p.project_id)
                                            )
                                        }
                                    />
                                    Select for Batch Install
                                </label>
                                {pluginVersions[p.project_id] && (
                                    <select
                                        className="ac-select"
                                        value={selectedVersionMap[p.project_id] || ''}
                                        onChange={(e) => setSelectedVersionMap((prev) => ({ ...prev, [p.project_id]: e.target.value }))}
                                    >
                                        <option value="">Auto (Best for MC Version)</option>
                                        {pluginVersions[p.project_id].map((v: any) => (
                                            <option key={v.id} value={v.id}>
                                                {v.version_number} ({(v.game_versions || []).slice(0, 2).join(', ')})
                                            </option>
                                        ))}
                                    </select>
                                )}
                                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                                    <button
                                        type="button"
                                        className="ac-btn ac-btn-primary"
                                        style={{ flex: 1 }}
                                        onClick={async () => {
                                            setInstallProgress({ active: true, current: 0, total: 1, label: p.title });
                                            try {
                                                const res = await apiRequest<any>(`/api/client/servers/${identifier}/plugins/install`, {
                                                    method: 'POST',
                                                    body: JSON.stringify({
                                                        projectId: p.project_id,
                                                        versionId: selectedVersionMap[p.project_id] || undefined,
                                                    }),
                                                });
                                                setInstallProgress({ active: true, current: 1, total: 1, label: p.title });
                                                notify('ok', `Installed ${res.filename} into /${res.folder}`);
                                            } catch (err: any) {
                                                notify('err', err.message);
                                            } finally {
                                                setTimeout(() => setInstallProgress({ active: false, current: 0, total: 0, label: '' }), 1200);
                                            }
                                        }}
                                    >
                                        <Download size={13} /> {selectedVersionMap[p.project_id] ? 'Install Chosen' : 'Auto Install'}
                                    </button>
                                    <button
                                        type="button"
                                        className="ac-btn"
                                        onClick={async () => {
                                            try {
                                                const d = await apiRequest<any>(`/api/client/servers/${identifier}/plugins/versions?projectId=${encodeURIComponent(p.project_id)}`);
                                                setPluginVersions((prev) => ({ ...prev, [p.project_id]: d.versions || [] }));
                                            } catch (err: any) {
                                                notify('err', err.message);
                                            }
                                        }}
                                    >
                                        Choose Ver
                                    </button>
                                </div>
                            </div>
                        ))}
                    </div>
                </div>
            )}

            {/* TAB 5: FILES */}
            {tab === 'files' && (
                <div className="ac-card" style={{ padding: 20, display: 'grid', gap: 14 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
                        <div className="ac-mono" style={{ fontSize: 13 }}>
                            Path: <strong>{currentDir}</strong>
                        </div>
                        <div style={{ display: 'flex', gap: 8 }}>
                            {currentDir !== '/' && (
                                <button
                                    type="button"
                                    className="ac-btn"
                                    onClick={() => {
                                        const parts = currentDir.split('/').filter(Boolean);
                                        parts.pop();
                                        void loadFiles('/' + parts.join('/'));
                                    }}
                                >
                                    Up Folder
                                </button>
                            )}
                            <button
                                type="button"
                                className="ac-btn"
                                onClick={async () => {
                                    const name = prompt('New folder name:');
                                    if (!name) return;
                                    await apiRequest(`/api/client/servers/${identifier}/files/create-folder`, {
                                        method: 'POST',
                                        body: JSON.stringify({ root: currentDir, name }),
                                    });
                                    void loadFiles(currentDir);
                                }}
                            >
                                <FolderPlus size={14} /> New Folder
                            </button>
                            <label className="ac-btn ac-btn-primary" style={{ cursor: 'pointer' }}>
                                <Upload size={14} /> Upload
                                <input
                                    type="file"
                                    hidden
                                    onChange={async (e) => {
                                        const file = e.target.files?.[0];
                                        if (!file) return;
                                        const signed = await apiRequest<any>(`/api/client/servers/${identifier}/files/upload`);
                                        const fd = new FormData();
                                        fd.append('files', file);
                                        await fetch(`${signed.attributes.url}&directory=${encodeURIComponent(currentDir)}`, {
                                            method: 'POST',
                                            body: fd,
                                        });
                                        notify('ok', `Uploaded ${file.name}`);
                                        void loadFiles(currentDir);
                                    }}
                                />
                            </label>
                        </div>
                    </div>

                    {editingFile ? (
                        <div style={{ display: 'grid', gap: 10 }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                <span className="ac-mono" style={{ fontSize: 13 }}>Editing: {editingFile.path}</span>
                                <div style={{ display: 'flex', gap: 8 }}>
                                    <button type="button" className="ac-btn" onClick={() => setEditingFile(null)}>Close</button>
                                    <button
                                        type="button"
                                        className="ac-btn ac-btn-primary"
                                        onClick={async () => {
                                            await apiRequest(`/api/client/servers/${identifier}/files/write?file=${encodeURIComponent(editingFile.path)}`, {
                                                method: 'POST',
                                                headers: { 'Content-Type': 'text/plain' },
                                                body: editingFile.content,
                                            });
                                            notify('ok', 'File saved!');
                                            setEditingFile(null);
                                        }}
                                    >
                                        <Save size={14} /> Save File
                                    </button>
                                </div>
                            </div>
                            <textarea
                                className="ac-textarea ac-mono"
                                rows={16}
                                value={editingFile.content}
                                onChange={(e) => setEditingFile({ ...editingFile, content: e.target.value })}
                            />
                        </div>
                    ) : (
                        <div style={{ display: 'grid', gap: 6 }}>
                            {files.map((f) => {
                                const fullPath = `${currentDir === '/' ? '' : currentDir}/${f.name}`;
                                return (
                                    <div
                                        key={f.name}
                                        className="ac-glass"
                                        style={{ padding: '9px 12px', borderRadius: 9, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}
                                    >
                                        <button
                                            type="button"
                                            onClick={async () => {
                                                if (!f.is_file) {
                                                    void loadFiles(fullPath);
                                                } else if (f.size < 512 * 1024) {
                                                    const txt = await apiRequest<string>(
                                                        `/api/client/servers/${identifier}/files/contents?file=${encodeURIComponent(fullPath)}`
                                                    );
                                                    setEditingFile({ path: fullPath, content: typeof txt === 'string' ? txt : JSON.stringify(txt, null, 2) });
                                                }
                                            }}
                                            style={{
                                                background: 'none',
                                                border: 'none',
                                                color: 'var(--ac-text)',
                                                cursor: 'pointer',
                                                display: 'flex',
                                                alignItems: 'center',
                                                gap: 8,
                                                fontSize: 13,
                                            }}
                                        >
                                            {f.is_file ? <FileText size={14} color="var(--ac-muted)" /> : <FolderOpen size={14} color="var(--ac-accent-2)" />}
                                            <span>{f.name}</span>
                                        </button>
                                        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                                            <span className="ac-mono" style={{ fontSize: 11.5, color: 'var(--ac-muted)' }}>
                                                {f.is_file ? formatBytes(f.size) : 'DIR'}
                                            </span>
                                            <button
                                                type="button"
                                                className="ac-btn ac-btn-danger"
                                                style={{ padding: '4px 8px', fontSize: 11 }}
                                                onClick={async () => {
                                                    await apiRequest(`/api/client/servers/${identifier}/files/delete`, {
                                                        method: 'POST',
                                                        body: JSON.stringify({ root: currentDir, files: [f.name] }),
                                                    });
                                                    void loadFiles(currentDir);
                                                }}
                                            >
                                                <Trash2 size={12} />
                                            </button>
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                    )}
                </div>
            )}

            {/* TAB 6: BACKUPS */}
            {tab === 'backups' && (
                <div className="ac-card" style={{ padding: 20, display: 'grid', gap: 14 }}>
                    <div style={{ display: 'flex', gap: 10 }}>
                        <input
                            className="ac-input"
                            placeholder="Backup name (optional)..."
                            value={backupName}
                            onChange={(e) => setBackupName(e.target.value)}
                        />
                        <button
                            type="button"
                            className="ac-btn ac-btn-primary"
                            onClick={async () => {
                                await apiRequest(`/api/client/servers/${identifier}/backups`, {
                                    method: 'POST',
                                    body: JSON.stringify({ name: backupName || undefined }),
                                });
                                setBackupName('');
                                notify('ok', 'Backup created!');
                                const r = await apiRequest<any>(`/api/client/servers/${identifier}/backups`);
                                setBackups((r.data || []).map((d: any) => d.attributes));
                            }}
                        >
                            Create Backup
                        </button>
                    </div>
                    <div style={{ display: 'grid', gap: 8 }}>
                        {backups.map((b) => (
                            <div key={b.uuid} className="ac-glass" style={{ padding: 12, borderRadius: 10, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                <div>
                                    <div style={{ fontWeight: 700, fontSize: 13.5 }}>{b.name}</div>
                                    <div className="ac-mono" style={{ fontSize: 11.5, color: 'var(--ac-muted)' }}>
                                        {formatBytes(b.bytes)} • {b.created_at}
                                    </div>
                                </div>
                                <div style={{ display: 'flex', gap: 6 }}>
                                    <button
                                        type="button"
                                        className="ac-btn"
                                        onClick={async () => {
                                            const dl = await apiRequest<any>(`/api/client/servers/${identifier}/backups/${b.uuid}/download`);
                                            window.open(dl.attributes.url, '_blank');
                                        }}
                                    >
                                        <Download size={13} /> Download
                                    </button>
                                    <button
                                        type="button"
                                        className="ac-btn ac-btn-danger"
                                        onClick={async () => {
                                            await apiRequest(`/api/client/servers/${identifier}/backups/${b.uuid}`, { method: 'DELETE' });
                                            setBackups((prev) => prev.filter((x) => x.uuid !== b.uuid));
                                        }}
                                    >
                                        <Trash2 size={13} />
                                    </button>
                                </div>
                            </div>
                        ))}
                    </div>
                </div>
            )}

            {/* TAB 7: SETTINGS */}
            {tab === 'settings' && (
                <div className="ac-card" style={{ padding: 22, display: 'grid', gap: 16 }}>
                    <h3 className="ac-display" style={{ margin: 0, fontSize: 18 }}>
                        Server Settings
                    </h3>
                    <div style={{ display: 'flex', gap: 10, maxWidth: 460 }}>
                        <input className="ac-input" value={renameVal} onChange={(e) => setRenameVal(e.target.value)} />
                        <button
                            type="button"
                            className="ac-btn ac-btn-primary"
                            onClick={async () => {
                                await apiRequest(`/api/client/servers/${identifier}/settings/rename`, {
                                    method: 'POST',
                                    body: JSON.stringify({ name: renameVal }),
                                });
                                notify('ok', 'Server renamed!');
                                void loadServer();
                            }}
                        >
                            Rename
                        </button>
                    </div>
                </div>
            )}
        </div>
    );
};
