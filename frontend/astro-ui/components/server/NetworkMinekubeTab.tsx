import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
    Globe,
    Copy,
    CheckCircle2,
    AlertTriangle,
    Trash2,
    Star,
    Plus,
    Radio,
    ShieldCheck,
    RefreshCw,
    RotateCw,
    Lock,
    Unlock,
    BookOpen,
    ChevronDown,
    ChevronUp,
    Search,
    Sparkles,
    Zap,
    Server,
} from 'lucide-react';
import { apiRequest, copyToClipboard } from '../../api';
import { useToast } from '../Toast';

export interface NetworkUpdatePatch {
    subdomain?: string | null;
    subdomainFqdn?: string | null;
    customDomain?: string | null;
    cfTunnelHostname?: string | null;
    boreEndpoint?: string | null;
    boreActive?: boolean;
}

interface Props {
    serverId: string;
    onlineMode?: boolean | null;
    onlineModeBusy?: boolean;
    onToggleOnlineMode?: () => void;
    onRestartServer?: () => void;
    serverState?: string;
    onUpdated?: (patch: NetworkUpdatePatch) => void;
}

interface DomainsPayload {
    subdomain: string | null;
    subdomain_fqdn: string | null;
    custom_domain: string | null;
    custom_domain_target?: string | null;
    custom_domain_cname_target?: string | null;
    custom_domain_target_updated_at?: string | null;
    active_play_domain?: {
        domain: string | null;
        label: string | null;
        target_host: string | null;
        status: string | null;
        previous_domain: string | null;
        switched_at: string | null;
    };
    cf_tunnel_hostname: string | null;
    cf_tunnel_active: boolean;
    bore_endpoint: string | null;
    online_mode: boolean | null;
    primary_join_address: string | null;
    allocation: {
        ip: string;
        usable_ip: string | null;
        port: number;
        alias: string | null;
    };
    node: {
        id: number;
        name: string;
        is_remote: boolean;
        offline: boolean;
    };
    routing: {
        base_domain: string | null;
        target_host: string | null;
        target_is_ipv4: boolean;
        router_enabled: boolean;
        router_port: number;
        router_running: boolean;
        router_error: string | null;
        auto_dns_enabled: boolean;
    };
    legacy_connect_jars: string[];
}

interface AllocationItem {
    id: number;
    ip: string;
    ip_alias?: string | null;
    port: number;
    notes?: string | null;
    is_default: boolean;
}

interface SubdomainCheck {
    ok: boolean;
    label: string;
    fqdn: string | null;
    baseDomain: string;
    conflictField?: string;
    message?: string;
    suggestion?: string;
}

interface DnsVerifyResult {
    hostname: string;
    ready: boolean;
    status: 'ok' | 'warning' | 'missing';
    summary: string;
    records: {
        a: string[];
        aaaa: string[];
        cname: string[];
        srv: Array<{ name: string; port: number; priority: number; weight: number }>;
    };
    cloudflareProxied?: boolean;
    hints: string[];
}

