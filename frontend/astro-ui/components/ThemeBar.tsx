import React, { useState } from 'react';
import { Palette, Volume2, VolumeX, Sparkles, Command } from 'lucide-react';
import { ASTRO_THEMES, ThemeId } from '../themes';
import { sfx } from '../soundEngine';

interface Props {
    themeId: ThemeId;
    onSelectTheme: (id: ThemeId) => void;
    sfxEnabled: boolean;
    onToggleSfx: () => void;
    sfxVolume: number;
    onChangeVolume: (v: number) => void;
    onOpenPalette?: () => void;
    compact?: boolean;
}

export const ThemeBar: React.FC<Props> = ({
    themeId,
    onSelectTheme,
    sfxEnabled,
    onToggleSfx,
    sfxVolume,
    onChangeVolume,
    onOpenPalette,
    compact = false,
}) => {
    const [open, setOpen] = useState(false);

    return (
        <div style={{ position: 'relative', display: 'flex', alignItems: 'center', gap: 8 }}>
            {onOpenPalette && !compact && (
                <button
                    type="button"
                    className="ac-btn"
                    onClick={() => {
                        sfx.playClick();
                        onOpenPalette();
                    }}
                    onMouseEnter={() => sfx.playHover()}
                    title="Open Astro Command Palette (Ctrl+K)"
                    style={{ padding: '7px 11px', fontSize: 12 }}
                >
                    <Command size={14} />
                    <span style={{ opacity: 0.85 }}>Ctrl+K</span>
                </button>
            )}

            <button
                type="button"
                className="ac-btn"
                onClick={() => {
                    onToggleSfx();
                }}
                onMouseEnter={() => sfx.playHover()}
                title={sfxEnabled ? 'Mute UI Sound Effects' : 'Enable UI Sound Effects'}
                style={{ padding: '7px 10px' }}
            >
                {sfxEnabled ? <Volume2 size={15} color="var(--ac-accent-2)" /> : <VolumeX size={15} color="var(--ac-muted)" />}
            </button>

            {sfxEnabled && !compact && (
                <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    value={sfxVolume}
                    onChange={(e) => onChangeVolume(Number(e.target.value))}
                    title="SFX Volume"
                    style={{ width: 58, accentColor: 'var(--ac-accent-2)', cursor: 'pointer' }}
                />
            )}

            <button
                type="button"
                className="ac-btn"
                onClick={() => {
                    sfx.playClick();
                    setOpen((v) => !v);
                }}
                onMouseEnter={() => sfx.playHover()}
                style={{ padding: '7px 12px' }}
            >
                <Palette size={15} color="var(--ac-accent-2)" />
                <span>{ASTRO_THEMES.find((t) => t.id === themeId)?.name || 'Theme'}</span>
            </button>

            {open && (
                <div
                    className="ac-card"
                    style={{
                        position: 'absolute',
                        top: 'calc(100% + 10px)',
                        right: 0,
                        width: 310,
                        padding: 12,
                        zIndex: 80,
                        boxShadow: '0 20px 50px rgba(0,0,0,0.65)',
                    }}
                >
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
                        <span style={{ fontSize: 12, fontWeight: 700, letterSpacing: '0.06em', color: 'var(--ac-muted)' }}>
                            <Sparkles size={13} style={{ verticalAlign: 'middle', marginRight: 5 }} />
                            HYPER THEMES & MOTION FX
                        </span>
                    </div>
                    <div style={{ display: 'grid', gap: 7 }}>
                        {ASTRO_THEMES.map((t) => {
                            const active = t.id === themeId;
                            return (
                                <button
                                    key={t.id}
                                    type="button"
                                    onClick={() => {
                                        onSelectTheme(t.id);
                                        setOpen(false);
                                    }}
                                    onMouseEnter={() => sfx.playHover()}
                                    style={{
                                        display: 'flex',
                                        alignItems: 'center',
                                        justifyContent: 'space-between',
                                        padding: '9px 10px',
                                        borderRadius: 10,
                                        cursor: 'pointer',
                                        textAlign: 'left',
                                        background: active ? 'rgba(255,255,255,0.09)' : 'rgba(255,255,255,0.03)',
                                        border: active ? `1px solid ${t.accent2}` : '1px solid rgba(255,255,255,0.08)',
                                        color: 'var(--ac-text)',
                                        transition: 'all 0.16s ease',
                                    }}
                                >
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                                        <span
                                            style={{
                                                width: 22,
                                                height: 22,
                                                borderRadius: 999,
                                                background: `linear-gradient(135deg, ${t.accent}, ${t.accent2})`,
                                                boxShadow: `0 0 12px ${t.glow}`,
                                                flexShrink: 0,
                                            }}
                                        />
                                        <div>
                                            <div style={{ fontSize: 13, fontWeight: 700 }}>{t.name}</div>
                                            <div style={{ fontSize: 11, color: 'var(--ac-muted)' }}>{t.tagline}</div>
                                        </div>
                                    </div>
                                    <span className="ac-badge" style={{ fontSize: 9, borderColor: t.accent }}>
                                        {active ? 'ACTIVE' : t.badge}
                                    </span>
                                </button>
                            );
                        })}
                    </div>
                </div>
            )}
        </div>
    );
};
