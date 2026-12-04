import React, { useCallback, useEffect, useState } from 'react';
import {
    Globe,
    Copy,
    CheckCircle2,
    AlertTriangle,
    Wrench,
    KeyRound,
    Trash2,
    Star,
    Plus,
    Radio,
    ShieldCheck,
    RefreshCw,
    Upload,
    RotateCw,
    ExternalLink,
    Lock,
    Unlock,
    FileCode2,
} from 'lucide-react';
import { apiRequest, copyToClipboard } from '../../api';
import { useToast } from '../Toast';

interface Props {
    serverId: string;
    onlineMode?: boolean | null;
    onlineModeBusy?: boolean;
    onToggleOnlineMode?: () => void;
    onRestartServer?: () => void;
    serverState?: string;
    onUpdated?: (patch: { endpoint?: string | null; customDomain?: string | null; cfTunnelHostname?: string | null; boreEndpoint?: string | null }) => void;
}

export const NetworkMinekubeTab: React.FC<Props> = ({
    serverId,
    onlineMode,
    onlineModeBusy,
    onToggleOnlineMode,
    onRestartServer,
    serverState,
    onUpdated,
}) => {
    const toast = useToast();
    const [allocs, setAllocs] = useState<any[]>([]);
    const [mk, setMk] = useState<any>(null);
    const [loading, setLoading] = useState(true);
    const [busy, setBusy] = useState(false);
    const [showConfigYaml, setShowConfigYaml] = useState(false);

    const [endpointInput, setEndpointInput] = useState('');
    const [tokenInput, setTokenInput] = useState('');
    const [customDomain, setCustomDomain] = useState('');
    const [cfToken, setCfToken] = useState('');
    const [cfHost, setCfHost] = useState('');

    const loadAll = useCallback(async () => {
        setLoading(true);
        try {
            const [alRes, mkRes] = await Promise.allSettled([
                apiRequest<any>(`/api/client/servers/${serverId}/network/allocations`),
                apiRequest<any>(`/api/client/servers/${serverId}/minekube`),
            ]);
            if (alRes.status === 'fulfilled') {
                setAllocs((alRes.value?.data || []).map((d: any) => d.attributes || d));
            }
            if (mkRes.status === 'fulfilled') {
                const m = mkRes.value || {};
                setMk(m);
                const ep = m.customName || String(m.endpoint || '').replace(/\.play\.minekube\.net$/i, '');
                if (ep) setEndpointInput(ep);
                setCustomDomain(m.customDomain || '');
                setCfHost(m.cfTunnelHostname || '');
                onUpdated?.({
                    endpoint: m.endpoint || null,
                    customDomain: m.customDomain || null,
                    cfTunnelHostname: m.cfTunnelHostname || null,
                    boreEndpoint: m.boreEndpoint || null,
                });
            }
        } finally {
            setLoading(false);
        }
    }, [serverId]);

    useEffect(() => {
        void loadAll();
    }, [loadAll]);

    const installMinekube = async () => {
        setBusy(true);
        try {
            await apiRequest(`/api/client/servers/${serverId}/minekube`, {
                method: 'POST',
                body: JSON.stringify({
                    customEndpoint: endpointInput.trim() || undefined,
                    token: tokenInput.trim() || undefined,
                }),
            });
            setTokenInput('');
            toast.success('Minekube Connect installed & configured! Restart your server to go live.');
            await loadAll();
        } catch (err: any) {
            toast.error(err?.message || 'Minekube install failed.');
        } finally {
            setBusy(false);
        }
    };

    const saveToken = async (opts?: { clearToken?: boolean }) => {
        setBusy(true);
        try {
            const payload: Record<string, unknown> = {
                customEndpoint: endpointInput.trim() || undefined,
            };
            if (opts?.clearToken) {
                payload.clearToken = true;
                payload.token = '';
            } else if (tokenInput.trim()) {
                payload.token = tokenInput.trim();
            }
            await apiRequest(`/api/client/servers/${serverId}/minekube/token`, {
                method: 'POST',
                body: JSON.stringify(payload),
            });
            setTokenInput('');
            toast.success(
                opts?.clearToken
                    ? 'Cleared token.json! Restart server to generate a fresh anonymous token.'
                    : payload.token
                    ? 'Saved endpoint & plugins/connect/token.json! Restart server to apply.'
                    : 'Updated endpoint in plugins/connect/config.yml (existing token kept)! Restart server.'
            );
            await loadAll();
        } catch (err: any) {
            toast.error(err?.message || 'Failed to save Minekube config/token.');
        } finally {
            setBusy(false);
        }
    };

    const handleTokenFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = () => {
            const txt = String(reader.result || '').trim();
            if (!txt) {
                toast.error('Selected token.json file is empty.');
                return;
            }
            setTokenInput(txt);
            toast.info(`Loaded ${file.name}. Click "Save Endpoint & Token" to apply!`);
        };
        reader.readAsText(file);
        e.target.value = '';
    };

    const repairMinekube = async () => {
        setBusy(true);
        try {
            await apiRequest(`/api/client/servers/${serverId}/minekube/repair`, { method: 'POST' });
            toast.success('Repaired Minekube Connect config (allow-offline-mode-players, enforce-secure-profile=false, connection-throttle: -1)! Restart server.');
            await loadAll();
        } catch (err: any) {
            toast.error(err?.message || 'Repair failed.');
        } finally {
            setBusy(false);
        }
    };

    const removeMinekube = async () => {
        setBusy(true);
        try {
            await apiRequest(`/api/client/servers/${serverId}/minekube`, { method: 'DELETE' });
            toast.info('Minekube Connect removed.');
            await loadAll();
        } catch (err: any) {
            toast.error(err?.message || 'Failed to remove Minekube.');
        } finally {
            setBusy(false);
        }
    };

    const saveCustomDomain = async () => {
        setBusy(true);
        try {
            const clean = customDomain.trim();
            await apiRequest(`/api/client/servers/${serverId}/minekube/custom-domain`, {
                method: 'POST',
                body: JSON.stringify({ customDomain: clean, domain: clean }),
            });
            onUpdated?.({ customDomain: clean || null });
            toast.success(clean ? `Custom domain saved: ${clean}` : 'Custom domain cleared.');
            await loadAll();
        } catch (err: any) {
            toast.error(err?.message || 'Failed to save custom domain.');
        } finally {
            setBusy(false);
        }
    };

    const startCfTunnel = async () => {
        setBusy(true);
        try {
            await apiRequest(`/api/client/servers/${serverId}/minekube/cf-tunnel`, {
                method: 'POST',
                body: JSON.stringify({ token: cfToken.trim(), hostname: cfHost.trim() }),
            });
            setCfToken('');
            toast.success('Cloudflare Tunnel started!');
            await loadAll();
        } catch (err: any) {
            toast.error(err?.message || 'Failed to start Cloudflare Tunnel.');
        } finally {
            setBusy(false);
        }
    };

    const stopCfTunnel = async () => {
        setBusy(true);
        try {
            await apiRequest(`/api/client/servers/${serverId}/minekube/cf-tunnel`, { method: 'DELETE' });
            toast.info('Cloudflare Tunnel stopped.');
            await loadAll();
        } catch (err: any) {
            toast.error(err?.message || 'Failed to stop Cloudflare Tunnel.');
        } finally {
            setBusy(false);
        }
    };

    const startBore = async () => {
        setBusy(true);
        try {
            const res = await apiRequest<any>(`/api/client/servers/${serverId}/minekube/bore`, { method: 'POST' });
            toast.success(`Bore TCP tunnel ready: ${res?.address || 'started'}`);
            await loadAll();
        } catch (err: any) {
            toast.error(err?.message || 'Failed to start Bore tunnel.');
        } finally {
            setBusy(false);
        }
    };

    const stopBore = async () => {
        setBusy(true);
        try {
            await apiRequest(`/api/client/servers/${serverId}/minekube/bore`, { method: 'DELETE' });
            toast.info('Bore tunnel stopped.');
            await loadAll();
        } catch (err: any) {
            toast.error(err?.message || 'Failed to stop Bore tunnel.');
        } finally {
            setBusy(false);
        }
    };

    const setPrimaryAlloc = async (id: number) => {
        try {
            await apiRequest(`/api/client/servers/${serverId}/network/allocations/${id}/primary`, { method: 'POST' });
            toast.success('Primary port updated.');
            await loadAll();
        } catch (err: any) {
            toast.error(err?.message || 'Could not change primary allocation.');
        }
    };

    const requestAlloc = async () => {
        try {
            await apiRequest(`/api/client/servers/${serverId}/network/allocations`, { method: 'POST' });
            toast.success('New port allocated!');
            await loadAll();
        } catch (err: any) {
            toast.error(err?.message || 'Could not allocate additional port.');
        }
    };

    const diag = mk?.diagnostics || {};
    const cleanEndpoint = mk?.customName || String(mk?.endpoint || '').replace(/\.play\.minekube\.net$/i, '');
    const endpointAddr = cleanEndpoint ? `${cleanEndpoint}.play.minekube.net` : null;
    const boreAddr = mk?.boreEndpoint || mk?.boreAddress || null;

    const DiagPill = ({ ok, label }: { ok?: boolean; label: string }) => (
        <span className={`ac-badge ${ok ? 'ac-badge-running' : 'ac-badge-starting'}`} style={{ fontSize: 11 }}>
            {ok ? <CheckCircle2 size={11.5} /> : <AlertTriangle size={11.5} />}
            {label}
        </span>
    );

    return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            {mk?.nodeOffline && (
                <div
                    className="ac-card"
                    style={{
                        padding: '11px 15px',
                        borderColor: 'rgba(245,158,11,0.55)',
                        background: 'rgba(245,158,11,0.1)',
                        color: '#fde68a',
                        fontSize: 12.5,
                    }}
                >
                    <strong>Node &ldquo;{mk.nodeName || 'Worker VPS'}&rdquo; is currently offline</strong> — showing saved addresses from database. Reconnect the worker VPS via <strong>Admin Panel → Nodes → Join / Token</strong> to install/repair plugins or start tunnels.
                </div>
            )}

            {/* Minekube Connect v4 Hub */}
            <div className="ac-card ac-card-pad" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
                        <Globe size={18} style={{ color: 'var(--ac-accent)' }} />
                        <div>
                            <h2 className="ac-h2">Minekube Connect (Free Public Domain + Cracked Sync)</h2>
                            <div style={{ fontSize: 12, color: 'var(--ac-muted)' }}>
                                Expose your server globally without port forwarding using official <span className="ac-mono">connect-spigot.jar</span>.
                            </div>
                        </div>
                    </div>
                    <div style={{ display: 'flex', gap: 6 }}>
                        <button type="button" className="ac-btn ac-btn-xs" onClick={() => void loadAll()} disabled={loading}>
                            <RefreshCw size={12} className={loading ? 'ac-spin' : ''} /> Refresh
                        </button>
                        {mk?.installed && (
                            <button type="button" className="ac-btn ac-btn-xs ac-btn-warn" onClick={() => void repairMinekube()} disabled={busy}>
                                <Wrench size={12} /> One-Click Repair
                            </button>
                        )}
                    </div>
                </div>

                {/* Live Endpoint Banner */}
                {endpointAddr && (
                    <div
                        style={{
                            padding: '12px 14px',
                            borderRadius: 10,
                            background: 'var(--ac-accent-soft)',
                            border: '1px solid var(--ac-border-strong)',
                            display: 'flex',
                            flexWrap: 'wrap',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: 10,
                        }}
                    >
                        <div>
                            <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.07em', color: 'var(--ac-accent)' }}>
                                Public Connect Address
                            </div>
                            <div className="ac-mono" style={{ fontSize: 15, fontWeight: 700 }}>{endpointAddr}</div>
                            {diag.onlineMode === false && (
                                <div style={{ fontSize: 11.5, color: 'var(--ac-muted)', marginTop: 2 }}>
                                    Cracked fallback edge: join <span className="ac-mono" style={{ color: 'var(--ac-text)' }}>cracked.minekube.net</span> and run{' '}
                                    <span className="ac-mono" style={{ color: 'var(--ac-accent-2)' }}>/browser join {cleanEndpoint}</span>
                                </div>
                            )}
                        </div>
                        <button
                            type="button"
                            className="ac-btn ac-btn-primary ac-btn-sm"
                            onClick={() => void copyToClipboard(endpointAddr).then(() => toast.success(`Copied ${endpointAddr}`))}
                        >
                            <Copy size={13} /> Copy Address
                        </button>
                    </div>
                )}

                {/* Diagnostics Badges */}
                {mk?.installed && (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
                        <DiagPill ok={Boolean(mk.installed)} label={mk.jarFile ? `${mk.jarFile}` : 'connect plugin installed'} />
                        <DiagPill
                            ok={Boolean(diag.configSynced)}
                            label={
                                (onlineMode ?? diag.onlineMode) === false
                                    ? diag.allowOfflineModePlayers
                                        ? 'allow-offline-mode-players: true'
                                        : 'NEEDS REPAIR: allow-offline-mode-players: false!'
                                    : 'Premium online-mode=true'
                            }
                        />
                        <DiagPill ok={Boolean(diag.enforceSecureProfileDisabled)} label="enforce-secure-profile=false" />
                        <DiagPill ok={Boolean(diag.connectionThrottleDisabled)} label="connection-throttle: -1" />
                        <DiagPill ok={Boolean(diag.hasToken || mk.hasToken)} label={diag.hasToken || mk.hasToken ? 'token.json saved' : 'No token.json (anonymous)'} />
                        {onToggleOnlineMode && !mk?.nodeOffline && (
                            <button
                                type="button"
                                className="ac-btn ac-btn-xs"
                                disabled={onlineModeBusy}
                                onClick={onToggleOnlineMode}
                                style={{
                                    marginLeft: 'auto',
                                    borderColor: (onlineMode ?? diag.onlineMode) === false ? 'rgba(245,158,11,0.5)' : 'rgba(56,189,248,0.45)',
                                    color: (onlineMode ?? diag.onlineMode) === false ? '#fde68a' : '#bae6fd',
                                }}
                            >
                                {(onlineMode ?? diag.onlineMode) === false ? <Unlock size={11.5} /> : <Lock size={11.5} />}
                                {onlineModeBusy
                                    ? 'Syncing…'
                                    : (onlineMode ?? diag.onlineMode) === false
                                    ? 'Mode: Cracked + Online (Switch to Premium)'
                                    : 'Mode: Premium Only (Enable Cracked + Online)'}
                            </button>
                        )}
                    </div>
                )}

                {/* Conflicting auth plugin detector */}
                {Array.isArray(mk?.authPluginsDetected) && mk.authPluginsDetected.length > 0 && (
                    <div
                        style={{
                            padding: '9px 12px',
                            borderRadius: 8,
                            background: 'rgba(245,158,11,0.09)',
                            border: '1px solid rgba(245,158,11,0.35)',
                            fontSize: 11.5,
                            color: '#fde68a',
                            lineHeight: 1.45,
                        }}
                    >
                        <strong>Auth Plugin Detected:</strong> <span className="ac-mono">{mk.authPluginsDetected.join(', ')}</span>.
                        Disable any &ldquo;premium auto-login / force online-mode&rdquo; feature in that plugin if players hang while connecting through Minekube Connect.
                    </div>
                )}

                {/* Step-by-step app.minekube.com quick guide */}
                <div
                    style={{
                        padding: '10px 12px',
                        borderRadius: 8,
                        background: 'rgba(255,255,255,0.025)',
                        border: '1px solid var(--ac-border)',
                        fontSize: 11.5,
                        color: 'var(--ac-muted)',
                        lineHeight: 1.5,
                        display: 'flex',
                        flexWrap: 'wrap',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                    }}
                >
                    <div>
                        <strong style={{ color: 'var(--ac-text)' }}>Own Permanent IP via app.minekube.com:</strong>{' '}
                        1) Create a free Endpoint on Minekube → 2) Copy Endpoint Name &amp; Token (or download <code className="ac-mono">token.json</code>) →
                        3) Paste below &amp; click <strong>Install / Save</strong> → 4) <strong>Restart Server</strong>.
                        Java (<code className="ac-mono">25565</code>) &amp; Bedrock (<code className="ac-mono">19132</code>) use the same address!
                    </div>
                    <a
                        href="https://app.minekube.com"
                        target="_blank"
                        rel="noopener noreferrer"
                        className="ac-btn ac-btn-xs"
                        style={{ textDecoration: 'none', flexShrink: 0 }}
                    >
                        Open app.minekube.com <ExternalLink size={11} />
                    </a>
                </div>

                <div className="ac-grid-2" style={{ gap: 12 }}>
                    <div>
                        <label className="ac-label">Endpoint Name (without .play.minekube.net)</label>
                        <input
                            className="ac-input ac-mono"
                            value={endpointInput}
                            onChange={(e) => setEndpointInput(e.target.value)}
                            placeholder="my-cool-smp"
                        />
                    </div>
                    <div>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                            <label className="ac-label">Endpoint Token / token.json / CONNECT_TOKEN=</label>
                            <label
                                style={{
                                    fontSize: 11,
                                    color: 'var(--ac-accent)',
                                    cursor: 'pointer',
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: 4,
                                    marginBottom: 4,
                                    fontWeight: 600,
                                }}
                            >
                                <Upload size={11} /> Upload token.json
                                <input type="file" accept=".json,.txt" onChange={handleTokenFileUpload} style={{ display: 'none' }} />
                            </label>
                        </div>
                        <input
                            className="ac-input ac-mono"
                            type="password"
                            value={tokenInput}
                            onChange={(e) => setTokenInput(e.target.value)}
                            placeholder={mk?.hasToken ? 'Token saved (leave blank to keep existing)' : 'Paste token from app.minekube.com'}
                        />
                    </div>
                </div>

                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
                    <button type="button" className="ac-btn ac-btn-primary ac-btn-sm" onClick={() => void installMinekube()} disabled={busy || mk?.nodeOffline}>
                        <ShieldCheck size={14} /> {mk?.installed ? 'Update Latest Connect JAR' : 'Install Latest Connect + Save'}
                    </button>
                    {mk?.installed && (
                        <>
                            <button
                                type="button"
                                className="ac-btn ac-btn-sm"
                                onClick={() => void saveToken()}
                                disabled={busy || mk?.nodeOffline || (!tokenInput.trim() && !endpointInput.trim())}
                            >
                                <KeyRound size={14} /> {tokenInput.trim() ? 'Save Endpoint & Token' : 'Save Endpoint Name'}
                            </button>
                            {(diag.hasToken || mk.hasToken) && (
                                <button
                                    type="button"
                                    className="ac-btn ac-btn-xs"
                                    onClick={() => void saveToken({ clearToken: true })}
                                    disabled={busy || mk?.nodeOffline}
                                    title="Remove saved plugins/connect/token.json"
                                >
                                    Clear Token
                                </button>
                            )}
                            {onRestartServer && !mk?.nodeOffline && (
                                <button type="button" className="ac-btn ac-btn-sm" onClick={onRestartServer} disabled={busy}>
                                    <RotateCw size={13} /> {serverState === 'running' || serverState === 'starting' ? 'Restart Server' : 'Start Server'}
                                </button>
                            )}
                            {mk?.configYaml && (
                                <button type="button" className="ac-btn ac-btn-ghost ac-btn-xs" onClick={() => setShowConfigYaml((v) => !v)}>
                                    <FileCode2 size={12} /> {showConfigYaml ? 'Hide' : 'View'} config.yml
                                </button>
                            )}
                            <button type="button" className="ac-btn ac-btn-danger ac-btn-sm" style={{ marginLeft: 'auto' }} onClick={() => void removeMinekube()} disabled={busy || mk?.nodeOffline}>
                                <Trash2 size={14} /> Remove
                            </button>
                        </>
                    )}
                </div>

                {showConfigYaml && mk?.configYaml && (
                    <pre
                        className="ac-code-box ac-mono"
                        style={{ margin: 0, fontSize: 11.5, whiteSpace: 'pre-wrap', maxHeight: 190, overflowY: 'auto' }}
                    >
                        {mk.configYaml}
                    </pre>
                )}
            </div>

            {/* Custom Domain, Cloudflare Tunnel & Bore */}
            <div className="ac-grid-2">
                <div className="ac-card ac-card-pad" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                    <h3 className="ac-h2">Custom Domain & Cloudflare Tunnel</h3>
                    <div>
                        <label className="ac-label">Display Custom Domain (SRV / CNAME)</label>
                        <div style={{ display: 'flex', gap: 8 }}>
                            <input className="ac-input ac-input-sm ac-mono" value={customDomain} onChange={(e) => setCustomDomain(e.target.value)} placeholder="play.yourdomain.com" />
                            <button type="button" className="ac-btn ac-btn-sm" onClick={() => void saveCustomDomain()} disabled={busy}>Save</button>
                        </div>
                    </div>
                    <div style={{ borderTop: '1px solid var(--ac-border)', paddingTop: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
                        <label className="ac-label">Cloudflare Zero-Trust Tunnel (<code className="ac-mono">TUNNEL_TOKEN</code> via env)</label>
                        <input className="ac-input ac-input-sm ac-mono" value={cfHost} onChange={(e) => setCfHost(e.target.value)} placeholder="mc.yourdomain.com" />
                        <input
                            className="ac-input ac-input-sm ac-mono"
                            type="password"
                            value={cfToken}
                            onChange={(e) => setCfToken(e.target.value)}
                            placeholder="Paste token OR full 'cloudflared service install <token>' command"
                        />
                        <div style={{ fontSize: 11, color: 'var(--ac-muted)', lineHeight: 1.4 }}>
                            In Cloudflare Zero Trust → Public Hostname, point <span className="ac-mono">TCP</span> to{' '}
                            <span className="ac-mono">127.0.0.1:{allocs.find((a) => a.is_default)?.port || 25565}</span>.
                            For the <strong>Panel web domain</strong> (Quick <span className="ac-mono">*.trycloudflare.com</span> or Zero Trust), run{' '}
                            <span className="ac-mono">bash install.sh</span> → <strong>[5] Cloudflare PM2</strong>.
                        </div>
                        <div style={{ display: 'flex', gap: 8 }}>
                            <button type="button" className="ac-btn ac-btn-primary ac-btn-sm" onClick={() => void startCfTunnel()} disabled={busy || !cfToken.trim()}>
                                Start CF Tunnel
                            </button>
                            {mk?.cfTunnelHostname && (
                                <button type="button" className="ac-btn ac-btn-danger ac-btn-sm" onClick={() => void stopCfTunnel()} disabled={busy}>
                                    Stop
                                </button>
                            )}
                        </div>
                    </div>
                </div>

                <div className="ac-card ac-card-pad" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <Radio size={16} style={{ color: 'var(--ac-accent-2)' }} />
                        <h3 className="ac-h2">Bore.pub Instant TCP Tunnel</h3>
                    </div>
                    <p className="ac-muted" style={{ fontSize: 12.5, margin: 0 }}>
                        Direct raw TCP forward for Cracked + Premium Java players behind NAT — works on every free VPS without port forwarding.
                    </p>
                    {boreAddr && (
                        <>
                            <div className="ac-code-box" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                <span>{boreAddr}</span>
                                <button type="button" className="ac-btn ac-btn-xs" onClick={() => void copyToClipboard(boreAddr).then(() => toast.success('Copied Bore address'))}>
                                    <Copy size={11} />
                                </button>
                            </div>
                            {(() => {
                                const parts = boreAddr.split(':');
                                const bHost = parts[0] || 'bore.pub';
                                const bPort = parts[1] || '25565';
                                const srvNote = `Type: SRV | Name: _minecraft._tcp.play | Priority: 0 | Weight: 5 | Port: ${bPort} | Target: ${bHost}`;
                                return (
                                    <div style={{ padding: '8px 10px', borderRadius: 8, background: 'rgba(255,255,255,0.03)', border: '1px solid var(--ac-border)', fontSize: 11, color: 'var(--ac-muted)' }}>
                                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 3 }}>
                                            <strong style={{ color: 'var(--ac-text)' }}>Cloudflare DNS SRV Record (hide port)</strong>
                                            <button type="button" className="ac-btn ac-btn-xs" onClick={() => void copyToClipboard(srvNote).then(() => toast.success('Copied SRV DNS record!'))}>
                                                <Copy size={10} /> Copy
                                            </button>
                                        </div>
                                        <div className="ac-mono" style={{ fontSize: 10.5, wordBreak: 'break-all' }}>
                                            SRV • <span style={{ color: 'var(--ac-accent)' }}>_minecraft._tcp.play</span> → {bHost}:{bPort}
                                        </div>
                                    </div>
                                );
                            })()}
                        </>
                    )}
                    <div style={{ display: 'flex', gap: 8, marginTop: 'auto' }}>
                        <button type="button" className="ac-btn ac-btn-sm" onClick={() => void startBore()} disabled={busy}>
                            Start Bore Tunnel
                        </button>
                        {boreAddr && (
                            <button type="button" className="ac-btn ac-btn-danger ac-btn-sm" onClick={() => void stopBore()} disabled={busy}>
                                Stop Bore
                            </button>
                        )}
                    </div>
                </div>
            </div>

            {/* Port Allocations Table */}
            <div className="ac-card">
                <div className="ac-panel-header">
                    <h2 className="ac-h2">Port Allocations ({allocs.length})</h2>
                    <button type="button" className="ac-btn ac-btn-xs" onClick={() => void requestAlloc()}>
                        <Plus size={12} /> Allocate Port
                    </button>
                </div>
                <div className="ac-table-wrap">
                    <table className="ac-table">
                        <thead>
                            <tr>
                                <th>Address</th>
                                <th>Port</th>
                                <th>Alias</th>
                                <th>Role</th>
                                <th style={{ textAlign: 'right' }}>Action</th>
                            </tr>
                        </thead>
                        <tbody>
                            {allocs.map((a) => (
                                <tr key={a.id}>
                                    <td className="ac-mono">{a.ip}</td>
                                    <td className="ac-mono" style={{ fontWeight: 700 }}>{a.port}</td>
                                    <td className="ac-mono" style={{ color: 'var(--ac-muted)' }}>{a.ip_alias || '—'}</td>
                                    <td>
                                        {a.is_default ? (
                                            <span className="ac-badge ac-badge-accent"><Star size={10} /> Primary</span>
                                        ) : (
                                            <span className="ac-badge ac-badge-offline">Secondary</span>
                                        )}
                                    </td>
                                    <td style={{ textAlign: 'right' }}>
                                        {!a.is_default && (
                                            <button type="button" className="ac-btn ac-btn-xs" onClick={() => void setPrimaryAlloc(a.id)}>
                                                Make Primary
                                            </button>
                                        )}
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            </div>
        </div>
    );
};
