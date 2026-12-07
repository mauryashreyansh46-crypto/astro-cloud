import React, { useCallback, useEffect, useState } from 'react';
import {
    LayoutGrid,
    Globe2,
    Server,
    Users,
    Bot,
    Settings,
    KeyRound,
    Plus,
    Trash2,
    Copy,
    Eye,
    RotateCw,
    Play,
    Square,
    CheckCircle2,
    XCircle,
    Shield,
    ExternalLink,
    PauseCircle,
    RefreshCw,
    X,
    Save,
    AlertTriangle,
    MapPin,
    Sliders,
    Key,
    Edit3,
    HardDrive,
} from 'lucide-react';
import { apiRequest, copyToClipboard } from '../api';
import { ASTRO_THEMES, formatBytes, formatMb } from '../themes';
import { ConfirmModal, useToast } from './Toast';
import { sfx } from '../soundEngine';
import { SuperAdminDomainsCard } from './admin/SuperAdminDomainsCard';

type AdminTab = 'overview' | 'nodes' | 'locations' | 'servers' | 'users' | 'bots' | 'settings' | 'api';

const BOT_PERMS: Array<{ id: string; label: string }> = [
    { id: 'list_servers', label: 'List Servers (!servers)' },
    { id: 'server_info', label: 'Server Info (!info)' },
    { id: 'power', label: 'Power Controls (!manage / start / stop)' },
    { id: 'create_server', label: 'Create Server (!mc-create wizard)' },
    { id: 'delete_server', label: 'Delete Server (!mc-delete)' },
    { id: 'suspend', label: 'Suspend / Unsuspend' },
    { id: 'announce', label: 'Announcements & DM Everyone' },
];

const BOT_CMD_KEYS: Array<{ key: string; def: string; label: string }> = [
    { key: 'panel', def: 'panel', label: 'Panel Link' },
    { key: 'help', def: 'help', label: 'Help Menu' },
    { key: 'servers', def: 'servers', label: 'List Servers' },
    { key: 'info', def: 'info', label: 'Server Info' },
    { key: 'manage', def: 'manage', label: 'Manage Server' },
    { key: 'create', def: 'mc-create', label: 'Create Wizard' },
    { key: 'suspend', def: 'suspend', label: 'Suspend' },
    { key: 'unsuspend', def: 'unsuspend', label: 'Unsuspend' },
    { key: 'edit_panel_link', def: 'editpanellink', label: 'Edit Panel Link' },
    { key: 'edit_brand', def: 'editbrand', label: 'Edit Bot Brand' },
];

interface Props {
    user: any;
    initialTab?: AdminTab;
    onOpenServer: (identifier: string) => void;
    onSiteUpdated?: (name: string, logo?: string) => void;
}

