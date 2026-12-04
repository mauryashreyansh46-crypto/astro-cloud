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
} from 'lucide-react';
import { apiRequest, copyToClipboard } from '../../api';
import { useToast } from '../Toast';

interface Props {
    serverId: string;
}

export const NetworkMinekubeTab: React.FC<Props> = ({ serverId }) => {
    const toast = useToast();
    const [allocs, setAllocs] = useState<any[]>([]);
    const [mk, setMk] = useState<any>(null);
    const [loading, setLoading] = useState(true);
    const [busy, setBusy] = useState(false);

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

    const saveToken = async () => {
        setBusy(true);
        try {
            await apiRequest(`/api/client/servers/${serverId}/minekube/token`, {
                method: 'POST',
                body: JSON.stringify({
                    token: tokenInput.trim(),
                    customEndpoint: endpointInput.trim() || undefined,
                }),
            });
            setTokenInput('');
            toast.success('Saved plugins/connect/token.json! Restart server to apply.');
            await loadAll();
        } catch (err: any) {
            toast.error(err?.message || 'Failed to save Minekube token.');
        } finally {
            setBusy(false);
        }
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
            await apiRequest(`/api/client/servers/${serverId}/minekube/custom-domain`, {
                method: 'POST',
                body: JSON.stringify({ domain: customDomain.trim() }),
            });
            toast.success('Custom domain saved.');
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
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                        <DiagPill ok={Boolean(mk.installed)} label="connect plugin installed" />
                        <DiagPill ok={Boolean(diag.configSynced ?? true)} label={diag.onlineMode === false ? 'allow-offline-mode-players: true' : 'Premium online-mode'} />
                        <DiagPill ok={Boolean(diag.enforceSecureProfileDisabled)} label="enforce-secure-profile=false" />
                        <DiagPill ok={Boolean(diag.connectionThrottleDisabled)} label="connection-throttle: -1" />
                        <DiagPill ok={Boolean(diag.hasToken || mk.hasToken)} label={diag.hasToken || mk.hasToken ? 'token.json saved' : 'No token.json (anonymous)'} />
                    </div>
                )}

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
                        <label className="ac-label">Minekube Connect Token or raw token.json (optional)</label>
                        <input
                            className="ac-input ac-mono"
                            type="password"
                            value={tokenInput}
                            onChange={(e) => setTokenInput(e.target.value)}
                            placeholder="Paste token from app.minekube.com (saved to plugins/connect/token.json)"
                        />
                    </div>
                </div>

                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                    <button type="button" className="ac-btn ac-btn-primary ac-btn-sm" onClick={() => void installMinekube()} disabled={busy}>
                        <ShieldCheck size={14} /> {mk?.installed ? 'Re-Install / Update Connect' : 'Install Minekube Connect'}
                    </button>
                    {mk?.installed && (
                        <>
                            <button type="button" className="ac-btn ac-btn-sm" onClick={() => void saveToken()} disabled={busy || !tokenInput.trim()}>
                                <KeyRound size={14} /> Save Connect Token
                            </button>
                            <button type="button" className="ac-btn ac-btn-danger ac-btn-sm" onClick={() => void removeMinekube()} disabled={busy}>
                                <Trash2 size={14} /> Remove Plugin
                            </button>
                        </>
                    )}
                </div>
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
                        <label className="ac-label">Cloudflare Zero-Trust Tunnel (`TUNNEL_TOKEN` via env)</label>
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
