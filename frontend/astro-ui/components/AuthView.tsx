import React, { useEffect, useState } from 'react';
import {
    ShieldCheck,
    Globe2,
    Cpu,
    Zap,
    ArrowRight,
    Eye,
    EyeOff,
    KeyRound,
    CheckCircle2,
    AlertTriangle,
    ArrowLeft,
} from 'lucide-react';
import { apiRequest } from '../api';
import { AstroLogoMark, IsoBlock } from './BiomeBlocks';
import { ThemeBar } from './ThemeBar';
import { ThemeId } from '../themes';

interface Props {
    siteName: string;
    siteLogo?: string;
    themeId: ThemeId;
    onSelectTheme: (id: ThemeId) => void;
    sfxEnabled: boolean;
    onToggleSfx: () => void;
    perfMode: boolean;
    onTogglePerfMode: () => void;
}

type Mode = 'login' | 'register' | 'checkpoint' | 'forgot' | 'reset';

export const AuthView: React.FC<Props> = ({
    siteName,
    siteLogo,
    themeId,
    onSelectTheme,
    sfxEnabled,
    onToggleSfx,
    perfMode,
    onTogglePerfMode,
}) => {
    const [mode, setMode] = useState<Mode>(() => {
        const p = window.location.pathname;
        if (p.includes('/register')) return 'register';
        if (p.includes('/password/reset')) return 'reset';
        if (p.includes('/password')) return 'forgot';
        return 'login';
    });

    const [regEnabled, setRegEnabled] = useState(true);
    const [requireApproval, setRequireApproval] = useState(false);

    const [userField, setUserField] = useState('');
    const [password, setPassword] = useState('');
    const [showPass, setShowPass] = useState(false);
    const [email, setEmail] = useState('');
    const [username, setUsername] = useState('');
    const [firstName, setFirstName] = useState('');
    const [lastName, setLastName] = useState('');

    const [confirmationToken, setConfirmationToken] = useState('');
    const [totpCode, setTotpCode] = useState('');
    const [recoveryToken, setRecoveryToken] = useState('');
    const [useRecovery, setUseRecovery] = useState(false);

    const [resetToken, setResetToken] = useState(() => {
        const parts = window.location.pathname.split('/');
        const idx = parts.indexOf('reset');
        return idx >= 0 && parts[idx + 1] ? parts[idx + 1] : '';
    });
    const [newPassword, setNewPassword] = useState('');
    const [confirmPassword, setConfirmPassword] = useState('');

    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [notice, setNotice] = useState<string | null>(null);

    useEffect(() => {
        void apiRequest<any>('/auth/status')
            .then((s) => {
                if (typeof s?.registrationEnabled === 'boolean') setRegEnabled(s.registrationEnabled);
                if (typeof s?.approvalRequired === 'boolean') setRequireApproval(s.approvalRequired);
                else if (typeof s?.requireApproval === 'boolean') setRequireApproval(s.requireApproval);
            })
            .catch(() => {});
    }, []);

    const verifySessionAndNavigate = async (target: string) => {
        try {
            const me = await fetch(`/auth/me?_=${Date.now()}`, {
                credentials: 'same-origin',
                cache: 'no-store',
                headers: { Accept: 'application/json' },
            }).then((r) => (r.ok ? r.json() : null));
            if (me && me.authenticated === false) {
                setError(
                    'Login succeeded, but your browser did not persist the session cookie. ' +
                        'Clear site cookies for this domain (or open the panel directly outside any iframe) and try signing in again.'
                );
                return;
            }
        } catch {
            // Fall through and attempt navigation if /auth/me check failed due to transient network error
        }
        const safeTarget = target && target.startsWith('/') ? target : '/';
        window.location.replace(safeTarget);
    };

    const handleLogin = async (e: React.FormEvent) => {
        e.preventDefault();
        setError(null);
        setNotice(null);
        setBusy(true);
        try {
            const res = await apiRequest<any>('/auth/login', {
                method: 'POST',
                body: JSON.stringify({ user: userField.trim(), password }),
            });
            if (res?.data?.complete === false && res?.data?.confirmation_token) {
                setConfirmationToken(res.data.confirmation_token);
                setMode('checkpoint');
                return;
            }
            await verifySessionAndNavigate(res?.data?.intended || '/');
        } catch (err: any) {
            setError(err?.message || 'Sign in failed.');
        } finally {
            setBusy(false);
        }
    };

    const handleCheckpoint = async (e: React.FormEvent) => {
        e.preventDefault();
        setError(null);
        setBusy(true);
        try {
            const res = await apiRequest<any>('/auth/login/checkpoint', {
                method: 'POST',
                body: JSON.stringify({
                    confirmation_token: confirmationToken,
                    ...(useRecovery ? { recovery_token: recoveryToken.trim() } : { authentication_code: totpCode.trim() }),
                }),
            });
            await verifySessionAndNavigate(res?.data?.intended || '/');
        } catch (err: any) {
            setError(err?.message || 'Verification failed.');
        } finally {
            setBusy(false);
        }
    };

    const handleRegister = async (e: React.FormEvent) => {
        e.preventDefault();
        setError(null);
        setNotice(null);
        setBusy(true);
        try {
            const res = await apiRequest<any>('/auth/register', {
                method: 'POST',
                body: JSON.stringify({
                    email: email.trim(),
                    username: username.trim(),
                    password,
                    first_name: firstName.trim() || username.trim(),
                    last_name: lastName.trim() || 'Player',
                }),
            });
            if (res?.data?.pendingApproval || res?.pending || res?.data?.pending) {
                setNotice(res?.data?.message || res?.message || 'Account created! An administrator must approve your account before signing in.');
                setMode('login');
                return;
            }
            if (res?.data?.complete) {
                await verifySessionAndNavigate(res?.data?.intended || '/');
                return;
            }
            setNotice('Account created successfully! Sign in below.');
            setUserField(email.trim());
            setMode('login');
        } catch (err: any) {
            setError(err?.message || 'Registration failed.');
        } finally {
            setBusy(false);
        }
    };

    const handleForgot = async (e: React.FormEvent) => {
        e.preventDefault();
        setError(null);
        setNotice(null);
        setBusy(true);
        try {
            const res = await apiRequest<any>('/auth/password', {
                method: 'POST',
                body: JSON.stringify({ email: email.trim() }),
            });
            if (res?.smtpConfigured === false) {
                setNotice(
                    res?.status ||
                        'Email delivery (SMTP) is not configured on this panel. Ask a server administrator to reset your password from Admin -> Users.'
                );
            } else {
                setNotice(res?.status || 'If that email matches an account, a password reset link has been queued.');
            }
        } catch (err: any) {
            setError(err?.message || 'Could not process password reset request.');
        } finally {
            setBusy(false);
        }
    };

    const handleReset = async (e: React.FormEvent) => {
        e.preventDefault();
        setError(null);
        setNotice(null);
        if (newPassword !== confirmPassword) {
            setError('Passwords do not match.');
            return;
        }
        setBusy(true);
        try {
            await apiRequest<any>('/auth/password/reset', {
                method: 'POST',
                body: JSON.stringify({
                    email: email.trim(),
                    token: resetToken.trim(),
                    password: newPassword,
                    password_confirmation: confirmPassword,
                }),
            });
            setNotice('Password updated! You can now sign in with your new password.');
            setMode('login');
        } catch (err: any) {
            setError(err?.message || 'Password reset failed.');
        } finally {
            setBusy(false);
        }
    };

    return (
        <div className="ac-auth-page">
            {/* Left Showcase Hero */}
            <div className="ac-auth-hero">
                <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                    <AstroLogoMark size={38} logoUrl={siteLogo} />
                    <div>
                        <div className="ac-brand-title" style={{ fontSize: 19 }}>{siteName}</div>
                        <div className="ac-brand-tag">OBSIDIAN CRAFT • v4.2</div>
                    </div>
                </div>

                <div style={{ maxWidth: 520, margin: '40px 0' }}>
                    {/* Floating Isometric Cluster */}
                    <div style={{ display: 'flex', alignItems: 'flex-end', gap: 10, marginBottom: 28 }}>
                        <div className="ac-float" style={{ animationDelay: '0s' }}>
                            <IsoBlock size={54} variant="grass" glow />
                        </div>
                        <div className="ac-float" style={{ animationDelay: '0.8s', marginBottom: 14 }}>
                            <IsoBlock size={64} variant="emerald" glow />
                        </div>
                        <div className="ac-float" style={{ animationDelay: '1.6s' }}>
                            <IsoBlock size={48} variant="amethyst" glow />
                        </div>
                        <div className="ac-float" style={{ animationDelay: '2.2s', marginBottom: 8 }}>
                            <IsoBlock size={42} variant="sculk" glow />
                        </div>
                    </div>

                    <div className="ac-badge ac-badge-accent" style={{ marginBottom: 16 }}>
                        <span className="ac-dot ac-dot-pulse" />
                        <span>Zero-Docker Native Java • Multi-Node Reverse WS</span>
                    </div>

                    <h1
                        style={{
                            fontFamily: 'var(--ac-font-display)',
                            fontSize: 40,
                            lineHeight: 1.08,
                            letterSpacing: '-0.03em',
                            margin: '0 0 16px',
                            fontWeight: 700,
                        }}
                    >
                        Command every realm from one obsidian console.
                    </h1>
                    <p style={{ color: 'var(--ac-muted)', fontSize: 15, lineHeight: 1.65, margin: '0 0 32px' }}>
                        Deploy 15+ Minecraft engines across local and NAT-tunnelled remote VPS nodes with automatic server
                        subdomains, custom DNS verification, Modrinth installs, and encrypted Discord bots.
                    </p>

                    <div className="ac-grid-2" style={{ gap: 12 }}>
                        {[
                            { icon: <Globe2 size={16} />, title: 'Reverse WS Nodes', desc: 'Control remote VPS nodes behind NAT with zero open ports.' },
                            { icon: <Zap size={16} />, title: 'Auto Subdomains & DNS', desc: 'Instant unique subdomains, hostname router & custom domains.' },
                            { icon: <Cpu size={16} />, title: 'Live /proc Metrics', desc: 'True CPU, RAM, disk, uptime & TPS with 50ms log batching.' },
                            { icon: <ShieldCheck size={16} />, title: 'Hardened v4 Core', desc: 'AES-256-GCM bot secrets, SSRF guards, TOTP 2FA & RBAC.' },
                        ].map((f, i) => (
                            <div
                                key={i}
                                style={{
                                    padding: '12px 14px',
                                    borderRadius: 12,
                                    background: 'rgba(255,255,255,0.03)',
                                    border: '1px solid var(--ac-border)',
                                }}
                            >
                                <div style={{ display: 'flex', alignItems: 'center', gap: 8, color: 'var(--ac-accent)', fontWeight: 600, fontSize: 13, marginBottom: 4 }}>
                                    {f.icon}
                                    <span style={{ color: 'var(--ac-text)' }}>{f.title}</span>
                                </div>
                                <div style={{ fontSize: 12, color: 'var(--ac-muted)', lineHeight: 1.45 }}>{f.desc}</div>
                            </div>
                        ))}
                    </div>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 12, color: 'var(--ac-muted)' }}>
                    <span>{siteName} • v4.2</span>
                    <span className="ac-mono">Pterodactyl API Compatible</span>
                </div>
            </div>

            {/* Right Auth Form Column */}
            <div className="ac-auth-panel">
                <div style={{ position: 'absolute', top: 18, right: 20 }}>
                    <ThemeBar
                        themeId={themeId}
                        onSelectTheme={onSelectTheme}
                        sfxEnabled={sfxEnabled}
                        onToggleSfx={onToggleSfx}
                        perfMode={perfMode}
                        onTogglePerfMode={onTogglePerfMode}
                        compact
                    />
                </div>

                <div className="ac-card" style={{ width: '100%', maxWidth: 420, padding: '28px 28px 24px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 11, marginBottom: 22 }}>
                        <AstroLogoMark size={34} logoUrl={siteLogo} />
                        <div>
                            <div className="ac-h2" style={{ fontSize: 18 }}>
                                {mode === 'login' && 'Welcome back'}
                                {mode === 'register' && 'Create your account'}
                                {mode === 'checkpoint' && 'Two-factor check'}
                                {mode === 'forgot' && 'Reset password'}
                                {mode === 'reset' && 'Set new password'}
                            </div>
                            <div style={{ fontSize: 12.5, color: 'var(--ac-muted)' }}>
                                {mode === 'login' && `Sign in to ${siteName}`}
                                {mode === 'register' && (requireApproval ? 'Requires administrator approval' : `Join ${siteName}`)}
                                {mode === 'checkpoint' && 'Enter the 6-digit authenticator code'}
                                {mode === 'forgot' && 'Recover access to your panel account'}
                                {mode === 'reset' && 'Choose a strong password (min 8 chars)'}
                            </div>
                        </div>
                    </div>

                    {error && (
                        <div
                            style={{
                                display: 'flex',
                                alignItems: 'flex-start',
                                gap: 8,
                                padding: '10px 12px',
                                borderRadius: 10,
                                background: 'rgba(239, 68, 68, 0.12)',
                                border: '1px solid rgba(239, 68, 68, 0.35)',
                                color: '#fecaca',
                                fontSize: 12.5,
                                marginBottom: 16,
                            }}
                        >
                            <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: 1 }} />
                            <span>{error}</span>
                        </div>
                    )}

                    {notice && (
                        <div
                            style={{
                                display: 'flex',
                                alignItems: 'flex-start',
                                gap: 8,
                                padding: '10px 12px',
                                borderRadius: 10,
                                background: 'var(--ac-accent-soft)',
                                border: '1px solid var(--ac-border-strong)',
                                color: 'var(--ac-text)',
                                fontSize: 12.5,
                                marginBottom: 16,
                            }}
                        >
                            <CheckCircle2 size={16} style={{ color: 'var(--ac-accent)', flexShrink: 0, marginTop: 1 }} />
                            <span>{notice}</span>
                        </div>
                    )}

                    {mode === 'login' && (
                        <form onSubmit={handleLogin} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                            <div>
                                <label className="ac-label">Username or Email</label>
                                <input
                                    type="text"
                                    className="ac-input"
                                    autoFocus
                                    autoComplete="username"
                                    required
                                    value={userField}
                                    onChange={(e) => setUserField(e.target.value)}
                                    placeholder="admin@example.com"
                                />
                            </div>
                            <div>
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                    <label className="ac-label">Password</label>
                                    <button
                                        type="button"
                                        onClick={() => { setError(null); setNotice(null); setMode('forgot'); }}
                                        style={{ background: 'none', border: 0, color: 'var(--ac-accent)', fontSize: 11.5, cursor: 'pointer', padding: 0, marginBottom: 5 }}
                                    >
                                        Forgot password?
                                    </button>
                                </div>
                                <div style={{ position: 'relative' }}>
                                    <input
                                        className="ac-input"
                                        type={showPass ? 'text' : 'password'}
                                        autoComplete="current-password"
                                        required
                                        value={password}
                                        onChange={(e) => setPassword(e.target.value)}
                                        placeholder="••••••••"
                                        style={{ paddingRight: 38 }}
                                    />
                                    <button
                                        type="button"
                                        onClick={() => setShowPass((v) => !v)}
                                        aria-label="Toggle password visibility"
                                        style={{
                                            position: 'absolute',
                                            right: 8,
                                            top: '50%',
                                            transform: 'translateY(-50%)',
                                            background: 'none',
                                            border: 0,
                                            color: 'var(--ac-muted)',
                                            cursor: 'pointer',
                                            display: 'flex',
                                            padding: 4,
                                        }}
                                    >
                                        {showPass ? <EyeOff size={15} /> : <Eye size={15} />}
                                    </button>
                                </div>
                            </div>
                            <button type="submit" className="ac-btn ac-btn-primary ac-btn-lg" disabled={busy} style={{ width: '100%', marginTop: 4 }}>
                                {busy ? 'Signing in…' : 'Sign In'}
                                {!busy && <ArrowRight size={16} />}
                            </button>
                            {regEnabled && (
                                <div style={{ textAlign: 'center', fontSize: 12.5, color: 'var(--ac-muted)', marginTop: 6 }}>
                                    New here?{' '}
                                    <button
                                        type="button"
                                        onClick={() => { setError(null); setNotice(null); setMode('register'); }}
                                        style={{ background: 'none', border: 0, color: 'var(--ac-accent)', fontWeight: 600, cursor: 'pointer' }}
                                    >
                                        Create an account
                                    </button>
                                </div>
                            )}
                        </form>
                    )}

                    {mode === 'register' && (
                        <form onSubmit={handleRegister} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                            <div className="ac-grid-2" style={{ gap: 10 }}>
                                <div>
                                    <label className="ac-label">First name</label>
                                    <input className="ac-input" value={firstName} onChange={(e) => setFirstName(e.target.value)} placeholder="Alex" />
                                </div>
                                <div>
                                    <label className="ac-label">Last name</label>
                                    <input className="ac-input" value={lastName} onChange={(e) => setLastName(e.target.value)} placeholder="Craft" />
                                </div>
                            </div>
                            <div>
                                <label className="ac-label">Username</label>
                                <input className="ac-input" required value={username} onChange={(e) => setUsername(e.target.value)} placeholder="steve_mc" />
                            </div>
                            <div>
                                <label className="ac-label">Email address</label>
                                <input className="ac-input" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" />
                            </div>
                            <div>
                                <label className="ac-label">Password (min 8 chars)</label>
                                <input className="ac-input" type="password" required minLength={8} value={password} onChange={(e) => setPassword(e.target.value)} placeholder="••••••••" />
                            </div>
                            <button type="submit" className="ac-btn ac-btn-primary ac-btn-lg" disabled={busy} style={{ width: '100%', marginTop: 4 }}>
                                {busy ? 'Creating account…' : 'Create Account'}
                            </button>
                            <div style={{ textAlign: 'center', fontSize: 12.5, color: 'var(--ac-muted)' }}>
                                Already registered?{' '}
                                <button
                                    type="button"
                                    onClick={() => { setError(null); setNotice(null); setMode('login'); }}
                                    style={{ background: 'none', border: 0, color: 'var(--ac-accent)', fontWeight: 600, cursor: 'pointer' }}
                                >
                                    Sign in
                                </button>
                            </div>
                        </form>
                    )}

                    {mode === 'checkpoint' && (
                        <form onSubmit={handleCheckpoint} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                            {!useRecovery ? (
                                <div>
                                    <label className="ac-label">Authenticator Code</label>
                                    <input
                                        className="ac-input ac-mono"
                                        autoFocus
                                        required
                                        inputMode="numeric"
                                        maxLength={8}
                                        value={totpCode}
                                        onChange={(e) => setTotpCode(e.target.value)}
                                        placeholder="000000"
                                        style={{ textAlign: 'center', fontSize: 20, letterSpacing: '0.28em' }}
                                    />
                                </div>
                            ) : (
                                <div>
                                    <label className="ac-label">Recovery Token</label>
                                    <input
                                        className="ac-input ac-mono"
                                        autoFocus
                                        required
                                        value={recoveryToken}
                                        onChange={(e) => setRecoveryToken(e.target.value)}
                                        placeholder="xxxx-xxxx"
                                    />
                                </div>
                            )}
                            <button type="submit" className="ac-btn ac-btn-primary ac-btn-lg" disabled={busy} style={{ width: '100%' }}>
                                <KeyRound size={15} />
                                {busy ? 'Verifying…' : 'Verify & Continue'}
                            </button>
                            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12 }}>
                                <button
                                    type="button"
                                    onClick={() => setUseRecovery((v) => !v)}
                                    style={{ background: 'none', border: 0, color: 'var(--ac-accent)', cursor: 'pointer', padding: 0 }}
                                >
                                    {useRecovery ? 'Use authenticator code' : 'Use recovery token'}
                                </button>
                                <button
                                    type="button"
                                    onClick={() => { setMode('login'); setError(null); }}
                                    style={{ background: 'none', border: 0, color: 'var(--ac-muted)', cursor: 'pointer', padding: 0 }}
                                >
                                    Back
                                </button>
                            </div>
                        </form>
                    )}

                    {mode === 'forgot' && (
                        <form onSubmit={handleForgot} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                            <div>
                                <label className="ac-label">Account Email</label>
                                <input className="ac-input" type="email" required autoFocus value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" />
                            </div>
                            <button type="submit" className="ac-btn ac-btn-primary ac-btn-lg" disabled={busy} style={{ width: '100%' }}>
                                {busy ? 'Checking…' : 'Request Password Reset'}
                            </button>
                            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12 }}>
                                <button type="button" onClick={() => setMode('login')} style={{ background: 'none', border: 0, color: 'var(--ac-muted)', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 4 }}>
                                    <ArrowLeft size={13} /> Back to sign in
                                </button>
                                <button type="button" onClick={() => setMode('reset')} style={{ background: 'none', border: 0, color: 'var(--ac-accent)', cursor: 'pointer' }}>
                                    Have a token?
                                </button>
                            </div>
                        </form>
                    )}

                    {mode === 'reset' && (
                        <form onSubmit={handleReset} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                            <div>
                                <label className="ac-label">Account Email</label>
                                <input className="ac-input" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
                            </div>
                            <div>
                                <label className="ac-label">Reset Token</label>
                                <input className="ac-input ac-mono" required value={resetToken} onChange={(e) => setResetToken(e.target.value)} />
                            </div>
                            <div>
                                <label className="ac-label">New Password</label>
                                <input className="ac-input" type="password" required minLength={8} value={newPassword} onChange={(e) => setNewPassword(e.target.value)} />
                            </div>
                            <div>
                                <label className="ac-label">Confirm Password</label>
                                <input className="ac-input" type="password" required minLength={8} value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} />
                            </div>
                            <button type="submit" className="ac-btn ac-btn-primary ac-btn-lg" disabled={busy} style={{ width: '100%' }}>
                                {busy ? 'Updating…' : 'Update Password'}
                            </button>
                            <button type="button" onClick={() => setMode('login')} className="ac-btn ac-btn-ghost ac-btn-sm">
                                Back to sign in
                            </button>
                        </form>
                    )}
                </div>
            </div>
        </div>
    );
};