export const AdminView: React.FC<Props> = ({ user, initialTab = 'overview', onOpenServer, onSiteUpdated }) => {
    const toast = useToast();
    const isSuperAdmin = Boolean(user?.super_admin);
    const [tab, setTab] = useState<AdminTab>(initialTab);

    const [overview, setOverview] = useState<any>(null);
    const [nodes, setNodes] = useState<any[]>([]);
    const [locations, setLocations] = useState<any[]>([]);
    const [locShort, setLocShort] = useState('');
    const [locLong, setLocLong] = useState('');
    const [servers, setServers] = useState<any[]>([]);
    const [users, setUsers] = useState<any[]>([]);
    const [nests, setNests] = useState<any[]>([]);
    const [bots, setBots] = useState<any[]>([]);
    const [apiKeys, setApiKeys] = useState<any[]>([]);
    const [loading, setLoading] = useState(false);

    // White-label Settings state
    const [appName, setAppName] = useState('');
    const [appLogo, setAppLogo] = useState('');
    const [appTagline, setAppTagline] = useState('');
    const [consolePrefix, setConsolePrefix] = useState('');
    const [supportUrl, setSupportUrl] = useState('');
    const [botPanelUrl, setBotPanelUrl] = useState('');
    const [botPanelMessage, setBotPanelMessage] = useState('');
    const [defaultTheme, setDefaultTheme] = useState('aurora-borealis');
    const [registrationEnabled, setRegistrationEnabled] = useState(true);
    const [approvalRequired, setApprovalRequired] = useState(false);
    const [autoRestartServers, setAutoRestartServers] = useState(true);
    const [autoRestartDelaySec, setAutoRestartDelaySec] = useState('6');
    const [autoRecoverOnConnect, setAutoRecoverOnConnect] = useState(false);
    const [bootRecoveryStats, setBootRecoveryStats] = useState<{
        totalServers: number;
        autoStartEnabledCount: number;
        armedForBootCount: number;
    } | null>(null);
    const [watchdogStatus, setWatchdogStatus] = useState<{
        updatedAt?: string;
        panelOk?: boolean | null;
        tunnelMode?: string | null;
        tunnelOk?: boolean | null;
        tunnelReadyConnections?: number;
        tunnelProtocol?: string;
        publicDomain?: string | null;
        quickUrl?: string | null;
        publicHttpCode?: number;
        restartsTotal?: number;
        lastAction?: string;
    } | null>(null);
    const [bootRecoveryBusy, setBootRecoveryBusy] = useState(false);

    // Inline node FQDN edit modal
    const [editNodeFqdn, setEditNodeFqdn] = useState<{ id: number; name: string; fqdn: string } | null>(null);

    // User password reset modal
    const [resetPwUser, setResetPwUser] = useState<{ id: number; username: string; password: string } | null>(null);

    // Full Discord bot config/branding modal
    const [editBot, setEditBot] = useState<{
        id: number;
        name: string;
        brand_name: string;
        panel_url: string;
        embed_color: string;
        embed_footer: string;
        guild_id: string;
        prefix: string;
        primary_admin_id: string;
        token: string;
        permissions: string[];
        custom_commands: Record<string, string>;
    } | null>(null);

    // Revealed node secret modal
    const [revealedNode, setRevealedNode] = useState<{ name: string; tokenId: string; token: string; joinCmd: string } | null>(null);

    // Node allocations modal
    const [allocNode, setAllocNode] = useState<any>(null);
    const [allocList, setAllocList] = useState<any[]>([]);
    const [newAllocIp, setNewAllocIp] = useState('0.0.0.0');
    const [newAllocPorts, setNewAllocPorts] = useState('25565-25575');
    const [newAllocAlias, setNewAllocAlias] = useState('');

    // Add node modal
    const [addNodeOpen, setAddNodeOpen] = useState(false);
    const [nodeForm, setNodeForm] = useState({
        name: '',
        fqdn: '',
        scheme: 'http',
        daemonListen: '8080',
        memory: '8192',
        disk: '51200',
        alloc_ip: '0.0.0.0',
        ports_range: '25565-25575',
    });

    // Create server modal
    const [addSrvOpen, setAddSrvOpen] = useState(false);
    const [srvForm, setSrvForm] = useState({
        name: '',
        subdomain: '',
        owner_id: String(user?.id || 1),
        node_id: '1',
        egg_id: '1',
        memory: '2048',
        disk: '10240',
        cpu: '0',
        mc_version: 'latest',
        start_on_completion: false,
    });
    const [srvSubManual, setSrvSubManual] = useState(false);
    const [srvIdentityCheck, setSrvIdentityCheck] = useState<any>(null);
    const [srvChecking, setSrvChecking] = useState(false);

    // Subdomain & Built-In Minecraft Hostname Routing settings
    const [playBaseDomain, setPlayBaseDomain] = useState('');
    const [playTargetHost, setPlayTargetHost] = useState('');
    const [mcRouterEnabled, setMcRouterEnabled] = useState(false);
    const [mcRouterPort, setMcRouterPort] = useState('25565');
    const [mcRouterAutoBore, setMcRouterAutoBore] = useState(false);
    const [cfZoneId, setCfZoneId] = useState('');
    const [cfApiToken, setCfApiToken] = useState('');
    const [hasCfToken, setHasCfToken] = useState(false);
    const [clearCfToken, setClearCfToken] = useState(false);
    const [syncingDns, setSyncingDns] = useState(false);
    const [dnsSyncSummary, setDnsSyncSummary] = useState<{
        ok: boolean;
        effectiveTarget?: string | null;
        wildcardSynced?: boolean;
        total?: number;
        synced?: number;
        failed?: number;
        errors?: string[];
    } | null>(null);
    const [routerStatus, setRouterStatus] = useState<{
        running?: boolean;
        port?: number;
        activeConnections?: number;
        lastError?: string | null;
        relayActive?: boolean;
        relayEndpoint?: string | null;
        relayError?: string | null;
    } | null>(null);

    useEffect(() => {
        if (!addSrvOpen) {
            setSrvIdentityCheck(null);
            setSrvChecking(false);
            return;
        }
        const n = srvForm.name.trim();
        const s = srvForm.subdomain.trim();
        if (!n && !s) {
            setSrvIdentityCheck(null);
            setSrvChecking(false);
            return;
        }
        setSrvChecking(true);
        const timer = window.setTimeout(async () => {
            try {
                const params = new URLSearchParams();
                if (n) params.set('name', n);
                if (s) params.set('subdomain', s);
                const res = await apiRequest<any>(`/api/admin/servers/subdomain/check?${params.toString()}`);
                setSrvIdentityCheck(res);
                if (res?.baseDomain && !playBaseDomain) setPlayBaseDomain(res.baseDomain);
            } catch {
                setSrvIdentityCheck(null);
            } finally {
                setSrvChecking(false);
            }
        }, 250);
        return () => window.clearTimeout(timer);
    }, [addSrvOpen, srvForm.name, srvForm.subdomain]);

    // Create user modal
    const [addUserOpen, setAddUserOpen] = useState(false);
    const [userForm, setUserForm] = useState({
        username: '',
        email: '',
        password: '',
        first_name: '',
        last_name: '',
        root_admin: false,
    });

    // Add bot modal (with per-bot white-label branding!)
    const [addBotOpen, setAddBotOpen] = useState(false);
    const [botForm, setBotForm] = useState({
        name: '',
        brand_name: '',
        panel_url: '',
        embed_color: '#10b981',
        embed_footer: '',
        token: '',
        guild_id: '',
        prefix: '!',
        primary_admin_id: '',
    });

    // API key form
    const [newKeyMemo, setNewKeyMemo] = useState('');
    const [createdAppKey, setCreatedAppKey] = useState<string | null>(null);

    // Generic confirm delete
    const [confirm, setConfirm] = useState<{ title: string; message: string; run: () => Promise<void> } | null>(null);

    // Multi-node disk server discovery & zero-data-loss recovery modal
    const [discoverOpen, setDiscoverOpen] = useState(false);
    const [discoverLoading, setDiscoverLoading] = useState(false);
    const [discoverImporting, setDiscoverImporting] = useState(false);
    const [discoverData, setDiscoverData] = useState<{
        discovered: any[];
        orphanDbServers: any[];
        offlineNodes: Array<{ id: number; name: string; error: string }>;
        users: any[];
    } | null>(null);
    const [discoverSelected, setDiscoverSelected] = useState<Record<string, boolean>>({});
    const [discoverNames, setDiscoverNames] = useState<Record<string, string>>({});
    const [discoverOwnerId, setDiscoverOwnerId] = useState<string>(String(user?.id || 1));
    const [discoverMemory, setDiscoverMemory] = useState<string>('2048');
    const [discoverDisk, setDiscoverDisk] = useState<string>('10240');
    const [discoverExtraPath, setDiscoverExtraPath] = useState<string>('');
    const [discoverScannedRoots, setDiscoverScannedRoots] = useState<string[]>([]);
    const [showLinkedDisk, setShowLinkedDisk] = useState(false);

    const openDiscoverModal = useCallback(async (customPathOverride?: string) => {
        const extra = (customPathOverride !== undefined ? customPathOverride : discoverExtraPath).trim();
        setDiscoverOpen(true);
        setDiscoverLoading(true);
        try {
            const qs = extra ? `?extraPath=${encodeURIComponent(extra)}` : '';
            const res = await apiRequest<any>(`/api/admin/servers/discover${qs}`);
            const list: any[] = res?.discovered || [];
            setDiscoverScannedRoots(Array.isArray(res?.scannedLocalRoots) ? res.scannedLocalRoots : []);
            setDiscoverData({
                discovered: list,
                orphanDbServers: res?.orphanDbServers || [],
                offlineNodes: res?.offlineNodes || [],
                users: res?.users || users,
            });
            const sel: Record<string, boolean> = {};
            const names: Record<string, string> = {};
            for (const item of list) {
                const key = `${item.nodeId}:${item.uuid}`;
                names[key] = item.suggestedName || `Recovered ${item.uuidShort}`;
                if (!item.alreadyLinked && !item.isEmpty) {
                    sel[key] = true;
                }
            }
            setDiscoverSelected(sel);
            setDiscoverNames(names);
        } catch (err: any) {
            toast.error(err?.message || 'Failed to scan nodes for disk servers.');
        } finally {
            setDiscoverLoading(false);
        }
    }, [discoverExtraPath, toast, users]);

    const loadTab = useCallback(
        async (target: AdminTab) => {
            setLoading(true);
            try {
                if (target === 'overview') {
                    const [ov, nd] = await Promise.all([
                        apiRequest<any>('/api/admin/overview'),
                        apiRequest<any>('/api/admin/nodes'),
                    ]);
                    setOverview(ov);
                    setNodes(nd?.nodes || nd?.data || []);
                } else if (target === 'nodes') {
                    const r = await apiRequest<any>('/api/admin/nodes');
                    setNodes(r?.nodes || r?.data || []);
                } else if (target === 'locations') {
                    const r = await apiRequest<any>('/api/admin/locations');
                    setLocations(r?.locations || r?.data || []);
                } else if (target === 'servers') {
                    const [sr, nd, us, ns] = await Promise.all([
                        apiRequest<any>('/api/admin/servers'),
                        apiRequest<any>('/api/admin/nodes'),
                        apiRequest<any>('/api/admin/users'),
                        apiRequest<any>('/api/admin/nests'),
                    ]);
                    setServers(sr?.servers || sr?.data || []);
                    if (sr?.routing?.baseDomain !== undefined) setPlayBaseDomain(sr.routing.baseDomain || '');
                    const nodeArr = nd?.nodes || nd?.data || [];
                    setNodes(nodeArr);
                    setUsers(us?.users || us?.data || []);
                    // Backend /api/admin/nests returns flat { eggs: [{id, name, nest_name}] } (also supports nested { nests })
                    const flatEggs = ns?.eggs || [];
                    const nestArr = ns?.nests || ns?.data || (flatEggs.length ? [{ name: '', eggs: flatEggs }] : []);
                    setNests(nestArr);
                    if (nodeArr[0]) setSrvForm((f) => ({ ...f, node_id: f.node_id || String(nodeArr[0].id) }));
                } else if (target === 'users') {
                    const r = await apiRequest<any>('/api/admin/users');
                    setUsers(r?.users || r?.data || []);
                } else if (target === 'bots') {
                    const r = await apiRequest<any>('/api/admin/bots');
                    setBots(r?.bots || r?.data || []);
                } else if (target === 'settings') {
                    const r = await apiRequest<any>('/api/admin/settings');
                    const s = r?.settings || {};
                    setAppName(s['settings:app:name'] || window.SiteConfiguration?.name || 'Panel');
                    setAppLogo(s['settings:app:logo'] || '');
                    setAppTagline(s['settings:app:tagline'] || window.SiteConfiguration?.tagline || '');
                    setConsolePrefix(s['settings:app:console_prefix'] || '');
                    setSupportUrl(s['settings:app:support_url'] || '');
                    setBotPanelUrl(s['settings:bot:panel_url'] || '');
                    setBotPanelMessage(s['settings:bot:panel_message'] || '');
                    setDefaultTheme(s['settings:app:default_theme'] || 'aurora-borealis');
                    setRegistrationEnabled(s['settings:auth:registration_enabled'] !== 'false');
                    setApprovalRequired(s['settings:auth:approval_required'] === 'true');
                    setAutoRestartServers(s['settings:panel:auto_restart_servers'] !== 'false');
                    setAutoRestartDelaySec(String(s['settings:panel:auto_restart_delay_sec'] || r?.bootRecovery?.config?.delaySeconds || 6));
                    setAutoRecoverOnConnect(s['settings:panel:auto_recover_on_connect'] === 'true');
                    if (r?.bootRecovery) {
                        setBootRecoveryStats({
                            totalServers: Number(r.bootRecovery.totalServers || 0),
                            autoStartEnabledCount: Number(r.bootRecovery.autoStartEnabledCount || 0),
                            armedForBootCount: Number(r.bootRecovery.armedForBootCount || 0),
                        });
                    }
                    setWatchdogStatus(r?.watchdogStatus || null);
                    if (r?.routing) {
                        setPlayBaseDomain(r.routing.baseDomain || '');
                        setPlayTargetHost(r.routing.targetRaw || r.routing.targetHost || '');
                        setMcRouterEnabled(Boolean(r.routing.routerEnabled));
                        setMcRouterPort(String(r.routing.routerPort || 25565));
                        setMcRouterAutoBore(Boolean(r.routing.routerAutoBore));
                        setCfZoneId(r.routing.cfZoneId || '');
                        setHasCfToken(Boolean(r.routing.hasCfToken));
                        setCfApiToken('');
                        setClearCfToken(false);
                    }
                    if (r?.routerStatus) setRouterStatus(r.routerStatus);
                } else if (target === 'api') {
                    const r = await apiRequest<any>('/api/admin/api-keys');
                    setApiKeys(r?.keys || r?.data || []);
                }
            } catch (err: any) {
                toast.error(err?.message || `Failed to load ${target}.`);
            } finally {
                setLoading(false);
            }
        },
        [toast]
    );

    useEffect(() => {
        void loadTab(tab);
    }, [tab, loadTab]);

    const openAllocations = async (node: any) => {
        setAllocNode(node);
        try {
            const r = await apiRequest<any>(`/api/admin/nodes/${node.id}/allocations`);
            setAllocList(r?.allocations || r?.data || []);
        } catch (err: any) {
            toast.error(err?.message || 'Failed to load allocations.');
        }
    };

    const addAllocations = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!allocNode) return;
        try {
            await apiRequest(`/api/admin/nodes/${allocNode.id}/allocations`, {
                method: 'POST',
                body: JSON.stringify({
                    ip: newAllocIp.trim(),
                    ports: newAllocPorts.trim(),
                    ip_alias: newAllocAlias.trim() || undefined,
                }),
            });
            toast.success('Ports added!');
            await openAllocations(allocNode);
        } catch (err: any) {
            toast.error(err?.message || 'Failed to add ports.');
        }
    };

    const revealNodeToken = async (node: any) => {
        try {
            const r = await apiRequest<any>(`/api/admin/nodes/${node.id}/reveal-token`, { method: 'POST' });
            setRevealedNode({
                name: node.name,
                tokenId: r.daemon_token_id || node.daemon_token_id,
                token: r.daemon_token || '',
                joinCmd: r.joinCommand || r.join_command || '',
            });
        } catch (err: any) {
            toast.error(err?.message || 'Only Super Admins or authorized admins can reveal node tokens.');
        }
    };

    const rotateNodeToken = async (node: any) => {
        try {
            const r = await apiRequest<any>(`/api/admin/nodes/${node.id}/rotate-token`, { method: 'POST' });
            setRevealedNode({
                name: node.name,
                tokenId: r.daemon_token_id,
                token: r.daemon_token,
                joinCmd: r.joinCommand || r.join_command || '',
            });
            toast.success(`Rotated token for ${node.name}! Update astro-node on that VPS.`);
            await loadTab('nodes');
        } catch (err: any) {
            toast.error(err?.message || 'Token rotation failed.');
        }
    };

    const createNode = async (e: React.FormEvent) => {
        e.preventDefault();
        try {
            const r = await apiRequest<any>('/api/admin/nodes', {
                method: 'POST',
                body: JSON.stringify({
                    ...nodeForm,
                    daemonListen: Number(nodeForm.daemonListen || 8080),
                    memory: Number(nodeForm.memory || 8192),
                    disk: Number(nodeForm.disk || 51200),
                }),
            });
            setAddNodeOpen(false);
            setNodeForm({ name: '', fqdn: '', scheme: 'http', daemonListen: '8080', memory: '8192', disk: '51200', alloc_ip: '0.0.0.0', ports_range: '25565-25575' });
            toast.success('Node created! Copy the PM2 join command below.');
            const n = r?.node || r;
            if (r?.joinCommand || n?.daemon_token) {
                setRevealedNode({
                    name: n?.name || 'New Node',
                    tokenId: n?.daemon_token_id || '',
                    token: r?.daemon_token || n?.daemon_token || '',
                    joinCmd: r?.joinCommand || '',
                });
            }
            await loadTab('nodes');
        } catch (err: any) {
            toast.error(err?.message || 'Failed to create node.');
        }
    };

    const createServer = async (e: React.FormEvent) => {
        e.preventDefault();
        if (srvIdentityCheck && !srvIdentityCheck.ok) {
            toast.error(srvIdentityCheck.message || 'Server name or subdomain is already taken. Choose another name.');
            return;
        }
        try {
            const created = await apiRequest<any>('/api/admin/servers', {
                method: 'POST',
                body: JSON.stringify({
                    name: srvForm.name.trim(),
                    subdomain: srvForm.subdomain.trim() || undefined,
                    owner_id: Number(srvForm.owner_id),
                    node_id: Number(srvForm.node_id),
                    egg_id: Number(srvForm.egg_id),
                    memory: Number(srvForm.memory),
                    disk: Number(srvForm.disk),
                    cpu: Number(srvForm.cpu),
                    mc_version: srvForm.mc_version.trim() || 'latest',
                    start_on_completion: srvForm.start_on_completion,
                }),
            });
            setAddSrvOpen(false);
            setSrvForm((f) => ({ ...f, name: '', subdomain: '' }));
            setSrvSubManual(false);
            setSrvIdentityCheck(null);
            toast.success(
                created?.subdomain_fqdn
                    ? `Server created! Subdomain: ${created.subdomain_fqdn}`
                    : 'Server created & installing!'
            );
            await loadTab('servers');
        } catch (err: any) {
            const msg = err?.message || 'Server creation failed.';
            toast.error(msg);
            if (err?.data?.suggestion || err?.status === 409) {
                setSrvIdentityCheck({
                    ok: false,
                    message: msg,
                    suggestion: err?.data?.suggestion || undefined,
                    conflictField: err?.data?.conflictField || 'subdomain',
                });
            }
        }
    };

    const createUser = async (e: React.FormEvent) => {
        e.preventDefault();
        try {
            await apiRequest('/api/admin/users', {
                method: 'POST',
                body: JSON.stringify(userForm),
            });
            setAddUserOpen(false);
            setUserForm({ username: '', email: '', password: '', first_name: '', last_name: '', root_admin: false });
            toast.success('User account created!');
            await loadTab('users');
        } catch (err: any) {
            toast.error(err?.message || 'Could not create user.');
        }
    };

    const createBot = async (e: React.FormEvent) => {
        e.preventDefault();
        try {
            await apiRequest('/api/admin/bots', {
                method: 'POST',
                body: JSON.stringify(botForm),
            });
            setAddBotOpen(false);
            setBotForm({ name: '', brand_name: '', panel_url: '', embed_color: '#10b981', embed_footer: '', token: '', guild_id: '', prefix: '!', primary_admin_id: '' });
            toast.success('Discord bot saved (token encrypted with AES-256-GCM)!');
            await loadTab('bots');
        } catch (err: any) {
            toast.error(err?.message || 'Failed to add bot.');
        }
    };

    const openEditBot = (b: any) => {
        let perms: string[] = [];
        try { perms = Array.isArray(b.permissions) ? b.permissions : JSON.parse(b.permissions || '[]'); } catch {}
        let cmds: Record<string, string> = {};
        try { cmds = typeof b.custom_commands === 'object' && b.custom_commands ? b.custom_commands : JSON.parse(b.custom_commands || '{}'); } catch {}
        setEditBot({
            id: b.id,
            name: b.name || '',
            brand_name: b.brand_name || '',
            panel_url: b.panel_url || '',
            embed_color: b.embed_color || '#10b981',
            embed_footer: b.embed_footer || '',
            guild_id: b.guild_id || '',
            prefix: b.prefix || '!',
            primary_admin_id: b.primary_admin_id || '',
            token: '',
            permissions: perms,
            custom_commands: cmds,
        });
    };

    const saveEditBot = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!editBot) return;
        try {
            const payload: any = {
                name: editBot.name.trim(),
                brand_name: editBot.brand_name.trim(),
                panel_url: editBot.panel_url.trim(),
                embed_color: editBot.embed_color.trim(),
                embed_footer: editBot.embed_footer.trim(),
                guild_id: editBot.guild_id.trim(),
                prefix: editBot.prefix.trim() || '!',
                primary_admin_id: editBot.primary_admin_id.trim(),
                permissions: editBot.permissions,
                custom_commands: editBot.custom_commands,
            };
            if (editBot.token.trim()) payload.token = editBot.token.trim();
            await apiRequest(`/api/admin/bots/${editBot.id}/config`, {
                method: 'PUT',
                body: JSON.stringify(payload),
            });
            setEditBot(null);
            toast.success('Bot white-label branding & settings updated live!');
            await loadTab('bots');
        } catch (err: any) {
            toast.error(err?.message || 'Failed to save bot config.');
        }
    };

    const saveSettings = async (e: React.FormEvent) => {
        e.preventDefault();
        const finalName = appName.trim() || window.SiteConfiguration?.name || 'Astro Cloud';
        try {
            const res = await apiRequest<any>('/api/admin/settings', {
                method: 'PUT',
                body: JSON.stringify({
                    appName: finalName,
                    appLogo: appLogo.trim(),
                    appTagline: appTagline.trim(),
                    consolePrefix: consolePrefix.trim(),
                    supportUrl: supportUrl.trim(),
                    botPanelUrl: botPanelUrl.trim(),
                    botPanelMessage: botPanelMessage.trim(),
                    defaultTheme,
                    registrationEnabled,
                    approvalRequired,
                    autoRestartServers,
                    autoRestartDelaySec: Math.max(1, Math.min(60, Math.floor(Number(autoRestartDelaySec) || 6))),
                    autoRecoverOnConnect,
                    ...(isSuperAdmin
                        ? {
                              playBaseDomain: playBaseDomain.trim(),
                              playTargetHost: playTargetHost.trim(),
                              mcRouterEnabled,
                              mcRouterPort: Number(mcRouterPort) || 25565,
                              mcRouterAutoBore,
                              cfZoneId: cfZoneId.trim(),
                              ...(cfApiToken.trim() ? { cfApiToken: cfApiToken.trim() } : {}),
                              ...(clearCfToken ? { clearCfToken: true } : {}),
                          }
                        : {}),
                }),
            });
            if (res?.routing) {
                setPlayBaseDomain(res.routing.baseDomain || '');
                setPlayTargetHost(res.routing.targetRaw || res.routing.targetHost || '');
                setMcRouterEnabled(Boolean(res.routing.routerEnabled));
                setMcRouterPort(String(res.routing.routerPort || 25565));
                setMcRouterAutoBore(Boolean(res.routing.routerAutoBore));
                if (res.routing.cfZoneId !== undefined) setCfZoneId(res.routing.cfZoneId || '');
                setHasCfToken(Boolean(res.routing.hasCfToken));
                setCfApiToken('');
                setClearCfToken(false);
            }
            if (res?.routerStatus) setRouterStatus(res.routerStatus);
            if (res?.dnsSync) setDnsSyncSummary(res.dnsSync);
            onSiteUpdated?.(finalName, appLogo.trim());
            document.title = finalName;
            if (res?.dnsSync?.ok) {
                toast.success(
                    `Saved! Synced ${res.dnsSync.synced}/${res.dnsSync.total} server subdomain(s) to Cloudflare (${res.dnsSync.effectiveTarget}).`
                );
            } else if (res?.dnsSync && !res.dnsSync.ok && res.dnsSync.errors?.[0]) {
                toast.success('Settings saved! Check Cloudflare DNS sync warning below.');
            } else {
                toast.success('Branding, subdomain routing & panel settings saved!');
            }
        } catch (err: any) {
            toast.error(err?.message || 'Failed to save settings.');
        }
    };

    const handleSyncAllCloudflareDns = async () => {
        setSyncingDns(true);
        try {
            const res = await apiRequest<any>('/api/admin/network/sync-dns', { method: 'POST' });
            setDnsSyncSummary(res);
            if (res?.cfZoneId) setCfZoneId(res.cfZoneId);
            if (res?.routerStatus) setRouterStatus(res.routerStatus);
            toast.success(
                `Cloudflare DNS synced: ${res?.synced ?? 0}/${res?.total ?? 0} server(s) → ${res?.effectiveTarget || 'target'}${res?.wildcardSynced ? ' (+ wildcard * A)' : ''}!`
            );
        } catch (err: any) {
            const data = err?.data;
            if (data && typeof data === 'object') {
                setDnsSyncSummary(data);
            }
            toast.error(data?.errors?.[0] || err?.message || 'Cloudflare DNS sync failed.');
        } finally {
            setSyncingDns(false);
        }
    };

    const allEggs = nests.flatMap((n: any) =>
        (n.eggs || []).map((e: any) => ({
            id: e.id,
            label: `${e.nest_name || n.name || 'Minecraft'} — ${e.name}`,
        }))
    );

    const tabs: Array<{ key: AdminTab; label: string; icon: React.ReactNode }> = [
        { key: 'overview', label: 'Overview', icon: <LayoutGrid size={13.5} /> },
        { key: 'nodes', label: 'Nodes', icon: <Globe2 size={13.5} /> },
        { key: 'locations', label: 'Locations', icon: <MapPin size={13.5} /> },
        { key: 'servers', label: 'Servers', icon: <Server size={13.5} /> },
        { key: 'users', label: 'Users', icon: <Users size={13.5} /> },
        { key: 'bots', label: 'Discord Bots', icon: <Bot size={13.5} /> },
        { key: 'settings', label: 'Branding & Settings', icon: <Settings size={13.5} /> },
        { key: 'api', label: 'API Keys', icon: <KeyRound size={13.5} /> },
    ];

    return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                <div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <h1 className="ac-h1">Admin Panel</h1>
                        {isSuperAdmin && (
                            <span className="ac-badge ac-badge-accent"><Shield size={10.5} /> Super Admin</span>
                        )}
                    </div>
                    <p className="ac-muted" style={{ margin: '4px 0 0', fontSize: 13 }}>
                        Manage multi-node VPS agents, server deployments, user approvals, Discord bots, and panel security.
                    </p>
                </div>
                <button type="button" className="ac-btn ac-btn-sm" onClick={() => void loadTab(tab)} disabled={loading}>
                    <RefreshCw size={13} className={loading ? 'ac-spin' : ''} /> Refresh
                </button>
            </div>

            <div className="ac-tabs">
                {tabs.map((t) => (
                    <button
                        key={t.key}
                        type="button"
                        className={`ac-tab ${tab === t.key ? 'active' : ''}`}
                        onClick={() => {
                            sfx.playClick();
                            setTab(t.key);
                        }}
                    >
                        {t.icon} {t.label}
                    </button>
                ))}
            </div>

            {/* 1. OVERVIEW */}
            {tab === 'overview' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                    <div className="ac-grid-kpi">
                        {[
                            { label: 'Total Servers', val: overview?.stats?.servers ?? 0, sub: 'Local + Remote nodes' },
                            { label: 'Registered Users', val: overview?.stats?.users ?? 0, sub: `${overview?.stats?.pendingUsers ?? 0} pending approval` },
                            { label: 'Cluster Nodes', val: overview?.stats?.nodes ?? nodes.length, sub: `${overview?.stats?.allocations ?? 0} port allocations` },
                            { label: 'Runtime Engine', val: overview?.appVersion || '4.0.0', sub: `${overview?.nodeVersion || 'Node 22'} • ${overview?.dbDriver || 'sqlite'}` },
                        ].map((k, i) => (
                            <div key={i} className="ac-card ac-card-pad">
                                <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.06em', color: 'var(--ac-muted)' }}>{k.label}</div>
                                <div className="ac-mono" style={{ fontSize: 24, fontWeight: 700, margin: '6px 0 3px' }}>{k.val}</div>
                                <div style={{ fontSize: 12, color: 'var(--ac-muted)' }}>{k.sub}</div>
                            </div>
                        ))}
                    </div>

                    <div className="ac-card ac-card-pad" style={{ display: 'flex', flexWrap: 'wrap', gap: 10, justifyContent: 'space-between', alignItems: 'center' }}>
                        <div>
                            <div className="ac-h2">Quick Cluster Actions</div>
                            <div className="ac-muted" style={{ fontSize: 12.5 }}>Deploy a new Minecraft server or pair an extra VPS with zero open ports.</div>
                        </div>
                        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                            <button type="button" className="ac-btn ac-btn-primary ac-btn-sm" onClick={() => { setTab('servers'); setAddSrvOpen(true); }}>
                                <Plus size={14} /> Create Server
                            </button>
                            <button type="button" className="ac-btn ac-btn-sm" onClick={() => { setTab('nodes'); setAddNodeOpen(true); }}>
                                <Globe2 size={14} /> Add Remote Node
                            </button>
                            <button type="button" className="ac-btn ac-btn-sm" onClick={() => setTab('bots')}>
                                <Bot size={14} /> Manage Discord Bots
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* 2. NODES */}
            {tab === 'nodes' && (
                <div className="ac-card">
                    <div className="ac-panel-header">
                        <h2 className="ac-h2">Cluster Nodes ({nodes.length})</h2>
                        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                            <button type="button" className="ac-btn ac-btn-sm" onClick={() => void openDiscoverModal()}>
                                <HardDrive size={14} /> Scan &amp; Recover Servers
                            </button>
                            <button type="button" className="ac-btn ac-btn-primary ac-btn-sm" onClick={() => setAddNodeOpen(true)}>
                                <Plus size={14} /> Add VPS Node
                            </button>
                        </div>
                    </div>
                    <div className="ac-table-wrap">
                        <table className="ac-table">
                            <thead>
                                <tr>
                                    <th>Node</th>
                                    <th>Address / Port</th>
                                    <th>Status</th>
                                    <th>Capacity</th>
                                    <th>Token (Masked)</th>
                                    <th style={{ textAlign: 'right' }}>Actions</th>
                                </tr>
                            </thead>
                            <tbody>
                                {nodes.map((n) => {
                                    const isLocal = n.id === 1 || n.is_local;
                                    const online = isLocal || n.tunnelConnected || n.online || n.is_online;
                                    return (
                                        <tr key={n.id}>
                                            <td>
                                                <div style={{ fontWeight: 700 }}>{n.name}</div>
                                                <div style={{ fontSize: 11.5, color: 'var(--ac-muted)' }}>
                                                    {isLocal ? 'Built-in Local Node' : `Agent ${n.agent_version || 'astro-node'}`}
                                                </div>
                                            </td>
                                            <td className="ac-mono" style={{ fontSize: 12 }}>
                                                {n.fqdn}:{n.daemonListen || 8080}
                                            </td>
                                            <td>
                                                <span className={`ac-badge ${online ? 'ac-badge-running' : 'ac-badge-offline'}`}>
                                                    <span className={`ac-dot ${online ? 'ac-dot-pulse' : ''}`} />
                                                    {isLocal ? 'Local Online' : n.tunnelConnected ? 'WS Tunnel' : online ? 'Heartbeat' : 'Offline'}
                                                </span>
                                            </td>
                                            <td className="ac-mono" style={{ fontSize: 12 }}>
                                                {formatMb(n.memory)} / {formatMb(n.disk)}
                                            </td>
                                            <td className="ac-mono" style={{ fontSize: 11.5, color: 'var(--ac-muted)' }}>
                                                {isLocal ? 'internal' : n.daemon_token_masked || `${String(n.daemon_token_id || '').slice(0, 8)}…••••`}
                                            </td>
                                            <td style={{ textAlign: 'right' }}>
                                                <div style={{ display: 'inline-flex', gap: 5, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                                                    <button type="button" className="ac-btn ac-btn-xs" onClick={() => void openAllocations(n)}>
                                                        Ports
                                                    </button>
                                                    <button
                                                        type="button"
                                                        className="ac-btn ac-btn-xs"
                                                        onClick={() => setEditNodeFqdn({ id: n.id, name: n.name, fqdn: n.fqdn || '' })}
                                                        title="Update Node FQDN / IP"
                                                    >
                                                        <Edit3 size={11} /> FQDN
                                                    </button>
                                                    {!isLocal && (
                                                        <>
                                                            <button type="button" className="ac-btn ac-btn-xs" onClick={() => void revealNodeToken(n)} title="Reveal token & PM2 join command">
                                                                <Eye size={11.5} /> Join / Token
                                                            </button>
                                                            <button type="button" className="ac-btn ac-btn-xs ac-btn-warn" onClick={() => void rotateNodeToken(n)} title="Rotate node token secret">
                                                                <RotateCw size={11.5} /> Rotate
                                                            </button>
                                                            <button
                                                                type="button"
                                                                className="ac-btn ac-btn-xs ac-btn-danger"
                                                                onClick={() =>
                                                                    setConfirm({
                                                                        title: `Delete node ${n.name}?`,
                                                                        message: 'Remove this node record from the panel? Make sure no servers remain assigned to it.',
                                                                        run: async () => {
                                                                            await apiRequest(`/api/admin/nodes/${n.id}`, { method: 'DELETE' });
                                                                            toast.success('Node deleted.');
                                                                            await loadTab('nodes');
                                                                        },
                                                                    })
                                                                }
                                                            >
                                                                <Trash2 size={11.5} />
                                                            </button>
                                                        </>
                                                    )}
                                                </div>
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                </div>
            )}

            {/* 2B. LOCATIONS */}
            {tab === 'locations' && (
                <div className="ac-grid-2">
                    <form
                        className="ac-card ac-card-pad"
                        style={{ display: 'flex', flexDirection: 'column', gap: 12 }}
                        onSubmit={async (e) => {
                            e.preventDefault();
                            try {
                                await apiRequest('/api/admin/locations', {
                                    method: 'POST',
                                    body: JSON.stringify({ short: locShort.trim(), long: locLong.trim() }),
                                });
                                setLocShort('');
                                setLocLong('');
                                toast.success('Location created!');
                                await loadTab('locations');
                            } catch (err: any) {
                                toast.error(err?.message || 'Failed to create location.');
                            }
                        }}
                    >
                        <h2 className="ac-h2">Add Datacenter Location</h2>
                        <div>
                            <label className="ac-label">Short Code (e.g. in-bom, sg-1, eu-de)</label>
                            <input className="ac-input ac-mono" required value={locShort} onChange={(e) => setLocShort(e.target.value)} placeholder="sg-1" />
                        </div>
                        <div>
                            <label className="ac-label">Description</label>
                            <input className="ac-input" value={locLong} onChange={(e) => setLocLong(e.target.value)} placeholder="Singapore Low-Ping Region" />
                        </div>
                        <button type="submit" className="ac-btn ac-btn-primary ac-btn-sm" style={{ alignSelf: 'flex-start' }}>
                            <Plus size={14} /> Add Location
                        </button>
                    </form>
                    <div className="ac-card">
                        <div className="ac-panel-header"><h2 className="ac-h2">Locations ({locations.length})</h2></div>
                        <div className="ac-table-wrap">
                            <table className="ac-table">
                                <thead>
                                    <tr><th>ID</th><th>Code</th><th>Description</th></tr>
                                </thead>
                                <tbody>
                                    {locations.length === 0 ? (
                                        <tr><td colSpan={3} style={{ textAlign: 'center', color: 'var(--ac-muted)', padding: 24 }}>No locations yet.</td></tr>
                                    ) : (
                                        locations.map((l) => (
                                            <tr key={l.id}>
                                                <td className="ac-mono">#{l.id}</td>
                                                <td className="ac-mono" style={{ fontWeight: 700 }}>{l.short}</td>
                                                <td style={{ color: 'var(--ac-muted)' }}>{l.long || '—'}</td>
                                            </tr>
                                        ))
                                    )}
                                </tbody>
                            </table>
                        </div>
                    </div>
                </div>
            )}

            {/* 3. SERVERS */}
            {tab === 'servers' && (
                <div className="ac-card">
                    <div className="ac-panel-header">
                        <h2 className="ac-h2">All Servers ({servers.length})</h2>
                        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                            <button type="button" className="ac-btn ac-btn-sm" onClick={() => void openDiscoverModal()}>
                                <HardDrive size={14} /> Scan &amp; Recover Servers
                            </button>
                            <button type="button" className="ac-btn ac-btn-primary ac-btn-sm" onClick={() => setAddSrvOpen(true)}>
                                <Plus size={14} /> Create Server
                            </button>
                        </div>
                    </div>
                    <div className="ac-table-wrap">
                        <table className="ac-table">
                            <thead>
                                <tr>
                                    <th>Server</th>
                                    <th>Owner</th>
                                    <th>Node</th>
                                    <th>Resources</th>
                                    <th>Status</th>
                                    <th style={{ textAlign: 'right' }}>Actions</th>
                                </tr>
                            </thead>
                            <tbody>
                                {servers.map((s) => {
                                    const joinAddr =
                                        s.custom_domain ||
                                        s.subdomain_fqdn ||
                                        s.cf_tunnel_hostname ||
                                        (s.port ? `:${s.port}` : null);
                                    return (
                                    <tr key={s.id}>
                                        <td>
                                            <div style={{ fontWeight: 700 }}>{s.name}</div>
                                            <div className="ac-mono" style={{ fontSize: 11, color: 'var(--ac-muted)', display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                                                <span>{s.uuidShort || s.identifier}</span>
                                                {joinAddr && <span style={{ color: '#4ade80' }}>• {joinAddr}</span>}
                                            </div>
                                        </td>
                                        <td style={{ fontSize: 12.5 }}>{s.owner_username || s.owner_email || `#${s.owner_id}`}</td>
                                        <td style={{ fontSize: 12.5 }}>{s.node_name || `Node #${s.node_id}`}</td>
                                        <td className="ac-mono" style={{ fontSize: 12 }}>
                                            {formatMb(s.memory)} • {formatMb(s.disk)}
                                        </td>
                                        <td>
                                            <span className={`ac-badge ${s.status === 'suspended' ? 'ac-badge-danger' : 'ac-badge-running'}`}>
                                                {s.status || 'active'}
                                            </span>
                                        </td>
                                        <td style={{ textAlign: 'right' }}>
                                            <div style={{ display: 'inline-flex', gap: 5 }}>
                                                <button type="button" className="ac-btn ac-btn-xs" onClick={() => onOpenServer(s.uuidShort || s.identifier)}>
                                                    <ExternalLink size={11} /> Open
                                                </button>
                                                <button
                                                    type="button"
                                                    className="ac-btn ac-btn-xs ac-btn-warn"
                                                    onClick={async () => {
                                                        try {
                                                            await apiRequest(`/api/admin/servers/${s.id}/suspend`, { method: 'POST' });
                                                            toast.success(s.status === 'suspended' ? 'Server unsuspended.' : 'Server suspended.');
                                                            await loadTab('servers');
                                                        } catch (err: any) {
                                                            toast.error(err?.message || 'Action failed.');
                                                        }
                                                    }}
                                                >
                                                    <PauseCircle size={11} /> {s.status === 'suspended' ? 'Unsuspend' : 'Suspend'}
                                                </button>
                                                <button
                                                    type="button"
                                                    className="ac-btn ac-btn-xs ac-btn-danger"
                                                    onClick={() =>
                                                        setConfirm({
                                                            title: `Delete ${s.name}?`,
                                                            message: 'Permanently delete this server and its files (including on remote VPS nodes)? This cannot be undone.',
                                                            run: async () => {
                                                                await apiRequest(`/api/admin/servers/${s.id}`, { method: 'DELETE' });
                                                                toast.success('Server deleted.');
                                                                await loadTab('servers');
                                                            },
                                                        })
                                                    }
                                                >
                                                    <Trash2 size={11} />
                                                </button>
                                            </div>
                                        </td>
                                    </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                </div>
            )}

            {/* 4. USERS */}
            {tab === 'users' && (
                <div className="ac-card">
                    <div className="ac-panel-header">
                        <h2 className="ac-h2">Users ({users.length})</h2>
                        <button type="button" className="ac-btn ac-btn-primary ac-btn-sm" onClick={() => setAddUserOpen(true)}>
                            <Plus size={14} /> Create User
                        </button>
                    </div>
                    <div className="ac-table-wrap">
                        <table className="ac-table">
                            <thead>
                                <tr>
                                    <th>User</th>
                                    <th>Email</th>
                                    <th>Role</th>
                                    <th>Status</th>
                                    <th style={{ textAlign: 'right' }}>Actions</th>
                                </tr>
                            </thead>
                            <tbody>
                                {users.map((u) => (
                                    <tr key={u.id}>
                                        <td style={{ fontWeight: 600 }}>{u.username}</td>
                                        <td style={{ fontSize: 12.5, color: 'var(--ac-muted)' }}>{u.email}</td>
                                        <td>
                                            <span className={`ac-badge ${u.super_admin ? 'ac-badge-accent' : u.root_admin ? 'ac-badge-starting' : 'ac-badge-offline'}`}>
                                                {u.super_admin ? 'Super Admin' : u.root_admin ? 'Admin' : 'Member'}
                                            </span>
                                        </td>
                                        <td>
                                            <span className={`ac-badge ${u.account_status === 'pending' ? 'ac-badge-starting' : 'ac-badge-running'}`}>
                                                {u.account_status || 'active'}
                                            </span>
                                        </td>
                                        <td style={{ textAlign: 'right' }}>
                                            <div style={{ display: 'inline-flex', gap: 5 }}>
                                                {u.account_status === 'pending' && (
                                                    <>
                                                        <button
                                                            type="button"
                                                            className="ac-btn ac-btn-xs ac-btn-success"
                                                            onClick={async () => {
                                                                await apiRequest(`/api/admin/users/${u.id}/approve`, { method: 'POST' });
                                                                toast.success(`Approved ${u.username}`);
                                                                await loadTab('users');
                                                            }}
                                                        >
                                                            <CheckCircle2 size={11} /> Approve
                                                        </button>
                                                        <button
                                                            type="button"
                                                            className="ac-btn ac-btn-xs ac-btn-danger"
                                                            onClick={async () => {
                                                                await apiRequest(`/api/admin/users/${u.id}/reject`, { method: 'POST' });
                                                                toast.info(`Rejected ${u.username}`);
                                                                await loadTab('users');
                                                            }}
                                                        >
                                                            <XCircle size={11} /> Reject
                                                        </button>
                                                    </>
                                                )}
                                                {isSuperAdmin && !u.super_admin && (
                                                    <button
                                                        type="button"
                                                        className="ac-btn ac-btn-xs"
                                                        onClick={async () => {
                                                            try {
                                                                await apiRequest(`/api/admin/users/${u.id}/toggle-admin`, { method: 'POST' });
                                                                toast.success('Updated admin role.');
                                                                await loadTab('users');
                                                            } catch (err: any) {
                                                                toast.error(err?.message || 'Role toggle failed.');
                                                            }
                                                        }}
                                                    >
                                                        {u.root_admin ? 'Demote' : 'Make Admin'}
                                                    </button>
                                                )}
                                                {!u.super_admin && (
                                                    <button
                                                        type="button"
                                                        className="ac-btn ac-btn-xs"
                                                        onClick={() => setResetPwUser({ id: u.id, username: u.username, password: '' })}
                                                        title="Reset user password"
                                                    >
                                                        <Key size={11} /> Reset PW
                                                    </button>
                                                )}
                                                {!u.super_admin && u.id !== user?.id && (
                                                    <button
                                                        type="button"
                                                        className="ac-btn ac-btn-xs ac-btn-danger"
                                                        onClick={() =>
                                                            setConfirm({
                                                                title: `Delete ${u.username}?`,
                                                                message: 'Permanently delete this user account?',
                                                                run: async () => {
                                                                    await apiRequest(`/api/admin/users/${u.id}`, { method: 'DELETE' });
                                                                    toast.success('User deleted.');
                                                                    await loadTab('users');
                                                                },
                                                            })
                                                        }
                                                    >
                                                        <Trash2 size={11} />
                                                    </button>
                                                )}
                                            </div>
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </div>
            )}

            {/* 5. DISCORD BOTS */}
            {tab === 'bots' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                    {!isSuperAdmin && (
                        <div className="ac-card ac-card-pad" style={{ display: 'flex', gap: 10, alignItems: 'center', borderColor: 'rgba(245,158,11,0.4)' }}>
                            <AlertTriangle size={18} style={{ color: '#fbbf24' }} />
                            <span style={{ fontSize: 13 }}>Bot token creation & lifecycle controls require <strong>Super Admin</strong> privilege (run <span className="ac-mono">bash install.sh</span> option 7 on the VPS).</span>
                        </div>
                    )}
                    <div className="ac-card">
                        <div className="ac-panel-header">
                            <h2 className="ac-h2">Discord Hosting Bots ({bots.length} / 10)</h2>
                            {isSuperAdmin && (
                                <button type="button" className="ac-btn ac-btn-primary ac-btn-sm" onClick={() => setAddBotOpen(true)}>
                                    <Plus size={14} /> Add Bot
                                </button>
                            )}
                        </div>
                        <div className="ac-card-pad" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                            {bots.length === 0 ? (
                                <div className="ac-muted" style={{ textAlign: 'center', padding: 28 }}>No Discord bots configured yet.</div>
                            ) : (
                                bots.map((b) => (
                                    <div key={b.id} style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 12, padding: '12px 14px', borderRadius: 12, background: 'rgba(255,255,255,0.03)', border: '1px solid var(--ac-border)' }}>
                                        <div>
                                            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                                                <strong style={{ fontSize: 14.5 }}>{b.name}</strong>
                                                <span className="ac-badge ac-badge-accent" style={b.embed_color ? { borderColor: b.embed_color, color: b.embed_color } : undefined}>
                                                    Brand: {b.brand_name || window.SiteConfiguration?.name || 'Panel Name'}
                                                </span>
                                                <span className={`ac-badge ${b.status === 'online' ? 'ac-badge-running' : b.status === 'error' ? 'ac-badge-danger' : 'ac-badge-offline'}`}>
                                                    <span className={`ac-dot ${b.status === 'online' ? 'ac-dot-pulse' : ''}`} />
                                                    {b.status || 'offline'}
                                                </span>
                                                <span className="ac-kbd">prefix: {b.prefix || '!'}</span>
                                            </div>
                                            <div style={{ fontSize: 11.5, color: 'var(--ac-muted)', marginTop: 3 }}>
                                                AES-256-GCM Token • Guild: {b.guild_id || 'Global'}
                                                {b.panel_url ? ` • Panel URL: ${b.panel_url}` : ''}
                                            </div>
                                            {b.lastError && (
                                                <div style={{ fontSize: 11.5, color: '#fca5a5', marginTop: 4 }}>{b.lastError}</div>
                                            )}
                                        </div>
                                        {isSuperAdmin && (
                                            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                                                <button
                                                    type="button"
                                                    className="ac-btn ac-btn-xs"
                                                    onClick={() => openEditBot(b)}
                                                    title="Configure bot white-label branding, permissions & commands"
                                                >
                                                    <Sliders size={11} /> Configure / Brand
                                                </button>
                                                {b.status === 'online' || b.status === 'connecting' ? (
                                                    <button
                                                        type="button"
                                                        className="ac-btn ac-btn-xs ac-btn-danger"
                                                        onClick={async () => {
                                                            await apiRequest(`/api/admin/bots/${b.id}/stop`, { method: 'POST' });
                                                            toast.info(`Stopped ${b.name}`);
                                                            await loadTab('bots');
                                                        }}
                                                    >
                                                        <Square size={11} /> Stop
                                                    </button>
                                                ) : (
                                                    <button
                                                        type="button"
                                                        className="ac-btn ac-btn-xs ac-btn-success"
                                                        onClick={async () => {
                                                            try {
                                                                await apiRequest(`/api/admin/bots/${b.id}/start`, { method: 'POST' });
                                                                toast.success(`Starting ${b.name}…`);
                                                                setTimeout(() => void loadTab('bots'), 1500);
                                                            } catch (err: any) {
                                                                toast.error(err?.message || 'Start failed.');
                                                            }
                                                        }}
                                                    >
                                                        <Play size={11} /> Start
                                                    </button>
                                                )}
                                                <button
                                                    type="button"
                                                    className="ac-btn ac-btn-xs ac-btn-danger"
                                                    onClick={() =>
                                                        setConfirm({
                                                            title: `Delete bot ${b.name}?`,
                                                            message: 'Stop and permanently remove this bot configuration?',
                                                            run: async () => {
                                                                await apiRequest(`/api/admin/bots/${b.id}`, { method: 'DELETE' });
                                                                toast.success('Bot deleted.');
                                                                await loadTab('bots');
                                                            },
                                                        })
                                                    }
                                                >
                                                    <Trash2 size={11} />
                                                </button>
                                            </div>
                                        )}
                                    </div>
                                ))
                            )}
                        </div>
                    </div>
                </div>
            )}

            {/* 6. WHITE-LABEL BRANDING & SETTINGS */}
            {tab === 'settings' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                    <SuperAdminDomainsCard
                        isSuperAdmin={isSuperAdmin}
                        defaultTargetHost={playTargetHost}
                        onActiveDomainChanged={(dom, tgt) => {
                            setPlayBaseDomain(dom);
                            if (tgt !== undefined) setPlayTargetHost(tgt);
                        }}
                    />
                    <div className="ac-grid-2" style={{ alignItems: 'start' }}>
                    <form onSubmit={saveSettings} className="ac-card ac-card-pad" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                        <div>
                            <h2 className="ac-h2">White-Label Branding Studio</h2>
                            <p className="ac-muted" style={{ fontSize: 12, margin: '4px 0 0' }}>
                                Customize your hosting brand across the Web Panel, page title, console prefix, server expiry messages, and every Discord bot (each bot can also override its own brand name!).
                            </p>
                        </div>
                        <div className="ac-grid-2" style={{ gap: 10 }}>
                            <div>
                                <label className="ac-label">Hosting / Panel Name</label>
                                <input className="ac-input" required value={appName} onChange={(e) => setAppName(e.target.value)} placeholder="TradeHost MC" />
                            </div>
                            <div>
                                <label className="ac-label">Console Prompt Prefix</label>
                                <input className="ac-input ac-mono" value={consolePrefix} onChange={(e) => setConsolePrefix(e.target.value)} placeholder="auto-from-name" />
                            </div>
                        </div>
                        <div>
                            <label className="ac-label">Tagline / Subtitle</label>
                            <input className="ac-input" value={appTagline} onChange={(e) => setAppTagline(e.target.value)} placeholder="High-Performance Minecraft Hosting" />
                        </div>
                        <div className="ac-grid-2" style={{ gap: 10 }}>
                            <div>
                                <label className="ac-label">Custom Logo URL (optional)</label>
                                <input className="ac-input" value={appLogo} onChange={(e) => setAppLogo(e.target.value)} placeholder="https://example.com/logo.png" />
                            </div>
                            <div>
                                <label className="ac-label">Default Biome Theme (new users)</label>
                                <select className="ac-select" value={defaultTheme} onChange={(e) => setDefaultTheme(e.target.value)}>
                                    {ASTRO_THEMES.map((t) => (
                                        <option key={t.id} value={t.id}>{t.name}</option>
                                    ))}
                                </select>
                            </div>
                        </div>
                        <div className="ac-grid-2" style={{ gap: 10 }}>
                            <div>
                                <label className="ac-label">Public Panel URL (for Discord Bots)</label>
                                <input className="ac-input ac-mono" value={botPanelUrl} onChange={(e) => setBotPanelUrl(e.target.value)} placeholder="https://panel.yourdomain.com" />
                            </div>
                            <div>
                                <label className="ac-label">Discord / Support URL (optional)</label>
                                <input className="ac-input ac-mono" value={supportUrl} onChange={(e) => setSupportUrl(e.target.value)} placeholder="https://discord.gg/..." />
                            </div>
                        </div>
                        <div>
                            <label className="ac-label">Default Discord <code className="ac-mono">!panel</code> Message (optional)</label>
                            <textarea className="ac-textarea" rows={2} value={botPanelMessage} onChange={(e) => setBotPanelMessage(e.target.value)} placeholder="Leave blank to auto-show Panel URL + Register link" />
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '10px 12px', borderRadius: 10, background: 'rgba(255,255,255,0.03)', border: '1px solid var(--ac-border)' }}>
                            <div>
                                <div style={{ fontWeight: 600, fontSize: 13.5 }}>Allow Public Registration</div>
                                <div style={{ fontSize: 12, color: 'var(--ac-muted)' }}>When disabled, only admins can create new user accounts.</div>
                            </div>
                            <button type="button" className={`ac-switch ${registrationEnabled ? 'on' : ''}`} onClick={() => setRegistrationEnabled((v) => !v)} aria-label="Toggle registration" />
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '10px 12px', borderRadius: 10, background: 'rgba(255,255,255,0.03)', border: '1px solid var(--ac-border)' }}>
                            <div>
                                <div style={{ fontWeight: 600, fontSize: 13.5 }}>Require Admin Approval</div>
                                <div style={{ fontSize: 12, color: 'var(--ac-muted)' }}>New signups wait in the pending queue until approved.</div>
                            </div>
                            <button type="button" className={`ac-switch ${approvalRequired ? 'on' : ''}`} onClick={() => setApprovalRequired((v) => !v)} aria-label="Toggle admin approval" />
                        </div>
                        {isSuperAdmin && (
                        <div style={{ marginTop: 6, paddingTop: 14, borderTop: '1px solid var(--ac-border)', display: 'flex', flexDirection: 'column', gap: 11 }}>
                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                                <div>
                                    <div style={{ fontWeight: 700, fontSize: 14, display: 'flex', alignItems: 'center', gap: 7 }}>
                                        <Globe2 size={15} style={{ color: '#34d399' }} /> Advanced Hostname Router &amp; Cloudflare Auto-DNS
                                        <span className="ac-badge" style={{ fontSize: 9.5, background: 'rgba(251,191,36,0.14)', color: '#fde68a' }}>SUPER ADMIN</span>
                                    </div>
                                    <div style={{ fontSize: 11.5, color: 'var(--ac-muted)' }}>
                                        Auto-assigns <code className="ac-mono">&lt;server&gt;.{playBaseDomain || 'yourdomain.com'}</code> to every server and routes Java connections by hostname across Local &amp; WS Tunnel remote nodes!
                                    </div>
                                </div>
                                {routerStatus && (
                                    <span
                                        className={`ac-badge ${routerStatus.running ? 'ac-badge-running' : mcRouterEnabled ? 'ac-badge-warn' : ''}`}
                                        style={{ fontSize: 10.5 }}
                                        title={routerStatus.lastError || ''}
                                    >
                                        {routerStatus.running
                                            ? `Router Live :${routerStatus.port}`
                                            : mcRouterEnabled
                                              ? `Error: ${routerStatus.lastError || 'stopped'}`
                                              : 'Router Off'}
                                    </span>
                                )}
                            </div>
                            <div className="ac-grid-2" style={{ gap: 10 }}>
                                <div>
                                    <label className="ac-label">Base Play Domain (auto-derived from panel domain)</label>
                                    <input
                                        className="ac-input ac-mono"
                                        placeholder="pinehut.dpdns.org"
                                        value={playBaseDomain}
                                        onChange={(e) => setPlayBaseDomain(e.target.value)}
                                    />
                                </div>
                                <div>
                                    <label className="ac-label">Public Target Host / Playit `host:port` / VPS IP</label>
                                    <input
                                        className="ac-input ac-mono"
                                        placeholder="203.0.113.10 OR my-tunnel.gl.joinmc.link:31415 (blank = Auto-Bore)"
                                        value={playTargetHost}
                                        onChange={(e) => setPlayTargetHost(e.target.value)}
                                    />
                                </div>
                            </div>
                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, padding: '10px 12px', borderRadius: 10, background: 'rgba(16,185,129,0.06)', border: '1px solid rgba(52,211,153,0.25)' }}>
                                <div>
                                    <div style={{ fontWeight: 600, fontSize: 13 }}>Enable Built-In Minecraft Java Hostname Router</div>
                                    <div style={{ fontSize: 11.5, color: 'var(--ac-muted)' }}>
                                        Listens on TCP port {mcRouterPort || '25565'} and forwards <code className="ac-mono">&lt;servername&gt;.{playBaseDomain || 'yourdomain.com'}</code> to the right local or remote NAT node automatically. (Tip: if a server already uses 25565 and you use Playit/Auto-Bore, set Router Port to <code className="ac-mono">25560</code>!)
                                    </div>
                                </div>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
                                    <input
                                        type="number"
                                        className="ac-input ac-mono"
                                        style={{ width: 88, padding: '5px 8px', fontSize: 12 }}
                                        min={1024}
                                        max={65535}
                                        value={mcRouterPort}
                                        onChange={(e) => setMcRouterPort(e.target.value)}
                                        title="Router TCP Port (default 25565, or 25560 with NAT relay)"
                                    />
                                    <button type="button" className={`ac-switch ${mcRouterEnabled ? 'on' : ''}`} onClick={() => setMcRouterEnabled((v) => !v)} aria-label="Toggle Minecraft Hostname Router" />
                                </div>
                            </div>
                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, padding: '10px 12px', borderRadius: 10, background: 'rgba(56,189,248,0.06)', border: '1px solid rgba(56,189,248,0.25)' }}>
                                <div>
                                    <div style={{ fontWeight: 600, fontSize: 13, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                                        Built-In Free NAT Relay (bore.pub → MC Router)
                                        {routerStatus?.relayEndpoint && (
                                            <span className="ac-badge ac-badge-running ac-mono" style={{ fontSize: 10 }}>
                                                Relay: {routerStatus.relayEndpoint}
                                            </span>
                                        )}
                                        {!routerStatus?.relayEndpoint && mcRouterAutoBore && routerStatus?.relayError && (
                                            <span className="ac-badge ac-badge-warn" style={{ fontSize: 10 }}>
                                                {routerStatus.relayError}
                                            </span>
                                        )}
                                    </div>
                                    <div style={{ fontSize: 11.5, color: 'var(--ac-muted)' }}>
                                        For NAT VPSes with <strong>NO public IP / NO playit.gg</strong>: opens 1 free TCP tunnel to the router and auto-updates every server&apos;s <code className="ac-mono">&lt;name&gt;.{playBaseDomain || 'yourdomain.com'}</code> Cloudflare SRV record (leave Public Target Host blank to use this).
                                    </div>
                                </div>
                                <button
                                    type="button"
                                    className={`ac-switch ${mcRouterAutoBore ? 'on' : ''}`}
                                    onClick={() => {
                                        setMcRouterAutoBore((v) => {
                                            const next = !v;
                                            if (next) setMcRouterEnabled(true);
                                            return next;
                                        });
                                    }}
                                    aria-label="Toggle Built-In Free NAT Relay"
                                />
                            </div>
                            <div className="ac-grid-2" style={{ gap: 10 }}>
                                <div>
                                    <label className="ac-label">Cloudflare Zone ID (optional — auto-detected from token!)</label>
                                    <input
                                        className="ac-input ac-mono"
                                        placeholder="Auto-detected automatically when API Token is saved"
                                        value={cfZoneId}
                                        onChange={(e) => setCfZoneId(e.target.value)}
                                    />
                                </div>
                                <div>
                                    <label className="ac-label">
                                        Cloudflare DNS API Token {hasCfToken && !clearCfToken ? <span style={{ color: '#4ade80' }}>(Saved · Encrypted)</span> : '(required for auto-DNS)'}
                                    </label>
                                    <div style={{ display: 'flex', gap: 6 }}>
                                        <input
                                            type="password"
                                            className="ac-input ac-mono"
                                            placeholder={hasCfToken && !clearCfToken ? '•••••••• (enter new to replace)' : 'Zone:DNS:Edit + Zone:Read token'}
                                            value={cfApiToken}
                                            onChange={(e) => {
                                                setCfApiToken(e.target.value);
                                                if (e.target.value) setClearCfToken(false);
                                            }}
                                        />
                                        {hasCfToken && !clearCfToken && (
                                            <button type="button" className="ac-btn ac-btn-xs ac-btn-danger" onClick={() => setClearCfToken(true)}>
                                                Clear
                                            </button>
                                        )}
                                    </div>
                                </div>
                            </div>
                            {hasCfToken && !clearCfToken && (
                                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
                                    <button
                                        type="button"
                                        className="ac-btn ac-btn-xs"
                                        disabled={syncingDns}
                                        onClick={() => void handleSyncAllCloudflareDns()}
                                        style={{ borderColor: 'rgba(52,211,153,0.45)', color: '#a7f3d0' }}
                                    >
                                        <RefreshCw size={12} className={syncingDns ? 'ac-spin' : ''} />{' '}
                                        {syncingDns ? 'Syncing all subdomains to Cloudflare…' : 'Sync All Existing Server Subdomains to Cloudflare DNS'}
                                    </button>
                                    <span style={{ fontSize: 11, color: 'var(--ac-muted)' }}>
                                        New servers &amp; renames also sync automatically!
                                    </span>
                                </div>
                            )}
                            {dnsSyncSummary && (
                                <div
                                    style={{
                                        fontSize: 11.5,
                                        padding: '8px 11px',
                                        borderRadius: 8,
                                        border: `1px solid ${dnsSyncSummary.ok ? 'rgba(52,211,153,0.4)' : 'rgba(251,191,36,0.45)'}`,
                                        background: dnsSyncSummary.ok ? 'rgba(16,185,129,0.08)' : 'rgba(245,158,11,0.08)',
                                        color: dnsSyncSummary.ok ? '#a7f3d0' : '#fde68a',
                                    }}
                                >
                                    {dnsSyncSummary.ok ? (
                                        <>
                                            ✓ Synced <strong>{dnsSyncSummary.synced}/{dnsSyncSummary.total}</strong> subdomain SRV record(s) →{' '}
                                            <code className="ac-mono">{dnsSyncSummary.effectiveTarget}</code>
                                            {dnsSyncSummary.wildcardSynced ? ' (+ wildcard * A Grey Cloud)' : ''}. Players can join{' '}
                                            <code className="ac-mono">&lt;name&gt;.{playBaseDomain || 'domain'}</code> with no port!
                                        </>
                                    ) : (
                                        <>
                                            ⚠ DNS Sync: {dnsSyncSummary.synced ?? 0}/{dnsSyncSummary.total ?? 0} synced.{' '}
                                            {dnsSyncSummary.errors?.[0] || 'Check API token permissions (Zone:Read + Zone:DNS:Edit).'}
                                        </>
                                    )}
                                </div>
                            )}
                            <div style={{ fontSize: 11.5, color: 'var(--ac-muted)', padding: '8px 11px', borderRadius: 8, background: 'rgba(15,23,42,0.5)', border: '1px solid var(--ac-border)', lineHeight: 1.6 }}>
                                <strong>Auto-Subdomain Works on ANY VPS (pick 1):</strong>
                                <br />• <strong>Public IP VPS:</strong> Enter VPS IPv4 + save CF Token (auto-creates <code className="ac-mono">A * → IP</code> <strong style={{ color: '#fde68a' }}>Grey Cloud ☁️ DNS Only</strong>).
                                <br />• <strong>NAT VPS + playit.gg:</strong> Point 1 playit.gg TCP tunnel → <code className="ac-mono">127.0.0.1:{mcRouterPort || '25565'}</code>, paste <code className="ac-mono">xxx.gl.joinmc.link:PORT</code> above + save CF Token.
                                <br />• <strong>NAT VPS (Free, Zero Playit):</strong> Leave Target Host blank, turn <strong>ON</strong> both Router + <strong>Free NAT Relay (bore.pub)</strong> + save CF Token!
                            </div>
                        </div>
                        )}

                        {/* VPS Crash / Reboot Auto-Restart & Self-Healing */}
                        <div style={{ marginTop: 6, paddingTop: 14, borderTop: '1px solid var(--ac-border)', display: 'flex', flexDirection: 'column', gap: 11 }}>
                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                                <div>
                                    <div style={{ fontWeight: 700, fontSize: 14, display: 'flex', alignItems: 'center', gap: 7 }}>
                                        <RefreshCw size={15} style={{ color: 'var(--ac-accent)' }} /> VPS Crash &amp; Reboot Auto-Restart
                                        <span className={`ac-badge ${autoRestartServers ? 'ac-badge-success' : 'ac-badge-muted'}`} style={{ fontSize: 9.5 }}>
                                            {autoRestartServers ? 'SELF-HEALING ON' : 'PAUSED'}
                                        </span>
                                    </div>
                                    <div style={{ fontSize: 12, color: 'var(--ac-muted)', marginTop: 2 }}>
                                        Automatically boots previously-running Minecraft servers when the Panel VPS restarts or a Remote Node VPS reconnects after a crash/reboot.
                                        {bootRecoveryStats ? (
                                            <span>
                                                {' '}• <strong>{bootRecoveryStats.autoStartEnabledCount}/{bootRecoveryStats.totalServers}</strong> enabled ·{' '}
                                                <strong>{bootRecoveryStats.armedForBootCount}</strong> armed
                                            </span>
                                        ) : null}
                                    </div>
                                </div>
                                <button
                                    type="button"
                                    className="ac-btn ac-btn-xs"
                                    disabled={bootRecoveryBusy}
                                    onClick={async () => {
                                        setBootRecoveryBusy(true);
                                        try {
                                            const r = await apiRequest<any>('/api/admin/servers/boot-recovery/run', { method: 'POST' });
                                            const started = Array.isArray(r?.started) ? r.started : [];
                                            if (started.length > 0) {
                                                toast.success(`Auto-started ${started.length} server(s): ${started.join(', ')}`);
                                            } else {
                                                toast.info('Recovery check complete — all armed servers are already running or none were marked active.');
                                            }
                                        } catch (err: any) {
                                            toast.error(err?.message || 'Boot recovery check failed.');
                                        } finally {
                                            setBootRecoveryBusy(false);
                                        }
                                    }}
                                >
                                    <RefreshCw size={12} className={bootRecoveryBusy ? 'ac-spin' : ''} /> Run Recovery Check Now
                                </button>
                            </div>

                            <div className="ac-grid-2" style={{ gap: 10 }}>
                                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '10px 12px', borderRadius: 10, background: 'rgba(255,255,255,0.03)', border: '1px solid var(--ac-border)' }}>
                                    <div>
                                        <div style={{ fontWeight: 600, fontSize: 13 }}>Auto-Restart Servers After Reboot</div>
                                        <div style={{ fontSize: 11.5, color: 'var(--ac-muted)' }}>Staggered boot for local &amp; remote nodes on reconnect.</div>
                                    </div>
                                    <button
                                        type="button"
                                        className={`ac-switch ${autoRestartServers ? 'on' : ''}`}
                                        onClick={() => setAutoRestartServers((v) => !v)}
                                        aria-label="Toggle automatic server restart after VPS reboot"
                                    />
                                </div>
                                <div>
                                    <label className="ac-label">Stagger Delay Between Servers (sec)</label>
                                    <input
                                        type="number"
                                        min={1}
                                        max={60}
                                        className="ac-input ac-mono"
                                        value={autoRestartDelaySec}
                                        onChange={(e) => setAutoRestartDelaySec(e.target.value)}
                                    />
                                </div>
                            </div>

                            <div style={{ padding: '10px 12px', borderRadius: 10, background: 'rgba(99,102,241,0.08)', border: '1px solid rgba(99,102,241,0.28)', fontSize: 11.5, display: 'flex', flexDirection: 'column', gap: 6 }}>
                                <div style={{ fontWeight: 600, color: 'var(--ac-text)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
                                    <span>24/7 Watchdog &amp; Boot Auto-Heal (PM2 25s daemon + systemd + cron + Error 1033 auto-fix):</span>
                                    {watchdogStatus ? (
                                        <span style={{ display: 'inline-flex', gap: 6, flexWrap: 'wrap' }}>
                                            <span className={`ac-badge ${watchdogStatus.panelOk ? 'ac-badge-success' : 'ac-badge-danger'}`} style={{ fontSize: 9.5 }}>
                                                PANEL {watchdogStatus.panelOk ? 'OK' : 'CHECK'}
                                            </span>
                                            {watchdogStatus.tunnelOk !== null && watchdogStatus.tunnelOk !== undefined && (
                                                <span className={`ac-badge ${watchdogStatus.tunnelOk ? 'ac-badge-success' : 'ac-badge-warn'}`} style={{ fontSize: 9.5 }}>
                                                    TUNNEL {watchdogStatus.tunnelMode ? `[${watchdogStatus.tunnelMode.toUpperCase()}] ` : ''}
                                                    {watchdogStatus.tunnelOk ? 'READY' : 'HEALING'}
                                                    {typeof watchdogStatus.tunnelReadyConnections === 'number' && watchdogStatus.tunnelReadyConnections >= 0
                                                        ? ` (${watchdogStatus.tunnelReadyConnections} conns · ${(watchdogStatus.tunnelProtocol || 'http2').toUpperCase()})`
                                                        : ''}
                                                </span>
                                            )}
                                            {typeof watchdogStatus.publicHttpCode === 'number' && watchdogStatus.publicHttpCode > 0 && (
                                                <span className={`ac-badge ${watchdogStatus.publicHttpCode === 200 ? 'ac-badge-info' : 'ac-badge-warn'}`} style={{ fontSize: 9.5 }}>
                                                    HTTP {watchdogStatus.publicHttpCode}
                                                </span>
                                            )}
                                            <span className="ac-badge ac-badge-muted" style={{ fontSize: 9.5 }}>
                                                HEALS: {watchdogStatus.restartsTotal ?? 0}
                                            </span>
                                        </span>
                                    ) : null}
                                </div>
                                {watchdogStatus?.updatedAt && (
                                    <div style={{ fontSize: 11, color: 'var(--ac-muted)' }}>
                                        Last check: <span className="ac-mono">{watchdogStatus.updatedAt}</span> · Status:{' '}
                                        <span className="ac-mono">{watchdogStatus.lastAction || 'healthy'}</span>
                                        {watchdogStatus.quickUrl ? (
                                            <>
                                                {' '}· Quick URL:{' '}
                                                <a href={watchdogStatus.quickUrl} target="_blank" rel="noreferrer" className="ac-mono" style={{ color: '#6ee7b7' }}>
                                                    {watchdogStatus.quickUrl}
                                                </a>
                                            </>
                                        ) : null}
                                    </div>
                                )}
                                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                                    <code className="ac-mono" style={{ fontSize: 11, color: '#c7d2fe' }}>bash scripts/setup-autostart.sh --panel</code>
                                    <button
                                        type="button"
                                        className="ac-btn ac-btn-xs"
                                        onClick={() => void copyToClipboard('bash scripts/setup-autostart.sh --panel').then(() => toast.success('Copied Panel VPS autostart command!'))}
                                    >
                                        <Copy size={11} /> Copy Panel Cmd
                                    </button>
                                </div>
                                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                                    <code className="ac-mono" style={{ fontSize: 11, color: '#c7d2fe' }}>bash scripts/setup-autostart.sh --node</code>
                                    <button
                                        type="button"
                                        className="ac-btn ac-btn-xs"
                                        onClick={() => void copyToClipboard('bash scripts/setup-autostart.sh --node').then(() => toast.success('Copied Remote Node VPS autostart command!'))}
                                    >
                                        <Copy size={11} /> Copy Node Cmd
                                    </button>
                                </div>
                                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                                    <code className="ac-mono" style={{ fontSize: 11, color: '#c7d2fe' }}>bash scripts/start-all.sh --panel --foreground</code>
                                    <button
                                        type="button"
                                        className="ac-btn ac-btn-xs"
                                        onClick={() => void copyToClipboard('bash scripts/start-all.sh --panel --foreground').then(() => toast.success('Copied container startup command!'))}
                                    >
                                        <Copy size={11} /> Copy Container Entry
                                    </button>
                                </div>
                            </div>
                        </div>

                        <button type="submit" className="ac-btn ac-btn-primary" style={{ alignSelf: 'flex-start' }}>
                            <Save size={14} /> Save All Settings
                        </button>
                    </form>

                    {/* Live Discord !panel Preview */}
                    <div className="ac-card ac-card-pad" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                        <h3 className="ac-h2">Live Discord <code className="ac-mono">!panel</code> Preview</h3>
                        <p className="ac-muted" style={{ fontSize: 12, margin: 0 }}>
                            When a user runs <span className="ac-mono">!panel</span> in Discord (without a per-bot override), this exact embed appears — zero hardcoded branding:
                        </p>
                        <div style={{ background: '#2b2d31', borderRadius: 10, padding: '14px 16px', borderLeft: '4px solid #10b981', color: '#dbdee1', fontFamily: 'sans-serif' }}>
                            <div style={{ fontSize: 15, fontWeight: 700, color: '#ffffff', marginBottom: 6 }}>
                                {(appName || 'Your Host').trim()} Panel
                            </div>
                            <div style={{ fontSize: 13, color: '#00a8fc', whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}>
                                {botPanelMessage.trim() || (botPanelUrl.trim() || window.location.origin)}
                            </div>
                            <div style={{ fontSize: 11, color: '#949ba4', marginTop: 10 }}>
                                {(appName || 'Your Host').trim()} • Live Server Manager
                            </div>
                        </div>
                        <div style={{ fontSize: 11.5, color: 'var(--ac-muted)', padding: '8px 10px', borderRadius: 8, background: 'rgba(255,255,255,0.025)', border: '1px solid var(--ac-border)' }}>
                            <strong>Multi-Hosting Tip:</strong> Running multiple Discord bots on this same VPS? Open <strong>Discord Bots → Configure / Brand</strong> on each bot to give every bot its own independent <em>Brand Name</em>, <em>Panel URL</em>, <em>Embed Color</em>, and <em>Footer</em> — or type <span className="ac-mono">!editbrand TradeHost MC</span> directly in Discord!
                        </div>
                    </div>
                    </div>
                </div>
            )}

            {/* 7. APPLICATION API KEYS */}
            {tab === 'api' && (
                <div className="ac-grid-2">
                    <form
                        className="ac-card ac-card-pad"
                        style={{ display: 'flex', flexDirection: 'column', gap: 12 }}
                        onSubmit={async (e) => {
                            e.preventDefault();
                            try {
                                const r = await apiRequest<any>('/api/admin/api-keys', {
                                    method: 'POST',
                                    body: JSON.stringify({ memo: newKeyMemo.trim() || 'Application API Key' }),
                                });
                                setCreatedAppKey(r?.token || r?.secret || '');
                                setNewKeyMemo('');
                                toast.success('Application API key created (ptla_)!');
                                await loadTab('api');
                            } catch (err: any) {
                                toast.error(err?.message || 'Failed to create key.');
                            }
                        }}
                    >
                        <h2 className="ac-h2">Create Application Key (ptla_)</h2>
                        <div>
                            <label className="ac-label">Memo / Integration Name</label>
                            <input className="ac-input" required value={newKeyMemo} onChange={(e) => setNewKeyMemo(e.target.value)} placeholder="Billing portal / WHMCS" />
                        </div>
                        <button type="submit" className="ac-btn ac-btn-primary ac-btn-sm" style={{ alignSelf: 'flex-start' }}>
                            <Plus size={14} /> Generate Key
                        </button>
                        {createdAppKey && (
                            <div className="ac-code-box" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                                <span>{createdAppKey}</span>
                                <button type="button" className="ac-btn ac-btn-xs" onClick={() => void copyToClipboard(createdAppKey).then(() => toast.success('Copied!'))}>
                                    <Copy size={11} />
                                </button>
                            </div>
                        )}
                    </form>
                    <div className="ac-card">
                        <div className="ac-panel-header"><h2 className="ac-h2">Active Application Keys ({apiKeys.length})</h2></div>
                        <div className="ac-card-pad" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                            {apiKeys.length === 0 ? (
                                <span className="ac-muted">No application keys created yet.</span>
                            ) : (
                                apiKeys.map((k) => (
                                    <div key={k.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '8px 10px', borderRadius: 8, background: 'rgba(255,255,255,0.03)', border: '1px solid var(--ac-border)' }}>
                                        <div>
                                            <div className="ac-mono" style={{ fontSize: 12 }}>{k.identifier}••••</div>
                                            <div style={{ fontSize: 11.5, color: 'var(--ac-muted)' }}>{k.memo}</div>
                                        </div>
                                        <button
                                            type="button"
                                            className="ac-btn ac-btn-xs ac-btn-danger"
                                            onClick={async () => {
                                                await apiRequest(`/api/admin/api-keys/${k.id}`, { method: 'DELETE' });
                                                toast.success('Revoked key.');
                                                await loadTab('api');
                                            }}
                                        >
                                            <Trash2 size={11} />
                                        </button>
                                    </div>
                                ))
                            )}
                        </div>
                    </div>
                </div>
            )}

            {/* Modal: Revealed Node Token & PM2 Join Command */}
            {revealedNode && (
                <div className="ac-modal-overlay" onClick={() => setRevealedNode(null)}>
                    <div className="ac-modal" onClick={(e) => e.stopPropagation()}>
                        <div className="ac-panel-header">
                            <h3 className="ac-h2">Connect {revealedNode.name}</h3>
                            <button type="button" className="ac-btn ac-btn-ghost ac-btn-icon" onClick={() => setRevealedNode(null)}><X size={16} /></button>
                        </div>
                        <div className="ac-modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                            <p className="ac-muted" style={{ fontSize: 12.5, margin: 0 }}>
                                Keep this token secret — never paste it into public chat or GitHub issues. It establishes an encrypted reverse WebSocket tunnel back to this panel.
                            </p>
                            <div>
                                <label className="ac-label">Token ID</label>
                                <div className="ac-code-box">{revealedNode.tokenId}</div>
                            </div>
                            <div>
                                <label className="ac-label">Token Secret</label>
                                <div className="ac-code-box">{revealedNode.token}</div>
                            </div>
                            {revealedNode.joinCmd && (
                                <div>
                                    <label className="ac-label">One-Line PM2 Join Command (run inside astro-cloud folder on worker VPS)</label>
                                    <div className="ac-code-box">{revealedNode.joinCmd}</div>
                                    <button
                                        type="button"
                                        className="ac-btn ac-btn-primary ac-btn-sm"
                                        style={{ marginTop: 8 }}
                                        onClick={() => void copyToClipboard(revealedNode.joinCmd).then(() => toast.success('Copied PM2 join command!'))}
                                    >
                                        <Copy size={13} /> Copy PM2 Join Command
                                    </button>
                                </div>
                            )}
                        </div>
                    </div>
                </div>
            )}

            {/* Modal: Node Allocations */}
            {allocNode && (
                <div className="ac-modal-overlay" onClick={() => setAllocNode(null)}>
                    <div className="ac-modal" onClick={(e) => e.stopPropagation()}>
                        <div className="ac-panel-header">
                            <h3 className="ac-h2">Ports — {allocNode.name}</h3>
                            <button type="button" className="ac-btn ac-btn-ghost ac-btn-icon" onClick={() => setAllocNode(null)}><X size={16} /></button>
                        </div>
                        <div className="ac-modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                            <form onSubmit={addAllocations} style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                                <input className="ac-input ac-input-sm ac-mono" style={{ width: 120 }} value={newAllocIp} onChange={(e) => setNewAllocIp(e.target.value)} placeholder="0.0.0.0" />
                                <input className="ac-input ac-input-sm ac-mono" style={{ flex: 1 }} value={newAllocPorts} onChange={(e) => setNewAllocPorts(e.target.value)} placeholder="25565-25575" />
                                <input className="ac-input ac-input-sm" style={{ width: 140 }} value={newAllocAlias} onChange={(e) => setNewAllocAlias(e.target.value)} placeholder="Alias (optional)" />
                                <button type="submit" className="ac-btn ac-btn-primary ac-btn-sm">Add</button>
                            </form>
                            <div style={{ maxHeight: 280, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 6 }}>
                                {allocList.map((a) => (
                                    <div key={a.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '7px 10px', borderRadius: 8, background: 'rgba(255,255,255,0.03)', border: '1px solid var(--ac-border)' }}>
                                        <span className="ac-mono" style={{ fontSize: 12.5 }}>
                                            {a.ip}:{a.port} {a.ip_alias ? `(${a.ip_alias})` : ''}
                                        </span>
                                        {a.server_id ? (
                                            <span className="ac-badge ac-badge-accent">In use</span>
                                        ) : (
                                            <button
                                                type="button"
                                                className="ac-btn ac-btn-xs ac-btn-danger"
                                                onClick={async () => {
                                                    await apiRequest(`/api/admin/allocations/${a.id}`, { method: 'DELETE' });
                                                    await openAllocations(allocNode);
                                                }}
                                            >
                                                <Trash2 size={11} />
                                            </button>
                                        )}
                                    </div>
                                ))}
                            </div>
                        </div>
                    </div>
                </div>
            )}

            {/* Modal: Add Node */}
            {addNodeOpen && (
                <div className="ac-modal-overlay" onClick={() => setAddNodeOpen(false)}>
                    <div className="ac-modal" onClick={(e) => e.stopPropagation()}>
                        <div className="ac-panel-header">
                            <h3 className="ac-h2">Add Remote VPS Node</h3>
                            <button type="button" className="ac-btn ac-btn-ghost ac-btn-icon" onClick={() => setAddNodeOpen(false)}><X size={16} /></button>
                        </div>
                        <form onSubmit={createNode}>
                            <div className="ac-modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 11 }}>
                                <div>
                                    <label className="ac-label">Node Label</label>
                                    <input className="ac-input" required value={nodeForm.name} onChange={(e) => setNodeForm({ ...nodeForm, name: e.target.value })} placeholder="Singapore VPS #2" />
                                </div>
                                <div className="ac-grid-2" style={{ gap: 10 }}>
                                    <div>
                                        <label className="ac-label">Public IP or FQDN</label>
                                        <input className="ac-input ac-mono" required value={nodeForm.fqdn} onChange={(e) => setNodeForm({ ...nodeForm, fqdn: e.target.value })} placeholder="203.0.113.10" />
                                    </div>
                                    <div>
                                        <label className="ac-label">Agent Port</label>
                                        <input className="ac-input ac-mono" value={nodeForm.daemonListen} onChange={(e) => setNodeForm({ ...nodeForm, daemonListen: e.target.value })} />
                                    </div>
                                </div>
                                <div className="ac-grid-2" style={{ gap: 10 }}>
                                    <div>
                                        <label className="ac-label">Total RAM (MB)</label>
                                        <input className="ac-input ac-mono" type="number" value={nodeForm.memory} onChange={(e) => setNodeForm({ ...nodeForm, memory: e.target.value })} />
                                    </div>
                                    <div>
                                        <label className="ac-label">Total Disk (MB)</label>
                                        <input className="ac-input ac-mono" type="number" value={nodeForm.disk} onChange={(e) => setNodeForm({ ...nodeForm, disk: e.target.value })} />
                                    </div>
                                </div>
                                <div>
                                    <label className="ac-label">Initial Port Range</label>
                                    <input className="ac-input ac-mono" value={nodeForm.ports_range} onChange={(e) => setNodeForm({ ...nodeForm, ports_range: e.target.value })} placeholder="25565-25575" />
                                </div>
                            </div>
                            <div className="ac-modal-footer">
                                <button type="button" className="ac-btn" onClick={() => setAddNodeOpen(false)}>Cancel</button>
                                <button type="submit" className="ac-btn ac-btn-primary">Create Node</button>
                            </div>
                        </form>
                    </div>
                </div>
            )}

            {/* Modal: Create Server */}
            {addSrvOpen && (
                <div className="ac-modal-overlay" onClick={() => setAddSrvOpen(false)}>
                    <div className="ac-modal" onClick={(e) => e.stopPropagation()}>
                        <div className="ac-panel-header">
                            <h3 className="ac-h2">Deploy New Minecraft Server</h3>
                            <button type="button" className="ac-btn ac-btn-ghost ac-btn-icon" onClick={() => setAddSrvOpen(false)}><X size={16} /></button>
                        </div>
                        <form onSubmit={createServer}>
                            <div className="ac-modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 11 }}>
                                <div>
                                    <label className="ac-label">Server Name (must be unique)</label>
                                    <input
                                        className="ac-input"
                                        required
                                        value={srvForm.name}
                                        onChange={(e) => {
                                            const nextName = e.target.value;
                                            const autoSlug = nextName
                                                .toLowerCase()
                                                .replace(/\s+/g, '')
                                                .replace(/[^a-z0-9-]+/g, '-')
                                                .replace(/-{2,}/g, '-')
                                                .replace(/^-+|-+$/g, '')
                                                .slice(0, 32);
                                            setSrvForm((f) => ({
                                                ...f,
                                                name: nextName,
                                                subdomain: srvSubManual ? f.subdomain : autoSlug,
                                            }));
                                        }}
                                        placeholder="HellSMP"
                                    />
                                </div>
                                <div>
                                    <label className="ac-label">Auto Subdomain (editable anytime by owner)</label>
                                    <div
                                        style={{
                                            display: 'flex',
                                            alignItems: 'center',
                                            borderRadius: 8,
                                            overflow: 'hidden',
                                            background: 'var(--ac-input-bg, rgba(15,23,42,0.75))',
                                            border: `1px solid ${
                                                srvIdentityCheck
                                                    ? srvIdentityCheck.ok
                                                        ? 'rgba(52,211,153,0.6)'
                                                        : 'rgba(239,68,68,0.65)'
                                                    : 'var(--ac-border)'
                                            }`,
                                        }}
                                    >
                                        <input
                                            className="ac-mono"
                                            style={{ flex: 1, border: 'none', background: 'transparent', color: 'var(--ac-text)', padding: '8px 10px', fontSize: 13, outline: 'none' }}
                                            value={srvForm.subdomain}
                                            maxLength={32}
                                            placeholder="hellsmp"
                                            onChange={(e) => {
                                                const v = e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '');
                                                setSrvSubManual(v.length > 0);
                                                setSrvForm((f) => ({ ...f, subdomain: v }));
                                            }}
                                        />
                                        <span className="ac-mono" style={{ padding: '8px 10px', fontSize: 12, color: 'var(--ac-muted)', background: 'rgba(255,255,255,0.04)', borderLeft: '1px solid var(--ac-border)', whiteSpace: 'nowrap' }}>
                                            .{srvIdentityCheck?.baseDomain || playBaseDomain || 'domain'}
                                        </span>
                                    </div>
                                    <div style={{ marginTop: 4, fontSize: 11.5, minHeight: 16 }}>
                                        {srvChecking ? (
                                            <span style={{ color: 'var(--ac-muted)' }}>Checking uniqueness…</span>
                                        ) : srvIdentityCheck ? (
                                            srvIdentityCheck.ok ? (
                                                <span style={{ color: '#4ade80' }}>
                                                    ✓ Available: <code className="ac-mono">{srvIdentityCheck.fqdn || srvIdentityCheck.label}</code>
                                                </span>
                                            ) : (
                                                <span style={{ color: '#f87171', display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                                    <span>✕ {srvIdentityCheck.message || 'Name/subdomain already exists — pick another.'}</span>
                                                    {srvIdentityCheck.suggestion && (
                                                        <button
                                                            type="button"
                                                            className="ac-btn ac-btn-xs ac-mono"
                                                            style={{ borderColor: 'rgba(52,211,153,0.45)', color: '#6ee7b7' }}
                                                            onClick={() => {
                                                                setSrvSubManual(true);
                                                                setSrvForm((f) => ({ ...f, subdomain: srvIdentityCheck.suggestion }));
                                                            }}
                                                        >
                                                            Use "{srvIdentityCheck.suggestion}"
                                                        </button>
                                                    )}
                                                </span>
                                            )
                                        ) : null}
                                    </div>
                                </div>
                                <div className="ac-grid-2" style={{ gap: 10 }}>
                                    <div>
                                        <label className="ac-label">Owner</label>
                                        <select className="ac-select" value={srvForm.owner_id} onChange={(e) => setSrvForm({ ...srvForm, owner_id: e.target.value })}>
                                            {users.map((u) => <option key={u.id} value={u.id}>{u.username} ({u.email})</option>)}
                                        </select>
                                    </div>
                                    <div>
                                        <label className="ac-label">Node (auto-claims free port)</label>
                                        <select className="ac-select" value={srvForm.node_id} onChange={(e) => setSrvForm({ ...srvForm, node_id: e.target.value })}>
                                            {nodes.map((n) => <option key={n.id} value={n.id}>{n.name}</option>)}
                                        </select>
                                    </div>
                                </div>
                                <div className="ac-grid-2" style={{ gap: 10 }}>
                                    <div>
                                        <label className="ac-label">Software / Egg</label>
                                        <select className="ac-select" value={srvForm.egg_id} onChange={(e) => setSrvForm({ ...srvForm, egg_id: e.target.value })}>
                                            {allEggs.length ? allEggs.map((e) => <option key={e.id} value={e.id}>{e.label}</option>) : <option value="1">Paper Minecraft</option>}
                                        </select>
                                    </div>
                                    <div>
                                        <label className="ac-label">Minecraft Version</label>
                                        <input className="ac-input ac-mono" value={srvForm.mc_version} onChange={(e) => setSrvForm({ ...srvForm, mc_version: e.target.value })} placeholder="latest" />
                                    </div>
                                </div>
                                <div className="ac-grid-3" style={{ gap: 10 }}>
                                    <div>
                                        <label className="ac-label">RAM (MB, 0=Unl)</label>
                                        <input className="ac-input ac-mono" type="number" value={srvForm.memory} onChange={(e) => setSrvForm({ ...srvForm, memory: e.target.value })} />
                                    </div>
                                    <div>
                                        <label className="ac-label">Disk (MB, 0=Unl)</label>
                                        <input className="ac-input ac-mono" type="number" value={srvForm.disk} onChange={(e) => setSrvForm({ ...srvForm, disk: e.target.value })} />
                                    </div>
                                    <div>
                                        <label className="ac-label">CPU (%, 0=Unl)</label>
                                        <input className="ac-input ac-mono" type="number" value={srvForm.cpu} onChange={(e) => setSrvForm({ ...srvForm, cpu: e.target.value })} />
                                    </div>
                                </div>
                                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 12.5, cursor: 'pointer' }}>
                                    <input type="checkbox" checked={srvForm.start_on_completion} onChange={(e) => setSrvForm({ ...srvForm, start_on_completion: e.target.checked })} />
                                    Automatically start server after installation completes
                                </label>
                            </div>
                            <div className="ac-modal-footer">
                                <button type="button" className="ac-btn" onClick={() => setAddSrvOpen(false)}>Cancel</button>
                                <button
                                    type="submit"
                                    className="ac-btn ac-btn-primary"
                                    disabled={Boolean(srvIdentityCheck && !srvIdentityCheck.ok)}
                                >
                                    Deploy Server
                                </button>
                            </div>
                        </form>
                    </div>
                </div>
            )}

            {/* Modal: Create User */}
            {addUserOpen && (
                <div className="ac-modal-overlay" onClick={() => setAddUserOpen(false)}>
                    <div className="ac-modal" onClick={(e) => e.stopPropagation()}>
                        <div className="ac-panel-header">
                            <h3 className="ac-h2">Create User</h3>
                            <button type="button" className="ac-btn ac-btn-ghost ac-btn-icon" onClick={() => setAddUserOpen(false)}><X size={16} /></button>
                        </div>
                        <form onSubmit={createUser}>
                            <div className="ac-modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                                <input className="ac-input" required placeholder="Username" value={userForm.username} onChange={(e) => setUserForm({ ...userForm, username: e.target.value })} />
                                <input className="ac-input" required type="email" placeholder="Email address" value={userForm.email} onChange={(e) => setUserForm({ ...userForm, email: e.target.value })} />
                                <input className="ac-input" required type="password" minLength={8} placeholder="Password (min 8 chars)" value={userForm.password} onChange={(e) => setUserForm({ ...userForm, password: e.target.value })} />
                                <div className="ac-grid-2" style={{ gap: 8 }}>
                                    <input className="ac-input" placeholder="First name" value={userForm.first_name} onChange={(e) => setUserForm({ ...userForm, first_name: e.target.value })} />
                                    <input className="ac-input" placeholder="Last name" value={userForm.last_name} onChange={(e) => setUserForm({ ...userForm, last_name: e.target.value })} />
                                </div>
                                {isSuperAdmin && (
                                    <label style={{ display: 'inline-flex', alignItems: 'center', gap: 7, fontSize: 12.5 }}>
                                        <input type="checkbox" checked={userForm.root_admin} onChange={(e) => setUserForm({ ...userForm, root_admin: e.target.checked })} />
                                        Grant Administrator privileges
                                    </label>
                                )}
                            </div>
                            <div className="ac-modal-footer">
                                <button type="button" className="ac-btn" onClick={() => setAddUserOpen(false)}>Cancel</button>
                                <button type="submit" className="ac-btn ac-btn-primary">Create User</button>
                            </div>
                        </form>
                    </div>
                </div>
            )}

            {/* Modal: Add Bot (White-Label Ready) */}
            {addBotOpen && (
                <div className="ac-modal-overlay" onClick={() => setAddBotOpen(false)}>
                    <div className="ac-modal" onClick={(e) => e.stopPropagation()}>
                        <div className="ac-panel-header">
                            <h3 className="ac-h2">Add Discord Hosting Bot</h3>
                            <button type="button" className="ac-btn ac-btn-ghost ac-btn-icon" onClick={() => setAddBotOpen(false)}><X size={16} /></button>
                        </div>
                        <form onSubmit={createBot}>
                            <div className="ac-modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                                <div className="ac-grid-2" style={{ gap: 8 }}>
                                    <div>
                                        <label className="ac-label">Bot Label</label>
                                        <input className="ac-input" required placeholder="TradeHost MC" value={botForm.name} onChange={(e) => setBotForm({ ...botForm, name: e.target.value })} />
                                    </div>
                                    <div>
                                        <label className="ac-label">White-Label Brand Name</label>
                                        <input className="ac-input" placeholder="e.g. TradeHost MC (blank = Panel Name)" value={botForm.brand_name} onChange={(e) => setBotForm({ ...botForm, brand_name: e.target.value })} />
                                    </div>
                                </div>
                                <div>
                                    <label className="ac-label">Discord Bot Token (AES-256-GCM encrypted)</label>
                                    <input className="ac-input ac-mono" required type="password" placeholder="Paste token from Discord Developer Portal" value={botForm.token} onChange={(e) => setBotForm({ ...botForm, token: e.target.value })} />
                                </div>
                                <div className="ac-grid-2" style={{ gap: 8 }}>
                                    <div>
                                        <label className="ac-label">Custom Panel URL (optional)</label>
                                        <input className="ac-input ac-mono" placeholder="https://panel.yourdomain.com" value={botForm.panel_url} onChange={(e) => setBotForm({ ...botForm, panel_url: e.target.value })} />
                                    </div>
                                    <div>
                                        <label className="ac-label">Embed Color</label>
                                        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                                            <input type="color" value={botForm.embed_color || '#10b981'} onChange={(e) => setBotForm({ ...botForm, embed_color: e.target.value })} style={{ width: 38, height: 34, border: 'none', background: 'transparent', cursor: 'pointer' }} />
                                            <input className="ac-input ac-mono" value={botForm.embed_color} onChange={(e) => setBotForm({ ...botForm, embed_color: e.target.value })} />
                                        </div>
                                    </div>
                                </div>
                                <div className="ac-grid-2" style={{ gap: 8 }}>
                                    <input className="ac-input ac-mono" placeholder="Guild / Server ID (optional)" value={botForm.guild_id} onChange={(e) => setBotForm({ ...botForm, guild_id: e.target.value })} />
                                    <input className="ac-input ac-mono" placeholder="Command Prefix (!)" value={botForm.prefix} onChange={(e) => setBotForm({ ...botForm, prefix: e.target.value })} />
                                </div>
                                <input className="ac-input ac-mono" placeholder="Primary Owner Discord User ID (snowflake)" value={botForm.primary_admin_id} onChange={(e) => setBotForm({ ...botForm, primary_admin_id: e.target.value })} />
                                <input className="ac-input" placeholder="Custom Embed Footer (optional)" value={botForm.embed_footer} onChange={(e) => setBotForm({ ...botForm, embed_footer: e.target.value })} />
                            </div>
                            <div className="ac-modal-footer">
                                <button type="button" className="ac-btn" onClick={() => setAddBotOpen(false)}>Cancel</button>
                                <button type="submit" className="ac-btn ac-btn-primary">Save Encrypted Bot</button>
                            </div>
                        </form>
                    </div>
                </div>
            )}

            {/* Modal: Full Configure & White-Label Bot */}
            {editBot && (
                <div className="ac-modal-overlay" onClick={() => setEditBot(null)}>
                    <div className="ac-modal" style={{ maxWidth: 660, maxHeight: '90vh', overflowY: 'auto' }} onClick={(e) => e.stopPropagation()}>
                        <div className="ac-panel-header">
                            <h3 className="ac-h2">Configure & White-Label — {editBot.name}</h3>
                            <button type="button" className="ac-btn ac-btn-ghost ac-btn-icon" onClick={() => setEditBot(null)}><X size={16} /></button>
                        </div>
                        <form onSubmit={saveEditBot}>
                            <div className="ac-modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                                {/* Live !panel Embed Preview */}
                                <div style={{ background: '#2b2d31', borderRadius: 9, padding: '10px 14px', borderLeft: `4px solid ${/^#[0-9a-f]{6}$/i.test(editBot.embed_color) ? editBot.embed_color : '#10b981'}`, color: '#dbdee1' }}>
                                    <div style={{ fontSize: 10, textTransform: 'uppercase', letterSpacing: '0.07em', color: '#949ba4', marginBottom: 4 }}>Live `{editBot.prefix || '!'}panel` Preview</div>
                                    <div style={{ fontWeight: 700, color: '#fff', fontSize: 14 }}>
                                        {(editBot.brand_name || window.SiteConfiguration?.name || 'Panel').trim()} Panel
                                    </div>
                                    <div style={{ fontSize: 12.5, color: '#00a8fc', marginTop: 2 }}>
                                        {editBot.panel_url.trim() || window.location.origin}
                                    </div>
                                    <div style={{ fontSize: 10.5, color: '#949ba4', marginTop: 6 }}>
                                        {editBot.embed_footer.trim() || `${(editBot.brand_name || window.SiteConfiguration?.name || 'Panel').trim()} • Live Server Manager`}
                                    </div>
                                </div>

                                <div className="ac-grid-2" style={{ gap: 8 }}>
                                    <div>
                                        <label className="ac-label">Bot Display Name</label>
                                        <input className="ac-input" required value={editBot.name} onChange={(e) => setEditBot({ ...editBot, name: e.target.value })} />
                                    </div>
                                    <div>
                                        <label className="ac-label">Hosting Brand Name (replaces Astro Cloud)</label>
                                        <input className="ac-input" placeholder="e.g. TradeHost MC (blank = Panel Name)" value={editBot.brand_name} onChange={(e) => setEditBot({ ...editBot, brand_name: e.target.value })} />
                                    </div>
                                </div>
                                <div className="ac-grid-2" style={{ gap: 8 }}>
                                    <div>
                                        <label className="ac-label">Per-Bot Panel URL</label>
                                        <input className="ac-input ac-mono" placeholder="https://panel.yourdomain.com" value={editBot.panel_url} onChange={(e) => setEditBot({ ...editBot, panel_url: e.target.value })} />
                                    </div>
                                    <div>
                                        <label className="ac-label">Embed Accent Color</label>
                                        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                                            <input type="color" value={/^#[0-9a-f]{6}$/i.test(editBot.embed_color) ? editBot.embed_color : '#10b981'} onChange={(e) => setEditBot({ ...editBot, embed_color: e.target.value })} style={{ width: 38, height: 34, border: 'none', background: 'transparent', cursor: 'pointer' }} />
                                            <input className="ac-input ac-mono" value={editBot.embed_color} onChange={(e) => setEditBot({ ...editBot, embed_color: e.target.value })} />
                                        </div>
                                    </div>
                                </div>
                                <div>
                                    <label className="ac-label">Custom Embed Footer (blank = auto)</label>
                                    <input className="ac-input" value={editBot.embed_footer} onChange={(e) => setEditBot({ ...editBot, embed_footer: e.target.value })} placeholder="TradeHost MC • 24/7 Minecraft Hosting" />
                                </div>
                                <div className="ac-grid-3" style={{ gap: 8 }}>
                                    <div>
                                        <label className="ac-label">Prefix</label>
                                        <input className="ac-input ac-mono" value={editBot.prefix} onChange={(e) => setEditBot({ ...editBot, prefix: e.target.value })} />
                                    </div>
                                    <div>
                                        <label className="ac-label">Guild ID</label>
                                        <input className="ac-input ac-mono" value={editBot.guild_id} onChange={(e) => setEditBot({ ...editBot, guild_id: e.target.value })} placeholder="Global" />
                                    </div>
                                    <div>
                                        <label className="ac-label">Primary Admin ID</label>
                                        <input className="ac-input ac-mono" value={editBot.primary_admin_id} onChange={(e) => setEditBot({ ...editBot, primary_admin_id: e.target.value })} placeholder="Discord Snowflake" />
                                    </div>
                                </div>
                                <div>
                                    <label className="ac-label">Rotate Bot Token (leave blank to keep current encrypted token)</label>
                                    <input className="ac-input ac-mono" type="password" value={editBot.token} onChange={(e) => setEditBot({ ...editBot, token: e.target.value })} placeholder="•••••••• (optional)" />
                                </div>

                                <div>
                                    <label className="ac-label">Enabled Bot Permissions</label>
                                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: 6 }}>
                                        {BOT_PERMS.map((p) => {
                                            const checked = editBot.permissions.includes(p.id);
                                            return (
                                                <label key={p.id} style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 12, padding: '6px 8px', borderRadius: 7, background: 'rgba(255,255,255,0.03)', border: '1px solid var(--ac-border)', cursor: 'pointer' }}>
                                                    <input
                                                        type="checkbox"
                                                        checked={checked}
                                                        onChange={(e) => {
                                                            const next = e.target.checked
                                                                ? [...editBot.permissions, p.id]
                                                                : editBot.permissions.filter((x) => x !== p.id);
                                                            setEditBot({ ...editBot, permissions: next });
                                                        }}
                                                    />
                                                    <span>{p.label}</span>
                                                </label>
                                            );
                                        })}
                                    </div>
                                </div>

                                <div>
                                    <label className="ac-label">Custom Command Aliases (optional)</label>
                                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(175px, 1fr))', gap: 6 }}>
                                        {BOT_CMD_KEYS.map((c) => (
                                            <div key={c.key}>
                                                <div style={{ fontSize: 10.5, color: 'var(--ac-muted)', marginBottom: 2 }}>{c.label}</div>
                                                <input
                                                    className="ac-input ac-input-sm ac-mono"
                                                    placeholder={c.def}
                                                    value={editBot.custom_commands[c.key] || ''}
                                                    onChange={(e) =>
                                                        setEditBot({
                                                            ...editBot,
                                                            custom_commands: { ...editBot.custom_commands, [c.key]: e.target.value },
                                                        })
                                                    }
                                                />
                                            </div>
                                        ))}
                                    </div>
                                </div>
                            </div>
                            <div className="ac-modal-footer">
                                <button type="button" className="ac-btn" onClick={() => setEditBot(null)}>Cancel</button>
                                <button type="submit" className="ac-btn ac-btn-primary"><Save size={13} /> Save Bot Config</button>
                            </div>
                        </form>
                    </div>
                </div>
            )}

            {/* Modal: Update Node FQDN */}
            {editNodeFqdn && (
                <div className="ac-modal-overlay" onClick={() => setEditNodeFqdn(null)}>
                    <div className="ac-modal" onClick={(e) => e.stopPropagation()}>
                        <div className="ac-panel-header">
                            <h3 className="ac-h2">Update FQDN — {editNodeFqdn.name}</h3>
                            <button type="button" className="ac-btn ac-btn-ghost ac-btn-icon" onClick={() => setEditNodeFqdn(null)}><X size={16} /></button>
                        </div>
                        <form
                            onSubmit={async (e) => {
                                e.preventDefault();
                                try {
                                    await apiRequest(`/api/admin/nodes/${editNodeFqdn.id}/fqdn`, {
                                        method: 'PUT',
                                        body: JSON.stringify({ fqdn: editNodeFqdn.fqdn.trim() }),
                                    });
                                    setEditNodeFqdn(null);
                                    toast.success('Node FQDN updated!');
                                    await loadTab('nodes');
                                } catch (err: any) {
                                    toast.error(err?.message || 'Failed to update FQDN.');
                                }
                            }}
                        >
                            <div className="ac-modal-body">
                                <label className="ac-label">Public IP Address or Domain</label>
                                <input className="ac-input ac-mono" required value={editNodeFqdn.fqdn} onChange={(e) => setEditNodeFqdn({ ...editNodeFqdn, fqdn: e.target.value })} placeholder="203.0.113.10 or node1.yourdomain.com" />
                            </div>
                            <div className="ac-modal-footer">
                                <button type="button" className="ac-btn" onClick={() => setEditNodeFqdn(null)}>Cancel</button>
                                <button type="submit" className="ac-btn ac-btn-primary">Update FQDN</button>
                            </div>
                        </form>
                    </div>
                </div>
            )}

            {/* Modal: Reset User Password */}
            {resetPwUser && (
                <div className="ac-modal-overlay" onClick={() => setResetPwUser(null)}>
                    <div className="ac-modal" onClick={(e) => e.stopPropagation()}>
                        <div className="ac-panel-header">
                            <h3 className="ac-h2">Reset Password — {resetPwUser.username}</h3>
                            <button type="button" className="ac-btn ac-btn-ghost ac-btn-icon" onClick={() => setResetPwUser(null)}><X size={16} /></button>
                        </div>
                        <form
                            onSubmit={async (e) => {
                                e.preventDefault();
                                try {
                                    await apiRequest(`/api/admin/users/${resetPwUser.id}/reset-password`, {
                                        method: 'POST',
                                        body: JSON.stringify({ password: resetPwUser.password }),
                                    });
                                    setResetPwUser(null);
                                    toast.success(`Password updated for ${resetPwUser.username}!`);
                                } catch (err: any) {
                                    toast.error(err?.message || 'Password reset failed.');
                                }
                            }}
                        >
                            <div className="ac-modal-body">
                                <label className="ac-label">New Password (min 8 characters)</label>
                                <input className="ac-input" type="password" required minLength={8} value={resetPwUser.password} onChange={(e) => setResetPwUser({ ...resetPwUser, password: e.target.value })} placeholder="Enter temporary password" />
                            </div>
                            <div className="ac-modal-footer">
                                <button type="button" className="ac-btn" onClick={() => setResetPwUser(null)}>Cancel</button>
                                <button type="submit" className="ac-btn ac-btn-primary">Reset Password</button>
                            </div>
                        </form>
                    </div>
                </div>
            )}

            {/* Multi-Node Disk Server Discovery & Zero-Data-Loss Recovery Modal */}
            {discoverOpen && (
                <div className="ac-modal-overlay" onClick={() => !discoverImporting && setDiscoverOpen(false)}>
                    <div className="ac-modal" style={{ maxWidth: 820, width: '95vw' }} onClick={(e) => e.stopPropagation()}>
                        <div className="ac-panel-header">
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                <HardDrive size={17} style={{ color: 'var(--ac-accent)' }} />
                                <h3 className="ac-h2">Scan &amp; Recover Disk Servers</h3>
                            </div>
                            <div style={{ display: 'flex', gap: 6 }}>
                                <button
                                    type="button"
                                    className="ac-btn ac-btn-xs"
                                    onClick={() => void openDiscoverModal()}
                                    disabled={discoverLoading || discoverImporting}
                                >
                                    <RefreshCw size={12} className={discoverLoading ? 'ac-spin' : ''} /> Rescan
                                </button>
                                <button type="button" className="ac-btn ac-btn-icon ac-btn-xs" onClick={() => setDiscoverOpen(false)} disabled={discoverImporting}>
                                    <X size={14} />
                                </button>
                            </div>
                        </div>
                        <div className="ac-modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 12, maxHeight: '72vh', overflowY: 'auto' }}>
                            <p className="ac-muted" style={{ fontSize: 12.5, margin: 0 }}>
                                Scans <strong>Local Node</strong> and every connected <strong>Remote VPS Node (WS Tunnel)</strong> for Minecraft server folders on disk that are not linked in the database. Importing preserves 100% of worlds, plugins &amp; configs and assigns a unique subdomain without modifying or deleting any files.
                            </p>

                            {/* Optional Custom Extra Folder Path for servers stored outside default roots */}
                            <form
                                onSubmit={(e) => {
                                    e.preventDefault();
                                    void openDiscoverModal(discoverExtraPath);
                                }}
                                style={{ display: 'flex', gap: 8, alignItems: 'flex-end', flexWrap: 'wrap', padding: '9px 11px', borderRadius: 9, background: 'rgba(255,255,255,0.025)', border: '1px solid var(--ac-border)' }}
                            >
                                <div style={{ flex: '1 1 260px', minWidth: 0 }}>
                                    <label className="ac-label" style={{ marginBottom: 4 }}>Custom Folder Path (optional — scanned on Local &amp; Remote nodes)</label>
                                    <input
                                        className="ac-input ac-input-sm ac-mono"
                                        placeholder="e.g. /root/old-panel/storage/servers or /var/lib/pterodactyl/volumes"
                                        value={discoverExtraPath}
                                        onChange={(e) => setDiscoverExtraPath(e.target.value)}
                                        disabled={discoverLoading || discoverImporting}
                                    />
                                </div>
                                <button
                                    type="submit"
                                    className="ac-btn ac-btn-sm ac-btn-primary"
                                    disabled={discoverLoading || discoverImporting}
                                >
                                    <RefreshCw size={12} className={discoverLoading ? 'ac-spin' : ''} /> Scan Path
                                </button>
                                {discoverExtraPath.trim() && (
                                    <button
                                        type="button"
                                        className="ac-btn ac-btn-sm"
                                        disabled={discoverLoading || discoverImporting}
                                        onClick={() => {
                                            setDiscoverExtraPath('');
                                            void openDiscoverModal('');
                                        }}
                                    >
                                        Clear
                                    </button>
                                )}
                            </form>
                            {discoverScannedRoots.length > 0 && (
                                <div style={{ fontSize: 11, color: 'var(--ac-muted)' }}>
                                    Active local directories scanned:{' '}
                                    <span className="ac-mono">{discoverScannedRoots.join(', ')}</span>
                                </div>
                            )}

                            {discoverLoading ? (
                                <div style={{ padding: '36px 16px', textAlign: 'center', color: 'var(--ac-muted)' }}>
                                    <RefreshCw size={20} className="ac-spin" style={{ marginBottom: 8 }} />
                                    <div>Scanning Local Node &amp; remote WS tunnel nodes…</div>
                                </div>
                            ) : discoverData ? (
                                <>
                                    {discoverData.offlineNodes.length > 0 && (
                                        <div style={{ padding: '9px 12px', borderRadius: 8, background: 'rgba(251,191,36,0.1)', border: '1px solid rgba(251,191,36,0.35)', fontSize: 12, color: '#fde68a' }}>
                                            <AlertTriangle size={13} style={{ display: 'inline', verticalAlign: '-2px', marginRight: 6 }} />
                                            Could not scan offline node(s): {discoverData.offlineNodes.map((n) => n.name).join(', ')}. Connect those nodes first to scan their disks.
                                        </div>
                                    )}

                                    {discoverData.orphanDbServers.length > 0 && (
                                        <div style={{ padding: '10px 12px', borderRadius: 8, background: 'rgba(239,68,68,0.12)', border: '1px solid rgba(239,68,68,0.35)', fontSize: 12, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
                                            <span>
                                                <strong>{discoverData.orphanDbServers.length}</strong> database server(s) point to a deleted node, egg, or user.
                                            </span>
                                            <button
                                                type="button"
                                                className="ac-btn ac-btn-xs ac-btn-primary"
                                                onClick={async () => {
                                                    try {
                                                        const r = await apiRequest<any>('/api/admin/servers/repair-links', {
                                                            method: 'POST',
                                                            body: JSON.stringify({ owner_id: Number(discoverOwnerId) || user?.id || 1 }),
                                                        });
                                                        toast.success(`Repaired ${r?.repaired || 0} broken server link(s)!`);
                                                        await openDiscoverModal();
                                                        await loadTab('servers');
                                                    } catch (err: any) {
                                                        toast.error(err?.message || 'Failed to repair links.');
                                                    }
                                                }}
                                            >
                                                Repair Broken Links
                                            </button>
                                        </div>
                                    )}

                                    {/* Defaults for imported servers */}
                                    <div className="ac-grid-3" style={{ gap: 8 }}>
                                        <div>
                                            <label className="ac-label">Assign Owner</label>
                                            <select className="ac-input ac-input-sm" value={discoverOwnerId} onChange={(e) => setDiscoverOwnerId(e.target.value)}>
                                                {(discoverData.users || []).map((u: any) => (
                                                    <option key={u.id} value={String(u.id)}>
                                                        {u.username} ({u.email})
                                                    </option>
                                                ))}
                                            </select>
                                        </div>
                                        <div>
                                            <label className="ac-label">Default RAM (MB)</label>
                                            <input className="ac-input ac-input-sm ac-mono" type="number" min={256} value={discoverMemory} onChange={(e) => setDiscoverMemory(e.target.value)} />
                                        </div>
                                        <div>
                                            <label className="ac-label">Default Disk Limit (MB)</label>
                                            <input className="ac-input ac-input-sm ac-mono" type="number" min={1024} value={discoverDisk} onChange={(e) => setDiscoverDisk(e.target.value)} />
                                        </div>
                                    </div>

                                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 12 }}>
                                        <span className="ac-muted">
                                            Found <strong>{discoverData.discovered.filter((d) => !d.alreadyLinked).length}</strong> unlinked folder(s) •{' '}
                                            {discoverData.discovered.filter((d) => d.alreadyLinked).length} already linked
                                        </span>
                                        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer', color: 'var(--ac-muted)' }}>
                                            <input type="checkbox" checked={showLinkedDisk} onChange={(e) => setShowLinkedDisk(e.target.checked)} />
                                            Show already linked folders
                                        </label>
                                    </div>

                                    {(() => {
                                        const visible = discoverData.discovered.filter((d) => showLinkedDisk || !d.alreadyLinked);
                                        if (visible.length === 0) {
                                            return (
                                                <div style={{ padding: '28px 16px', textAlign: 'center', borderRadius: 10, border: '1px dashed var(--ac-border)', color: 'var(--ac-muted)', fontSize: 12.5 }}>
                                                    All detected server folders on connected nodes are already linked in the database!
                                                    <div style={{ marginTop: 6, fontSize: 11.5 }}>
                                                        If older servers live in a different directory on your VPS, run <code className="ac-mono">find / -name server.jar</code> to locate them.
                                                    </div>
                                                </div>
                                            );
                                        }
                                        return (
                                            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                                                {visible.map((item) => {
                                                    const key = `${item.nodeId}:${item.uuid}`;
                                                    const checked = Boolean(discoverSelected[key]);
                                                    return (
                                                        <div
                                                            key={key}
                                                            style={{
                                                                padding: '10px 12px',
                                                                borderRadius: 10,
                                                                border: `1px solid ${checked ? 'var(--ac-accent)' : 'var(--ac-border)'}`,
                                                                background: item.alreadyLinked ? 'rgba(255,255,255,0.015)' : checked ? 'rgba(16,185,129,0.07)' : 'rgba(255,255,255,0.025)',
                                                                display: 'flex',
                                                                alignItems: 'flex-start',
                                                                gap: 10,
                                                                opacity: item.alreadyLinked ? 0.65 : 1,
                                                            }}
                                                        >
                                                            <input
                                                                type="checkbox"
                                                                style={{ marginTop: 4 }}
                                                                disabled={item.alreadyLinked}
                                                                checked={checked}
                                                                onChange={(e) => setDiscoverSelected((prev) => ({ ...prev, [key]: e.target.checked }))}
                                                            />
                                                            <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 5 }}>
                                                                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                                                                    {item.alreadyLinked ? (
                                                                        <strong style={{ fontSize: 13.5 }}>{item.linkedServer?.name || item.suggestedName}</strong>
                                                                    ) : (
                                                                        <input
                                                                            className="ac-input ac-input-sm"
                                                                            style={{ maxWidth: 260, fontWeight: 600 }}
                                                                            value={discoverNames[key] ?? item.suggestedName}
                                                                            onChange={(e) => setDiscoverNames((prev) => ({ ...prev, [key]: e.target.value }))}
                                                                            placeholder="Server display name"
                                                                        />
                                                                    )}
                                                                    <span className="ac-badge" style={{ fontSize: 10 }}>{item.nodeName}</span>
                                                                    <span className="ac-badge" style={{ fontSize: 10, textTransform: 'uppercase' }}>{item.software}</span>
                                                                    <span className="ac-mono" style={{ fontSize: 11.5, color: 'var(--ac-text)' }}>
                                                                        {formatBytes(item.sizeBytes || 0, 1)}
                                                                    </span>
                                                                    {item.alreadyLinked && (
                                                                        <span className="ac-badge ac-badge-running" style={{ fontSize: 10 }}>Linked</span>
                                                                    )}
                                                                    {item.isEmpty && !item.alreadyLinked && (
                                                                        <span className="ac-badge ac-badge-offline" style={{ fontSize: 10 }}>Empty folder</span>
                                                                    )}
                                                                </div>
                                                                <div className="ac-mono" style={{ fontSize: 11, color: 'var(--ac-muted)', display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                                                                    <span>UUID: {item.uuid}</span>
                                                                    <span>Port: :{item.port}</span>
                                                                    <span>{item.onlineMode ? 'Online' : 'Cracked'}</span>
                                                                    {item.hasWorld && <span style={{ color: '#4ade80' }}>World OK</span>}
                                                                    {item.hasJar && <span>{item.jarFile || 'run.sh'}</span>}
                                                                    {item.pluginCount > 0 && <span>{item.pluginCount} plugin(s)</span>}
                                                                </div>
                                                                {item.inPrimaryDir === false && (
                                                                    <div style={{ fontSize: 11, color: '#fde68a' }}>
                                                                        Note: located in alternate folder <code className="ac-mono">{item.sourceRoot}</code> — move it into the node&apos;s primary servers directory if needed after importing.
                                                                    </div>
                                                                )}
                                                            </div>
                                                        </div>
                                                    );
                                                })}
                                            </div>
                                        );
                                    })()}
                                </>
                            ) : null}
                        </div>
                        <div className="ac-modal-footer">
                            <button type="button" className="ac-btn" onClick={() => setDiscoverOpen(false)} disabled={discoverImporting}>
                                Close
                            </button>
                            <button
                                type="button"
                                className="ac-btn ac-btn-primary"
                                disabled={
                                    discoverLoading ||
                                    discoverImporting ||
                                    !discoverData ||
                                    !discoverData.discovered.some((d) => !d.alreadyLinked && discoverSelected[`${d.nodeId}:${d.uuid}`])
                                }
                                onClick={async () => {
                                    if (!discoverData) return;
                                    const chosen = discoverData.discovered
                                        .filter((d) => !d.alreadyLinked && discoverSelected[`${d.nodeId}:${d.uuid}`])
                                        .map((d) => ({
                                            ...d,
                                            name: (discoverNames[`${d.nodeId}:${d.uuid}`] || d.suggestedName || `Recovered ${d.uuidShort}`).trim(),
                                        }));
                                    if (chosen.length === 0) return;
                                    setDiscoverImporting(true);
                                    try {
                                        const r = await apiRequest<any>('/api/admin/servers/import-disk', {
                                            method: 'POST',
                                            body: JSON.stringify({
                                                owner_id: Number(discoverOwnerId) || user?.id || 1,
                                                memory: Number(discoverMemory) || 2048,
                                                disk: Number(discoverDisk) || 10240,
                                                items: chosen,
                                            }),
                                        });
                                        const cnt = r?.imported?.length || 0;
                                        toast.success(`Recovered & linked ${cnt} server(s) with 0% data loss!`);
                                        setDiscoverOpen(false);
                                        await loadTab(tab === 'servers' ? 'servers' : 'nodes');
                                    } catch (err: any) {
                                        toast.error(err?.message || 'Import failed.');
                                    } finally {
                                        setDiscoverImporting(false);
                                    }
                                }}
                            >
                                <HardDrive size={14} />
                                {discoverImporting
                                    ? 'Importing…'
                                    : `Import Selected (${discoverData ? discoverData.discovered.filter((d) => !d.alreadyLinked && discoverSelected[`${d.nodeId}:${d.uuid}`]).length : 0})`}
                            </button>
                        </div>
                    </div>
                </div>
            )}

            <ConfirmModal
                open={Boolean(confirm)}
                title={confirm?.title || 'Confirm'}
                message={confirm?.message || ''}
                confirmLabel="Delete"
                onConfirm={async () => {
                    if (!confirm) return;
                    try {
                        await confirm.run();
                    } catch (err: any) {
                        toast.error(err?.message || 'Action failed.');
                    } finally {
                        setConfirm(null);
                    }
                }}
                onCancel={() => setConfirm(null)}
            />
        </div>
    );
};
