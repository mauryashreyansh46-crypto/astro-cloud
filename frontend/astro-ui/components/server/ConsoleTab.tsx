import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
    Send,
    Trash2,
    Copy,
    ArrowDown,
    Search,
    Cpu,
    MemoryStick,
    HardDrive,
    Clock,
    Gauge,
    Wifi,
    WifiOff,
    Unlock,
    Lock,
    RotateCw,
    Globe,
    Zap,
} from 'lucide-react';
import { copyToClipboard } from '../../api';
import { formatBytes, formatMb, formatUptime } from '../../themes';
import { Sparkline } from '../BiomeBlocks';
import { useToast } from '../Toast';

interface Props {
    logs: string[];
    onClearLogs: () => void;
    onSendCommand: (cmd: string) => void;
    wsConnected: boolean;
    wsReconnecting: boolean;
    state: string;
    cpu: number;
    memoryBytes: number;
    memoryLimitMb: number;
    diskBytes: number;
    diskLimitMb: number;
    uptimeMs: number;
    tps: number;
    cpuHistory: number[];
    ramHistory: number[];
    onlineMode: boolean | null;
    onlineModeBusy: boolean;
    onToggleOnlineMode: () => void;
    restartNeeded?: boolean;
    onRestartServer?: () => void;
    nodeOffline?: boolean;
    minekubeEndpoint?: string | null;
    boreEndpoint?: string | null;
    customDomain?: string | null;
    cfTunnelHostname?: string | null;
    boreBusy?: boolean;
    onStartBore?: () => void;
    onOpenNetwork?: () => void;
    canConsole: boolean;
}

const ANSI_MAP: Record<string, string> = {
    '30': '#52525b',
    '31': '#f87171',
    '32': '#4ade80',
    '33': '#facc15',
    '34': '#60a5fa',
    '35': '#c084fc',
    '36': '#22d3ee',
    '37': '#e4e4e7',
    '90': '#71717a',
    '91': '#fca5a5',
    '92': '#86efac',
    '93': '#fde047',
    '94': '#93c5fd',
    '95': '#d8b4fe',
    '96': '#67e8f9',
    '97': '#ffffff',
};

