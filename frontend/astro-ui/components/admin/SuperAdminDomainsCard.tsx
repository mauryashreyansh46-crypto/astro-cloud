import React, { useCallback, useEffect, useState } from 'react';
import {
    AlertTriangle,
    CheckCircle2,
    ChevronDown,
    ChevronUp,
    Copy,
    Globe2,
    KeyRound,
    Lock,
    Pencil,
    Plus,
    RefreshCw,
    Search,
    ShieldCheck,
    Sparkles,
    Trash2,
} from 'lucide-react';
import { apiRequest, copyToClipboard } from '../../api';
import { useToast } from '../Toast';

interface DnsRecordSpec {
    purpose: 'wildcard' | 'root' | 'verify';
    required: boolean;
    type: 'A' | 'CNAME' | 'TXT';
    name: string;
    fqdn: string;
    value: string;
    ttl: string;
    proxy: string;
    description: string;
}

interface PlayDomainItem {
    id: number;
    domain: string;
    label: string | null;
    target_host: string;
    verify_token?: string;
    status: 'pending' | 'dns_warning' | 'verified';
    is_active: boolean;
    txt_verified: boolean;
    wildcard_verified: boolean;
    last_checked_at: string | null;
    last_check_summary: string | null;
    dns_records: DnsRecordSpec[];
}

interface VerifyPayload {
    status: 'pending' | 'dns_warning' | 'verified';
    txt_verified: boolean;
    wildcard_verified: boolean;
    root_verified: boolean;
    target_matched: boolean;
    cloudflare_proxied: boolean;
    records: {
        txt: string[];
        wildcard_a: string[];
        wildcard_cname: string[];
        root_a: string[];
        root_cname: string[];
    };
    summary: string;
    hints: string[];
}

interface Props {
    isSuperAdmin: boolean;
    defaultTargetHost?: string;
    onActiveDomainChanged?: (domain: string, targetHost: string) => void;
}

