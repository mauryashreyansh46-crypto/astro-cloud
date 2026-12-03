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
    MapPin,
    Key,
    Layers,
    Activity,
    Bot,
} from 'lucide-react';
import { apiRequest } from '../api';
import { sfx } from '../soundEngine';

interface Props {
    onBack: () => void;
    onOpenServer: (identifier: string) => void;
}

type AdminTab = 'overview' | 'users' | 'nodes' | 'servers' | 'locations' | 'nests' | 'bots' | 'settings';

export const AdminView: React.FC<Props> = ({ onBack, onOpenServer }) => {
    const [tab, setTab] = useState<AdminTab>('overview');
    const [overview, setOverview] = useState<any>(null);
    const [users, setUsers] = useState<any[]>([]);
    const [nodes, setNodes] = useState<any[]>([]);
    const [serversData, setServersData] = useState<any>(null);
    const [locations, setLocations] = useState<any[]>([]);
    const [eggs, setEggs] = useState<any[]>([]);
    const [apiKeys, setApiKeys] = useState<any[]>([]);
    const [bots, setBots] = useState<any[]>([]);
    const [botName, setBotName] = useState('');
    const [botToken, setBotToken] = useState('');
    const [botGuild, setBotGuild] = useState('');
    const [botPrefix, setBotPrefix] = useState('!');
    const [botPrimaryAdmin, setBotPrimaryAdmin] = useState('');
    const [editingBotId, setEditingBotId] = useState<number | null>(null);
    const [editBotPrefix, setEditBotPrefix] = useState('!');
    const [editBotCmds, setEditBotCmds] = useState<Record<string, string>>({});
    const [botCmds, setBotCmds] = useState<Record<string, string>>({
        help: 'help',
        servers: 'servers',
        info: 'info',
        manage: 'manage',
        power: 'power',
        create: 'mc-create',
        delete: 'mc-delete',
        suspend: 'suspend',
        unsuspend: 'unsuspend',
        admin_add: 'admin-add',
        announce: 'announce',
        panel: 'panel',
        dm_everyone: 'dm-everyone',
        edit_panel_link: 'editpanellink',
    });
    const [botPerms, setBotPerms] = useState<string[]>(['list_servers', 'server_info', 'power_control', 'create_server']);
    const [appName, setAppName] = useState('Astro Cloud');
    const [appLogo, setAppLogo] = useState('');
    const [copiedText, setCopiedText] = useState<string | null>(null);
    const [toast, setToast] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

    // Allocations modal/drawer per node
    const [allocNodeId, setAllocNodeId] = useState<number>(1);
    const [allocs, setAllocs] = useState<any[]>([]);
    const [allocIp, setAllocIp] = useState('0.0.0.0');
    const [allocAlias, setAllocAlias] = useState('');
    const [allocPorts, setAllocPorts] = useState('25576-25585');

    // Locations form
    const [locShort, setLocShort] = useState('');
    const [locLong, setLocLong] = useState('');

    // API Key form
    const [keyMemo, setKeyMemo] = useState('');
    const [newApiToken, setNewApiToken] = useState('');

    // Create User form
    const [uEmail, setUEmail] = useState('');
    const [uName, setUName] = useState('');
    const [uFirst, setUFirst] = useState('');
    const [uLast, setULast] = useState('');
    const [uPass, setUPass] = useState('');
    const [uAdmin, setUAdmin] = useState(false);

    // Add Node Form
    const [nodeName, setNodeName] = useState('');
    const [nodeFqdn, setNodeFqdn] = useState('');
    const [nodePort, setNodePort] = useState('8080');
    const [nodeScheme, setNodeScheme] = useState('http');
    const [nodePortsRange, setNodePortsRange] = useState('25565-25575');
    const [nodeTokenId, setNodeTokenId] = useState('');
    const [nodeTokenSecret, setNodeTokenSecret] = useState('');
    const [createdJoinCmd, setCreatedJoinCmd] = useState('');

    // Full Create Server Form
    const [srvName, setSrvName] = useState('');
    const [srvDesc, setSrvDesc] = useState('');
    const [srvOwner, setSrvOwner] = useState('');
    const [srvNode, setSrvNode] = useState('1');
    const [srvAlloc, setSrvAlloc] = useState('');
    const [srvEgg, setSrvEgg] = useState('');
    const [srvVersion, setSrvVersion] = useState('latest');
    const [srvMem, setSrvMem] = useState('2048');
    const [srvSwap, setSrvSwap] = useState('0');
    const [srvDisk, setSrvDisk] = useState('10240');
    const [srvCpu, setSrvCpu] = useState('0');
    const [srvIo, setSrvIo] = useState('500');
    const [srvDbLimit, setSrvDbLimit] = useState('0');
    const [srvAllocLimit, setSrvAllocLimit] = useState('2');
    const [srvBackupLimit, setSrvBackupLimit] = useState('5');
    const [srvJavaImg, setSrvJavaImg] = useState('java:auto');
    const [srvStartup, setSrvStartup] = useState('');
    const [srvSkipScripts, setSrvSkipScripts] = useState(false);
    const [srvStartDone, setSrvStartDone] = useState(true);

    const notify = (type: 'ok' | 'err', text: string) => {
        if (type === 'ok') sfx.playSuccess();
        else sfx.playError();
        setToast({ type, text });
        setTimeout(() => setToast(null), 4000);
    };

    const loadAll = async () => {
        try {
            const [ov, us, nd, sr, st, lc, ns, ak, bt] = await Promise.all([
                apiRequest<any>('/api/admin/overview'),
                apiRequest<any>('/api/admin/users'),
                apiRequest<any>('/api/admin/nodes'),
                apiRequest<any>('/api/admin/servers'),
                apiRequest<any>('/api/admin/settings'),
                apiRequest<any>('/api/admin/locations'),
                apiRequest<any>('/api/admin/nests'),
                apiRequest<any>('/api/admin/api-keys'),
                apiRequest<any>('/api/admin/bots'),
            ]);
            setOverview(ov);
            setUsers(us.users || []);
            setNodes(nd.nodes || []);
            setServersData(sr);
            setLocations(lc.locations || []);
            setEggs(ns.eggs || []);
            setApiKeys(ak.keys || []);
            setBots(bt.bots || []);
            setAppName(st.settings?.['settings:app:name'] || 'Astro Cloud');
            setAppLogo(st.settings?.['settings:app:logo'] || '');
            if (!srvOwner && sr.users?.[0]) setSrvOwner(String(sr.users[0].id));
            if (!srvEgg && sr.eggs?.[0]) setSrvEgg(String(sr.eggs[0].id));
        } catch (err: any) {
            notify('err', err.message || 'Failed to load admin data');
        }
    };

    const loadNodeAllocs = async (nodeId: number) => {
        setAllocNodeId(nodeId);
        const res = await apiRequest<any>(`/api/admin/nodes/${nodeId}/allocations`);
        setAllocs(res.allocations || []);
    };

    useEffect(() => {
        void loadAll();
        void loadNodeAllocs(1);
    }, []);

    const copy = (label: string, text: string) => {
        sfx.playClick();
        navigator.clipboard?.writeText(text);
        setCopiedText(label);
        setTimeout(() => setCopiedText(null), 1600);
    };

    const pendingUsers = users.filter((u) => u.account_status === 'pending');
    const nodeFreeAllocs = (serversData?.freeAllocations || []).filter((a: any) => String(a.node_id) === String(srvNode));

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
                        borderColor: toast.type === 'ok' ? '#10b981' : '#ef4444',
                        background: toast.type === 'ok' ? 'rgba(6, 78, 59, 0.94)' : 'rgba(127, 29, 29, 0.94)',
                    }}
                >
                    {toast.text}
                </div>
            )}

            {/* Header */}
            <div className="ac-card" style={{ padding: '18px 22px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                    <button type="button" className="ac-btn" onClick={() => { sfx.playClick(); onBack(); }}>
                        <ArrowLeft size={15} /> Dashboard
                    </button>
                    <div>
                        <div className="ac-display" style={{ fontSize: 20, fontWeight: 800, display: 'flex', alignItems: 'center', gap: 8 }}>
                            <Shield size={20} color="var(--ac-accent-2)" /> Astro Cloud Admin Center
                        </div>
                        <div style={{ fontSize: 12, color: 'var(--ac-muted)' }}>
                            Full Pterodactyl-grade administration: Approvals, Multi-Node, Allocations, Locations, Nests &amp; API Keys.
                        </div>
                    </div>
                </div>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    {overview?.stats && (
                        <>
                            <span className="ac-badge">{overview.stats.servers} Servers</span>
                            <span className="ac-badge">{overview.stats.nodes} Nodes</span>
                            <span className="ac-badge">{overview.stats.allocations} Ports</span>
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
                    { id: 'overview', label: 'Overview', icon: Activity },
                    { id: 'servers', label: 'Servers', icon: Server },
                    { id: 'nodes', label: `Nodes & Allocations (${nodes.length})`, icon: Cpu },
                    { id: 'users', label: `Users & Approvals (${pendingUsers.length})`, icon: Users },
                    { id: 'locations', label: 'Locations', icon: MapPin },
                    { id: 'nests', label: 'Nests & API Keys', icon: Layers },
                    { id: 'bots', label: `Bot Connect (${bots.length}/10)`, icon: Bot },
                    { id: 'settings', label: 'Settings', icon: Settings },
                ].map((t) => (
                    <button
                        key={t.id}
                        type="button"
                        className={`ac-btn ${tab === t.id ? 'ac-btn-primary' : ''}`}
                        onMouseEnter={() => sfx.playHover()}
                        onClick={() => { sfx.playClick(); setTab(t.id as AdminTab); }}
                    >
                        <t.icon size={15} /> {t.label}
                    </button>
                ))}
            </div>

            {/* OVERVIEW */}
            {tab === 'overview' && overview && (
                <div style={{ display: 'grid', gap: 16 }}>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 12 }}>
                        {[
                            { label: 'Total Servers', val: overview.stats.servers },
                            { label: 'Total Users', val: overview.stats.users },
                            { label: 'Pending Approvals', val: overview.stats.pendingUsers },
                            { label: 'Nodes', val: overview.stats.nodes },
                            { label: 'Port Allocations', val: overview.stats.allocations },
                            { label: 'Node.js', val: overview.nodeVersion },
                        ].map((c) => (
                            <div key={c.label} className="ac-card" style={{ padding: 16 }}>
                                <div style={{ fontSize: 11.5, color: 'var(--ac-muted)' }}>{c.label}</div>
                                <div className="ac-display" style={{ fontSize: 22, fontWeight: 800, marginTop: 4 }}>{c.val}</div>
                            </div>
                        ))}
                    </div>
                    <div className="ac-card" style={{ padding: 18 }}>
                        <h3 className="ac-display" style={{ margin: '0 0 10px', fontSize: 16 }}>Detected Java Runtimes</h3>
                        <div style={{ display: 'grid', gap: 6 }}>
                            {(overview.javaRuntimes || []).map((j: any, i: number) => (
                                <div key={i} className="ac-glass ac-mono" style={{ padding: '8px 12px', borderRadius: 8, fontSize: 12 }}>
                                    Java {j.majorVersion} ({j.rawVersion}) — {j.path}
                                </div>
                            ))}
                        </div>
                    </div>
                </div>
            )}

            {/* SERVERS (FULL CREATE FORM + LIST) */}
            {tab === 'servers' && serversData && (
                <div style={{ display: 'grid', gap: 16 }}>
                    <div className="ac-card" style={{ padding: 20, display: 'grid', gap: 14 }}>
                        <h3 className="ac-display" style={{ margin: 0, fontSize: 17 }}>Create New Server (Full Configuration)</h3>
                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: 10 }}>
                            <div>
                                <label style={{ fontSize: 11, color: 'var(--ac-muted)' }}>Server Name *</label>
                                <input className="ac-input" placeholder="My SMP" value={srvName} onChange={(e) => setSrvName(e.target.value)} />
                            </div>
                            <div>
                                <label style={{ fontSize: 11, color: 'var(--ac-muted)' }}>Description</label>
                                <input className="ac-input" placeholder="Optional description" value={srvDesc} onChange={(e) => setSrvDesc(e.target.value)} />
                            </div>
                            <div>
                                <label style={{ fontSize: 11, color: 'var(--ac-muted)' }}>Server Owner *</label>
                                <select className="ac-select" value={srvOwner} onChange={(e) => setSrvOwner(e.target.value)}>
                                    {(serversData.users || []).map((u: any) => (
                                        <option key={u.id} value={u.id}>{u.username} ({u.email})</option>
                                    ))}
                                </select>
                            </div>
                            <div>
                                <label style={{ fontSize: 11, color: 'var(--ac-muted)' }}>Node *</label>
                                <select className="ac-select" value={srvNode} onChange={(e) => { setSrvNode(e.target.value); setSrvAlloc(''); }}>
                                    {(serversData.nodes || []).map((n: any) => (
                                        <option key={n.id} value={n.id}>{n.name}</option>
                                    ))}
                                </select>
                            </div>
                            <div>
                                <label style={{ fontSize: 11, color: 'var(--ac-muted)' }}>Default Allocation</label>
                                <select className="ac-select" value={srvAlloc} onChange={(e) => setSrvAlloc(e.target.value)}>
                                    <option value="">Auto-Pick Free Port</option>
                                    {nodeFreeAllocs.map((a: any) => (
                                        <option key={a.id} value={a.id}>{a.ip}:{a.port}</option>
                                    ))}
                                </select>
                            </div>
                            <div>
                                <label style={{ fontSize: 11, color: 'var(--ac-muted)' }}>Software (Egg) *</label>
                                <select className="ac-select" value={srvEgg} onChange={(e) => setSrvEgg(e.target.value)}>
                                    {(serversData.eggs || []).map((e: any) => (
                                        <option key={e.id} value={e.id}>{e.name}</option>
                                    ))}
                                </select>
                            </div>
                            <div>
                                <label style={{ fontSize: 11, color: 'var(--ac-muted)' }}>Minecraft Version</label>
                                <input className="ac-input" value={srvVersion} onChange={(e) => setSrvVersion(e.target.value)} placeholder="latest or 1.21.4" />
                            </div>
                            <div>
                                <label style={{ fontSize: 11, color: 'var(--ac-muted)' }}>Memory (MiB, 0=Unlimited)</label>
                                <input className="ac-input" type="number" value={srvMem} onChange={(e) => setSrvMem(e.target.value)} />
                            </div>
                            <div>
                                <label style={{ fontSize: 11, color: 'var(--ac-muted)' }}>Swap (MiB)</label>
                                <input className="ac-input" type="number" value={srvSwap} onChange={(e) => setSrvSwap(e.target.value)} />
                            </div>
                            <div>
                                <label style={{ fontSize: 11, color: 'var(--ac-muted)' }}>Disk Space (MiB, 0=Unlimited)</label>
                                <input className="ac-input" type="number" value={srvDisk} onChange={(e) => setSrvDisk(e.target.value)} />
                            </div>
                            <div>
                                <label style={{ fontSize: 11, color: 'var(--ac-muted)' }}>CPU Limit (%, 0=Unlimited)</label>
                                <input className="ac-input" type="number" value={srvCpu} onChange={(e) => setSrvCpu(e.target.value)} />
                            </div>
                            <div>
                                <label style={{ fontSize: 11, color: 'var(--ac-muted)' }}>Block IO Weight</label>
                                <input className="ac-input" type="number" value={srvIo} onChange={(e) => setSrvIo(e.target.value)} />
                            </div>
                            <div>
                                <label style={{ fontSize: 11, color: 'var(--ac-muted)' }}>Database Limit</label>
                                <input className="ac-input" type="number" value={srvDbLimit} onChange={(e) => setSrvDbLimit(e.target.value)} />
                            </div>
                            <div>
                                <label style={{ fontSize: 11, color: 'var(--ac-muted)' }}>Allocation Limit</label>
                                <input className="ac-input" type="number" value={srvAllocLimit} onChange={(e) => setSrvAllocLimit(e.target.value)} />
                            </div>
                            <div>
                                <label style={{ fontSize: 11, color: 'var(--ac-muted)' }}>Backup Limit</label>
                                <input className="ac-input" type="number" value={srvBackupLimit} onChange={(e) => setSrvBackupLimit(e.target.value)} />
                            </div>
                            <div>
                                <label style={{ fontSize: 11, color: 'var(--ac-muted)' }}>Java Runtime</label>
                                <select className="ac-select" value={srvJavaImg} onChange={(e) => setSrvJavaImg(e.target.value)}>
                                    <option value="java:auto">Auto-Select Compatible</option>
                                    <option value="java:25">Java 25</option>
                                    <option value="java:21">Java 21</option>
                                    <option value="java:17">Java 17</option>
                                    <option value="java:8">Java 8</option>
                                </select>
                            </div>
                        </div>

                        <div>
                            <label style={{ fontSize: 11, color: 'var(--ac-muted)' }}>Custom Startup Command (optional)</label>
                            <input className="ac-input ac-mono" placeholder="Leave blank to use Egg default startup" value={srvStartup} onChange={(e) => setSrvStartup(e.target.value)} />
                        </div>

                        <div style={{ display: 'flex', gap: 18, flexWrap: 'wrap', fontSize: 13 }}>
                            <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                                <input type="checkbox" checked={srvStartDone} onChange={(e) => setSrvStartDone(e.target.checked)} /> Start Server when Installed
                            </label>
                            <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                                <input type="checkbox" checked={srvSkipScripts} onChange={(e) => setSrvSkipScripts(e.target.checked)} /> Skip Egg Install Script
                            </label>
                        </div>

                        <div>
                            <button
                                type="button"
                                className="ac-btn ac-btn-primary"
                                onClick={async () => {
                                    try {
                                        await apiRequest('/api/admin/servers', {
                                            method: 'POST',
                                            body: JSON.stringify({
                                                name: srvName,
                                                description: srvDesc,
                                                owner_id: Number(srvOwner),
                                                node_id: Number(srvNode),
                                                allocation_id: srvAlloc ? Number(srvAlloc) : undefined,
                                                egg_id: Number(srvEgg),
                                                minecraft_version: srvVersion || 'latest',
                                                memory: Number(srvMem || 0),
                                                swap: Number(srvSwap || 0),
                                                disk: Number(srvDisk || 0),
                                                cpu: Number(srvCpu || 0),
                                                io: Number(srvIo || 500),
                                                database_limit: Number(srvDbLimit || 0),
                                                allocation_limit: Number(srvAllocLimit || 2),
                                                backup_limit: Number(srvBackupLimit || 5),
                                                image: srvJavaImg,
                                                startup: srvStartup || undefined,
                                                skip_scripts: srvSkipScripts,
                                                start_on_completion: srvStartDone,
                                            }),
                                        });
                                        setSrvName('');
                                        notify('ok', 'Server created & installing!');
                                        void loadAll();
                                    } catch (err: any) {
                                        notify('err', err.message || 'Failed to create server');
                                    }
                                }}
                            >
                                <Sparkles size={15} /> Create Server
                            </button>
                        </div>
                    </div>

                    <div className="ac-card" style={{ padding: 20, display: 'grid', gap: 8 }}>
                        <h3 className="ac-display" style={{ margin: '0 0 6px', fontSize: 16 }}>All Servers</h3>
                        {(serversData.servers || []).map((s: any) => (
                            <div key={s.id} className="ac-glass" style={{ padding: 12, borderRadius: 10, display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                                <div>
                                    <strong>{s.name}</strong> <span className="ac-mono" style={{ fontSize: 11.5, color: 'var(--ac-muted)' }}>({s.uuidShort} • {s.node_name} • {s.egg_name})</span>
                                    <div style={{ fontSize: 11.5, color: 'var(--ac-muted)' }}>Owner: {s.owner_username} • {s.ip}:{s.port}</div>
                                </div>
                                <div style={{ display: 'flex', gap: 6 }}>
                                    <button type="button" className="ac-btn" onClick={() => onOpenServer(s.uuidShort)}>Open</button>
                                    <button type="button" className="ac-btn" onClick={async () => { await apiRequest(`/api/admin/servers/${s.id}/suspend`, { method: 'POST' }); void loadAll(); }}>
                                        {s.status === 'suspended' ? <Play size={13} /> : <Pause size={13} />}
                                    </button>
                                    <button type="button" className="ac-btn ac-btn-danger" onClick={async () => { await apiRequest(`/api/admin/servers/${s.id}`, { method: 'DELETE' }); void loadAll(); }}>
                                        <Trash2 size={13} />
                                    </button>
                                </div>
                            </div>
                        ))}
                    </div>
                </div>
            )}

            {/* NODES & ALLOCATIONS */}
            {tab === 'nodes' && (
                <div style={{ display: 'grid', gap: 16 }}>
                    <div className="ac-card" style={{ padding: 20, display: 'grid', gap: 12 }}>
                        <h3 className="ac-display" style={{ margin: 0, fontSize: 17 }}>Add Extra Remote VPS Node (Astro-Node)</h3>
                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))', gap: 10 }}>
                            <input className="ac-input" placeholder="Node Name" value={nodeName} onChange={(e) => setNodeName(e.target.value)} />
                            <input className="ac-input" placeholder="FQDN or IP" value={nodeFqdn} onChange={(e) => setNodeFqdn(e.target.value)} />
                            <select className="ac-select" value={nodeScheme} onChange={(e) => setNodeScheme(e.target.value)}>
                                <option value="http">http://</option>
                                <option value="https">https://</option>
                            </select>
                            <input className="ac-input" placeholder="Agent Port (8080)" value={nodePort} onChange={(e) => setNodePort(e.target.value)} />
                            <input className="ac-input" placeholder="MC Ports (25565-25575)" value={nodePortsRange} onChange={(e) => setNodePortsRange(e.target.value)} />
                            <input className="ac-input" placeholder="Token ID (optional)" value={nodeTokenId} onChange={(e) => setNodeTokenId(e.target.value)} />
                            <input className="ac-input" placeholder="Token Secret (optional)" value={nodeTokenSecret} onChange={(e) => setNodeTokenSecret(e.target.value)} />
                        </div>
                        <div>
                            <button
                                type="button"
                                className="ac-btn ac-btn-primary"
                                onClick={async () => {
                                    try {
                                        const res = await apiRequest<any>('/api/admin/nodes', {
                                            method: 'POST',
                                            body: JSON.stringify({
                                                name: nodeName,
                                                fqdn: nodeFqdn,
                                                scheme: nodeScheme,
                                                daemonListen: Number(nodePort || 8080),
                                                ports_range: nodePortsRange,
                                                daemon_token_id: nodeTokenId || undefined,
                                                daemon_token: nodeTokenSecret || undefined,
                                            }),
                                        });
                                        setCreatedJoinCmd(res.joinCommand || '');
                                        setNodeName('');
                                        setNodeFqdn('');
                                        notify('ok', 'Remote Node created!');
                                        void loadAll();
                                    } catch (err: any) {
                                        notify('err', err.message);
                                    }
                                }}
                            >
                                <Plus size={15} /> Create Remote Node
                            </button>
                        </div>
                        {createdJoinCmd && (
                            <div className="ac-glass" style={{ padding: 12, borderRadius: 10 }}>
                                <div className="ac-mono" style={{ fontSize: 11.5, wordBreak: 'break-all', color: 'var(--ac-accent-2)' }}>{createdJoinCmd}</div>
                                <button type="button" className="ac-btn" style={{ marginTop: 8 }} onClick={() => copy('new-node', createdJoinCmd)}>
                                    {copiedText === 'new-node' ? <Check size={13} /> : <Copy size={13} />} Copy Command
                                </button>
                            </div>
                        )}
                    </div>

                    <div className="ac-card" style={{ padding: 20, display: 'grid', gap: 10 }}>
                        <h3 className="ac-display" style={{ margin: 0, fontSize: 17 }}>Nodes</h3>
                        {nodes.map((n) => (
                            <div key={n.id} className="ac-glass" style={{ padding: 14, borderRadius: 12, display: 'grid', gap: 8 }}>
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                                    <div>
                                        <strong>{n.name}</strong>
                                        <span className="ac-mono" style={{ fontSize: 12, color: 'var(--ac-muted)', marginLeft: 10 }}>{n.scheme}://{n.fqdn}:{n.daemonListen}</span>
                                    </div>
                                    <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                                        <span className="ac-badge" style={{ borderColor: n.online ? '#10b981' : '#f59e0b' }}>{n.online ? 'ONLINE' : 'AWAITING'}</span>
                                        <button type="button" className="ac-btn" style={{ padding: '4px 9px', fontSize: 11.5 }} onClick={() => void loadNodeAllocs(n.id)}>Manage Ports</button>
                                        {n.id !== 1 && (
                                            <button
                                                type="button"
                                                className="ac-btn"
                                                style={{ padding: '4px 9px', fontSize: 11.5 }}
                                                onClick={async () => {
                                                    const nextIp = window.prompt('Enter new Node IP or FQDN:', n.fqdn || '');
                                                    if (!nextIp) return;
                                                    try {
                                                        await apiRequest(`/api/admin/nodes/${n.id}/fqdn`, {
                                                            method: 'PUT',
                                                            body: JSON.stringify({ fqdn: nextIp.trim(), scheme: n.scheme || 'http', daemonListen: n.daemonListen || 8080 }),
                                                        });
                                                        notify('ok', `Updated ${n.name} IP to ${nextIp.trim()}`);
                                                        void loadAll();
                                                    } catch (err: any) {
                                                        notify('err', err.message);
                                                    }
                                                }}
                                            >
                                                Edit IP
                                            </button>
                                        )}
                                        {n.id !== 1 && (
                                            <button type="button" className="ac-btn ac-btn-danger" style={{ padding: '4px 8px' }} onClick={async () => { await apiRequest(`/api/admin/nodes/${n.id}`, { method: 'DELETE' }); void loadAll(); }}>
                                                <Trash2 size={13} />
                                            </button>
                                        )}
                                    </div>
                                </div>
                                {n.joinCommand && (
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                                        <code className="ac-mono" style={{ fontSize: 11, color: 'var(--ac-muted)', wordBreak: 'break-all' }}>{n.joinCommand}</code>
                                        <button type="button" className="ac-btn" style={{ padding: '4px 9px', fontSize: 11 }} onClick={() => copy(`node-${n.id}`, n.joinCommand)}>
                                            {copiedText === `node-${n.id}` ? <Check size={12} /> : <Copy size={12} />} Copy
                                        </button>
                                    </div>
                                )}
                            </div>
                        ))}
                    </div>

                    {/* Port Allocations Manager */}
                    <div className="ac-card" style={{ padding: 20, display: 'grid', gap: 12 }}>
                        <h3 className="ac-display" style={{ margin: 0, fontSize: 17 }}>Port Allocations (Node #{allocNodeId})</h3>
                        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                            <input className="ac-input" style={{ maxWidth: 160 }} placeholder="IP (0.0.0.0)" value={allocIp} onChange={(e) => setAllocIp(e.target.value)} />
                            <input className="ac-input" style={{ maxWidth: 180 }} placeholder="IP Alias (optional)" value={allocAlias} onChange={(e) => setAllocAlias(e.target.value)} />
                            <input className="ac-input" style={{ maxWidth: 200 }} placeholder="Ports (e.g. 25576-25585)" value={allocPorts} onChange={(e) => setAllocPorts(e.target.value)} />
                            <button
                                type="button"
                                className="ac-btn ac-btn-primary"
                                onClick={async () => {
                                    const res = await apiRequest<any>(`/api/admin/nodes/${allocNodeId}/allocations`, {
                                        method: 'POST',
                                        body: JSON.stringify({ ip: allocIp, ip_alias: allocAlias || undefined, ports: allocPorts }),
                                    });
                                    notify('ok', `Added ${res.added} port(s)!`);
                                    void loadNodeAllocs(allocNodeId);
                                    void loadAll();
                                }}
                            >
                                <Plus size={14} /> Add Allocations
                            </button>
                        </div>
                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(210px, 1fr))', gap: 8 }}>
                            {allocs.map((a) => (
                                <div key={a.id} className="ac-glass" style={{ padding: '8px 11px', borderRadius: 9, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                    <div>
                                        <div className="ac-mono" style={{ fontSize: 12.5, fontWeight: 700 }}>{a.ip}:{a.port}</div>
                                        <div style={{ fontSize: 11, color: 'var(--ac-muted)' }}>{a.server_name || 'Unassigned'}</div>
                                    </div>
                                    {!a.server_id && (
                                        <button type="button" className="ac-btn ac-btn-danger" style={{ padding: '4px 7px' }} onClick={async () => { await apiRequest(`/api/admin/allocations/${a.id}`, { method: 'DELETE' }); void loadNodeAllocs(allocNodeId); }}>
                                            <Trash2 size={12} />
                                        </button>
                                    )}
                                </div>
                            ))}
                        </div>
                    </div>
                </div>
            )}

            {/* USERS & APPROVALS */}
            {tab === 'users' && (
                <div style={{ display: 'grid', gap: 16 }}>
                    <div className="ac-card" style={{ padding: 20, display: 'grid', gap: 12 }}>
                        <h3 className="ac-display" style={{ margin: 0, fontSize: 17 }}>Create User Account</h3>
                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 10 }}>
                            <input className="ac-input" placeholder="Username" value={uName} onChange={(e) => setUName(e.target.value)} />
                            <input className="ac-input" placeholder="Email" value={uEmail} onChange={(e) => setUEmail(e.target.value)} />
                            <input className="ac-input" placeholder="First Name" value={uFirst} onChange={(e) => setUFirst(e.target.value)} />
                            <input className="ac-input" placeholder="Last Name" value={uLast} onChange={(e) => setULast(e.target.value)} />
                            <input className="ac-input" type="password" placeholder="Password (8+ chars)" value={uPass} onChange={(e) => setUPass(e.target.value)} />
                        </div>
                        <div style={{ display: 'flex', gap: 14, alignItems: 'center' }}>
                            <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13 }}>
                                <input type="checkbox" checked={uAdmin} onChange={(e) => setUAdmin(e.target.checked)} /> Root Administrator
                            </label>
                            <button
                                type="button"
                                className="ac-btn ac-btn-primary"
                                onClick={async () => {
                                    try {
                                        await apiRequest('/api/admin/users', {
                                            method: 'POST',
                                            body: JSON.stringify({ username: uName, email: uEmail, name_first: uFirst, name_last: uLast, password: uPass, root_admin: uAdmin }),
                                        });
                                        setUName(''); setUEmail(''); setUFirst(''); setULast(''); setUPass('');
                                        notify('ok', 'User created!');
                                        void loadAll();
                                    } catch (err: any) {
                                        notify('err', err.message);
                                    }
                                }}
                            >
                                <UserPlus size={14} /> Create User
                            </button>
                        </div>
                    </div>

                    <div className="ac-card" style={{ padding: 20, display: 'grid', gap: 8 }}>
                        <h3 className="ac-display" style={{ margin: '0 0 6px', fontSize: 17 }}>Users &amp; Pending Approvals</h3>
                        {users.map((u) => (
                            <div key={u.id} className="ac-glass" style={{ padding: '12px 14px', borderRadius: 12, display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
                                <div>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                        <strong>{u.username}</strong>
                                        <span style={{ fontSize: 12, color: 'var(--ac-muted)' }}>({u.email})</span>
                                        {Boolean(u.super_admin) && (
                                            <span
                                                className="ac-badge"
                                                style={{
                                                    background: 'linear-gradient(135deg, #f59e0b, #ef4444)',
                                                    color: '#fff',
                                                    borderColor: '#fde047',
                                                }}
                                            >
                                                SUPER ADMIN
                                            </span>
                                        )}
                                        {Boolean(u.root_admin) && !u.super_admin && <span className="ac-badge" style={{ borderColor: '#a855f7' }}>ADMIN</span>}
                                        <span className="ac-badge" style={{ borderColor: u.account_status === 'approved' ? '#10b981' : '#f59e0b' }}>{u.account_status || 'approved'}</span>
                                    </div>
                                    <div style={{ fontSize: 11.5, color: 'var(--ac-muted)' }}>{u.name_first} {u.name_last} • Servers: {u.servers_count}</div>
                                </div>
                                <div style={{ display: 'flex', gap: 6 }}>
                                    {u.account_status !== 'approved' && (
                                        <button type="button" className="ac-btn ac-btn-success" onClick={async () => { await apiRequest(`/api/admin/users/${u.id}/approve`, { method: 'POST' }); notify('ok', `Approved ${u.username}`); void loadAll(); }}>
                                            <Check size={14} /> Approve
                                        </button>
                                    )}
                                    {u.account_status === 'pending' && (
                                        <button type="button" className="ac-btn ac-btn-danger" onClick={async () => { await apiRequest(`/api/admin/users/${u.id}/reject`, { method: 'POST' }); void loadAll(); }}>
                                            <X size={14} /> Reject
                                        </button>
                                    )}
                                    {!u.super_admin && (
                                        <button type="button" className="ac-btn" onClick={async () => { await apiRequest(`/api/admin/users/${u.id}/toggle-admin`, { method: 'POST' }); void loadAll(); }}>
                                            {u.root_admin ? 'Demote' : 'Make Admin'}
                                        </button>
                                    )}
                                </div>
                            </div>
                        ))}
                    </div>
                </div>
            )}

            {/* LOCATIONS */}
            {tab === 'locations' && (
                <div className="ac-card" style={{ padding: 20, display: 'grid', gap: 14 }}>
                    <h3 className="ac-display" style={{ margin: 0, fontSize: 17 }}>Locations</h3>
                    <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                        <input className="ac-input" style={{ maxWidth: 160 }} placeholder="Short (e.g. in-mum)" value={locShort} onChange={(e) => setLocShort(e.target.value)} />
                        <input className="ac-input" style={{ maxWidth: 320 }} placeholder="Description (e.g. India Mumbai Free VPS)" value={locLong} onChange={(e) => setLocLong(e.target.value)} />
                        <button type="button" className="ac-btn ac-btn-primary" onClick={async () => { await apiRequest('/api/admin/locations', { method: 'POST', body: JSON.stringify({ short: locShort, long: locLong }) }); setLocShort(''); setLocLong(''); notify('ok', 'Location created'); void loadAll(); }}>
                            <Plus size={14} /> Create Location
                        </button>
                    </div>
                    <div style={{ display: 'grid', gap: 8 }}>
                        {locations.map((l) => (
                            <div key={l.id} className="ac-glass" style={{ padding: 12, borderRadius: 10, display: 'flex', justifyContent: 'space-between' }}>
                                <div><strong>{l.short}</strong> — <span style={{ color: 'var(--ac-muted)' }}>{l.long}</span></div>
                                <span className="ac-badge">{l.nodes_count} Nodes</span>
                            </div>
                        ))}
                    </div>
                </div>
            )}

            {/* NESTS & API KEYS */}
            {tab === 'nests' && (
                <div style={{ display: 'grid', gap: 16 }}>
                    <div className="ac-card" style={{ padding: 20, display: 'grid', gap: 12 }}>
                        <h3 className="ac-display" style={{ margin: 0, fontSize: 17 }}>Application API Keys</h3>
                        <div style={{ display: 'flex', gap: 10 }}>
                            <input className="ac-input" style={{ maxWidth: 320 }} placeholder="Key Memo / Description" value={keyMemo} onChange={(e) => setKeyMemo(e.target.value)} />
                            <button type="button" className="ac-btn ac-btn-primary" onClick={async () => { const r = await apiRequest<any>('/api/admin/api-keys', { method: 'POST', body: JSON.stringify({ memo: keyMemo }) }); setNewApiToken(r.token); setKeyMemo(''); void loadAll(); }}>
                                <Key size={14} /> Generate API Key
                            </button>
                        </div>
                        {newApiToken && (
                            <div className="ac-glass ac-mono" style={{ padding: 12, borderRadius: 10, color: '#10b981', fontSize: 12, wordBreak: 'break-all' }}>
                                New Key (copy now): {newApiToken}
                            </div>
                        )}
                        <div style={{ display: 'grid', gap: 6 }}>
                            {apiKeys.map((k) => (
                                <div key={k.id} className="ac-glass" style={{ padding: 10, borderRadius: 9, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                    <div><span className="ac-mono">ptla_{k.identifier}...</span> — {k.memo}</div>
                                    <button type="button" className="ac-btn ac-btn-danger" style={{ padding: '4px 8px' }} onClick={async () => { await apiRequest(`/api/admin/api-keys/${k.id}`, { method: 'DELETE' }); void loadAll(); }}>
                                        <Trash2 size={12} />
                                    </button>
                                </div>
                            ))}
                        </div>
                    </div>

                    <div className="ac-card" style={{ padding: 20, display: 'grid', gap: 8 }}>
                        <h3 className="ac-display" style={{ margin: 0, fontSize: 17 }}>Installed Nests &amp; Eggs</h3>
                        {eggs.map((e) => (
                            <div key={e.id} className="ac-glass" style={{ padding: 10, borderRadius: 9, display: 'flex', justifyContent: 'space-between' }}>
                                <span><strong>{e.name}</strong> ({e.nest_name})</span>
                                <span className="ac-badge">{e.software_type}</span>
                            </div>
                        ))}
                    </div>
                </div>
            )}

            {/* BOT CONNECT (UP TO 10 DISCORD BOTS) */}
            {tab === 'bots' && (
                <div style={{ display: 'grid', gap: 16 }}>
                    {Boolean(window.PterodactylUser?.super_admin) ? (
                    <div className="ac-card" style={{ padding: 20, display: 'grid', gap: 12 }}>
                        <h3 className="ac-display" style={{ margin: 0, fontSize: 17 }}>
                            Bot Connect — Host Discord Deployer Bots ({bots.length}/10)
                        </h3>
                        <p style={{ margin: 0, fontSize: 12.5, color: 'var(--ac-muted)' }}>
                            1. Go to Discord Developer Portal → New Application → Bot → Enable <strong>MESSAGE CONTENT INTENT</strong> → Copy Token.
                            2. Paste Token below &amp; choose permissions. Users in Discord can run <code>{botPrefix}help</code>, <code>{botPrefix}servers</code>, <code>{botPrefix}info</code>, <code>{botPrefix}power</code>, <code>{botPrefix}create-server</code>!
                        </p>
                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: 10 }}>
                            <input className="ac-input" placeholder="Bot Name (e.g. AstroDeployer)" value={botName} onChange={(e) => setBotName(e.target.value)} />
                            <input className="ac-input" type="password" placeholder="Discord Bot Token" value={botToken} onChange={(e) => setBotToken(e.target.value)} />
                            <input className="ac-input" placeholder="Guild ID (optional)" value={botGuild} onChange={(e) => setBotGuild(e.target.value)} />
                            <input className="ac-input" placeholder="Prefix (!)" value={botPrefix} onChange={(e) => setBotPrefix(e.target.value)} />
                            <input className="ac-input" placeholder="Primary Admin Discord ID (locks after set)" value={botPrimaryAdmin} onChange={(e) => setBotPrimaryAdmin(e.target.value)} />
                            <div style={{ gridColumn: '1 / -1', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(155px, 1fr))', gap: 8 }}>
                                {(
                                    [
                                        ['create', 'Create Server Cmd'],
                                        ['manage', 'Manage Server Cmd'],
                                        ['servers', 'List Servers Cmd'],
                                        ['info', 'Server Info Cmd'],
                                        ['power', 'Power Cmd'],
                                        ['delete', 'Delete Server Cmd'],
                                        ['suspend', 'Suspend Cmd'],
                                        ['unsuspend', 'Unsuspend Cmd'],
                                        ['admin_add', 'Add Admin Cmd'],
                                        ['announce', 'Announce Cmd'],
                                        ['panel', 'Panel Link Cmd'],
                                        ['dm_everyone', 'DM Everyone Cmd'],
                                        ['edit_panel_link', 'Edit Panel Link Cmd'],
                                        ['help', 'Help Cmd'],
                                    ] as const
                                ).map(([k, label]) => (
                                    <input
                                        key={k}
                                        className="ac-input"
                                        placeholder={label}
                                        title={label}
                                        value={botCmds[k] || ''}
                                        onChange={(e) => setBotCmds((prev) => ({ ...prev, [k]: e.target.value }))}
                                    />
                                ))}
                            </div>
                        </div>
                        <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', fontSize: 12.5 }}>
                            {(['list_servers', 'server_info', 'power_control', 'create_server', 'delete_server'] as const).map((p) => (
                                <label key={p} style={{ display: 'flex', alignItems: 'center', gap: 5, cursor: 'pointer' }}>
                                    <input
                                        type="checkbox"
                                        checked={botPerms.includes(p)}
                                        onChange={(e) =>
                                            setBotPerms((prev) => (e.target.checked ? [...prev, p] : prev.filter((x) => x !== p)))
                                        }
                                    />
                                    {p}
                                </label>
                            ))}
                        </div>
                        <div>
                            <button
                                type="button"
                                className="ac-btn ac-btn-primary"
                                onClick={async () => {
                                    try {
                                        await apiRequest('/api/admin/bots', {
                                            method: 'POST',
                                            body: JSON.stringify({
                                                name: botName,
                                                token: botToken,
                                                guild_id: botGuild || undefined,
                                                prefix: botPrefix || '!',
                                                primary_admin_id: botPrimaryAdmin || undefined,
                                                custom_commands: botCmds,
                                                permissions: botPerms,
                                            }),
                                        });
                                        sfx.playBotConnect();
                                        setBotName('');
                                        setBotToken('');
                                        notify('ok', 'Discord Bot created & connecting!');
                                        void loadAll();
                                    } catch (err: any) {
                                        notify('err', err.message);
                                    }
                                }}
                            >
                                <Plus size={14} /> Create &amp; Host Bot
                            </button>
                        </div>
                    </div>
                    ) : (
                        <div className="ac-card" style={{ padding: 14, borderColor: '#f59e0b', color: '#fde68a', fontSize: 13 }}>
                            View &amp; Start/Stop Only — Only a <strong>SUPER ADMIN</strong> (created via VPS installer) can create, delete, or edit Discord bot commands.
                        </div>
                    )}

                    <div className="ac-card" style={{ padding: 20, display: 'grid', gap: 10 }}>
                        <h3 className="ac-display" style={{ margin: 0, fontSize: 16 }}>Hosted Discord Bots</h3>
                        {bots.map((b) => (
                            <div key={b.id} className="ac-glass" style={{ padding: 12, borderRadius: 10, display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                                <div>
                                    <strong>{b.name}</strong> {b.botUsername && <span style={{ color: 'var(--ac-accent-2)', fontSize: 12 }}>(@{b.botUsername})</span>}
                                    <span className="ac-badge" style={{ marginLeft: 8, borderColor: b.liveStatus === 'online' ? '#10b981' : '#f59e0b' }}>
                                        {b.liveStatus || b.status}
                                    </span>
                                    <div style={{ fontSize: 11.5, color: 'var(--ac-muted)', marginTop: 3 }}>
                                        Prefix: <code>{b.prefix}</code> • Perms: {(b.permissions || []).join(', ')}
                                    </div>
                                    {b.lastError && (
                                        <div style={{ fontSize: 11.5, color: '#fca5a5', marginTop: 4 }}>
                                            Error: {b.lastError}
                                        </div>
                                    )}
                                </div>
                                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                                    {Boolean(window.PterodactylUser?.super_admin) && (
                                        <button
                                            type="button"
                                            className="ac-btn"
                                            title="Edit Prefix & Commands"
                                            onClick={() => {
                                                if (editingBotId === b.id) {
                                                    setEditingBotId(null);
                                                } else {
                                                    setEditingBotId(b.id);
                                                    setEditBotPrefix(b.prefix || '!');
                                                    setEditBotCmds(b.custom_commands || {});
                                                }
                                            }}
                                        >
                                            Edit Cmds
                                        </button>
                                    )}
                                    <button type="button" className="ac-btn ac-btn-success" onClick={async () => { await apiRequest(`/api/admin/bots/${b.id}/start`, { method: 'POST' }); sfx.playBotConnect(); void loadAll(); }}>
                                        <Play size={13} />
                                    </button>
                                    <button type="button" className="ac-btn" onClick={async () => { await apiRequest(`/api/admin/bots/${b.id}/stop`, { method: 'POST' }); void loadAll(); }}>
                                        <Pause size={13} />
                                    </button>
                                    {Boolean(window.PterodactylUser?.super_admin) && (
                                        <button type="button" className="ac-btn ac-btn-danger" onClick={async () => { await apiRequest(`/api/admin/bots/${b.id}`, { method: 'DELETE' }); void loadAll(); }}>
                                            <Trash2 size={13} />
                                        </button>
                                    )}
                                </div>
                                {editingBotId === b.id && (
                                    <div style={{ width: '100%', marginTop: 10, paddingTop: 10, borderTop: '1px solid rgba(148,163,184,0.2)', display: 'grid', gap: 8 }}>
                                        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                                            <span style={{ fontSize: 12, color: 'var(--ac-muted)' }}>Prefix:</span>
                                            <input className="ac-input" style={{ width: 90 }} value={editBotPrefix} onChange={(e) => setEditBotPrefix(e.target.value)} />
                                            <button
                                                type="button"
                                                className="ac-btn ac-btn-primary"
                                                onClick={async () => {
                                                    try {
                                                        await apiRequest(`/api/admin/bots/${b.id}/config`, {
                                                            method: 'PUT',
                                                            body: JSON.stringify({ prefix: editBotPrefix || '!', custom_commands: editBotCmds }),
                                                        });
                                                        notify('ok', 'Bot commands & prefix updated!');
                                                        setEditingBotId(null);
                                                        void loadAll();
                                                    } catch (err: any) {
                                                        notify('err', err.message);
                                                    }
                                                }}
                                            >
                                                Save Commands
                                            </button>
                                        </div>
                                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 8 }}>
                                            {(
                                                [
                                                    ['create', 'Create Server Cmd'],
                                                    ['manage', 'Manage Server Cmd'],
                                                    ['servers', 'List Servers Cmd'],
                                                    ['info', 'Server Info Cmd'],
                                                    ['power', 'Power Cmd'],
                                                    ['delete', 'Delete Server Cmd'],
                                                    ['suspend', 'Suspend Cmd'],
                                                    ['unsuspend', 'Unsuspend Cmd'],
                                                    ['admin_add', 'Add Admin Cmd'],
                                                    ['announce', 'Announce Cmd'],
                                                    ['panel', 'Panel Link Cmd'],
                                                    ['dm_everyone', 'DM Everyone Cmd'],
                                                    ['edit_panel_link', 'Edit Panel Link Cmd'],
                                                    ['help', 'Help Cmd'],
                                                ] as const
                                            ).map(([k, label]) => (
                                                <input
                                                    key={k}
                                                    className="ac-input"
                                                    placeholder={label}
                                                    title={label}
                                                    value={editBotCmds[k] ?? ''}
                                                    onChange={(e) => setEditBotCmds((prev) => ({ ...prev, [k]: e.target.value }))}
                                                />
                                            ))}
                                        </div>
                                    </div>
                                )}
                            </div>
                        ))}
                    </div>
                </div>
            )}

            {/* SETTINGS */}
            {tab === 'settings' && (
                <div className="ac-card" style={{ padding: 22, display: 'grid', gap: 14, maxWidth: 560 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
                        <h3 className="ac-display" style={{ margin: 0, fontSize: 17 }}>Panel Branding &amp; Logo</h3>
                        <a href="/admin-classic/settings" className="ac-btn" style={{ textDecoration: 'none', fontSize: 12 }}>
                            Open Classic Admin Settings
                        </a>
                    </div>
                    <div>
                        <label style={{ display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 5 }}>Custom Panel Name</label>
                        <input className="ac-input" value={appName} onChange={(e) => setAppName(e.target.value)} placeholder="Astro Cloud" />
                    </div>
                    <div>
                        <label style={{ display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 5 }}>Custom Panel Logo URL</label>
                        <input className="ac-input" value={appLogo} onChange={(e) => setAppLogo(e.target.value)} placeholder="https://example.com/logo.png" />
                    </div>
                    <button
                        type="button"
                        className="ac-btn ac-btn-primary"
                        onClick={async () => {
                            await apiRequest('/api/admin/settings', { method: 'PUT', body: JSON.stringify({ appName, appLogo }) });
                            notify('ok', 'Panel Name & Logo saved! Refreshing...');
                            setTimeout(() => window.location.reload(), 900);
                        }}
                    >
                        Save Settings
                    </button>
                </div>
            )}
        </div>
    );
};
