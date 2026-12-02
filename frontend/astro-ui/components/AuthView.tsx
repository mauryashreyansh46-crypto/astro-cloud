import React, { useState } from 'react';
import {
    Sparkles,
    ShieldCheck,
    Cpu,
    Users,
    Layers,
    Globe,
    LogIn,
    UserPlus,
    Clock,
    AlertTriangle,
    KeyRound,
    ArrowRight,
} from 'lucide-react';
import { apiRequest } from '../api';
import { sfx } from '../soundEngine';
import { ASTRO_THEMES, ThemeId } from '../themes';
import { ThemeBar } from './ThemeBar';

interface Props {
    siteName: string;
    siteLogo?: string;
    themeId: ThemeId;
    onSelectTheme: (id: ThemeId) => void;
    sfxEnabled: boolean;
    onToggleSfx: () => void;
    sfxVolume: number;
    onChangeVolume: (v: number) => void;
}

export const AuthView: React.FC<Props> = ({
    siteName,
    siteLogo,
    themeId,
    onSelectTheme,
    sfxEnabled,
    onToggleSfx,
    sfxVolume,
    onChangeVolume,
}) => {
    const initialMode = window.location.pathname.includes('register') ? 'register' : 'login';
    const [mode, setMode] = useState<'login' | 'register' | 'checkpoint' | 'pending'>(initialMode);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');
    const [notice, setNotice] = useState('');

    // Login state
    const [identifier, setIdentifier] = useState('');
    const [password, setPassword] = useState('');
    const [confirmationToken, setConfirmationToken] = useState('');
    const [totpCode, setTotpCode] = useState('');

    // Register state
    const [regUsername, setRegUsername] = useState('');
    const [regEmail, setRegEmail] = useState('');
    const [regFirst, setRegFirst] = useState('');
    const [regLast, setRegLast] = useState('');
    const [regPass, setRegPass] = useState('');
    const [regPassConfirm, setRegPassConfirm] = useState('');

    const switchMode = (next: 'login' | 'register') => {
        sfx.playClick();
        setError('');
        setNotice('');
        setMode(next);
        window.history.replaceState({}, '', next === 'register' ? '/auth/register' : '/auth/login');
    };

    const handleLogin = async (e: React.FormEvent) => {
        e.preventDefault();
        setError('');
        setNotice('');
        setLoading(true);
        sfx.playClick();
        try {
            const res = await apiRequest<any>('/auth/login', {
                method: 'POST',
                body: JSON.stringify({ user: identifier, password }),
            });
            if (res?.data?.complete) {
                sfx.playLogin();
                setTimeout(() => {
                    window.location.href = res.data.intended || '/';
                }, 320);
            } else if (res?.data?.confirmation_token) {
                setConfirmationToken(res.data.confirmation_token);
                setMode('checkpoint');
                sfx.playSuccess();
            }
        } catch (err: any) {
            sfx.playError();
            if (err?.code === 'AccountPendingApproval') {
                setMode('pending');
                setNotice(err.message);
            } else {
                setError(err.message || 'Login failed');
            }
        } finally {
            setLoading(false);
        }
    };

    const handleCheckpoint = async (e: React.FormEvent) => {
        e.preventDefault();
        setError('');
        setLoading(true);
        try {
            const res = await apiRequest<any>('/auth/login/checkpoint', {
                method: 'POST',
                body: JSON.stringify({
                    confirmation_token: confirmationToken,
                    authentication_code: totpCode,
                }),
            });
            if (res?.data?.complete) {
                sfx.playLogin();
                setTimeout(() => {
                    window.location.href = '/';
                }, 320);
            }
        } catch (err: any) {
            sfx.playError();
            setError(err.message || 'Invalid 2FA code');
        } finally {
            setLoading(false);
        }
    };

    const handleRegister = async (e: React.FormEvent) => {
        e.preventDefault();
        setError('');
        setNotice('');
        setLoading(true);
        sfx.playClick();
        try {
            const res = await apiRequest<any>('/auth/register', {
                method: 'POST',
                body: JSON.stringify({
                    username: regUsername,
                    email: regEmail,
                    first_name: regFirst,
                    last_name: regLast,
                    password: regPass,
                    password_confirmation: regPassConfirm,
                    theme_preference: themeId,
                }),
            });
            sfx.playRegister();
            if (res?.data?.complete) {
                setTimeout(() => {
                    window.location.href = res.data.intended || '/';
                }, 320);
            } else {
                setNotice(res?.data?.message || 'Registered!');
                setMode('pending');
            }
        } catch (err: any) {
            sfx.playError();
            setError(err.message || 'Registration failed');
        } finally {
            setLoading(false);
        }
    };

    return (
        <div
            style={{
                position: 'relative',
                zIndex: 2,
                minHeight: '100vh',
                display: 'flex',
                flexDirection: 'column',
                padding: '20px 24px',
            }}
        >
            {/* Top Auth Theme & SFX Bar */}
            <header
                style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    maxWidth: 1240,
                    width: '100%',
                    margin: '0 auto 24px',
                    flexWrap: 'wrap',
                    gap: 12,
                }}
            >
                <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                    <div
                        style={{
                            width: 42,
                            height: 42,
                            borderRadius: 12,
                            background: 'linear-gradient(135deg, var(--ac-accent), var(--ac-accent-2))',
                            display: 'grid',
                            placeItems: 'center',
                            boxShadow: '0 0 24px var(--ac-glow)',
                            animation: 'acPulseGlow 3.2s ease-in-out infinite',
                            overflow: 'hidden',
                        }}
                    >
                        {siteLogo ? (
                            <img src={siteLogo} alt={siteName} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                        ) : (
                            <Sparkles size={22} color="#fff" />
                        )}
                    </div>
                    <div>
                        <div className="ac-display" style={{ fontSize: 19, fontWeight: 800 }}>
                            {siteName || 'ASTRO CLOUD'}
                        </div>
                        <div style={{ fontSize: 11, color: 'var(--ac-muted)' }}>Next-Gen Multi-Node Cloud Game Panel</div>
                    </div>
                </div>

                <ThemeBar
                    themeId={themeId}
                    onSelectTheme={onSelectTheme}
                    sfxEnabled={sfxEnabled}
                    onToggleSfx={onToggleSfx}
                    sfxVolume={sfxVolume}
                    onChangeVolume={onChangeVolume}
                />
            </header>

            {/* Quick Theme Strip Right on Login/Register */}
            <div
                style={{
                    maxWidth: 1240,
                    width: '100%',
                    margin: '0 auto 22px',
                    display: 'flex',
                    gap: 8,
                    flexWrap: 'wrap',
                    justifyContent: 'center',
                }}
            >
                {ASTRO_THEMES.map((t) => {
                    const active = t.id === themeId;
                    return (
                        <button
                            key={t.id}
                            type="button"
                            onClick={() => onSelectTheme(t.id)}
                            onMouseEnter={() => sfx.playHover()}
                            className="ac-btn"
                            style={{
                                padding: '6px 12px',
                                fontSize: 12,
                                borderRadius: 999,
                                borderColor: active ? t.accent2 : undefined,
                                background: active ? `linear-gradient(135deg, ${t.accent}44, ${t.accent2}33)` : undefined,
                                boxShadow: active ? `0 0 18px ${t.glow}` : undefined,
                            }}
                        >
                            <span
                                style={{
                                    width: 10,
                                    height: 10,
                                    borderRadius: 999,
                                    background: `linear-gradient(135deg, ${t.accent}, ${t.accent2})`,
                                }}
                            />
                            {t.name}
                        </button>
                    );
                })}
            </div>

            {/* Main Split Hero + Auth Card */}
            <main
                style={{
                    flex: 1,
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fit, minmax(330px, 1fr))',
                    gap: 28,
                    maxWidth: 1120,
                    width: '100%',
                    margin: '0 auto',
                    alignItems: 'center',
                }}
            >
                {/* Left Motion-Graphics Hero B-Roll Showcase */}
                <div className="ac-card" style={{ padding: 28, position: 'relative', overflow: 'hidden' }}>
                    <div
                        style={{
                            position: 'absolute',
                            top: -55,
                            right: -55,
                            width: 190,
                            height: 190,
                            borderRadius: '50%',
                            border: '2px dashed var(--ac-border)',
                            animation: 'acOrbitSlow 22s linear infinite',
                            pointerEvents: 'none',
                        }}
                    />
                    <div
                        style={{
                            position: 'absolute',
                            top: -25,
                            right: -25,
                            width: 130,
                            height: 130,
                            borderRadius: '50%',
                            border: '1px solid var(--ac-accent-2)',
                            opacity: 0.35,
                            animation: 'acOrbitReverse 14s linear infinite',
                            pointerEvents: 'none',
                        }}
                    />

                    <span className="ac-badge" style={{ marginBottom: 14 }}>
                        <Sparkles size={12} color="var(--ac-accent-2)" /> ASTRO CLOUD ENGINE v2.0
                    </span>
                    <h1 className="ac-display" style={{ fontSize: 30, lineHeight: 1.18, margin: '0 0 12px' }}>
                        Deploy Servers Anywhere.{' '}
                        <span
                            style={{
                                background: 'linear-gradient(90deg, var(--ac-accent), var(--ac-accent-2))',
                                WebkitBackgroundClip: 'text',
                                WebkitTextFillColor: 'transparent',
                            }}
                        >
                            Zero Docker Needed.
                        </span>
                    </h1>
                    <p style={{ color: 'var(--ac-muted)', fontSize: 14, lineHeight: 1.6, margin: '0 0 22px' }}>
                        Built to run effortlessly on any free or paid VPS, with live console player management, 1-click
                        software &amp; version switching, Minekube Connect public tunneling, and multi-node scaling.
                    </p>

                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                        {[
                            { icon: Users, title: 'Console Player Control', desc: 'Kick, Ban, OP, Whitelist, Gamemode & TPS live' },
                            { icon: Layers, title: 'Software & Versions', desc: 'Paper, Purpur, Folia, Fabric, Forge, NeoForge' },
                            { icon: Globe, title: 'Minekube Connect', desc: 'Instant public IP & Bedrock crossplay (no Playit)' },
                            { icon: Cpu, title: 'Multi-Node Astro Agent', desc: 'Link extra VPS nodes with 1 command' },
                        ].map((item, idx) => (
                            <div
                                key={item.title}
                                className="ac-glass"
                                style={{
                                    padding: 13,
                                    borderRadius: 12,
                                    animation: `acSlideUpFade 0.45s ease ${0.08 * idx}s both`,
                                }}
                            >
                                <item.icon size={18} color="var(--ac-accent-2)" style={{ marginBottom: 6 }} />
                                <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 3 }}>{item.title}</div>
                                <div style={{ fontSize: 11.5, color: 'var(--ac-muted)', lineHeight: 1.4 }}>{item.desc}</div>
                            </div>
                        ))}
                    </div>
                </div>

                {/* Right Auth Card */}
                <div
                    key={mode}
                    className="ac-card ac-animate-auth"
                    style={{
                        padding: 28,
                        boxShadow: '0 24px 60px -15px rgba(0,0,0,0.65), 0 0 32px -12px var(--ac-glow)',
                    }}
                >
                    {/* Mode Tabs */}
                    {(mode === 'login' || mode === 'register') && (
                        <div
                            style={{
                                display: 'grid',
                                gridTemplateColumns: '1fr 1fr',
                                gap: 8,
                                padding: 5,
                                borderRadius: 12,
                                background: 'rgba(0,0,0,0.32)',
                                border: '1px solid var(--ac-border)',
                                marginBottom: 22,
                            }}
                        >
                            <button
                                type="button"
                                className={`ac-btn ${mode === 'login' ? 'ac-btn-primary' : ''}`}
                                onClick={() => switchMode('login')}
                                style={{ border: 'none' }}
                            >
                                <LogIn size={15} /> Sign In
                            </button>
                            <button
                                type="button"
                                className={`ac-btn ${mode === 'register' ? 'ac-btn-primary' : ''}`}
                                onClick={() => switchMode('register')}
                                style={{ border: 'none' }}
                            >
                                <UserPlus size={15} /> First-Time Register
                            </button>
                        </div>
                    )}

                    {error && (
                        <div
                            style={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: 10,
                                padding: '10px 12px',
                                borderRadius: 10,
                                background: 'rgba(239, 68, 68, 0.16)',
                                border: '1px solid rgba(239, 68, 68, 0.45)',
                                color: '#fecaca',
                                fontSize: 13,
                                marginBottom: 16,
                            }}
                        >
                            <AlertTriangle size={16} style={{ flexShrink: 0 }} />
                            <span>{error}</span>
                        </div>
                    )}

                    {mode === 'login' && (
                        <form onSubmit={handleLogin} style={{ display: 'grid', gap: 14 }}>
                            <div>
                                <h2 className="ac-display" style={{ margin: '0 0 4px', fontSize: 20 }}>
                                    Welcome Back
                                </h2>
                                <p style={{ margin: 0, fontSize: 12.5, color: 'var(--ac-muted)' }}>
                                    Sign in to your Astro Cloud workspace
                                </p>
                            </div>

                            <div>
                                <label style={{ display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 6 }}>
                                    Username or Email
                                </label>
                                <input
                                    className="ac-input"
                                    value={identifier}
                                    onChange={(e) => setIdentifier(e.target.value)}
                                    placeholder="astro_admin or you@example.com"
                                    required
                                    autoFocus
                                />
                            </div>

                            <div>
                                <label style={{ display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 6 }}>
                                    Password
                                </label>
                                <input
                                    className="ac-input"
                                    type="password"
                                    value={password}
                                    onChange={(e) => setPassword(e.target.value)}
                                    placeholder="••••••••"
                                    required
                                />
                            </div>

                            <button
                                type="submit"
                                className="ac-btn ac-btn-primary"
                                disabled={loading}
                                style={{ padding: '12px 16px', fontSize: 14, marginTop: 4 }}
                            >
                                {loading ? 'Authenticating...' : 'Launch Panel'} <ArrowRight size={16} />
                            </button>
                        </form>
                    )}

                    {mode === 'register' && (
                        <form onSubmit={handleRegister} style={{ display: 'grid', gap: 12 }}>
                            <div>
                                <h2 className="ac-display" style={{ margin: '0 0 4px', fontSize: 20 }}>
                                    Create Account
                                </h2>
                                <p style={{ margin: 0, fontSize: 12.5, color: 'var(--ac-muted)' }}>
                                    Instant access — register and launch your servers right away.
                                </p>
                            </div>

                            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                                <div>
                                    <label style={{ display: 'block', fontSize: 11.5, fontWeight: 600, marginBottom: 5 }}>
                                        First Name
                                    </label>
                                    <input
                                        className="ac-input"
                                        value={regFirst}
                                        onChange={(e) => setRegFirst(e.target.value)}
                                        placeholder="Aarav"
                                        required
                                    />
                                </div>
                                <div>
                                    <label style={{ display: 'block', fontSize: 11.5, fontWeight: 600, marginBottom: 5 }}>
                                        Last Name
                                    </label>
                                    <input
                                        className="ac-input"
                                        value={regLast}
                                        onChange={(e) => setRegLast(e.target.value)}
                                        placeholder="Sharma"
                                        required
                                    />
                                </div>
                            </div>

                            <div>
                                <label style={{ display: 'block', fontSize: 11.5, fontWeight: 600, marginBottom: 5 }}>
                                    Username
                                </label>
                                <input
                                    className="ac-input"
                                    value={regUsername}
                                    onChange={(e) => setRegUsername(e.target.value)}
                                    placeholder="player_one"
                                    required
                                />
                            </div>

                            <div>
                                <label style={{ display: 'block', fontSize: 11.5, fontWeight: 600, marginBottom: 5 }}>
                                    Email Address
                                </label>
                                <input
                                    className="ac-input"
                                    type="email"
                                    value={regEmail}
                                    onChange={(e) => setRegEmail(e.target.value)}
                                    placeholder="you@domain.com"
                                    required
                                />
                            </div>

                            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                                <div>
                                    <label style={{ display: 'block', fontSize: 11.5, fontWeight: 600, marginBottom: 5 }}>
                                        Password (8+ chars)
                                    </label>
                                    <input
                                        className="ac-input"
                                        type="password"
                                        value={regPass}
                                        onChange={(e) => setRegPass(e.target.value)}
                                        placeholder="••••••••"
                                        minLength={8}
                                        required
                                    />
                                </div>
                                <div>
                                    <label style={{ display: 'block', fontSize: 11.5, fontWeight: 600, marginBottom: 5 }}>
                                        Confirm
                                    </label>
                                    <input
                                        className="ac-input"
                                        type="password"
                                        value={regPassConfirm}
                                        onChange={(e) => setRegPassConfirm(e.target.value)}
                                        placeholder="••••••••"
                                        minLength={8}
                                        required
                                    />
                                </div>
                            </div>

                            <button
                                type="submit"
                                className="ac-btn ac-btn-primary"
                                disabled={loading}
                                style={{ padding: '12px 16px', fontSize: 14, marginTop: 4 }}
                            >
                                {loading ? 'Submitting Request...' : 'Register for Approval'} <ShieldCheck size={16} />
                            </button>
                        </form>
                    )}

                    {mode === 'checkpoint' && (
                        <form onSubmit={handleCheckpoint} style={{ display: 'grid', gap: 14 }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                                <KeyRound size={22} color="var(--ac-accent-2)" />
                                <h2 className="ac-display" style={{ margin: 0, fontSize: 19 }}>
                                    2FA Verification
                                </h2>
                            </div>
                            <p style={{ margin: 0, fontSize: 13, color: 'var(--ac-muted)' }}>
                                Enter the 6-digit authenticator code for your account.
                            </p>
                            <input
                                className="ac-input ac-mono"
                                value={totpCode}
                                onChange={(e) => setTotpCode(e.target.value)}
                                placeholder="000000"
                                maxLength={8}
                                required
                                autoFocus
                            />
                            <div style={{ display: 'flex', gap: 10 }}>
                                <button type="button" className="ac-btn" onClick={() => switchMode('login')}>
                                    Back
                                </button>
                                <button type="submit" className="ac-btn ac-btn-primary" disabled={loading} style={{ flex: 1 }}>
                                    Verify &amp; Enter
                                </button>
                            </div>
                        </form>
                    )}

                    {mode === 'pending' && (
                        <div style={{ textAlign: 'center', padding: '12px 4px' }}>
                            <div
                                style={{
                                    width: 64,
                                    height: 64,
                                    margin: '0 auto 14px',
                                    borderRadius: '50%',
                                    background: 'rgba(245, 158, 11, 0.16)',
                                    border: '1px solid rgba(245, 158, 11, 0.5)',
                                    display: 'grid',
                                    placeItems: 'center',
                                    animation: 'acPulseGlow 2.4s infinite',
                                }}
                            >
                                <Clock size={30} color="#fbbf24" />
                            </div>
                            <h2 className="ac-display" style={{ margin: '0 0 8px', fontSize: 20 }}>
                                Pending Admin Approval
                            </h2>
                            <p style={{ color: 'var(--ac-muted)', fontSize: 13.5, lineHeight: 1.6, margin: '0 0 18px' }}>
                                {notice ||
                                    'Your registration has been received! Once an Astro Cloud Administrator approves your account, you can sign in immediately.'}
                            </p>
                            <button type="button" className="ac-btn ac-btn-primary" onClick={() => switchMode('login')}>
                                Back to Sign In
                            </button>
                        </div>
                    )}
                </div>
            </main>
        </div>
    );
};
