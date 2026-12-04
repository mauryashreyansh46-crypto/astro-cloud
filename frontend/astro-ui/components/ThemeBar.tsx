import React, { useEffect, useRef, useState } from 'react';
import { Palette, Volume2, VolumeX, Zap, Check } from 'lucide-react';
import { ASTRO_THEMES, getThemeById, ThemeId } from '../themes';
import { apiRequest } from '../api';
import { sfx } from '../soundEngine';
import { IsoBlock } from './BiomeBlocks';

interface Props {
    themeId: ThemeId;
    onSelectTheme: (id: ThemeId) => void;
    sfxEnabled: boolean;
    onToggleSfx: () => void;
    perfMode: boolean;
    onTogglePerfMode: () => void;
    compact?: boolean;
}

export const ThemeBar: React.FC<Props> = ({
    themeId,
    onSelectTheme,
    sfxEnabled,
    onToggleSfx,
    perfMode,
    onTogglePerfMode,
    compact = false,
}) => {
    const [open, setOpen] = useState(false);
    const [volume, setVolume] = useState<number>(() => Math.round(sfx.getVolume() * 100));
    const ref = useRef<HTMLDivElement | null>(null);
    const current = getThemeById(themeId);

    useEffect(() => {
        if (!open) return;
        const onDocClick = (e: MouseEvent) => {
            if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
        };
        document.addEventListener('mousedown', onDocClick);
        return () => document.removeEventListener('mousedown', onDocClick);
    }, [open]);

    return (
        <div ref={ref} style={{ position: 'relative', display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <button
                type="button"
                className="ac-btn ac-btn-sm"
                onClick={() => setOpen((o) => !o)}
                title="Switch Biome Theme"
                style={{ gap: 7 }}
            >
                <span
                    style={{
                        width: 10,
                        height: 10,
                        borderRadius: 3,
                        background: `linear-gradient(135deg, ${current.accent}, ${current.accent2})`,
                        boxShadow: `0 0 8px ${current.accent}`,
                    }}
                />
                {!compact && <span>{current.shortName}</span>}
                <Palette size={13} style={{ opacity: 0.7 }} />
            </button>

            <button
                type="button"
                className="ac-btn ac-btn-sm ac-btn-icon"
                onClick={onTogglePerfMode}
                title={perfMode ? 'Performance Mode ON (click to enable ambient effects)' : 'Performance Mode OFF (click to reduce GPU blur/particles)'}
                style={perfMode ? { borderColor: 'var(--ac-accent)', color: 'var(--ac-accent)' } : undefined}
            >
                <Zap size={14} />
            </button>

            <button
                type="button"
                className="ac-btn ac-btn-sm ac-btn-icon"
                onClick={onToggleSfx}
                title={sfxEnabled ? 'Mute UI Sounds' : 'Enable UI Sounds'}
            >
                {sfxEnabled ? <Volume2 size={14} /> : <VolumeX size={14} style={{ opacity: 0.55 }} />}
            </button>

            {open && (
                <div
                    className="ac-card"
                    style={{
                        position: 'absolute',
                        top: 'calc(100% + 8px)',
                        right: 0,
                        width: 288,
                        padding: 12,
                        zIndex: 80,
                        background: 'var(--ac-surface-2)',
                        borderColor: 'var(--ac-border-strong)',
                    }}
                >
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8, padding: '0 4px' }}>
                        <span style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.08em', color: 'var(--ac-muted)' }}>
                            Biome Themes
                        </span>
                        <span className="ac-pixel" style={{ fontSize: 9, color: 'var(--ac-accent)' }}>
                            6 BIOMES
                        </span>
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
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
                                    style={{
                                        display: 'flex',
                                        alignItems: 'center',
                                        gap: 10,
                                        width: '100%',
                                        padding: '8px 10px',
                                        borderRadius: 10,
                                        textAlign: 'left',
                                        cursor: 'pointer',
                                        background: active ? t.accentSoft : 'rgba(255,255,255,0.025)',
                                        border: `1px solid ${active ? t.accent : 'var(--ac-border)'}`,
                                        color: 'var(--ac-text)',
                                    }}
                                >
                                    <IsoBlock size={26} top={t.blockTop} left={t.blockLeft} right={t.blockRight} />
                                    <div style={{ flex: 1, minWidth: 0 }}>
                                        <div style={{ fontSize: 13, fontWeight: 600, display: 'flex', alignItems: 'center', gap: 6 }}>
                                            <span>{t.name}</span>
                                        </div>
                                        <div style={{ fontSize: 11, color: 'var(--ac-muted)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                            {t.tagline}
                                        </div>
                                    </div>
                                    {active && <Check size={15} style={{ color: t.accent, flexShrink: 0 }} />}
                                </button>
                            );
                        })}
                    </div>

                    <div style={{ marginTop: 10, paddingTop: 10, borderTop: '1px solid var(--ac-border)', display: 'flex', flexDirection: 'column', gap: 8 }}>
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 11.5 }}>
                            <span style={{ color: 'var(--ac-muted)', display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                                {sfxEnabled ? <Volume2 size={12} /> : <VolumeX size={12} />} UI Sound Volume
                            </span>
                            <span className="ac-mono" style={{ fontSize: 11, color: 'var(--ac-accent)' }}>
                                {sfxEnabled ? `${volume}%` : 'Muted'}
                            </span>
                        </div>
                        <input
                            type="range"
                            min={0}
                            max={100}
                            value={sfxEnabled ? volume : 0}
                            onChange={(e) => {
                                const pct = Number(e.target.value);
                                setVolume(pct);
                                sfx.setVolume(pct / 100);
                                if (pct > 0 && !sfxEnabled) onToggleSfx();
                            }}
                            onMouseUp={() => {
                                if (sfxEnabled && volume > 0) sfx.playClick();
                                if (window.PterodactylUser) {
                                    void apiRequest('/api/client/preferences', {
                                        method: 'PUT',
                                        body: JSON.stringify({ theme: themeId, sfxEnabled, sfxVolume: volume / 100 }),
                                    }).catch(() => {});
                                }
                            }}
                            style={{ width: '100%', accentColor: 'var(--ac-accent)', cursor: 'pointer' }}
                            aria-label="UI Sound Volume"
                        />
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 11.5 }}>
                            <span style={{ color: 'var(--ac-muted)', display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                                <Zap size={12} /> Low-GPU Performance Mode
                            </span>
                            <button
                                type="button"
                                className={`ac-switch ${perfMode ? 'on' : ''}`}
                                onClick={onTogglePerfMode}
                                aria-label="Toggle Performance Mode"
                            />
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
};
