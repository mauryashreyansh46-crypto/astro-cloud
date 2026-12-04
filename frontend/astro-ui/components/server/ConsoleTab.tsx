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
        if (/container@astro-cloud~/i.test(line)) {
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
                        {onlineMode !== null && (
                            <button
                                type="button"
                                onClick={onToggleOnlineMode}
                                disabled={onlineModeBusy}
                                style={{
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: 5,
                                    padding: '2px 8px',
                                    borderRadius: 99,
                                    fontSize: 11,
                                    fontWeight: 600,
                                    cursor: 'pointer',
                                    border: `1px solid ${onlineMode ? 'rgba(56,189,248,0.38)' : 'rgba(245,158,11,0.45)'}`,
                                    background: onlineMode ? 'rgba(56,189,248,0.12)' : 'rgba(245,158,11,0.14)',
                                    color: onlineMode ? '#7dd3fc' : '#fde68a',
                                }}
                                title="Click to toggle Online (Premium) vs Offline (Cracked) & sync Minekube Connect"
                            >
                                {onlineMode ? <Lock size={11} /> : <Unlock size={11} />}
                                {onlineModeBusy ? 'Syncing…' : onlineMode ? 'Premium Mode' : 'Cracked / Offline ON'}
                            </button>
                        )}
                    </div>
                </div>
            </div>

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
                                    ? 'container@astro-cloud~ Waiting for console output… Click Start to boot your server.'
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