export const SuperAdminDomainsCard: React.FC<Props> = ({
    isSuperAdmin,
    defaultTargetHost = '',
    onActiveDomainChanged,
}) => {
    const toast = useToast();
    const [loading, setLoading] = useState(true);
    const [domains, setDomains] = useState<PlayDomainItem[]>([]);
    const [activeDomain, setActiveDomain] = useState<string | null>(null);
    const [activeTargetHost, setActiveTargetHost] = useState<string | null>(null);
    const [previousDomain, setPreviousDomain] = useState<string | null>(null);
    const [stats, setStats] = useState({ totalServers: 0, customDomainServers: 0 });
    const [serverAllowsEdit, setServerAllowsEdit] = useState(isSuperAdmin);

    // Add new domain form
    const [newDomain, setNewDomain] = useState('');
    const [newTarget, setNewTarget] = useState('');
    const [newLabel, setNewLabel] = useState('');
    const [adding, setAdding] = useState(false);

    // Expanded DNS setup drawer & verify states
    const [expandedId, setExpandedId] = useState<number | null>(null);
    const [verifyingId, setVerifyingId] = useState<number | null>(null);
    const [verifyById, setVerifyById] = useState<Record<number, VerifyPayload>>({});
    const [activatingId, setActivatingId] = useState<number | null>(null);
    const [deletingId, setDeletingId] = useState<number | null>(null);
    const [confirmModal, setConfirmModal] = useState<
        | { kind: 'activate'; domain: PlayDomainItem }
        | { kind: 'delete'; domain: PlayDomainItem }
        | null
    >(null);

    // Inline target IP/label edit
    const [editingId, setEditingId] = useState<number | null>(null);
    const [editTarget, setEditTarget] = useState('');
    const [editLabel, setEditLabel] = useState('');
    const [savingEdit, setSavingEdit] = useState(false);

    // Last switch feedback banner
    const [lastSwitchBanner, setLastSwitchBanner] = useState<{
        from: string | null;
        to: string;
        totalServers: number;
        updatedCustomDomains: number;
    } | null>(null);

    const loadDomains = useCallback(async () => {
        try {
            const res = await apiRequest<any>('/api/admin/domains');
            setDomains(res?.domains || []);
            setActiveDomain(res?.activeDomain || null);
            setActiveTargetHost(res?.activeTargetHost || null);
            setPreviousDomain(res?.previousDomain || null);
            setStats(res?.stats || { totalServers: 0, customDomainServers: 0 });
            setServerAllowsEdit(Boolean(res?.isSuperAdmin));
        } catch (err: any) {
            toast.error(err?.message || 'Failed to load play domains.');
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        void loadDomains();
    }, [loadDomains]);

    const canEdit = isSuperAdmin && serverAllowsEdit;

    const doCopy = async (val: string, label: string) => {
        const ok = await copyToClipboard(val);
        if (ok) toast.success(`Copied ${label}: ${val}`);
        else toast.error('Copy failed — select manually.');
    };

    const handleAddDomain = async () => {
        const cleaned = newDomain.trim();
        if (!cleaned) {
            toast.error('Enter a domain name first (e.g. myhost.gg or play.yourdomain.com).');
            return;
        }
        setAdding(true);
        try {
            const res = await apiRequest<any>('/api/admin/domains', {
                method: 'POST',
                body: JSON.stringify({
                    domain: cleaned,
                    targetHost: (newTarget.trim() || defaultTargetHost || activeTargetHost || '').trim(),
                    label: newLabel.trim() || undefined,
                }),
            });
            setNewDomain('');
            setNewTarget('');
            setNewLabel('');
            if (res?.domain?.id) setExpandedId(Number(res.domain.id));
            toast.success(`Added ${res?.domain?.domain}! Copy the DNS records below to connect it.`);
            await loadDomains();
        } catch (err: any) {
            toast.error(err?.message || 'Could not add domain.');
        } finally {
            setAdding(false);
        }
    };

    const handleVerify = async (id: number) => {
        setVerifyingId(id);
        setExpandedId(id);
        try {
            const res = await apiRequest<any>(`/api/admin/domains/${id}/verify`, { method: 'POST' });
            setVerifyById((prev) => ({ ...prev, [id]: res }));
            if (res?.status === 'verified') {
                toast.success(`Verified! ${res?.domain?.domain} DNS is connected and ready.`);
            } else if (res?.status === 'dns_warning') {
                toast.info(res?.summary || 'DNS warning — check details below.');
            } else {
                toast.error(res?.summary || 'DNS records not found yet.');
            }
            await loadDomains();
        } catch (err: any) {
            toast.error(err?.message || 'DNS check failed.');
        } finally {
            setVerifyingId(null);
        }
    };

    const handleActivate = (d: PlayDomainItem) => {
        if (d.is_active) return;
        setConfirmModal({ kind: 'activate', domain: d });
    };

    const executeActivate = async (d: PlayDomainItem) => {
        setConfirmModal(null);
        setActivatingId(d.id);
        try {
            const res = await apiRequest<any>(`/api/admin/domains/${d.id}/activate`, { method: 'POST' });
            setLastSwitchBanner({
                from: res?.previousDomain || null,
                to: res?.domain?.domain || d.domain,
                totalServers: Number(res?.totalServers || 0),
                updatedCustomDomains: Number(res?.updatedCustomDomains || 0),
            });
            onActiveDomainChanged?.(
                res?.domain?.domain || d.domain,
                res?.domain?.target_host || activeTargetHost || ''
            );
            toast.success(
                `Switched active domain to ${d.domain}! Auto-updated ${res?.updatedCustomDomains || 0} custom domain target(s).`
            );
            await loadDomains();
        } catch (err: any) {
            toast.error(err?.message || 'Failed to switch active domain.');
        } finally {
            setActivatingId(null);
        }
    };

    const handleSaveEdit = async (id: number) => {
        setSavingEdit(true);
        try {
            const res = await apiRequest<any>(`/api/admin/domains/${id}`, {
                method: 'PATCH',
                body: JSON.stringify({
                    targetHost: editTarget.trim(),
                    label: editLabel.trim(),
                }),
            });
            setEditingId(null);
            if (res?.domain?.is_active) {
                onActiveDomainChanged?.(res.domain.domain, res.domain.target_host || '');
            }
            toast.success(
                res?.syncedCustomDomains > 0
                    ? `Target updated! Auto-synced ${res.syncedCustomDomains} custom domain target(s).`
                    : 'Domain target & label saved.'
            );
            await loadDomains();
        } catch (err: any) {
            toast.error(err?.message || 'Failed to update domain.');
        } finally {
            setSavingEdit(false);
        }
    };

    const handleDelete = (d: PlayDomainItem) => {
        if (d.is_active) {
            toast.error('Switch another domain to Active before deleting this one.');
            return;
        }
        setConfirmModal({ kind: 'delete', domain: d });
    };

    const executeDelete = async (d: PlayDomainItem) => {
        setConfirmModal(null);
        setDeletingId(d.id);
        try {
            await apiRequest(`/api/admin/domains/${d.id}`, { method: 'DELETE' });
            toast.success(`Removed ${d.domain}.`);
            await loadDomains();
        } catch (err: any) {
            toast.error(err?.message || 'Failed to delete domain.');
        } finally {
            setDeletingId(null);
        }
    };

    return (
        <div
            className="ac-card ac-card-pad"
            style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 14,
                border: '1px solid rgba(251, 191, 36, 0.30)',
                background: 'linear-gradient(180deg, rgba(251, 191, 36, 0.045), rgba(15, 23, 42, 0.18))',
            }}
        >
            {/* Header */}
            <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
                <div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        <h2 className="ac-h2" style={{ margin: 0, display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                            <Globe2 size={17} style={{ color: '#34d399' }} /> Play Domains &amp; Instant Domain Switcher
                        </h2>
                        <span
                            className="ac-badge"
                            style={{
                                fontSize: 10,
                                fontWeight: 800,
                                letterSpacing: '0.05em',
                                background: 'rgba(251, 191, 36, 0.16)',
                                border: '1px solid rgba(251, 191, 36, 0.45)',
                                color: '#fde68a',
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 4,
                            }}
                        >
                            <ShieldCheck size={11} /> SUPER ADMIN ONLY
                        </span>
                    </div>
                    <p style={{ margin: '4px 0 0', fontSize: 12.5, color: 'var(--ac-muted)', lineHeight: 1.5 }}>
                        Connect multiple domains with auto-generated DNS verification records and switch the panel&apos;s active
                        join domain (e.g. <code className="ac-mono">pinehut.dpdns.org</code> ↔{' '}
                        <code className="ac-mono">yournewdomain.gg</code>) anytime with 1 click. All server subdomains{' '}
                        <strong>and user custom domain targets</strong> update automatically!
                    </p>
                </div>
                <button
                    type="button"
                    className="ac-btn ac-btn-xs"
                    onClick={() => void loadDomains()}
                    title="Refresh domain list"
                >
                    <RefreshCw size={12} /> Refresh
                </button>
            </div>

            {/* Live Active Summary Strip */}
            <div
                style={{
                    display: 'flex',
                    flexWrap: 'wrap',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 10,
                    padding: '10px 14px',
                    borderRadius: 10,
                    background: 'rgba(16, 185, 129, 0.09)',
                    border: '1px solid rgba(52, 211, 153, 0.30)',
                    fontSize: 12.5,
                }}
            >
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <span className="ac-badge ac-badge-running" style={{ fontSize: 10 }}>ACTIVE</span>
                    <code className="ac-mono" style={{ fontSize: 14, fontWeight: 700, color: '#a7f3d0' }}>
                        *.{activeDomain || 'not-set'}
                    </code>
                    {activeTargetHost && (
                        <span className="ac-mono" style={{ fontSize: 11.5, color: 'var(--ac-muted)' }}>
                            → {activeTargetHost}
                        </span>
                    )}
                    {previousDomain && previousDomain !== activeDomain && (
                        <span style={{ fontSize: 11, color: 'var(--ac-muted)' }}>
                            (switched from <code className="ac-mono">{previousDomain}</code>)
                        </span>
                    )}
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 11.5, color: 'var(--ac-muted)' }}>
                    <span>
                        <strong style={{ color: 'var(--ac-text)' }}>{stats.totalServers}</strong> server(s)
                    </span>
                    <span>•</span>
                    <span>
                        <strong style={{ color: '#6ee7b7' }}>{stats.customDomainServers}</strong> custom domain(s) auto-linked
                    </span>
                </div>
            </div>

            {lastSwitchBanner && (
                <div
                    style={{
                        padding: '10px 14px',
                        borderRadius: 10,
                        background: 'rgba(59, 130, 246, 0.12)',
                        border: '1px solid rgba(96, 165, 250, 0.4)',
                        fontSize: 12.5,
                        color: '#dbeafe',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 10,
                        flexWrap: 'wrap',
                    }}
                >
                    <span>
                        <Sparkles size={13} style={{ display: 'inline', marginRight: 6, color: '#93c5fd' }} />
                        Switched {lastSwitchBanner.from ? <>from <code className="ac-mono">{lastSwitchBanner.from}</code> </> : null}
                        to <strong className="ac-mono">{lastSwitchBanner.to}</strong> — updated{' '}
                        <strong>{lastSwitchBanner.totalServers}</strong> server subdomain(s) &amp; auto-synced{' '}
                        <strong>{lastSwitchBanner.updatedCustomDomains}</strong> custom domain target(s). Old saved domains stay
                        routable in the MC router for zero downtime!
                    </span>
                    <button type="button" className="ac-btn ac-btn-xs" onClick={() => setLastSwitchBanner(null)}>
                        Dismiss
                    </button>
                </div>
            )}

            {/* Read-only lock notice for regular (non-Super) admins */}
            {!canEdit ? (
                <div
                    style={{
                        padding: '14px 16px',
                        borderRadius: 10,
                        background: 'rgba(15, 23, 42, 0.6)',
                        border: '1px dashed rgba(251, 191, 36, 0.4)',
                        display: 'flex',
                        alignItems: 'center',
                        gap: 10,
                        fontSize: 12.5,
                        color: '#fde68a',
                    }}
                >
                    <Lock size={16} style={{ flexShrink: 0 }} />
                    <span>
                        <strong>Locked to Super Admin:</strong> You are signed in as a standard Admin. Only the Protected Super
                        Admin can add new domains, view DNS verification tokens, update VPS target IPs, or switch the active
                        domain.
                    </span>
                </div>
            ) : (
                <>
                    {/* Connect New Domain / IP Form */}
                    <div
                        style={{
                            padding: 14,
                            borderRadius: 10,
                            background: 'rgba(15, 23, 42, 0.52)',
                            border: '1px solid var(--ac-border)',
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 10,
                        }}
                    >
                        <div style={{ fontWeight: 700, fontSize: 13, display: 'flex', alignItems: 'center', gap: 6 }}>
                            <Plus size={14} style={{ color: '#34d399' }} /> Connect a New Domain (auto-generates DNS records)
                        </div>
                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 8 }}>
                            <div>
                                <label className="ac-label">New Domain *</label>
                                <input
                                    className="ac-input ac-mono"
                                    placeholder="e.g. skyhost.gg"
                                    value={newDomain}
                                    onChange={(e) => setNewDomain(e.target.value)}
                                />
                            </div>
                            <div>
                                <label className="ac-label">VPS Target IP / Host</label>
                                <input
                                    className="ac-input ac-mono"
                                    placeholder={defaultTargetHost || activeTargetHost || 'e.g. 203.0.113.10'}
                                    value={newTarget}
                                    onChange={(e) => setNewTarget(e.target.value)}
                                />
                            </div>
                            <div>
                                <label className="ac-label">Nickname (optional)</label>
                                <input
                                    className="ac-input"
                                    placeholder="e.g. New Main Brand"
                                    value={newLabel}
                                    onChange={(e) => setNewLabel(e.target.value)}
                                />
                            </div>
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                            <button
                                type="button"
                                className="ac-btn ac-btn-primary ac-btn-sm"
                                disabled={adding || !newDomain.trim()}
                                onClick={() => void handleAddDomain()}
                            >
                                <KeyRound size={13} /> {adding ? 'Generating DNS…' : 'Generate DNS & Add Domain'}
                            </button>
                            <span style={{ fontSize: 11.5, color: 'var(--ac-muted)' }}>
                                Gives you a unique <code className="ac-mono">TXT</code> verify code + wildcard{' '}
                                <code className="ac-mono">*</code> DNS record to paste in Cloudflare / your registrar.
                            </span>
                        </div>
                    </div>

                    {/* Saved Domains List */}
                    {loading ? (
                        <div style={{ textAlign: 'center', padding: 18, color: 'var(--ac-muted)', fontSize: 12.5 }}>
                            Loading saved domains…
                        </div>
                    ) : domains.length === 0 ? (
                        <div style={{ textAlign: 'center', padding: 18, color: 'var(--ac-muted)', fontSize: 12.5 }}>
                            No play domains saved yet. Add your first domain above (e.g.{' '}
                            <code className="ac-mono">pinehut.dpdns.org</code>).
                        </div>
                    ) : (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                            {domains.map((d) => {
                                const isOpen = expandedId === d.id;
                                const vRes = verifyById[d.id];
                                const isEditing = editingId === d.id;
                                return (
                                    <div
                                        key={d.id}
                                        style={{
                                            borderRadius: 11,
                                            border: `1px solid ${
                                                d.is_active
                                                    ? 'rgba(52, 211, 153, 0.55)'
                                                    : d.status === 'verified'
                                                      ? 'rgba(96, 165, 250, 0.35)'
                                                      : 'var(--ac-border)'
                                            }`,
                                            background: d.is_active ? 'rgba(16, 185, 129, 0.06)' : 'rgba(15, 23, 42, 0.38)',
                                            overflow: 'hidden',
                                        }}
                                    >
                                        <div
                                            style={{
                                                padding: '12px 14px',
                                                display: 'flex',
                                                alignItems: 'center',
                                                justifyContent: 'space-between',
                                                gap: 10,
                                                flexWrap: 'wrap',
                                            }}
                                        >
                                            <div style={{ minWidth: 0, flex: '1 1 240px' }}>
                                                <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
                                                    <code className="ac-mono" style={{ fontSize: 14, fontWeight: 700, color: 'var(--ac-text)' }}>
                                                        {d.domain}
                                                    </code>
                                                    {d.is_active && (
                                                        <span className="ac-badge ac-badge-running" style={{ fontSize: 9.5 }}>
                                                            ACTIVE
                                                        </span>
                                                    )}
                                                    <span
                                                        className={`ac-badge ${
                                                            d.status === 'verified'
                                                                ? 'ac-badge-info'
                                                                : d.status === 'dns_warning'
                                                                  ? 'ac-badge-warn'
                                                                  : ''
                                                        }`}
                                                        style={{ fontSize: 9.5 }}
                                                    >
                                                        {d.status === 'verified'
                                                            ? 'VERIFIED'
                                                            : d.status === 'dns_warning'
                                                              ? 'DNS WARNING'
                                                              : 'PENDING DNS'}
                                                    </span>
                                                    {d.txt_verified && (
                                                        <span style={{ fontSize: 10.5, color: '#4ade80' }}>TXT ✓</span>
                                                    )}
                                                    {d.wildcard_verified && (
                                                        <span style={{ fontSize: 10.5, color: '#4ade80' }}>Wildcard * ✓</span>
                                                    )}
                                                </div>
                                                <div style={{ fontSize: 11.5, color: 'var(--ac-muted)', marginTop: 3, display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                                                    {d.label && <span>{d.label}</span>}
                                                    <span>
                                                        Target:{' '}
                                                        <code className="ac-mono" style={{ color: 'var(--ac-text)' }}>
                                                            {d.target_host || '(uses default VPS IP)'}
                                                        </code>
                                                    </span>
                                                    <span>
                                                        Preview: <code className="ac-mono">hellsmp.{d.domain}</code>
                                                    </span>
                                                </div>
                                            </div>

                                            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                                <button
                                                    type="button"
                                                    className="ac-btn ac-btn-xs"
                                                    onClick={() => setExpandedId(isOpen ? null : d.id)}
                                                >
                                                    DNS Setup {isOpen ? <ChevronUp size={11} /> : <ChevronDown size={11} />}
                                                </button>
                                                <button
                                                    type="button"
                                                    className="ac-btn ac-btn-xs"
                                                    disabled={verifyingId === d.id}
                                                    onClick={() => void handleVerify(d.id)}
                                                >
                                                    <Search size={11} /> {verifyingId === d.id ? 'Checking…' : 'Verify DNS'}
                                                </button>
                                                <button
                                                    type="button"
                                                    className="ac-btn ac-btn-xs"
                                                    onClick={() => {
                                                        if (isEditing) {
                                                            setEditingId(null);
                                                        } else {
                                                            setEditingId(d.id);
                                                            setEditTarget(d.target_host || '');
                                                            setEditLabel(d.label || '');
                                                        }
                                                    }}
                                                    title="Edit VPS target IP or label"
                                                >
                                                    <Pencil size={11} /> Edit IP
                                                </button>
                                                {!d.is_active && (
                                                    <>
                                                        <button
                                                            type="button"
                                                            className="ac-btn ac-btn-xs ac-btn-primary"
                                                            disabled={activatingId === d.id}
                                                            onClick={() => void handleActivate(d)}
                                                        >
                                                            {activatingId === d.id ? 'Switching…' : 'Set Active'}
                                                        </button>
                                                        <button
                                                            type="button"
                                                            className="ac-btn ac-btn-xs ac-btn-danger"
                                                            disabled={deletingId === d.id}
                                                            onClick={() => void handleDelete(d)}
                                                            title="Delete inactive domain"
                                                        >
                                                            <Trash2 size={11} />
                                                        </button>
                                                    </>
                                                )}
                                            </div>
                                        </div>

                                        {/* Inline Edit IP / Target Row */}
                                        {isEditing && (
                                            <div
                                                style={{
                                                    padding: '10px 14px',
                                                    borderTop: '1px solid var(--ac-border)',
                                                    background: 'rgba(15, 23, 42, 0.55)',
                                                    display: 'flex',
                                                    flexWrap: 'wrap',
                                                    gap: 8,
                                                    alignItems: 'flex-end',
                                                }}
                                            >
                                                <div style={{ flex: '1 1 200px' }}>
                                                    <label className="ac-label">New VPS Target IP / Host</label>
                                                    <input
                                                        className="ac-input ac-mono"
                                                        placeholder="e.g. 203.0.113.55"
                                                        value={editTarget}
                                                        onChange={(e) => setEditTarget(e.target.value)}
                                                    />
                                                </div>
                                                <div style={{ flex: '1 1 160px' }}>
                                                    <label className="ac-label">Nickname</label>
                                                    <input
                                                        className="ac-input"
                                                        placeholder="Main VPS"
                                                        value={editLabel}
                                                        onChange={(e) => setEditLabel(e.target.value)}
                                                    />
                                                </div>
                                                <button
                                                    type="button"
                                                    className="ac-btn ac-btn-sm ac-btn-primary"
                                                    disabled={savingEdit}
                                                    onClick={() => void handleSaveEdit(d.id)}
                                                >
                                                    {savingEdit ? 'Saving…' : d.is_active ? 'Save & Sync All Servers' : 'Save'}
                                                </button>
                                                <button type="button" className="ac-btn ac-btn-sm" onClick={() => setEditingId(null)}>
                                                    Cancel
                                                </button>
                                            </div>
                                        )}

                                        {/* Expandable DNS Instructions & Verification Code */}
                                        {isOpen && (
                                            <div
                                                style={{
                                                    padding: '12px 14px',
                                                    borderTop: '1px solid var(--ac-border)',
                                                    background: 'rgba(2, 6, 23, 0.45)',
                                                    display: 'flex',
                                                    flexDirection: 'column',
                                                    gap: 10,
                                                    fontSize: 12,
                                                }}
                                            >
                                                <div
                                                    style={{
                                                        padding: '8px 10px',
                                                        borderRadius: 8,
                                                        background: 'rgba(245, 158, 11, 0.10)',
                                                        border: '1px solid rgba(245, 158, 11, 0.30)',
                                                        color: '#fde68a',
                                                        fontSize: 11.5,
                                                    }}
                                                >
                                                    <strong>Paste these records into DNS for {d.domain}</strong> (Cloudflare /
                                                    GoDaddy / Namecheap / dpdns). On Cloudflare, keep Proxy{' '}
                                                    <strong>OFF — Grey Cloud ☁️ (DNS Only)</strong> for{' '}
                                                    <code className="ac-mono">*</code> and <code className="ac-mono">@</code>!
                                                </div>

                                                <div style={{ overflowX: 'auto' }}>
                                                    <table className="ac-table" style={{ width: '100%', fontSize: 11.5 }}>
                                                        <thead>
                                                            <tr>
                                                                <th>Type</th>
                                                                <th>Name / Host</th>
                                                                <th>Value / Target (click to copy)</th>
                                                                <th>Proxy</th>
                                                                <th>Purpose</th>
                                                            </tr>
                                                        </thead>
                                                        <tbody>
                                                            {d.dns_records.map((rec) => (
                                                                <tr key={rec.purpose}>
                                                                    <td>
                                                                        <span
                                                                            className={`ac-badge ${
                                                                                rec.type === 'TXT'
                                                                                    ? 'ac-badge-warn'
                                                                                    : rec.purpose === 'wildcard'
                                                                                      ? 'ac-badge-running'
                                                                                      : 'ac-badge-info'
                                                                            }`}
                                                                            style={{ fontSize: 10 }}
                                                                        >
                                                                            {rec.type}
                                                                        </span>
                                                                    </td>
                                                                    <td>
                                                                        <button
                                                                            type="button"
                                                                            className="ac-btn ac-btn-xs ac-mono"
                                                                            onClick={() => void doCopy(rec.name, `${rec.type} Name`)}
                                                                        >
                                                                            {rec.name} <Copy size={10} />
                                                                        </button>
                                                                    </td>
                                                                    <td>
                                                                        <button
                                                                            type="button"
                                                                            className="ac-btn ac-btn-xs ac-mono"
                                                                            style={{ maxWidth: 320, overflow: 'hidden', textOverflow: 'ellipsis' }}
                                                                            onClick={() => void doCopy(rec.value, `${rec.type} Value`)}
                                                                            title={rec.value}
                                                                        >
                                                                            {rec.value} <Copy size={10} />
                                                                        </button>
                                                                    </td>
                                                                    <td style={{ whiteSpace: 'nowrap', color: '#cbd5e1' }}>
                                                                        {rec.proxy}
                                                                    </td>
                                                                    <td className="ac-muted">
                                                                        {rec.required ? <strong>Required: </strong> : 'Optional: '}
                                                                        {rec.description}
                                                                    </td>
                                                                </tr>
                                                            ))}
                                                        </tbody>
                                                    </table>
                                                </div>

                                                {/* Verification summary */}
                                                {(vRes || d.last_check_summary) && (
                                                    <div
                                                        style={{
                                                            padding: '9px 12px',
                                                            borderRadius: 8,
                                                            background:
                                                                (vRes?.status || d.status) === 'verified'
                                                                    ? 'rgba(16, 185, 129, 0.12)'
                                                                    : (vRes?.status || d.status) === 'dns_warning'
                                                                      ? 'rgba(245, 158, 11, 0.12)'
                                                                      : 'rgba(148, 163, 184, 0.10)',
                                                            border: `1px solid ${
                                                                (vRes?.status || d.status) === 'verified'
                                                                    ? 'rgba(52, 211, 153, 0.4)'
                                                                    : (vRes?.status || d.status) === 'dns_warning'
                                                                      ? 'rgba(251, 191, 36, 0.4)'
                                                                      : 'var(--ac-border)'
                                                            }`,
                                                        }}
                                                    >
                                                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 700 }}>
                                                            {(vRes?.status || d.status) === 'verified' ? (
                                                                <CheckCircle2 size={14} style={{ color: '#4ade80' }} />
                                                            ) : (
                                                                <AlertTriangle size={14} style={{ color: '#fbbf24' }} />
                                                            )}
                                                            <span>{vRes?.summary || d.last_check_summary}</span>
                                                        </div>
                                                        {vRes?.hints && vRes.hints.length > 0 && (
                                                            <ul style={{ margin: '6px 0 0 18px', padding: 0, lineHeight: 1.5 }}>
                                                                {vRes.hints.map((h, i) => (
                                                                    <li key={i}>{h}</li>
                                                                ))}
                                                            </ul>
                                                        )}
                                                    </div>
                                                )}
                                            </div>
                                        )}
                                    </div>
                                );
                            })}
                        </div>
                    )}
                </>
            )}

            {confirmModal && (
                <div className="ac-modal-overlay" onClick={() => setConfirmModal(null)}>
                    <div className="ac-modal" style={{ maxWidth: 460 }} onClick={(e) => e.stopPropagation()}>
                        <div className="ac-panel-header">
                            <div style={{ fontWeight: 700, fontSize: 14.5 }}>
                                {confirmModal.kind === 'activate'
                                    ? `Switch Active Domain to ${confirmModal.domain.domain}?`
                                    : `Remove ${confirmModal.domain.domain}?`}
                            </div>
                        </div>
                        <div className="ac-modal-body" style={{ fontSize: 13, lineHeight: 1.55, display: 'flex', flexDirection: 'column', gap: 10 }}>
                            {confirmModal.kind === 'activate' ? (
                                <>
                                    <ul style={{ margin: '0 0 0 18px', padding: 0, display: 'flex', flexDirection: 'column', gap: 5 }}>
                                        <li>
                                            Every server subdomain switches immediately to{' '}
                                            <span className="ac-mono">*.{confirmModal.domain.domain}</span>.
                                        </li>
                                        <li>
                                            <strong>{stats.customDomainServers}</strong> user custom domain target(s) will be auto-synced to the new active domain/IP.
                                        </li>
                                        <li>
                                            Previous domains stay routable in the built-in MC router so active players are not cut off.
                                        </li>
                                    </ul>
                                    {confirmModal.domain.status !== 'verified' && (
                                        <div
                                            style={{
                                                padding: '8px 10px',
                                                borderRadius: 8,
                                                background: 'rgba(245,158,11,0.12)',
                                                border: '1px solid rgba(245,158,11,0.35)',
                                                color: '#fde68a',
                                                fontSize: 12,
                                            }}
                                        >
                                            DNS status is currently <strong>{confirmModal.domain.status.toUpperCase()}</strong>. You can still switch now while DNS propagates.
                                        </div>
                                    )}
                                </>
                            ) : (
                                <p style={{ margin: 0, color: 'var(--ac-muted)' }}>
                                    Remove <strong className="ac-mono" style={{ color: 'var(--ac-text)' }}>{confirmModal.domain.domain}</strong> from your saved domains list? Your active domain and server files will not be affected.
                                </p>
                            )}
                        </div>
                        <div className="ac-modal-footer">
                            <button type="button" className="ac-btn ac-btn-sm" onClick={() => setConfirmModal(null)}>
                                Cancel
                            </button>
                            {confirmModal.kind === 'activate' ? (
                                <button
                                    type="button"
                                    className="ac-btn ac-btn-primary ac-btn-sm"
                                    onClick={() => void executeActivate(confirmModal.domain)}
                                >
                                    Switch Active Domain
                                </button>
                            ) : (
                                <button
                                    type="button"
                                    className="ac-btn ac-btn-danger ac-btn-sm"
                                    onClick={() => void executeDelete(confirmModal.domain)}
                                >
                                    Remove Domain
                                </button>
                            )}
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
};
