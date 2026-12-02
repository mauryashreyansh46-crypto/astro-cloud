import React, { useEffect, useState } from 'react';
import {
    Shield,
    Users,
    Cpu,
    Server,
    Settings,
    Check,
    X,
    Plus,
    Copy,
    Trash2,
    ArrowLeft,
    UserPlus,
    Pause,
    Play,
    Sparkles,
} from 'lucide-react';
import { apiRequest } from '../api';
import { sfx } from '../soundEngine';

interface Props {
    onBack: () => void;
    onOpenServer: (identifier: string) => void;
}

type AdminTab = 'users' | 'nodes' | 'servers' | 'settings';

export const AdminView: React.FC<Props> = ({ onBack, onOpenServer }) => {
    const [tab, setTab] = useState<AdminTab>('users');
    const [overview, setOverview] = useState<any>(null);
    const [users, setUsers] = useState<any[]>([]);
    const [nodes, setNodes] = useState<any[]>([]);
    const [serversData, setServersData] = useState<any>(null);
    const [appName, setAppName] = useState('Astro Cloud');
    const [copiedText, setCopiedText] = useState<string | null>(null);
    const [toast, setToast] = useState<string | null>(null);

    // Add Node Form
    const [nodeName, setNodeName] = useState('');
    const [nodeFqdn, setNodeFqdn] = useState('');
    const [nodePort, setNodePort] = useState('8080');
    const [nodeScheme, setNodeScheme] = useState('http');
    const [nodePortsRange, setNodePortsRange] = useState('25565-25575');
    const [createdJoinCmd, setCreatedJoinCmd] = useState('');

    // Create Server Form
    const [srvName, setSrvName] = useState('');
    const [srvOwner, setSrvOwner] = useState('');
    const [srvNode, setSrvNode] = useState('1');
    const [srvEgg, setSrvEgg] = useState('');
    const [srvVersion, setSrvVersion] = useState('latest');
    const [srvMem, setSrvMem] = useState('2048');
    const [srvDisk, setSrvDisk] = useState('10240');

    const showToast = (msg: string) => {
        sfx.playSuccess();
        setToast(msg);
        setTimeout(() => setToast(null), 3500);
    };

    const loadAll = async () => {
        const [ov, us, nd, sr, st] = await Promise.all([
            apiRequest<any>('/api/admin/overview'),
            apiRequest<any>('/api/admin/users'),
            apiRequest<any>('/api/admin/nodes'),
            apiRequest<any>('/api/admin/servers'),
            apiRequest<any>('/api/admin/settings'),
        ]);
        setOverview(ov);
        setUsers(us.users || []);
        setNodes(nd.nodes || []);
        setServersData(sr);
        setAppName(st.settings?.['settings:app:name'] || 'Astro Cloud');
        if (!srvOwner && sr.users?.[0]) setSrvOwner(String(sr.users[0].id));
        if (!srvEgg && sr.eggs?.[0]) setSrvEgg(String(sr.eggs[0].id));
    };

    useEffect(() => {
        void loadAll();
    }, []);

    const copy = (label: string, text: string) => {
        sfx.playClick();
        navigator.clipboard?.writeText(text);
        setCopiedText(label);
        setTimeout(() => setCopiedText(null), 1600);
    };

    const pendingUsers = users.filter((u) => u.account_status === 'pending');

    return (
        <div className="ac-animate-in" style={{ display: 'grid', gap: 18 }}>
            {toast && (
                <div
                    className="ac-card"
                    style={{
                        position: 'fixed',
                        bottom: 22,
                        right: 22,
                        zIndex: 100,
                        padding: '12px 18px',
                        borderColor: '#10b981',
                        background: 'rgba(6, 78, 59, 0.92)',
                    }}
                >
                    {toast}
                </div>
            )}

            {/* Header */}
            <div className="ac-card" style={{ padding: '18px 22px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                    <button
                        type="button"
                        className="ac-btn"
                        onClick={() => {
                            sfx.playClick();
                            onBack();
                        }}
                    >
                        <ArrowLeft size={15} /> Dashboard
                    </button>
                    <div>
                        <div className="ac-display" style={{ fontSize: 20, fontWeight: 800, display: 'flex', alignItems: 'center', gap: 8 }}>
                            <Shield size={20} color="var(--ac-accent-2)" /> Astro Cloud Admin Center
                        </div>
                        <div style={{ fontSize: 12, color: 'var(--ac-muted)' }}>
                            Approve registrations, connect extra VPS nodes, and deploy multi-node servers.
                        </div>
                    </div>
                </div>

                <div style={{ display: 'flex', gap: 10 }}>
                    {overview?.stats && (
                        <>
                            <span className="ac-badge">{overview.stats.servers} Servers</span>
                            <span className="ac-badge">{overview.stats.nodes} Nodes</span>
                            {pendingUsers.length > 0 && (
                                <span className="ac-badge" style={{ borderColor: '#f59e0b', color: '#fbbf24' }}>
                                    {pendingUsers.length} Pending Approval
                                </span>
                            )}
                        </>
                    )}
                </div>
            </div>

            {/* Tabs */}
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                {[
                    { id: 'users', label: `Users & Approvals (${pendingUsers.length})`, icon: Users },
                    { id: 'nodes', label: `Multi-Node (${nodes.length})`, icon: Cpu },
                    { id: 'servers', label: 'Servers', icon: Server },
                    { id: 'settings', label: 'Panel Settings', icon: Settings },
                ].map((t) => (
                    <button
                        key={t.id}
                        type="button"
                        className={`ac-btn ${tab === t.id ? 'ac-btn-primary' : ''}`}
                        onClick={() => {
                            sfx.playClick();
                            setTab(t.id as AdminTab);
                        }}
                    >
                        <t.icon size={15} /> {t.label}
                    </button>
                ))}
            </div>

            {/* USERS & APPROVALS */}
            {tab === 'users' && (
                <div className="ac-card" style={{ padding: 20, display: 'grid', gap: 14 }}>
                    <h3 className="ac-display" style={{ margin: 0, fontSize: 17 }}>
                        User Accounts &amp; Registration Approvals
                    </h3>
                    <div style={{ display: 'grid', gap: 8 }}>
                        {users.map((u) => (
                            <div
                                key={u.id}
                                className="ac-glass"
                                style={{
                                    padding: '12px 14px',
                                    borderRadius: 12,
                                    display: 'flex',
                                    justifyContent: 'space-between',
                                    alignItems: 'center',
                                    flexWrap: 'wrap',
                                    gap: 10,
                                    borderColor: u.account_status === 'pending' ? 'rgba(245,158,11,0.55)' : undefined,
                                }}
                            >
                                <div>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                        <strong>{u.username}</strong>
                                        <span style={{ fontSize: 12, color: 'var(--ac-muted)' }}>({u.email})</span>
                                        {Boolean(u.root_admin) && <span className="ac-badge" style={{ borderColor: '#a855f7' }}>ADMIN</span>}
                                        <span
                                            className="ac-badge"
                                            style={{
                                                borderColor:
                                                    u.account_status === 'approved'
                                                        ? '#10b981'
                                                        : u.account_status === 'pending'
                                                        ? '#f59e0b'
                                                        : '#ef4444',
                                            }}
                                        >
                                            {u.account_status || 'approved'}
                                        </span>
                                    </div>
                                    <div style={{ fontSize: 11.5, color: 'var(--ac-muted)', marginTop: 2 }}>
                                        {u.name_first} {u.name_last} • Servers owned: {u.servers_count}
                                    </div>
                                </div>

                                <div style={{ display: 'flex', gap: 6 }}>
                                    {u.account_status !== 'approved' && (
                                        <button
                                            type="button"
                                            className="ac-btn ac-btn-success"
                                            onClick={async () => {
                                                await apiRequest(`/api/admin/users/${u.id}/approve`, { method: 'POST' });
                                                showToast(`Approved ${u.username}!`);
                                                void loadAll();
                                            }}
                                        >
                                            <Check size={14} /> Approve
                                        </button>
                                    )}
                                    {u.account_status === 'pending' && (
                                        <button
                                            type="button"
                                            className="ac-btn ac-btn-danger"
                                            onClick={async () => {
                                                await apiRequest(`/api/admin/users/${u.id}/reject`, { method: 'POST' });
                                                showToast(`Rejected ${u.username}`);
                                                void loadAll();
                                            }}
                                        >
                                            <X size={14} /> Reject
                                        </button>
                                    )}
                                    <button
                                        type="button"
                                        className="ac-btn"
                                        onClick={async () => {
                                            await apiRequest(`/api/admin/users/${u.id}/toggle-admin`, { method: 'POST' });
                                            void loadAll();
                                        }}
                                    >
                                        <UserPlus size={13} /> {u.root_admin ? 'Demote' : 'Make Admin'}
                                    </button>
                                </div>
                            </div>
                        ))}
                    </div>
                </div>
            )}

            {/* MULTI-NODE */}
            {tab === 'nodes' && (
                <div style={{ display: 'grid', gap: 16 }}>
                    <div className="ac-card" style={{ padding: 20, display: 'grid', gap: 12 }}>
                        <h3 className="ac-display" style={{ margin: 0, fontSize: 17 }}>
                            Add Extra Remote VPS Node (Astro-Node)
                        </h3>
                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 10 }}>
                            <input className="ac-input" placeholder="Node Name (e.g. EU-Free-VPS)" value={nodeName} onChange={(e) => setNodeName(e.target.value)} />
                            <input className="ac-input" placeholder="FQDN or IP (e.g. 1.2.3.4)" value={nodeFqdn} onChange={(e) => setNodeFqdn(e.target.value)} />
                            <select className="ac-select" value={nodeScheme} onChange={(e) => setNodeScheme(e.target.value)}>
                                <option value="http">http://</option>
                                <option value="https">https://</option>
                            </select>
                            <input className="ac-input" placeholder="Agent Port (8080)" value={nodePort} onChange={(e) => setNodePort(e.target.value)} />
                            <input className="ac-input" placeholder="MC Ports (25565-25575)" value={nodePortsRange} onChange={(e) => setNodePortsRange(e.target.value)} />
                        </div>
                        <div>
                            <button
                                type="button"
                                className="ac-btn ac-btn-primary"
                                onClick={async () => {
                                    const res = await apiRequest<any>('/api/admin/nodes', {
                                        method: 'POST',
                                        body: JSON.stringify({
                                            name: nodeName,
                                            fqdn: nodeFqdn,
                                            scheme: nodeScheme,
                                            daemonListen: Number(nodePort || 8080),
                                            ports_range: nodePortsRange,
                                        }),
                                    });
                                    setCreatedJoinCmd(res.joinCommand || '');
                                    setNodeName('');
                                    setNodeFqdn('');
                                    showToast('Remote Node created! Run the join command on your extra VPS.');
                                    void loadAll();
                                }}
                            >
                                <Plus size={15} /> Create Remote Node
                            </button>
                        </div>

                        {createdJoinCmd && (
                            <div className="ac-glass" style={{ padding: 12, borderRadius: 10 }}>
                                <div style={{ fontSize: 12, fontWeight: 700, marginBottom: 6 }}>Run on Extra VPS:</div>
                                <div className="ac-mono" style={{ fontSize: 11.5, wordBreak: 'break-all', color: 'var(--ac-accent-2)' }}>
                                    {createdJoinCmd}
                                </div>
                                <button type="button" className="ac-btn" style={{ marginTop: 8 }} onClick={() => copy('new-node', createdJoinCmd)}>
                                    {copiedText === 'new-node' ? <Check size={13} /> : <Copy size={13} />} Copy Command
                                </button>
                            </div>
                        )}
                    </div>

                    <div className="ac-card" style={{ padding: 20, display: 'grid', gap: 10 }}>
                        <h3 className="ac-display" style={{ margin: 0, fontSize: 17 }}>
                            Connected Nodes
                        </h3>
                        {nodes.map((n) => (
                            <div key={n.id} className="ac-glass" style={{ padding: 14, borderRadius: 12, display: 'grid', gap: 8 }}>
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                                    <div>
                                        <span style={{ fontWeight: 700, fontSize: 15 }}>{n.name}</span>
                                        <span className="ac-mono" style={{ fontSize: 12, color: 'var(--ac-muted)', marginLeft: 10 }}>
                                            {n.scheme}://{n.fqdn}:{n.daemonListen}
                                        </span>
                                    </div>
                                    <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                                        <span className="ac-badge" style={{ borderColor: n.online ? '#10b981' : '#f59e0b' }}>
                                            {n.online ? 'ONLINE' : 'AWAITING AGENT'}
                                        </span>
                                        <span className="ac-badge">{n.servers_count} servers</span>
                                        {n.id !== 1 && (
                                            <button
                                                type="button"
                                                className="ac-btn ac-btn-danger"
                                                style={{ padding: '4px 8px' }}
                                                onClick={async () => {
                                                    await apiRequest(`/api/admin/nodes/${n.id}`, { method: 'DELETE' });
                                                    void loadAll();
                                                }}
                                            >
                                                <Trash2 size={13} />
                                            </button>
                                        )}
                                    </div>
                                </div>
                                {n.joinCommand && (
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                                        <code className="ac-mono" style={{ fontSize: 11, color: 'var(--ac-muted)', wordBreak: 'break-all' }}>
                                            {n.joinCommand}
                                        </code>
                                        <button type="button" className="ac-btn" style={{ padding: '4px 9px', fontSize: 11 }} onClick={() => copy(`node-${n.id}`, n.joinCommand)}>
                                            {copiedText === `node-${n.id}` ? <Check size={12} /> : <Copy size={12} />} Copy Agent Cmd
                                        </button>
                                    </div>
                                )}
                            </div>
                        ))}
                    </div>
                </div>
            )}

            {/* SERVERS */}
            {tab === 'servers' && serversData && (
                <div style={{ display: 'grid', gap: 16 }}>
                    <div className="ac-card" style={{ padding: 20, display: 'grid', gap: 12 }}>
                        <h3 className="ac-display" style={{ margin: 0, fontSize: 17 }}>
                            Deploy New Server
                        </h3>
                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 10 }}>
                            <input className="ac-input" placeholder="Server Name" value={srvName} onChange={(e) => setSrvName(e.target.value)} />
                            <select className="ac-select" value={srvOwner} onChange={(e) => setSrvOwner(e.target.value)}>
                                {(serversData.users || []).map((u: any) => (
                                    <option key={u.id} value={u.id}>Owner: {u.username}</option>
                                ))}
                            </select>
                            <select className="ac-select" value={srvNode} onChange={(e) => setSrvNode(e.target.value)}>
                                {(serversData.nodes || []).map((n: any) => (
                                    <option key={n.id} value={n.id}>Node: {n.name}</option>
                                ))}
                            </select>
                            <select className="ac-select" value={srvEgg} onChange={(e) => setSrvEgg(e.target.value)}>
                                {(serversData.eggs || []).map((e: any) => (
                                    <option key={e.id} value={e.id}>Software: {e.name}</option>
                                ))}
                            </select>
                            <input className="ac-input" placeholder="MC Version (latest)" value={srvVersion} onChange={(e) => setSrvVersion(e.target.value)} />
                            <input className="ac-input" placeholder="RAM MB (0=Unlimited)" value={srvMem} onChange={(e) => setSrvMem(e.target.value)} />
                            <input className="ac-input" placeholder="Disk MB (0=Unlimited)" value={srvDisk} onChange={(e) => setSrvDisk(e.target.value)} />
                        </div>
                        <div>
                            <button
                                type="button"
                                className="ac-btn ac-btn-primary"
                                onClick={async () => {
                                    await apiRequest('/api/admin/servers', {
                                        method: 'POST',
                                        body: JSON.stringify({
                                            name: srvName,
                                            owner_id: Number(srvOwner),
                                            node_id: Number(srvNode),
                                            egg_id: Number(srvEgg),
                                            minecraft_version: srvVersion || 'latest',
                                            memory: Number(srvMem || 0),
                                            disk: Number(srvDisk || 0),
                                        }),
                                    });
                                    setSrvName('');
                                    showToast('Server deployed!');
                                    void loadAll();
                                }}
                            >
                                <Sparkles size={15} /> Create Server
                            </button>
                        </div>
                    </div>

                    <div className="ac-card" style={{ padding: 20, display: 'grid', gap: 8 }}>
                        {(serversData.servers || []).map((s: any) => (
                            <div key={s.id} className="ac-glass" style={{ padding: 12, borderRadius: 10, display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                                <div>
                                    <strong>{s.name}</strong> <span className="ac-mono" style={{ fontSize: 11.5, color: 'var(--ac-muted)' }}>({s.uuidShort} • {s.node_name} • {s.egg_name})</span>
                                    <div style={{ fontSize: 11.5, color: 'var(--ac-muted)' }}>Owner: {s.owner_username} • {s.ip}:{s.port}</div>
                                </div>
                                <div style={{ display: 'flex', gap: 6 }}>
                                    <button type="button" className="ac-btn" onClick={() => onOpenServer(s.uuidShort)}>Open</button>
                                    <button
                                        type="button"
                                        className="ac-btn"
                                        onClick={async () => {
                                            await apiRequest(`/api/admin/servers/${s.id}/suspend`, { method: 'POST' });
                                            void loadAll();
                                        }}
                                    >
                                        {s.status === 'suspended' ? <Play size={13} /> : <Pause size={13} />}
                                    </button>
                                    <button
                                        type="button"
                                        className="ac-btn ac-btn-danger"
                                        onClick={async () => {
                                            await apiRequest(`/api/admin/servers/${s.id}`, { method: 'DELETE' });
                                            void loadAll();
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

            {/* SETTINGS */}
            {tab === 'settings' && (
                <div className="ac-card" style={{ padding: 22, display: 'grid', gap: 14, maxWidth: 520 }}>
                    <h3 className="ac-display" style={{ margin: 0, fontSize: 17 }}>
                        Panel Branding
                    </h3>
                    <input className="ac-input" value={appName} onChange={(e) => setAppName(e.target.value)} />
                    <button
                        type="button"
                        className="ac-btn ac-btn-primary"
                        onClick={async () => {
                            await apiRequest('/api/admin/settings', {
                                method: 'PUT',
                                body: JSON.stringify({ appName }),
                            });
                            showToast('Panel name updated! Refresh to see in title.');
                        }}
                    >
                        Save Settings
                    </button>
                </div>
            )}
        </div>
    );
};
