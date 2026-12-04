import React, { useCallback, useEffect, useState } from 'react';
import { KeyRound, Shield, Mail, Lock, Trash2, Copy, Plus, CheckCircle2, ShieldAlert } from 'lucide-react';
import { apiRequest, copyToClipboard } from '../api';
import { useToast } from './Toast';

interface Props {
    user: any;
}

export const AccountView: React.FC<Props> = ({ user }) => {
    const toast = useToast();
    const [tab, setTab] = useState<'security' | 'api' | 'ssh'>('security');

    // Email update
    const [email, setEmail] = useState(user?.email || '');
    const [emailPass, setEmailPass] = useState('');
    const [emailBusy, setEmailBusy] = useState(false);

    // Password update
    const [curPass, setCurPass] = useState('');
    const [newPass, setNewPass] = useState('');
    const [confPass, setConfPass] = useState('');
    const [passBusy, setPassBusy] = useState(false);

    // 2FA TOTP
    const [twoFactorEnabled, setTwoFactorEnabled] = useState(Boolean(user?.use_totp));
    const [totpSetup, setTotpSetup] = useState<{ secret: string; uri: string } | null>(null);
    const [totpCode, setTotpCode] = useState('');
    const [totpPass, setTotpPass] = useState('');
    const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
    const [disablePass, setDisablePass] = useState('');
    const [totpBusy, setTotpBusy] = useState(false);

    // API keys
    const [apiKeys, setApiKeys] = useState<any[]>([]);
    const [keyDesc, setKeyDesc] = useState('');
    const [keyIps, setKeyIps] = useState('');
    const [createdToken, setCreatedToken] = useState<string | null>(null);
    const [keyBusy, setKeyBusy] = useState(false);

    // SSH keys
    const [sshKeys, setSshKeys] = useState<any[]>([]);
    const [sshName, setSshName] = useState('');
    const [sshPub, setSshPub] = useState('');
    const [sshBusy, setSshBusy] = useState(false);

    const loadKeys = useCallback(async () => {
        try {
            const res = await apiRequest<any>('/api/client/account/api-keys');
            setApiKeys((res?.data || []).map((d: any) => d.attributes || d));
        } catch (err: any) {
            toast.error(err?.message || 'Failed to load API keys.');
        }
    }, [toast]);

    const loadSshKeys = useCallback(async () => {
        try {
            const res = await apiRequest<any>('/api/client/account/ssh-keys');
            setSshKeys((res?.data || []).map((d: any) => d.attributes || d));
        } catch (err: any) {
            toast.error(err?.message || 'Failed to load SSH keys.');
        }
    }, [toast]);

    useEffect(() => {
        if (tab === 'api') void loadKeys();
        if (tab === 'ssh') void loadSshKeys();
    }, [tab, loadKeys, loadSshKeys]);

    const handleEmailSave = async (e: React.FormEvent) => {
        e.preventDefault();
        setEmailBusy(true);
        try {
            await apiRequest('/api/client/account/email', {
                method: 'PUT',
                body: JSON.stringify({ email: email.trim(), password: emailPass }),
            });
            setEmailPass('');
            toast.success('Email address updated.');
        } catch (err: any) {
            toast.error(err?.message || 'Failed to update email.');
        } finally {
            setEmailBusy(false);
        }
    };

    const handlePasswordSave = async (e: React.FormEvent) => {
        e.preventDefault();
        if (newPass !== confPass) {
            toast.error('New passwords do not match.');
            return;
        }
        setPassBusy(true);
        try {
            await apiRequest('/api/client/account/password', {
                method: 'PUT',
                body: JSON.stringify({
                    current_password: curPass,
                    password: newPass,
                    password_confirmation: confPass,
                }),
            });
            setCurPass('');
            setNewPass('');
            setConfPass('');
            toast.success('Password updated & all other active sessions revoked.');
        } catch (err: any) {
            toast.error(err?.message || 'Failed to update password.');
        } finally {
            setPassBusy(false);
        }
    };

    const startTotp = async () => {
        setTotpBusy(true);
        try {
            const res = await apiRequest<any>('/api/client/account/two-factor');
            const d = res?.data || res;
            setTotpSetup({ secret: d.secret || '', uri: d.image_url_data || '' });
        } catch (err: any) {
            toast.error(err?.message || 'Could not start 2FA setup.');
        } finally {
            setTotpBusy(false);
        }
    };

    const confirmTotp = async (e: React.FormEvent) => {
        e.preventDefault();
        setTotpBusy(true);
        try {
            const res = await apiRequest<any>('/api/client/account/two-factor', {
                method: 'POST',
                body: JSON.stringify({ code: totpCode.trim(), password: totpPass }),
            });
            setTwoFactorEnabled(true);
            setTotpSetup(null);
            setTotpCode('');
            setTotpPass('');
            setRecoveryCodes(res?.attributes?.tokens || res?.tokens || []);
            toast.success('Two-factor authentication enabled! Save your recovery codes.');
        } catch (err: any) {
            toast.error(err?.message || 'Invalid verification code.');
        } finally {
            setTotpBusy(false);
        }
    };

    const disableTotp = async (e: React.FormEvent) => {
        e.preventDefault();
        setTotpBusy(true);
        try {
            await apiRequest('/api/client/account/two-factor/disable', {
                method: 'POST',
                body: JSON.stringify({ password: disablePass }),
            });
            setTwoFactorEnabled(false);
            setDisablePass('');
            setRecoveryCodes(null);
            toast.info('Two-factor authentication disabled.');
        } catch (err: any) {
            toast.error(err?.message || 'Failed to disable 2FA.');
        } finally {
            setTotpBusy(false);
        }
    };

    const createApiKey = async (e: React.FormEvent) => {
        e.preventDefault();
        setKeyBusy(true);
        try {
            const ips = keyIps
                .split(/[\n,]+/)
                .map((s) => s.trim())
                .filter(Boolean);
            const res = await apiRequest<any>('/api/client/account/api-keys', {
                method: 'POST',
                body: JSON.stringify({ description: keyDesc.trim(), allowed_ips: ips }),
            });
            const secret = res?.meta?.secret_token || '';
            const ident = res?.attributes?.identifier || '';
            setCreatedToken(secret || ident);
            setKeyDesc('');
            setKeyIps('');
            await loadKeys();
            toast.success('Client API key created — copy it now, it will only be shown once.');
        } catch (err: any) {
            toast.error(err?.message || 'Failed to create API key.');
        } finally {
            setKeyBusy(false);
        }
    };

    const deleteApiKey = async (identifier: string) => {
        try {
            await apiRequest(`/api/client/account/api-keys/${identifier}`, { method: 'DELETE' });
            await loadKeys();
            toast.success('API key revoked.');
        } catch (err: any) {
            toast.error(err?.message || 'Failed to revoke key.');
        }
    };

    return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                <div>
                    <h1 className="ac-h1">Account & Security</h1>
                    <p className="ac-muted" style={{ margin: '4px 0 0', fontSize: 13 }}>
                        Signed in as <strong style={{ color: 'var(--ac-text)' }}>{user?.username}</strong> ({user?.email})
                        {user?.super_admin ? ' • Super Admin' : user?.root_admin ? ' • Administrator' : ''}
                    </p>
                </div>
                <div className="ac-tabs">
                    <button type="button" className={`ac-tab ${tab === 'security' ? 'active' : ''}`} onClick={() => setTab('security')}>
                        <Shield size={14} /> Profile & Security
                    </button>
                    <button type="button" className={`ac-tab ${tab === 'api' ? 'active' : ''}`} onClick={() => setTab('api')}>
                        <KeyRound size={14} /> Client API Keys
                    </button>
                    <button type="button" className={`ac-tab ${tab === 'ssh' ? 'active' : ''}`} onClick={() => setTab('ssh')}>
                        <Lock size={14} /> SSH Keys
                    </button>
                </div>
            </div>

            {tab === 'security' && (
                <div className="ac-grid-2">
                    {/* Update Password */}
                    <div className="ac-card ac-card-pad">
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 14 }}>
                            <Lock size={17} style={{ color: 'var(--ac-accent)' }} />
                            <h2 className="ac-h2">Change Password</h2>
                        </div>
                        <form onSubmit={handlePasswordSave} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                            <div>
                                <label className="ac-label">Current Password</label>
                                <input className="ac-input" type="password" required value={curPass} onChange={(e) => setCurPass(e.target.value)} />
                            </div>
                            <div>
                                <label className="ac-label">New Password (min 8 characters)</label>
                                <input className="ac-input" type="password" required minLength={8} value={newPass} onChange={(e) => setNewPass(e.target.value)} />
                            </div>
                            <div>
                                <label className="ac-label">Confirm New Password</label>
                                <input className="ac-input" type="password" required minLength={8} value={confPass} onChange={(e) => setConfPass(e.target.value)} />
                            </div>
                            <p className="ac-muted" style={{ margin: 0, fontSize: 11.5 }}>
                                Changing your password automatically revokes all other active browser sessions.
                            </p>
                            <button type="submit" className="ac-btn ac-btn-primary" disabled={passBusy} style={{ alignSelf: 'flex-start' }}>
                                {passBusy ? 'Updating…' : 'Update Password'}
                            </button>
                        </form>
                    </div>

                    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                        {/* Update Email */}
                        <div className="ac-card ac-card-pad">
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 14 }}>
                                <Mail size={17} style={{ color: 'var(--ac-accent-2)' }} />
                                <h2 className="ac-h2">Update Email</h2>
                            </div>
                            <form onSubmit={handleEmailSave} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                                <div>
                                    <label className="ac-label">New Email Address</label>
                                    <input className="ac-input" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
                                </div>
                                <div>
                                    <label className="ac-label">Confirm Current Password</label>
                                    <input className="ac-input" type="password" required value={emailPass} onChange={(e) => setEmailPass(e.target.value)} />
                                </div>
                                <button type="submit" className="ac-btn" disabled={emailBusy} style={{ alignSelf: 'flex-start' }}>
                                    {emailBusy ? 'Saving…' : 'Save Email'}
                                </button>
                            </form>
                        </div>

                        {/* Two-Factor Authentication */}
                        <div className="ac-card ac-card-pad">
                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                    {twoFactorEnabled ? (
                                        <CheckCircle2 size={17} style={{ color: '#4ade80' }} />
                                    ) : (
                                        <ShieldAlert size={17} style={{ color: '#fbbf24' }} />
                                    )}
                                    <h2 className="ac-h2">Two-Factor Auth (TOTP)</h2>
                                </div>
                                <span className={`ac-badge ${twoFactorEnabled ? 'ac-badge-running' : 'ac-badge-offline'}`}>
                                    {twoFactorEnabled ? 'Enabled' : 'Disabled'}
                                </span>
                            </div>

                            {recoveryCodes && recoveryCodes.length > 0 && (
                                <div style={{ marginBottom: 14, padding: 12, borderRadius: 10, background: 'var(--ac-accent-soft)', border: '1px solid var(--ac-border-strong)' }}>
                                    <div style={{ fontSize: 12, fontWeight: 700, marginBottom: 6 }}>Save these one-time recovery tokens:</div>
                                    <div className="ac-mono" style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 4, fontSize: 12 }}>
                                        {recoveryCodes.map((c) => <span key={c}>{c}</span>)}
                                    </div>
                                    <button
                                        type="button"
                                        className="ac-btn ac-btn-xs"
                                        style={{ marginTop: 8 }}
                                        onClick={() => void copyToClipboard(recoveryCodes.join('\n')).then(() => toast.success('Recovery codes copied!'))}
                                    >
                                        <Copy size={12} /> Copy all
                                    </button>
                                </div>
                            )}

                            {!twoFactorEnabled && !totpSetup && (
                                <>
                                    <p className="ac-muted" style={{ fontSize: 12.5, margin: '0 0 12px' }}>
                                        Protect your account with Google Authenticator, Authy, 1Password, or Bitwarden.
                                    </p>
                                    <button type="button" className="ac-btn ac-btn-primary ac-btn-sm" onClick={() => void startTotp()} disabled={totpBusy}>
                                        {totpBusy ? 'Preparing…' : 'Enable 2FA'}
                                    </button>
                                </>
                            )}

                            {!twoFactorEnabled && totpSetup && (
                                <form onSubmit={confirmTotp} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                                    <div style={{ fontSize: 12, color: 'var(--ac-muted)' }}>
                                        Add this secret manually in your authenticator app:
                                    </div>
                                    <div className="ac-code-box" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                                        <span>{totpSetup.secret}</span>
                                        <button
                                            type="button"
                                            className="ac-btn ac-btn-xs"
                                            onClick={() => void copyToClipboard(totpSetup.secret).then(() => toast.success('Copied TOTP secret'))}
                                        >
                                            <Copy size={11} />
                                        </button>
                                    </div>
                                    <div className="ac-grid-2" style={{ gap: 8 }}>
                                        <div>
                                            <label className="ac-label">6-Digit Code</label>
                                            <input className="ac-input ac-mono" required value={totpCode} onChange={(e) => setTotpCode(e.target.value)} placeholder="123456" />
                                        </div>
                                        <div>
                                            <label className="ac-label">Current Password</label>
                                            <input className="ac-input" type="password" required value={totpPass} onChange={(e) => setTotpPass(e.target.value)} />
                                        </div>
                                    </div>
                                    <div style={{ display: 'flex', gap: 8 }}>
                                        <button type="submit" className="ac-btn ac-btn-primary ac-btn-sm" disabled={totpBusy}>
                                            Verify & Activate
                                        </button>
                                        <button type="button" className="ac-btn ac-btn-sm" onClick={() => setTotpSetup(null)}>
                                            Cancel
                                        </button>
                                    </div>
                                </form>
                            )}

                            {twoFactorEnabled && (
                                <form onSubmit={disableTotp} style={{ display: 'flex', gap: 8, alignItems: 'flex-end', flexWrap: 'wrap' }}>
                                    <div style={{ flex: '1 1 180px' }}>
                                        <label className="ac-label">Current Password to Disable</label>
                                        <input className="ac-input ac-input-sm" type="password" required value={disablePass} onChange={(e) => setDisablePass(e.target.value)} />
                                    </div>
                                    <button type="submit" className="ac-btn ac-btn-danger ac-btn-sm" disabled={totpBusy}>
                                        Disable 2FA
                                    </button>
                                </form>
                            )}
                        </div>
                    </div>
                </div>
            )}

            {tab === 'api' && (
                <div className="ac-grid-2">
                    <div className="ac-card ac-card-pad">
                        <h2 className="ac-h2" style={{ marginBottom: 12 }}>Create Client API Key</h2>
                        <form onSubmit={createApiKey} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                            <div>
                                <label className="ac-label">Description</label>
                                <input className="ac-input" required value={keyDesc} onChange={(e) => setKeyDesc(e.target.value)} placeholder="CI backup script" />
                            </div>
                            <div>
                                <label className="ac-label">Allowed IPs (optional, one per line)</label>
                                <textarea className="ac-textarea ac-mono" rows={3} value={keyIps} onChange={(e) => setKeyIps(e.target.value)} placeholder="Leave blank to allow any IP" />
                            </div>
                            <button type="submit" className="ac-btn ac-btn-primary" disabled={keyBusy} style={{ alignSelf: 'flex-start' }}>
                                <Plus size={15} /> {keyBusy ? 'Creating…' : 'Generate Key'}
                            </button>
                        </form>
                        {createdToken && (
                            <div style={{ marginTop: 16, padding: 12, borderRadius: 10, background: 'var(--ac-accent-soft)', border: '1px solid var(--ac-border-strong)' }}>
                                <div style={{ fontSize: 12, fontWeight: 700, marginBottom: 6 }}>New Secret Token (shown once):</div>
                                <div className="ac-code-box" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                                    <span>{createdToken}</span>
                                    <button type="button" className="ac-btn ac-btn-xs" onClick={() => void copyToClipboard(createdToken).then(() => toast.success('Token copied!'))}>
                                        <Copy size={12} /> Copy
                                    </button>
                                </div>
                            </div>
                        )}
                    </div>

                    <div className="ac-card">
                        <div className="ac-panel-header">
                            <h2 className="ac-h2">Active Keys ({apiKeys.length})</h2>
                        </div>
                        <div className="ac-table-wrap">
                            <table className="ac-table">
                                <thead>
                                    <tr>
                                        <th>Key</th>
                                        <th>Description</th>
                                        <th>Last Used</th>
                                        <th style={{ width: 60 }} />
                                    </tr>
                                </thead>
                                <tbody>
                                    {apiKeys.length === 0 ? (
                                        <tr>
                                            <td colSpan={4} style={{ textAlign: 'center', color: 'var(--ac-muted)', padding: 28 }}>
                                                No client API keys created yet.
                                            </td>
                                        </tr>
                                    ) : (
                                        apiKeys.map((k) => (
                                            <tr key={k.identifier}>
                                                <td className="ac-mono" style={{ fontSize: 12 }}>{k.identifier}••••</td>
                                                <td>{k.description}</td>
                                                <td style={{ fontSize: 12, color: 'var(--ac-muted)' }}>
                                                    {k.last_used_at ? new Date(k.last_used_at).toLocaleDateString() : 'Never'}
                                                </td>
                                                <td>
                                                    <button
                                                        type="button"
                                                        className="ac-btn ac-btn-danger ac-btn-xs"
                                                        onClick={() => void deleteApiKey(k.identifier)}
                                                        title="Revoke key"
                                                    >
                                                        <Trash2 size={12} />
                                                    </button>
                                                </td>
                                            </tr>
                                        ))
                                    )}
                                </tbody>
                            </table>
                        </div>
                    </div>
                </div>
            )}

            {tab === 'ssh' && (
                <div className="ac-grid-2">
                    <form
                        className="ac-card ac-card-pad"
                        style={{ display: 'flex', flexDirection: 'column', gap: 12 }}
                        onSubmit={async (e) => {
                            e.preventDefault();
                            setSshBusy(true);
                            try {
                                await apiRequest('/api/client/account/ssh-keys', {
                                    method: 'POST',
                                    body: JSON.stringify({ name: sshName.trim(), public_key: sshPub.trim() }),
                                });
                                setSshName('');
                                setSshPub('');
                                toast.success('SSH public key added!');
                                await loadSshKeys();
                            } catch (err: any) {
                                toast.error(err?.message || 'Failed to add SSH key.');
                            } finally {
                                setSshBusy(false);
                            }
                        }}
                    >
                        <h2 className="ac-h2">Add SSH Public Key</h2>
                        <div>
                            <label className="ac-label">Key Name</label>
                            <input className="ac-input" required value={sshName} onChange={(e) => setSshName(e.target.value)} placeholder="Laptop Ed25519" />
                        </div>
                        <div>
                            <label className="ac-label">Public Key (`ssh-ed25519 ...` or `ssh-rsa ...`)</label>
                            <textarea className="ac-textarea ac-mono" required rows={4} value={sshPub} onChange={(e) => setSshPub(e.target.value)} placeholder="ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAA..." />
                        </div>
                        <button type="submit" className="ac-btn ac-btn-primary ac-btn-sm" disabled={sshBusy} style={{ alignSelf: 'flex-start' }}>
                            <Plus size={14} /> {sshBusy ? 'Saving…' : 'Save SSH Key'}
                        </button>
                    </form>
                    <div className="ac-card">
                        <div className="ac-panel-header">
                            <h2 className="ac-h2">Saved SSH Keys ({sshKeys.length})</h2>
                        </div>
                        <div className="ac-table-wrap">
                            <table className="ac-table">
                                <thead>
                                    <tr>
                                        <th>Name</th>
                                        <th>Fingerprint</th>
                                        <th style={{ width: 60 }} />
                                    </tr>
                                </thead>
                                <tbody>
                                    {sshKeys.length === 0 ? (
                                        <tr>
                                            <td colSpan={3} style={{ textAlign: 'center', color: 'var(--ac-muted)', padding: 28 }}>
                                                No SSH public keys saved yet.
                                            </td>
                                        </tr>
                                    ) : (
                                        sshKeys.map((k) => (
                                            <tr key={k.fingerprint}>
                                                <td style={{ fontWeight: 600 }}>{k.name}</td>
                                                <td className="ac-mono" style={{ fontSize: 11.5, color: 'var(--ac-muted)' }}>{k.fingerprint}</td>
                                                <td>
                                                    <button
                                                        type="button"
                                                        className="ac-btn ac-btn-danger ac-btn-xs"
                                                        onClick={async () => {
                                                            try {
                                                                await apiRequest('/api/client/account/ssh-keys/remove', {
                                                                    method: 'POST',
                                                                    body: JSON.stringify({ fingerprint: k.fingerprint }),
                                                                });
                                                                toast.success('SSH key removed.');
                                                                await loadSshKeys();
                                                            } catch (err: any) {
                                                                toast.error(err?.message || 'Remove failed.');
                                                            }
                                                        }}
                                                        title="Delete SSH key"
                                                    >
                                                        <Trash2 size={12} />
                                                    </button>
                                                </td>
                                            </tr>
                                        ))
                                    )}
                                </tbody>
                            </table>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
};