export const NetworkDomainsTab: React.FC<Props> = ({
    serverId,
    onlineMode: parentOnlineMode,
    onlineModeBusy,
    onToggleOnlineMode,
    onRestartServer,
    serverState,
    onUpdated,
}) => {
    const toast = useToast();
    const [loading, setLoading] = useState(true);
    const [info, setInfo] = useState<DomainsPayload | null>(null);
    const [allocations, setAllocations] = useState<AllocationItem[]>([]);

    // Subdomain editor
    const [subInput, setSubInput] = useState('');
    const [subCheck, setSubCheck] = useState<SubdomainCheck | null>(null);
    const [subChecking, setSubChecking] = useState(false);
    const [subSaving, setSubSaving] = useState(false);
    const checkTimerRef = useRef<number | null>(null);

    // Custom domain editor & DNS guide
    const [customInput, setCustomInput] = useState('');
    const [customSaving, setCustomSaving] = useState(false);
    const [customError, setCustomError] = useState<string | null>(null);
    const [guideOpen, setGuideOpen] = useState(true);
    const [guideProvider, setGuideProvider] = useState<'cloudflare' | 'registrar'>('cloudflare');
    const [verifying, setVerifying] = useState(false);
    const [verifyResult, setVerifyResult] = useState<DnsVerifyResult | null>(null);

    // Direct TCP fallback (bore.pub) + Cloudflare Zero Trust Tunnel
    const [boreBusy, setBoreBusy] = useState(false);
    const [cfOpen, setCfOpen] = useState(false);
    const [cfToken, setCfToken] = useState('');
    const [cfHostname, setCfHostname] = useState('');
    const [cfBusy, setCfBusy] = useState(false);

    // Port allocations
    const [allocBusy, setAllocBusy] = useState(false);
    const [cleaningLegacy, setCleaningLegacy] = useState(false);

    const loadAll = useCallback(async () => {
        try {
            const [domRes, allocRes] = await Promise.all([
                apiRequest<DomainsPayload>(`/api/client/servers/${serverId}/network/domains`),
                apiRequest<{ data: Array<{ attributes: AllocationItem }> }>(`/api/client/servers/${serverId}/network/allocations`),
            ]);
            setInfo(domRes);
            setSubInput(domRes.subdomain || '');
            setCustomInput(domRes.custom_domain || '');
            setCfHostname(domRes.cf_tunnel_hostname || '');
            if (domRes.cf_tunnel_hostname || domRes.cf_tunnel_active) setCfOpen(true);
            setAllocations((allocRes?.data || []).map((d) => d.attributes));
            onUpdated?.({
                subdomain: domRes.subdomain,
                subdomainFqdn: domRes.subdomain_fqdn,
                customDomain: domRes.custom_domain,
                cfTunnelHostname: domRes.cf_tunnel_hostname,
                boreEndpoint: domRes.bore_endpoint,
                boreActive: Boolean(domRes.bore_endpoint),
            });
        } catch (err: any) {
            toast.error(err?.message || 'Failed to load network & domain settings.');
        } finally {
            setLoading(false);
        }
    }, [serverId]);

    useEffect(() => {
        void loadAll();
    }, [loadAll]);

    // Live debounced subdomain uniqueness check
    useEffect(() => {
        if (checkTimerRef.current) window.clearTimeout(checkTimerRef.current);
        const trimmed = subInput.trim().toLowerCase();
        if (!trimmed || (info?.subdomain && trimmed === info.subdomain.toLowerCase())) {
            setSubCheck(null);
            setSubChecking(false);
            return;
        }
        setSubChecking(true);
        checkTimerRef.current = window.setTimeout(async () => {
            try {
                const res = await apiRequest<SubdomainCheck>(
                    `/api/client/servers/${serverId}/subdomain/check?subdomain=${encodeURIComponent(trimmed)}`
                );
                setSubCheck(res);
            } catch {
                setSubCheck(null);
            } finally {
                setSubChecking(false);
            }
        }, 280);
        return () => {
            if (checkTimerRef.current) window.clearTimeout(checkTimerRef.current);
        };
    }, [subInput, info?.subdomain, serverId]);

    const handleCopy = async (text: string, label: string) => {
        const ok = await copyToClipboard(text);
        if (ok) toast.success(`Copied ${label}: ${text}`);
        else toast.error('Copy failed — please select and copy manually.');
    };

    const saveSubdomain = async (overrideLabel?: string) => {
        const target = (overrideLabel ?? subInput).trim();
        if (!target) {
            toast.error('Please enter a subdomain name.');
            return;
        }
        setSubSaving(true);
        try {
            const res = await apiRequest<any>(`/api/client/servers/${serverId}/subdomain`, {
                method: 'PUT',
                body: JSON.stringify({ subdomain: target }),
            });
            setSubInput(res.subdomain || target);
            setSubCheck(null);
            toast.success(
                res.subdomain_fqdn
                    ? `Subdomain updated to ${res.subdomain_fqdn}${res.cloudflareSynced ? ' (DNS synced!)' : ''}`
                    : `Subdomain updated to "${res.subdomain}".`
            );
            await loadAll();
        } catch (err: any) {
            const msg = err?.message || 'Subdomain already taken. Choose another name.';
            toast.error(msg);
            if (err?.data?.suggestion) {
                setSubCheck({
                    ok: false,
                    label: target,
                    fqdn: null,
                    baseDomain: info?.routing.base_domain || '',
                    message: msg,
                    suggestion: err.data.suggestion,
                });
            }
        } finally {
            setSubSaving(false);
        }
    };

    const saveCustomDomain = async (domainValue: string) => {
        setCustomSaving(true);
        setCustomError(null);
        try {
            const res = await apiRequest<any>(`/api/client/servers/${serverId}/network/custom-domain`, {
                method: 'POST',
                body: JSON.stringify({ customDomain: domainValue.trim() }),
            });
            setCustomInput(res.customDomain || '');
            setVerifyResult(null);
            toast.success(res.customDomain ? `Custom domain saved: ${res.customDomain}` : 'Custom domain removed.');
            await loadAll();
        } catch (err: any) {
            const msg = err?.message || 'Failed to save custom domain.';
            setCustomError(msg);
            toast.error(msg);
        } finally {
            setCustomSaving(false);
        }
    };

    const runVerifyDns = async (hostToVerify?: string) => {
        const target = (hostToVerify || customInput || info?.custom_domain || info?.subdomain_fqdn || '').trim();
        if (!target) {
            toast.error('Enter a domain or subdomain to verify.');
            return;
        }
        setVerifying(true);
        try {
            const res = await apiRequest<DnsVerifyResult>(`/api/client/servers/${serverId}/network/verify-dns`, {
                method: 'POST',
                body: JSON.stringify({ domain: target }),
            });
            setVerifyResult(res);
            if (res.status === 'ok') toast.success(`DNS verified for ${res.hostname}!`);
            else if (res.status === 'warning') toast.info(`DNS found for ${res.hostname} — check warning notes below.`);
            else toast.error(`No DNS records found yet for ${res.hostname}.`);
        } catch (err: any) {
            toast.error(err?.message || 'DNS verification failed.');
        } finally {
            setVerifying(false);
        }
    };

    const startBore = async () => {
        setBoreBusy(true);
        try {
            const res = await apiRequest<any>(`/api/client/servers/${serverId}/network/bore`, { method: 'POST' });
            if (res?.endpoint) toast.success(`Direct TCP IP ready: ${res.endpoint}`);
            else toast.info(res?.message || 'Starting bore.pub TCP tunnel…');
            await loadAll();
        } catch (err: any) {
            toast.error(err?.message || 'Could not start bore.pub TCP tunnel.');
        } finally {
            setBoreBusy(false);
        }
    };

    const stopBore = async () => {
        setBoreBusy(true);
        try {
            await apiRequest(`/api/client/servers/${serverId}/network/bore`, { method: 'DELETE' });
            toast.success('Direct bore.pub tunnel stopped.');
            await loadAll();
        } catch (err: any) {
            toast.error(err?.message || 'Failed to stop tunnel.');
        } finally {
            setBoreBusy(false);
        }
    };

    const saveCfTunnel = async () => {
        if (!cfToken.trim()) {
            toast.error('Paste your Cloudflare Tunnel token first.');
            return;
        }
        setCfBusy(true);
        try {
            await apiRequest(`/api/client/servers/${serverId}/network/cf-tunnel`, {
                method: 'POST',
                body: JSON.stringify({ token: cfToken.trim(), hostname: cfHostname.trim() }),
            });
            setCfToken('');
            toast.success('Cloudflare Zero Trust Tunnel started!');
            await loadAll();
        } catch (err: any) {
            toast.error(err?.message || 'Failed to start Cloudflare Tunnel.');
        } finally {
            setCfBusy(false);
        }
    };

    const removeCfTunnel = async () => {
        setCfBusy(true);
        try {
            await apiRequest(`/api/client/servers/${serverId}/network/cf-tunnel`, { method: 'DELETE' });
            toast.success('Cloudflare Tunnel stopped.');
            await loadAll();
        } catch (err: any) {
            toast.error(err?.message || 'Failed to stop Cloudflare Tunnel.');
        } finally {
            setCfBusy(false);
        }
    };

    const assignAllocation = async () => {
        setAllocBusy(true);
        try {
            await apiRequest(`/api/client/servers/${serverId}/network/allocations`, { method: 'POST' });
            toast.success('New port allocation added.');
            await loadAll();
        } catch (err: any) {
            toast.error(err?.message || 'No free allocations available.');
        } finally {
            setAllocBusy(false);
        }
    };

    const setPrimaryAllocation = async (allocId: number) => {
        setAllocBusy(true);
        try {
            await apiRequest(`/api/client/servers/${serverId}/network/allocations/${allocId}/primary`, { method: 'POST' });
            toast.success('Primary port updated.');
            await loadAll();
        } catch (err: any) {
            toast.error(err?.message || 'Failed to set primary allocation.');
        } finally {
            setAllocBusy(false);
        }
    };

    const deleteAllocation = async (allocId: number) => {
        setAllocBusy(true);
        try {
            await apiRequest(`/api/client/servers/${serverId}/network/allocations/${allocId}`, { method: 'DELETE' });
            toast.success('Allocation removed.');
            await loadAll();
        } catch (err: any) {
            toast.error(err?.message || 'Failed to delete allocation.');
        } finally {
            setAllocBusy(false);
        }
    };

    const cleanupLegacyJar = async () => {
        setCleaningLegacy(true);
        try {
            await apiRequest(`/api/client/servers/${serverId}/network/legacy-minekube`, { method: 'DELETE' });
            toast.success('Removed leftover legacy connect plugin JAR.');
            await loadAll();
        } catch (err: any) {
            toast.error(err?.message || 'Failed to remove legacy JAR.');
        } finally {
            setCleaningLegacy(false);
        }
    };

    if (loading || !info) {
        return (
            <div className="ac-card" style={{ padding: 36, textAlign: 'center', color: 'var(--ac-muted)' }}>
                <RefreshCw size={22} className="ac-spin" style={{ marginBottom: 10 }} />
                <div>Loading Network &amp; Domains…</div>
            </div>
        );
    }

    const baseDomain = info.routing.base_domain || '';
    const isOnline = parentOnlineMode !== undefined && parentOnlineMode !== null ? parentOnlineMode : info.online_mode;
    const isCracked = isOnline === false;
    const sampleCustom = (customInput.trim() || info.custom_domain || 'play.yourdomain.com').replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
    const customParts = sampleCustom.split('.');
    const customLabel = customParts.length >= 3 ? customParts.slice(0, customParts.length - 2).join('.') : '@';
    const guideTarget = info.routing.target_host || info.allocation.usable_ip || 'YOUR_VPS_PUBLIC_IP';
    const guideTargetIsIp = /^\d{1,3}(\.\d{1,3}){3}$/.test(guideTarget);
    const joinPort = info.routing.router_enabled ? info.routing.router_port : info.allocation.port;
    const needsSrvPort = joinPort !== 25565;
    const subChanged = subInput.trim().toLowerCase() !== (info.subdomain || '').toLowerCase();
    const canSaveSub = subChanged && subInput.trim().length >= 2 && !subChecking && (!subCheck || subCheck.ok) && !subSaving;
    const isActive = serverState === 'running' || serverState === 'starting';

    return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
            {/* 1. HERO JOIN ADDRESS CARD */}
            <div
                className="ac-card"
                style={{
                    padding: 20,
                    background: 'linear-gradient(135deg, rgba(16, 185, 129, 0.10), rgba(59, 130, 246, 0.08))',
                    border: '1px solid rgba(52, 211, 153, 0.28)',
                }}
            >
                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 14 }}>
                    <div style={{ minWidth: 0, flex: '1 1 300px' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6, flexWrap: 'wrap' }}>
                            <span
                                style={{
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: 5,
                                    fontSize: 11,
                                    fontWeight: 700,
                                    letterSpacing: '0.06em',
                                    textTransform: 'uppercase',
                                    color: '#34d399',
                                }}
                            >
                                <Globe size={13} /> Primary Server Join Address
                            </span>
                            {info.custom_domain ? (
                                <span className="ac-badge ac-badge-info" style={{ fontSize: 10 }}>CUSTOM DOMAIN</span>
                            ) : info.subdomain_fqdn ? (
                                <span className="ac-badge ac-badge-success" style={{ fontSize: 10 }}>AUTO SUBDOMAIN</span>
                            ) : null}
                            <span
                                className="ac-badge"
                                style={{
                                    fontSize: 10,
                                    background: info.node.offline ? 'rgba(239,68,68,0.16)' : 'rgba(148,163,184,0.12)',
                                    color: info.node.offline ? '#fca5a5' : 'var(--ac-muted)',
                                }}
                            >
                                <Server size={10} style={{ marginRight: 4 }} />
                                {info.node.name} {info.node.is_remote ? '(WS Tunnel)' : '(Local)'} · Port {info.allocation.port}
                            </span>
                        </div>

                        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                            <code
                                className="ac-mono"
                                style={{
                                    fontSize: 20,
                                    fontWeight: 700,
                                    color: 'var(--ac-text)',
                                    wordBreak: 'break-all',
                                    letterSpacing: '-0.01em',
                                }}
                            >
                                {info.primary_join_address || `Port :${info.allocation.port}`}
                            </code>
                            {info.primary_join_address && (
                                <button
                                    type="button"
                                    className="ac-btn ac-btn-primary ac-btn-sm"
                                    onClick={() => void handleCopy(info.primary_join_address!, 'Server Address')}
                                >
                                    <Copy size={13} /> Copy Address
                                </button>
                            )}
                            {info.routing.router_enabled && (
                                <span
                                    style={{
                                        fontSize: 11,
                                        display: 'inline-flex',
                                        alignItems: 'center',
                                        gap: 4,
                                        color: info.routing.router_running ? '#4ade80' : '#fbbf24',
                                    }}
                                    title={info.routing.router_error || `Built-in Minecraft hostname router on port ${info.routing.router_port}`}
                                >
                                    <span
                                        style={{
                                            width: 7,
                                            height: 7,
                                            borderRadius: '50%',
                                            background: info.routing.router_running ? '#4ade80' : '#fbbf24',
                                            display: 'inline-block',
                                        }}
                                    />
                                    {info.routing.router_running
                                        ? `MC Router Live (:${info.routing.router_port})`
                                        : 'MC Router Stand-by'}
                                </span>
                            )}
                        </div>
                    </div>

                    {/* Cracked / Online Quick Toggle */}
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        {onToggleOnlineMode && (
                            <button
                                type="button"
                                className="ac-btn ac-btn-sm"
                                disabled={Boolean(onlineModeBusy) || info.node.offline}
                                onClick={onToggleOnlineMode}
                                style={{
                                    borderColor: isCracked ? 'rgba(245,158,11,0.5)' : 'rgba(52,211,153,0.45)',
                                    color: isCracked ? '#fde68a' : '#6ee7b7',
                                    background: isCracked ? 'rgba(245,158,11,0.12)' : 'rgba(16,185,129,0.12)',
                                }}
                                title="Switches online-mode in server.properties (restart server to apply)"
                            >
                                {isCracked ? <Unlock size={13} /> : <Lock size={13} />}
                                {onlineModeBusy
                                    ? 'Updating…'
                                    : isCracked
                                      ? 'Cracked + Online Mode'
                                      : 'Online Mode (Premium)'}
                            </button>
                        )}
                        {onRestartServer && (
                            <button
                                type="button"
                                className="ac-btn ac-btn-sm"
                                onClick={onRestartServer}
                                disabled={info.node.offline}
                                title={isActive ? 'Restart server to apply changes' : 'Start server'}
                            >
                                <RotateCw size={13} /> {isActive ? 'Restart' : 'Start'}
                            </button>
                        )}
                        <button
                            type="button"
                            className="ac-btn ac-btn-sm"
                            onClick={() => void loadAll()}
                            title="Refresh network status"
                        >
                            <RefreshCw size={13} />
                        </button>
                    </div>
                </div>

                {info.bore_endpoint && (
                    <div
                        style={{
                            marginTop: 12,
                            paddingTop: 10,
                            borderTop: '1px solid rgba(255,255,255,0.08)',
                            display: 'flex',
                            alignItems: 'center',
                            gap: 8,
                            flexWrap: 'wrap',
                            fontSize: 12,
                        }}
                    >
                        <span style={{ color: 'var(--ac-muted)', fontWeight: 600 }}>Instant Direct TCP (No Port-Forward):</span>
                        <button
                            type="button"
                            className="ac-btn ac-btn-xs ac-mono"
                            style={{ borderColor: 'rgba(52,211,153,0.4)', color: '#86efac' }}
                            onClick={() => void handleCopy(info.bore_endpoint!, 'Direct TCP IP')}
                        >
                            <Zap size={11} /> {info.bore_endpoint} <Copy size={10} />
                        </button>
                    </div>
                )}
            </div>

            {/* 2. AUTO SUBDOMAIN EDITOR */}
            <div className="ac-card" style={{ padding: 20 }}>
                <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', marginBottom: 14 }}>
                    <div>
                        <h3 style={{ margin: 0, fontSize: 15.5, fontWeight: 700, display: 'flex', alignItems: 'center', gap: 8 }}>
                            <Sparkles size={16} style={{ color: '#34d399' }} /> Free Server Subdomain
                        </h3>
                        <p style={{ margin: '4px 0 0', fontSize: 12.5, color: 'var(--ac-muted)' }}>
                            Every server automatically gets a unique subdomain on{' '}
                            <code className="ac-mono" style={{ color: 'var(--ac-text)' }}>
                                {baseDomain || 'your panel domain'}
                            </code>
                            . You can rename it anytime — duplicate names are automatically blocked.
                        </p>
                    </div>
                    {info.subdomain_fqdn && (
                        <button
                            type="button"
                            className="ac-btn ac-btn-xs"
                            disabled={verifying}
                            onClick={() => void runVerifyDns(info.subdomain_fqdn!)}
                        >
                            <Search size={11.5} /> Verify Subdomain DNS
                        </button>
                    )}
                </div>

                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'stretch' }}>
                    <div
                        style={{
                            display: 'flex',
                            alignItems: 'center',
                            flex: '1 1 280px',
                            background: 'var(--ac-input-bg, rgba(15,23,42,0.75))',
                            border: `1px solid ${
                                subCheck
                                    ? subCheck.ok
                                        ? 'rgba(52,211,153,0.65)'
                                        : 'rgba(239,68,68,0.65)'
                                    : 'var(--ac-border)'
                            }`,
                            borderRadius: 10,
                            overflow: 'hidden',
                        }}
                    >
                        <input
                            type="text"
                            value={subInput}
                            onChange={(e) => setSubInput(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ''))}
                            placeholder="hellsmp"
                            maxLength={32}
                            style={{
                                flex: 1,
                                minWidth: 110,
                                border: 'none',
                                background: 'transparent',
                                color: 'var(--ac-text)',
                                padding: '10px 12px',
                                fontSize: 14,
                                fontFamily: 'var(--ac-font-mono, monospace)',
                                outline: 'none',
                            }}
                        />
                        {baseDomain && (
                            <span
                                className="ac-mono"
                                style={{
                                    padding: '10px 12px',
                                    fontSize: 13,
                                    color: 'var(--ac-muted)',
                                    background: 'rgba(255,255,255,0.04)',
                                    borderLeft: '1px solid var(--ac-border)',
                                    whiteSpace: 'nowrap',
                                }}
                            >
                                .{baseDomain}
                            </span>
                        )}
                    </div>

                    <button
                        type="button"
                        className="ac-btn ac-btn-primary"
                        disabled={!canSaveSub}
                        onClick={() => void saveSubdomain()}
                    >
                        {subSaving ? 'Saving…' : 'Save Subdomain'}
                    </button>

                    {info.subdomain_fqdn && (
                        <button
                            type="button"
                            className="ac-btn"
                            onClick={() => void handleCopy(info.subdomain_fqdn!, 'Subdomain')}
                        >
                            <Copy size={13} /> Copy
                        </button>
                    )}
                </div>

                {/* Live availability feedback */}
                <div style={{ marginTop: 8, minHeight: 20, fontSize: 12 }}>
                    {subChecking ? (
                        <span style={{ color: 'var(--ac-muted)' }}>Checking availability…</span>
                    ) : subCheck ? (
                        subCheck.ok ? (
                            <span style={{ color: '#4ade80', display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                                <CheckCircle2 size={13} />
                                <strong>{subCheck.fqdn || subCheck.label}</strong> is available!
                            </span>
                        ) : (
                            <span style={{ color: '#f87171', display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                <AlertTriangle size={13} />
                                <span>{subCheck.message || 'Already taken — please choose a different name.'}</span>
                                {subCheck.suggestion && (
                                    <button
                                        type="button"
                                        className="ac-btn ac-btn-xs ac-mono"
                                        style={{ borderColor: 'rgba(52,211,153,0.5)', color: '#6ee7b7' }}
                                        onClick={() => setSubInput(subCheck.suggestion!)}
                                    >
                                        Use "{subCheck.suggestion}"
                                    </button>
                                )}
                            </span>
                        )
                    ) : info.subdomain_fqdn ? (
                        <span style={{ color: 'var(--ac-muted)' }}>
                            Current subdomain:{' '}
                            <code className="ac-mono" style={{ color: '#a7f3d0' }}>{info.subdomain_fqdn}</code>
                            {info.routing.auto_dns_enabled
                                ? ' · Cloudflare SRV auto-sync enabled.'
                                : info.routing.router_enabled
                                  ? ` · Routed via built-in MC Hostname Router (port ${info.routing.router_port}).`
                                  : ' · Enable Built-in MC Router or Wildcard DNS in Admin Panel → Settings so players can join directly.'}
                        </span>
                    ) : !baseDomain ? (
                        <span style={{ color: '#fbbf24' }}>
                            Set your Panel Play Domain in <strong>Admin Panel → Settings → Subdomain &amp; Routing</strong> (e.g.{' '}
                            <code>pinehut.dpdns.org</code>).
                        </span>
                    ) : null}
                </div>
            </div>

            {/* 3. CUSTOM DOMAIN CONNECTOR + STEP-BY-STEP DNS GUIDE */}
            <div className="ac-card" style={{ padding: 20 }}>
                <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', marginBottom: 14 }}>
                    <div>
                        <h3 style={{ margin: 0, fontSize: 15.5, fontWeight: 700, display: 'flex', alignItems: 'center', gap: 8 }}>
                            <Globe size={16} style={{ color: '#60a5fa' }} /> Connect Your Own Custom Domain
                        </h3>
                        <p style={{ margin: '4px 0 0', fontSize: 12.5, color: 'var(--ac-muted)' }}>
                            Attach a domain you own (e.g. <code className="ac-mono">play.myserver.com</code>) so players can join without any port numbers.
                        </p>
                    </div>
                    <button
                        type="button"
                        className="ac-btn ac-btn-xs"
                        onClick={() => setGuideOpen((v) => !v)}
                    >
                        <BookOpen size={12} /> {guideOpen ? 'Hide' : 'Show'} Setup Guide
                        {guideOpen ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                    </button>
                </div>

                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
                    <input
                        type="text"
                        className="ac-input ac-mono"
                        style={{ flex: '1 1 260px' }}
                        placeholder="play.yourdomain.com"
                        value={customInput}
                        onChange={(e) => {
                            setCustomInput(e.target.value);
                            setCustomError(null);
                        }}
                    />
                    <button
                        type="button"
                        className="ac-btn ac-btn-primary"
                        disabled={customSaving}
                        onClick={() => void saveCustomDomain(customInput)}
                    >
                        {customSaving ? 'Saving…' : 'Save Domain'}
                    </button>
                    <button
                        type="button"
                        className="ac-btn"
                        disabled={verifying || (!customInput.trim() && !info.custom_domain)}
                        onClick={() => void runVerifyDns(customInput.trim() || info.custom_domain || '')}
                    >
                        <Search size={13} /> {verifying ? 'Checking DNS…' : 'Verify DNS'}
                    </button>
                    {info.custom_domain && (
                        <button
                            type="button"
                            className="ac-btn ac-btn-danger"
                            disabled={customSaving}
                            onClick={() => void saveCustomDomain('')}
                            title="Remove custom domain"
                        >
                            <Trash2 size={13} /> Clear
                        </button>
                    )}
                </div>

                {info.custom_domain && (info.custom_domain_target || info.subdomain_fqdn || info.routing.target_host) && (
                    <div
                        style={{
                            marginTop: 10,
                            padding: '10px 12px',
                            borderRadius: 9,
                            background: 'rgba(16, 185, 129, 0.08)',
                            border: '1px solid rgba(52, 211, 153, 0.30)',
                            fontSize: 12,
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: 10,
                            flexWrap: 'wrap',
                        }}
                    >
                        <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
                            <span className="ac-badge ac-badge-success" style={{ fontSize: 9.5 }}>AUTO-SYNCED TARGET</span>
                            <span style={{ color: 'var(--ac-muted)' }}>Active target for <code className="ac-mono">{info.custom_domain}</code>:</span>
                            <button
                                type="button"
                                className="ac-btn ac-btn-xs ac-mono"
                                style={{ borderColor: 'rgba(52,211,153,0.45)', color: '#a7f3d0' }}
                                onClick={() =>
                                    void handleCopy(
                                        info.custom_domain_target || info.subdomain_fqdn || info.routing.target_host || '',
                                        'Auto-Synced Target'
                                    )
                                }
                            >
                                {info.custom_domain_target || info.subdomain_fqdn || info.routing.target_host} <Copy size={10} />
                            </button>
                            {info.routing.target_host && info.routing.target_host !== info.custom_domain_target && (
                                <span className="ac-mono" style={{ fontSize: 11, color: 'var(--ac-muted)' }}>
                                    (Direct IP: {info.routing.target_host})
                                </span>
                            )}
                        </div>
                        <span style={{ fontSize: 11, color: 'var(--ac-muted)' }}>
                            Updates automatically whenever the host switches domain or IP
                        </span>
                    </div>
                )}

                {info.custom_domain &&
                    info.active_play_domain?.previous_domain &&
                    info.active_play_domain.domain &&
                    info.active_play_domain.previous_domain !== info.active_play_domain.domain && (
                        <div
                            style={{
                                marginTop: 8,
                                padding: '9px 12px',
                                borderRadius: 8,
                                background: 'rgba(59, 130, 246, 0.11)',
                                border: '1px solid rgba(96, 165, 250, 0.35)',
                                color: '#dbeafe',
                                fontSize: 11.5,
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'space-between',
                                gap: 8,
                                flexWrap: 'wrap',
                            }}
                        >
                            <span>
                                <strong>Host domain updated:</strong> Switched from{' '}
                                <code className="ac-mono">{info.active_play_domain.previous_domain}</code> →{' '}
                                <code className="ac-mono">{info.active_play_domain.domain}</code>. Your panel target is already
                                updated above — if your registrar&apos;s DNS record still points to the old domain, update it and
                                click <strong>Verify DNS</strong>.
                            </span>
                        </div>
                    )}

                {customError && (
                    <div
                        style={{
                            marginTop: 10,
                            padding: '9px 12px',
                            borderRadius: 8,
                            background: 'rgba(239,68,68,0.12)',
                            border: '1px solid rgba(239,68,68,0.35)',
                            color: '#fca5a5',
                            fontSize: 12.5,
                            display: 'flex',
                            alignItems: 'center',
                            gap: 7,
                        }}
                    >
                        <AlertTriangle size={14} /> {customError}
                    </div>
                )}

                {/* Live DNS Verification Result */}
                {verifyResult && (
                    <div
                        style={{
                            marginTop: 12,
                            padding: 14,
                            borderRadius: 10,
                            background:
                                verifyResult.status === 'ok'
                                    ? 'rgba(16,185,129,0.10)'
                                    : verifyResult.status === 'warning'
                                      ? 'rgba(245,158,11,0.10)'
                                      : 'rgba(239,68,68,0.10)',
                            border: `1px solid ${
                                verifyResult.status === 'ok'
                                    ? 'rgba(52,211,153,0.4)'
                                    : verifyResult.status === 'warning'
                                      ? 'rgba(251,191,36,0.4)'
                                      : 'rgba(248,113,113,0.4)'
                            }`,
                            fontSize: 12.5,
                        }}
                    >
                        <div style={{ display: 'flex', alignItems: 'center', gap: 7, fontWeight: 700, marginBottom: 6 }}>
                            {verifyResult.status === 'ok' ? (
                                <CheckCircle2 size={15} style={{ color: '#4ade80' }} />
                            ) : (
                                <AlertTriangle size={15} style={{ color: verifyResult.status === 'warning' ? '#fbbf24' : '#f87171' }} />
                            )}
                            <span>
                                DNS Check for <code className="ac-mono">{verifyResult.hostname}</code>: {verifyResult.summary}
                            </span>
                        </div>
                        <div className="ac-mono" style={{ fontSize: 11.5, color: 'var(--ac-muted)', display: 'flex', flexDirection: 'column', gap: 3 }}>
                            {(verifyResult.records?.a || []).length > 0 && <div>A: {verifyResult.records.a.join(', ')}</div>}
                            {(verifyResult.records?.cname || []).length > 0 && <div>CNAME: {verifyResult.records.cname.join(', ')}</div>}
                            {(verifyResult.records?.srv || []).length > 0 && (
                                <div>
                                    SRV:{' '}
                                    {verifyResult.records.srv.map((s) => `${s.name}:${s.port}`).join(', ')}
                                </div>
                            )}
                        </div>
                        {(verifyResult.hints || []).length > 0 && (
                            <ul style={{ margin: '8px 0 0 18px', padding: 0, color: 'var(--ac-text)', lineHeight: 1.55 }}>
                                {verifyResult.hints.map((h, idx) => (
                                    <li key={idx}>{h}</li>
                                ))}
                            </ul>
                        )}
                    </div>
                )}

                {/* Step-by-Step DNS Setup Guide */}
                {guideOpen && (
                    <div
                        style={{
                            marginTop: 16,
                            padding: 16,
                            borderRadius: 12,
                            background: 'rgba(15, 23, 42, 0.55)',
                            border: '1px solid var(--ac-border)',
                        }}
                    >
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10, marginBottom: 12 }}>
                            <div style={{ fontWeight: 700, fontSize: 13.5, display: 'flex', alignItems: 'center', gap: 7 }}>
                                <BookOpen size={14} style={{ color: '#60a5fa' }} />
                                Step-by-Step Guide: Connect <code className="ac-mono" style={{ color: '#93c5fd' }}>{sampleCustom}</code>
                            </div>
                            <div style={{ display: 'flex', gap: 6 }}>
                                <button
                                    type="button"
                                    className={`ac-btn ac-btn-xs ${guideProvider === 'cloudflare' ? 'ac-btn-primary' : ''}`}
                                    onClick={() => setGuideProvider('cloudflare')}
                                >
                                    Cloudflare (Recommended)
                                </button>
                                <button
                                    type="button"
                                    className={`ac-btn ac-btn-xs ${guideProvider === 'registrar' ? 'ac-btn-primary' : ''}`}
                                    onClick={() => setGuideProvider('registrar')}
                                >
                                    GoDaddy / Namecheap / Hostinger
                                </button>
                            </div>
                        </div>

                        {/* Important Cloudflare Grey Cloud Warning */}
                        <div
                            style={{
                                padding: '10px 12px',
                                borderRadius: 8,
                                background: 'rgba(245, 158, 11, 0.11)',
                                border: '1px solid rgba(245, 158, 11, 0.35)',
                                color: '#fde68a',
                                fontSize: 12,
                                marginBottom: 12,
                                display: 'flex',
                                alignItems: 'flex-start',
                                gap: 8,
                            }}
                        >
                            <AlertTriangle size={15} style={{ flexShrink: 0, marginTop: 1 }} />
                            <div>
                                <strong>CRITICAL for Cloudflare:</strong> Set Proxy status to{' '}
                                <strong>DNS Only (Grey Cloud ☁️)</strong>! Orange Cloud only proxies website HTTP traffic and{' '}
                                <strong>blocks</strong> Minecraft TCP connections.
                            </div>
                        </div>

                        <ol style={{ margin: '0 0 12px 18px', padding: 0, fontSize: 12.5, lineHeight: 1.7, color: 'var(--ac-text)' }}>
                            <li>
                                Save your domain (<code className="ac-mono">{sampleCustom}</code>) in the input box above first.
                            </li>
                            <li>
                                {guideProvider === 'cloudflare'
                                    ? 'Open Cloudflare Dashboard → select your domain → click DNS → Records → Add record.'
                                    : 'Log into GoDaddy / Namecheap / Hostinger / Porkbun → open DNS Management for your domain → Add New Record.'}
                            </li>
                            <li>
                                Add the pre-filled DNS record{needsSrvPort ? 's' : ''} below (click any value to copy):
                            </li>
                        </ol>

                        {/* Pre-filled DNS table */}
                        <div style={{ overflowX: 'auto' }}>
                            <table className="ac-table" style={{ width: '100%', fontSize: 12 }}>
                                <thead>
                                    <tr>
                                        <th>Type</th>
                                        <th>Name / Host</th>
                                        <th>Target / Value</th>
                                        <th>TTL / Extra</th>
                                        {guideProvider === 'cloudflare' && <th>Proxy Status</th>}
                                    </tr>
                                </thead>
                                <tbody>
                                    {info.subdomain_fqdn && info.subdomain_fqdn.includes('.') && (
                                        <tr>
                                            <td><span className="ac-badge ac-badge-success">CNAME ★</span></td>
                                            <td>
                                                <button
                                                    type="button"
                                                    className="ac-btn ac-btn-xs ac-mono"
                                                    onClick={() => void handleCopy(customLabel, 'Record Name')}
                                                >
                                                    {customLabel} <Copy size={10} />
                                                </button>
                                            </td>
                                            <td>
                                                <button
                                                    type="button"
                                                    className="ac-btn ac-btn-xs ac-mono"
                                                    style={{ borderColor: 'rgba(52,211,153,0.45)', color: '#a7f3d0' }}
                                                    onClick={() => void handleCopy(info.subdomain_fqdn!, 'Recommended CNAME Target')}
                                                >
                                                    {info.subdomain_fqdn} <Copy size={10} />
                                                </button>
                                            </td>
                                            <td className="ac-muted">Auto (auto-follows host IP changes!)</td>
                                            {guideProvider === 'cloudflare' && (
                                                <td><span style={{ color: '#cbd5e1', fontWeight: 600 }}>☁️ DNS Only (Grey)</span></td>
                                            )}
                                        </tr>
                                    )}
                                    <tr>
                                        <td><span className="ac-badge ac-badge-info">{guideTargetIsIp ? 'A (Direct)' : 'CNAME (Alt)'}</span></td>
                                        <td>
                                            <button
                                                type="button"
                                                className="ac-btn ac-btn-xs ac-mono"
                                                onClick={() => void handleCopy(customLabel, 'Record Name')}
                                            >
                                                {customLabel} <Copy size={10} />
                                            </button>
                                        </td>
                                        <td>
                                            <button
                                                type="button"
                                                className="ac-btn ac-btn-xs ac-mono"
                                                onClick={() => void handleCopy(guideTarget, 'Target')}
                                            >
                                                {guideTarget} <Copy size={10} />
                                            </button>
                                        </td>
                                        <td className="ac-muted">Auto / 300s {info.subdomain_fqdn && info.subdomain_fqdn.includes('.') ? '(use either CNAME ★ or this)' : ''}</td>
                                        {guideProvider === 'cloudflare' && (
                                            <td><span style={{ color: '#cbd5e1', fontWeight: 600 }}>☁️ DNS Only (Grey)</span></td>
                                        )}
                                    </tr>
                                    {needsSrvPort && (
                                        <tr>
                                            <td><span className="ac-badge ac-badge-success">SRV</span></td>
                                            <td>
                                                <button
                                                    type="button"
                                                    className="ac-btn ac-btn-xs ac-mono"
                                                    onClick={() =>
                                                        void handleCopy(
                                                            customLabel === '@' ? '_minecraft._tcp' : `_minecraft._tcp.${customLabel}`,
                                                            'SRV Name'
                                                        )
                                                    }
                                                >
                                                    {customLabel === '@' ? '_minecraft._tcp' : `_minecraft._tcp.${customLabel}`}{' '}
                                                    <Copy size={10} />
                                                </button>
                                            </td>
                                            <td>
                                                <button
                                                    type="button"
                                                    className="ac-btn ac-btn-xs ac-mono"
                                                    onClick={() => void handleCopy(sampleCustom, 'SRV Target')}
                                                >
                                                    {sampleCustom} <Copy size={10} />
                                                </button>
                                            </td>
                                            <td className="ac-mono">
                                                Priority <strong>0</strong> · Weight <strong>5</strong> · Port <strong>{joinPort}</strong>
                                            </td>
                                            {guideProvider === 'cloudflare' && (
                                                <td className="ac-muted">DNS Only (default)</td>
                                            )}
                                        </tr>
                                    )}
                                </tbody>
                            </table>
                        </div>

                        <div style={{ marginTop: 10, fontSize: 12, color: 'var(--ac-muted)', lineHeight: 1.6 }}>
                            <strong>Step 4:</strong> Wait 1–5 minutes for DNS propagation, then click{' '}
                            <strong>Verify DNS</strong> above.
                            {info.subdomain_fqdn && !guideTargetIsIp && (
                                <>
                                    {' '}
                                    (Tip: you can also create a simple <strong>CNAME</strong> from{' '}
                                    <code className="ac-mono">{customLabel}</code> →{' '}
                                    <code className="ac-mono">{info.subdomain_fqdn}</code> if your wildcard subdomain already routes to your VPS!)
                                </>
                            )}
                            <br />
                            <strong>Note for NAT / Private VPS (no open port {joinPort}):</strong> If your VPS does not accept public
                            inbound TCP on port {joinPort}, either point the CNAME/SRV above to a free{' '}
                            <strong>playit.gg</strong> tunnel address or use the instant <strong>Direct TCP (bore.pub)</strong> tunnel below.
                        </div>
                    </div>
                )}
            </div>

            {/* 4. INSTANT DIRECT TCP TUNNEL (BORE.PUB — NAT BYPASS) */}
            <div className="ac-card" style={{ padding: 20 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12 }}>
                    <div style={{ maxWidth: 640 }}>
                        <h3 style={{ margin: 0, fontSize: 15, fontWeight: 700, display: 'flex', alignItems: 'center', gap: 8 }}>
                            <Radio size={15} style={{ color: '#4ade80' }} /> Instant Direct TCP Tunnel (NAT Bypass)
                        </h3>
                        <p style={{ margin: '4px 0 0', fontSize: 12.5, color: 'var(--ac-muted)' }}>
                            Works behind NAT/CGNAT with <strong>zero port forwarding</strong> for both <strong>Cracked</strong> and{' '}
                            <strong>Premium</strong> Java players via <code className="ac-mono">bore.pub</code>. Need a permanent free
                            NAT address? Run <code className="ac-mono">playit.gg</code> on the host and connect your custom domain above.
                        </p>
                    </div>
                    <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                        {info.bore_endpoint ? (
                            <>
                                <button
                                    type="button"
                                    className="ac-btn ac-btn-sm ac-mono"
                                    style={{ borderColor: 'rgba(52,211,153,0.5)', color: '#86efac' }}
                                    onClick={() => void handleCopy(info.bore_endpoint!, 'Direct TCP IP')}
                                >
                                    <Copy size={12} /> {info.bore_endpoint}
                                </button>
                                <button
                                    type="button"
                                    className="ac-btn ac-btn-sm ac-btn-danger"
                                    disabled={boreBusy}
                                    onClick={() => void stopBore()}
                                >
                                    Stop Tunnel
                                </button>
                            </>
                        ) : (
                            <button
                                type="button"
                                className="ac-btn ac-btn-sm ac-btn-primary"
                                disabled={boreBusy || info.node.offline}
                                onClick={() => void startBore()}
                            >
                                <Zap size={13} /> {boreBusy ? 'Starting…' : 'Start Direct TCP IP'}
                            </button>
                        )}
                    </div>
                </div>
            </div>

            {/* 5. COLLAPSIBLE CLOUDFLARE ZERO TRUST TUNNEL */}
            <div className="ac-card" style={{ padding: 18 }}>
                <button
                    type="button"
                    onClick={() => setCfOpen((v) => !v)}
                    style={{
                        width: '100%',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        background: 'transparent',
                        border: 'none',
                        color: 'var(--ac-text)',
                        padding: 0,
                        cursor: 'pointer',
                        fontSize: 14.5,
                        fontWeight: 700,
                    }}
                >
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                        <ShieldCheck size={15} style={{ color: '#fb923c' }} />
                        Cloudflare Zero Trust Tunnel (Advanced / Optional)
                        {info.cf_tunnel_active && (
                            <span className="ac-badge ac-badge-success" style={{ fontSize: 10 }}>ACTIVE</span>
                        )}
                    </span>
                    {cfOpen ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
                </button>
                {cfOpen && (
                    <div style={{ marginTop: 14, display: 'flex', flexDirection: 'column', gap: 10 }}>
                        <p style={{ margin: 0, fontSize: 12, color: 'var(--ac-muted)' }}>
                            For Cloudflare Spectrum or <code className="ac-mono">cloudflared access tcp</code> setups. Paste your
                            tunnel token (or full <code className="ac-mono">cloudflared service install ...</code> command) and public hostname.
                        </p>
                        <div className="ac-grid-2" style={{ gap: 10 }}>
                            <input
                                type="text"
                                className="ac-input ac-mono"
                                placeholder="Public hostname (e.g. mc.yourdomain.com)"
                                value={cfHostname}
                                onChange={(e) => setCfHostname(e.target.value)}
                            />
                            <input
                                type="password"
                                className="ac-input ac-mono"
                                placeholder="Cloudflare Tunnel Token (eyJ...)"
                                value={cfToken}
                                onChange={(e) => setCfToken(e.target.value)}
                            />
                        </div>
                        <div style={{ display: 'flex', gap: 8 }}>
                            <button
                                type="button"
                                className="ac-btn ac-btn-sm ac-btn-primary"
                                disabled={cfBusy || info.node.offline}
                                onClick={() => void saveCfTunnel()}
                            >
                                {cfBusy ? 'Connecting…' : 'Start Tunnel'}
                            </button>
                            {(info.cf_tunnel_active || info.cf_tunnel_hostname) && (
                                <button
                                    type="button"
                                    className="ac-btn ac-btn-sm ac-btn-danger"
                                    disabled={cfBusy}
                                    onClick={() => void removeCfTunnel()}
                                >
                                    Stop &amp; Remove
                                </button>
                            )}
                        </div>
                    </div>
                )}
            </div>

            {/* 6. PORT ALLOCATIONS */}
            <div className="ac-card" style={{ padding: 20 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12, gap: 10, flexWrap: 'wrap' }}>
                    <div>
                        <h3 style={{ margin: 0, fontSize: 15, fontWeight: 700 }}>Port Allocations</h3>
                        <p style={{ margin: '3px 0 0', fontSize: 12, color: 'var(--ac-muted)' }}>
                            Internal bind IP &amp; ports assigned to this server (extra ports are useful for Geyser/Bedrock UDP, Simple Voice Chat, or Dynmap/BlueMap).
                        </p>
                    </div>
                    <button
                        type="button"
                        className="ac-btn ac-btn-sm"
                        disabled={allocBusy}
                        onClick={() => void assignAllocation()}
                    >
                        <Plus size={13} /> Add Port
                    </button>
                </div>
                <div style={{ overflowX: 'auto' }}>
                    <table className="ac-table" style={{ width: '100%', fontSize: 12.5 }}>
                        <thead>
                            <tr>
                                <th>IP / Alias</th>
                                <th>Port</th>
                                <th>Role</th>
                                <th style={{ textAlign: 'right' }}>Actions</th>
                            </tr>
                        </thead>
                        <tbody>
                            {allocations.map((a) => (
                                <tr key={a.id}>
                                    <td className="ac-mono">{a.ip_alias || a.ip}</td>
                                    <td className="ac-mono"><strong>{a.port}</strong></td>
                                    <td>
                                        {a.is_default ? (
                                            <span className="ac-badge ac-badge-success" style={{ fontSize: 10 }}>
                                                <Star size={10} style={{ marginRight: 3 }} /> PRIMARY
                                            </span>
                                        ) : (
                                            <span className="ac-muted">Secondary</span>
                                        )}
                                    </td>
                                    <td style={{ textAlign: 'right' }}>
                                        {!a.is_default && (
                                            <div style={{ display: 'inline-flex', gap: 6 }}>
                                                <button
                                                    type="button"
                                                    className="ac-btn ac-btn-xs"
                                                    disabled={allocBusy}
                                                    onClick={() => void setPrimaryAllocation(a.id)}
                                                >
                                                    Make Primary
                                                </button>
                                                <button
                                                    type="button"
                                                    className="ac-btn ac-btn-xs ac-btn-danger"
                                                    disabled={allocBusy}
                                                    onClick={() => void deleteAllocation(a.id)}
                                                >
                                                    <Trash2 size={11} />
                                                </button>
                                            </div>
                                        )}
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            </div>

            {/* Optional non-destructive cleanup pill ONLY when a legacy connect*.jar file is found on disk */}
            {info.legacy_connect_jars.length > 0 && (
                <div
                    className="ac-card"
                    style={{
                        padding: '12px 16px',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        flexWrap: 'wrap',
                        gap: 10,
                        border: '1px dashed rgba(148,163,184,0.35)',
                        fontSize: 12,
                        color: 'var(--ac-muted)',
                    }}
                >
                    <span>
                        Legacy plugin file detected:{' '}
                        <code className="ac-mono" style={{ color: 'var(--ac-text)' }}>
                            {info.legacy_connect_jars.join(', ')}
                        </code>{' '}
                        (kept untouched to protect your data). Remove it if you no longer need it.
                    </span>
                    <button
                        type="button"
                        className="ac-btn ac-btn-xs ac-btn-danger"
                        disabled={cleaningLegacy}
                        onClick={() => void cleanupLegacyJar()}
                    >
                        <Trash2 size={11} /> {cleaningLegacy ? 'Removing…' : 'Remove Legacy JAR'}
                    </button>
                </div>
            )}
        </div>
    );
};

// Backwards-compatible named export alias
export const NetworkMinekubeTab = NetworkDomainsTab;