function renderAnsiLine(line: string): React.ReactNode {
    if (!line.includes('\u001b[')) {
        // Subtle semantic tinting for plain Minecraft server logs
        if (/ERROR|FATAL|Exception|SEVERE/i.test(line)) {
            return <span style={{ color: '#fca5a5' }}>{line}</span>;
        }
        if (/WARN\]|WARNING/i.test(line)) {
            return <span style={{ color: '#fde68a' }}>{line}</span>;
        }
        if (/Done \([0-9.]+s\)!|Server marked as running/i.test(line)) {
            return <span style={{ color: '#4ade80', fontWeight: 600 }}>{line}</span>;
        }
        if (/container@[a-z0-9._-]+~/i.test(line)) {
            return <span style={{ color: 'var(--ac-accent-2)', fontWeight: 600 }}>{line}</span>;
        }
        return line;
    }

    const parts = line.split(/(\u001b\[[0-9;]*m)/g);
    let color: string | undefined;
    let bold = false;
    const nodes: React.ReactNode[] = [];
    for (let i = 0; i < parts.length; i++) {
        const seg = parts[i];
        if (!seg) continue;
        const m = seg.match(/^\u001b\[([0-9;]*)m$/);
        if (m) {
            const codes = m[1].split(';');
            for (const c of codes) {
                if (c === '' || c === '0') {
                    color = undefined;
                    bold = false;
                } else if (c === '1') {
                    bold = true;
                } else if (ANSI_MAP[c]) {
                    color = ANSI_MAP[c];
                }
            }
            continue;
        }
        nodes.push(
            <span key={i} style={{ color, fontWeight: bold ? 700 : undefined }}>
                {seg}
            </span>
        );
    }
    return nodes;
}

const QUICK_COMMANDS = ['list', 'tps', 'save-all', 'time set day', 'weather clear', 'version'];

export const ConsoleTab: React.FC<Props> = ({
    logs,
    onClearLogs,
    onSendCommand,
    wsConnected,
    wsReconnecting,
    state,
    cpu,
    memoryBytes,
    memoryLimitMb,
    diskBytes,
    diskLimitMb,
    uptimeMs,
    tps,
    cpuHistory,
    ramHistory,
    onlineMode,
    onlineModeBusy,
    onToggleOnlineMode,
    restartNeeded,
    onRestartServer,
    nodeOffline,
    minekubeEndpoint,
    boreEndpoint,
    customDomain,
    cfTunnelHostname,
    boreBusy,
    onStartBore,
    onOpenNetwork,
    canConsole,
}) => {
    const toast = useToast();
    const termRef = useRef<HTMLDivElement | null>(null);
    const [autoScroll, setAutoScroll] = useState(true);
    const [filter, setFilter] = useState('');
    const [cmd, setCmd] = useState('');
    const [history, setHistory] = useState<string[]>([]);
    const [histIdx, setHistIdx] = useState(-1);

    const visibleLogs = useMemo(() => {
        const needle = filter.trim().toLowerCase();
        if (!needle) return logs;
        return logs.filter((l) => l.toLowerCase().includes(needle));
    }, [logs, filter]);

    // STRICT INNER-ONLY SCROLL (NEVER calls scrollIntoView so the page never jumps!)
    useEffect(() => {
        if (!autoScroll) return;
        const el = termRef.current;
        if (!el) return;
        el.scrollTop = el.scrollHeight;
    }, [visibleLogs, autoScroll]);

    const handleTermScroll = () => {
        const el = termRef.current;
        if (!el) return;
        const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
        setAutoScroll(nearBottom);
    };

    const submitCommand = (e?: React.FormEvent) => {
        if (e) e.preventDefault();
        const trimmed = cmd.trim();
        if (!trimmed || !canConsole) return;
        onSendCommand(trimmed);
        setHistory((h) => [trimmed, ...h.filter((x) => x !== trimmed)].slice(0, 50));
        setHistIdx(-1);
        setCmd('');
        setAutoScroll(true);
    };

    const isRunning = state === 'running';
    const ramMaxMb = memoryLimitMb > 0 ? memoryLimitMb : Math.max(512, Math.ceil(memoryBytes / (1024 * 1024) * 1.4));
    const tpsColor = tps >= 19 ? '#4ade80' : tps >= 16 ? '#facc15' : '#f87171';

    return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            {/* Live Telemetry Strip */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(185px, 1fr))', gap: 12 }}>
                <div className="ac-card" style={{ padding: '13px 15px', display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 11, color: 'var(--ac-muted)', textTransform: 'uppercase', letterSpacing: '0.06em', fontWeight: 700 }}>
                        <span>CPU Load</span>
                        <Cpu size={14} style={{ color: 'var(--ac-accent)' }} />
                    </div>
                    <div className="ac-mono" style={{ fontSize: 20, fontWeight: 700 }}>{cpu.toFixed(1)}%</div>
                    <Sparkline data={cpuHistory} max={100} height={24} color="var(--ac-accent)" />
                </div>

                <div className="ac-card" style={{ padding: '13px 15px', display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 11, color: 'var(--ac-muted)', textTransform: 'uppercase', letterSpacing: '0.06em', fontWeight: 700 }}>
                        <span>Memory RSS</span>
                        <MemoryStick size={14} style={{ color: 'var(--ac-accent-2)' }} />
                    </div>
                    <div className="ac-mono" style={{ fontSize: 20, fontWeight: 700 }}>
                        {formatBytes(memoryBytes, 1)}
                        <span style={{ fontSize: 11.5, color: 'var(--ac-muted)', fontWeight: 500 }}> / {formatMb(memoryLimitMb)}</span>
                    </div>
                    <Sparkline data={ramHistory} max={ramMaxMb} height={24} color="var(--ac-accent-2)" />
                </div>

                <div className="ac-card" style={{ padding: '13px 15px', display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 11, color: 'var(--ac-muted)', textTransform: 'uppercase', letterSpacing: '0.06em', fontWeight: 700 }}>
                        <span>Disk Used</span>
                        <HardDrive size={14} style={{ color: '#c084fc' }} />
                    </div>
                    <div className="ac-mono" style={{ fontSize: 20, fontWeight: 700 }}>
                        {formatBytes(diskBytes, 1)}
                        <span style={{ fontSize: 11.5, color: 'var(--ac-muted)', fontWeight: 500 }}> / {formatMb(diskLimitMb)}</span>
                    </div>
                    <div className="ac-meter" style={{ marginTop: 'auto' }}>
                        <div
                            className="ac-meter-fill"
                            style={{
                                width: `${diskLimitMb > 0 ? Math.min(100, (diskBytes / (diskLimitMb * 1024 * 1024)) * 100) : Math.min(100, diskBytes > 0 ? 18 : 0)}%`,
                                background: '#c084fc',
                            }}
                        />
                    </div>
                </div>

                <div className="ac-card" style={{ padding: '13px 15px', display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 11, color: 'var(--ac-muted)', textTransform: 'uppercase', letterSpacing: '0.06em', fontWeight: 700 }}>
                        <span>TPS & Uptime</span>
                        <Gauge size={14} style={{ color: tpsColor }} />
                    </div>
                    <div style={{ display: 'flex', alignItems: 'baseline', gap: 10 }}>
                        <span className="ac-mono" style={{ fontSize: 20, fontWeight: 700, color: isRunning ? tpsColor : 'var(--ac-muted)' }}>
                            {isRunning ? tps.toFixed(1) : '—'}
                        </span>
                        <span className="ac-mono" style={{ fontSize: 12, color: 'var(--ac-muted)', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                            <Clock size={11} /> {isRunning ? formatUptime(uptimeMs) : 'Offline'}
                        </span>
                    </div>
                    <div style={{ fontSize: 11, color: 'var(--ac-muted)', marginTop: 'auto' }}>
                        {onlineMode === null ? (nodeOffline ? 'Node Offline' : 'Reading mode…') : onlineMode ? 'Mojang Auth ON' : 'Cracked + Premium'}
                    </div>
                </div>
            </div>

            {/* Prominent Player Auth Toggle + Live Join IPs Bar */}
            {(() => {
                const mkClean = minekubeEndpoint ? String(minekubeEndpoint).replace(/\.play\.minekube\.net$/i, '') : null;
                const mkFull = mkClean ? `${mkClean}.play.minekube.net` : null;
                const isCracked = onlineMode === false;
                const copyChip = (val: string, label: string) => {
                    void copyToClipboard(val).then((ok) => {
                        if (ok) toast.success(`Copied ${label}: ${val}`);
                    });
                };
                return (
                    <div
                        className="ac-card"
                        style={{
                            padding: '12px 15px',
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 10,
                            borderColor: isCracked ? 'rgba(245,158,11,0.42)' : 'var(--ac-border)',
                            background: isCracked ? 'rgba(245,158,11,0.06)' : undefined,
                        }}
                    >
                        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 11 }}>
                                <div
                                    style={{
                                        width: 34,
                                        height: 34,
                                        borderRadius: 9,
                                        display: 'grid',
                                        placeItems: 'center',
                                        background: isCracked ? 'rgba(245,158,11,0.16)' : 'rgba(56,189,248,0.14)',
                                        color: isCracked ? '#fbbf24' : '#38bdf8',
                                        flexShrink: 0,
                                    }}
                                >
                                    {isCracked ? <Unlock size={16} /> : <Lock size={16} />}
                                </div>
                                <div>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                                        <span style={{ fontWeight: 700, fontSize: 13 }}>
                                            {onlineMode === null
                                                ? 'Online Mode (Player Auth)'
                                                : isCracked
                                                ? 'Cracked + Online Mode (Offline Players Allowed)'
                                                : 'Online Mode ON (Premium Accounts Only)'}
                                        </span>
                                        <span className={`ac-badge ${isCracked ? 'ac-badge-starting' : 'ac-badge-running'}`} style={{ fontSize: 10.5 }}>
                                            {onlineMode === null ? (nodeOffline ? 'Offline' : 'Syncing') : isCracked ? 'OFF · Cracked + Premium' : 'ON · Premium Only'}
                                        </span>
                                    </div>
                                    <div style={{ fontSize: 11.5, color: 'var(--ac-muted)', marginTop: 2 }}>
                                        {isCracked
                                            ? 'Synced: online-mode=false, enforce-secure-profile=false, throttle=-1, allow-offline-mode-players: true.'
                                            : 'Turn OFF & restart so both cracked (TLauncher/SKlauncher) and premium Minecraft players can join.'}
                                    </div>
                                </div>
                            </div>

                            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                                {restartNeeded && onRestartServer && !nodeOffline && (
                                    <button
                                        type="button"
                                        className="ac-btn ac-btn-primary ac-btn-sm"
                                        onClick={onRestartServer}
                                        style={{ fontWeight: 700 }}
                                    >
                                        <RotateCw size={13} /> Restart to Apply
                                    </button>
                                )}
                                <button
                                    type="button"
                                    role="switch"
                                    aria-checked={onlineMode === true}
                                    disabled={onlineModeBusy || nodeOffline || !canConsole}
                                    onClick={onToggleOnlineMode}
                                    style={{
                                        display: 'inline-flex',
                                        alignItems: 'center',
                                        gap: 9,
                                        padding: '6px 12px',
                                        borderRadius: 99,
                                        cursor: onlineModeBusy || nodeOffline ? 'not-allowed' : 'pointer',
                                        opacity: onlineModeBusy || nodeOffline ? 0.55 : 1,
                                        border: `1px solid ${isCracked ? 'rgba(245,158,11,0.5)' : 'rgba(56,189,248,0.45)'}`,
                                        background: isCracked ? 'rgba(245,158,11,0.16)' : 'rgba(56,189,248,0.16)',
                                        color: isCracked ? '#fde68a' : '#bae6fd',
                                        fontWeight: 700,
                                        fontSize: 12,
                                    }}
                                    title="ON = Online Mode (Premium only) · OFF = Offline + Online (Cracked + Premium)"
                                >
                                    <span>{onlineModeBusy ? 'Syncing…' : isCracked ? 'Cracked: ON' : 'Online: ON'}</span>
                                    <span
                                        style={{
                                            width: 34,
                                            height: 18,
                                            borderRadius: 99,
                                            background: isCracked ? '#d97706' : '#0284c7',
                                            position: 'relative',
                                            display: 'inline-block',
                                            transition: 'background 0.2s',
                                        }}
                                    >
                                        <span
                                            style={{
                                                width: 14,
                                                height: 14,
                                                borderRadius: '50%',
                                                background: '#fff',
                                                position: 'absolute',
                                                top: 2,
                                                left: isCracked ? 2 : 18,
                                                transition: 'left 0.2s',
                                            }}
                                        />
                                    </span>
                                </button>
                            </div>
                        </div>

                        {/* Live Join IPs Strip */}
                        {(mkFull || boreEndpoint || customDomain || cfTunnelHostname || isCracked) && (
                            <div
                                style={{
                                    display: 'flex',
                                    flexWrap: 'wrap',
                                    alignItems: 'center',
                                    gap: 7,
                                    paddingTop: 8,
                                    borderTop: '1px solid var(--ac-border)',
                                    fontSize: 11.5,
                                }}
                            >
                                <span style={{ color: 'var(--ac-muted)', display: 'inline-flex', alignItems: 'center', gap: 4, fontWeight: 600 }}>
                                    <Globe size={12} /> Join IPs:
                                </span>
                                {mkFull && (
                                    <button
                                        type="button"
                                        className="ac-btn ac-btn-xs ac-mono"
                                        onClick={() => copyChip(mkFull, 'Minekube IP')}
                                        title="Minekube Connect (Premium Java & Bedrock)"
                                    >
                                        <Copy size={10.5} /> {mkFull}
                                    </button>
                                )}
                                {isCracked && mkClean && (
                                    <>
                                        <button
                                            type="button"
                                            className="ac-btn ac-btn-xs ac-mono"
                                            style={{ borderColor: 'rgba(245,158,11,0.45)', color: '#fde68a' }}
                                            onClick={() => copyChip('cracked.minekube.net', 'Minekube Cracked Lobby')}
                                            title="Official Minekube Cracked entry server"
                                        >
                                            <Copy size={10.5} /> Cracked: cracked.minekube.net
                                        </button>
                                        <button
                                            type="button"
                                            className="ac-btn ac-btn-xs ac-mono"
                                            style={{ borderColor: 'rgba(245,158,11,0.45)', color: '#fde68a' }}
                                            onClick={() => copyChip(`/browser join ${mkClean}`, 'Join Command')}
                                            title="Run inside cracked.minekube.net lobby"
                                        >
                                            <Copy size={10.5} /> /browser join {mkClean}
                                        </button>
                                    </>
                                )}
                                {boreEndpoint ? (
                                    <button
                                        type="button"
                                        className="ac-btn ac-btn-xs ac-mono"
                                        style={{ borderColor: 'rgba(34,197,94,0.45)', color: '#86efac' }}
                                        onClick={() => copyChip(boreEndpoint, 'Direct Cracked+Online IP')}
                                        title="Direct 1-click IP for BOTH Cracked & Premium Java players"
                                    >
                                        <Zap size={10.5} /> Direct: {boreEndpoint}
                                    </button>
                                ) : isCracked && onStartBore && !nodeOffline ? (
                                    <button
                                        type="button"
                                        className="ac-btn ac-btn-xs"
                                        disabled={boreBusy}
                                        onClick={onStartBore}
                                        style={{ borderColor: 'rgba(34,197,94,0.4)', color: '#86efac' }}
                                    >
                                        <Zap size={10.5} /> {boreBusy ? 'Starting Bore…' : 'Start Direct 1-Click IP (bore.pub)'}
                                    </button>
                                ) : null}
                                {(customDomain || cfTunnelHostname) && (
                                    <button
                                        type="button"
                                        className="ac-btn ac-btn-xs ac-mono"
                                        onClick={() => copyChip(String(customDomain || cfTunnelHostname), 'Custom Domain')}
                                    >
                                        <Copy size={10.5} /> {customDomain || cfTunnelHostname}
                                    </button>
                                )}
                                {onOpenNetwork && (
                                    <button
                                        type="button"
                                        className="ac-btn ac-btn-ghost ac-btn-xs"
                                        style={{ marginLeft: 'auto', fontSize: 11 }}
                                        onClick={onOpenNetwork}
                                    >
                                        Network & Cloudflare →
                                    </button>
                                )}
                            </div>
                        )}
                    </div>
                );
            })()}

            {/* Console Container */}
            <div className="ac-card" style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <span className={`ac-badge ${wsConnected ? 'ac-badge-running' : 'ac-badge-starting'}`}>
                            {wsConnected ? <Wifi size={11} /> : <WifiOff size={11} />}
                            {wsConnected ? 'Stream Connected' : wsReconnecting ? 'Reconnecting…' : 'Connecting…'}
                        </span>
                        <span className="ac-mono" style={{ fontSize: 11.5, color: 'var(--ac-muted)' }}>
                            {visibleLogs.length} lines
                        </span>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <div style={{ position: 'relative' }}>
                            <Search size={12.5} style={{ position: 'absolute', left: 9, top: '50%', transform: 'translateY(-50%)', color: 'var(--ac-muted)' }} />
                            <input
                                className="ac-input ac-input-sm"
                                style={{ height: 28, width: 175, paddingLeft: 27, fontSize: 12 }}
                                value={filter}
                                onChange={(e) => setFilter(e.target.value)}
                                placeholder="Filter logs…"
                            />
                        </div>
                        <button
                            type="button"
                            className="ac-btn ac-btn-xs"
                            onClick={() => {
                                const plain = logs.map((l) => l.replace(/\u001b\[[0-9;]*m/g, '')).join('\n');
                                void copyToClipboard(plain).then((ok) => {
                                    if (ok) toast.success('Console output copied!');
                                });
                            }}
                        >
                            <Copy size={11.5} /> Copy
                        </button>
                        <button type="button" className="ac-btn ac-btn-xs" onClick={onClearLogs}>
                            <Trash2 size={11.5} /> Clear
                        </button>
                    </div>
                </div>

                {/* Inner-scrolling Terminal */}
                <div style={{ position: 'relative' }}>
                    <div ref={termRef} onScroll={handleTermScroll} className="ac-terminal">
                        {visibleLogs.length === 0 ? (
                            <div style={{ color: '#64748b', fontStyle: 'italic' }}>
                                {logs.length === 0
                                    ? `${(window as any).SiteConfiguration?.consolePrefix || 'container@panel~'} Waiting for console output… Click Start to boot your server.`
                                    : 'No log lines match your filter.'}
                            </div>
                        ) : (
                            visibleLogs.map((line, idx) => (
                                <div key={idx} className="ac-terminal-line">
                                    {renderAnsiLine(line)}
                                </div>
                            ))
                        )}
                    </div>

                    {!autoScroll && (
                        <button
                            type="button"
                            className="ac-btn ac-btn-primary ac-btn-xs"
                            onClick={() => {
                                setAutoScroll(true);
                                if (termRef.current) termRef.current.scrollTop = termRef.current.scrollHeight;
                            }}
                            style={{ position: 'absolute', right: 16, bottom: 14, borderRadius: 99 }}
                        >
                            <ArrowDown size={12} /> Resume live tail
                        </button>
                    )}
                </div>

                {/* Command Bar */}
                <form onSubmit={submitCommand} style={{ display: 'flex', gap: 8 }}>
                    <div style={{ position: 'relative', flex: 1 }}>
                        <span
                            className="ac-mono"
                            style={{
                                position: 'absolute',
                                left: 12,
                                top: '50%',
                                transform: 'translateY(-50%)',
                                color: 'var(--ac-accent)',
                                fontWeight: 700,
                                fontSize: 13,
                            }}
                        >
                            &gt;_
                        </span>
                        <input
                            className="ac-input ac-mono"
                            style={{ paddingLeft: 38 }}
                            disabled={!canConsole}
                            value={cmd}
                            onChange={(e) => setCmd(e.target.value)}
                            onKeyDown={(e) => {
                                if (e.key === 'ArrowUp' && history.length > 0) {
                                    e.preventDefault();
                                    const next = Math.min(history.length - 1, histIdx + 1);
                                    setHistIdx(next);
                                    setCmd(history[next]);
                                } else if (e.key === 'ArrowDown') {
                                    e.preventDefault();
                                    if (histIdx <= 0) {
                                        setHistIdx(-1);
                                        setCmd('');
                                    } else {
                                        const next = histIdx - 1;
                                        setHistIdx(next);
                                        setCmd(history[next]);
                                    }
                                }
                            }}
                            placeholder={canConsole ? 'Type a Minecraft console command (↑/↓ history)…' : 'Console input disabled for your role'}
                        />
                    </div>
                    <button type="submit" className="ac-btn ac-btn-primary" disabled={!canConsole || !cmd.trim()}>
                        <Send size={14} /> Send
                    </button>
                </form>

                {/* Quick Command Chips */}
                {canConsole && (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
                        <span style={{ fontSize: 11, color: 'var(--ac-muted)', marginRight: 2 }}>Quick:</span>
                        {QUICK_COMMANDS.map((qc) => (
                            <button
                                key={qc}
                                type="button"
                                className="ac-btn ac-btn-xs ac-mono"
                                disabled={!isRunning}
                                onClick={() => onSendCommand(qc)}
                            >
                                {qc}
                            </button>
                        ))}
                    </div>
                )}
            </div>
        </div>
    );
};
