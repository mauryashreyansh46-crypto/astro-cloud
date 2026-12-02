export type ThemeId =
    | 'cosmic-nebula'
    | 'cyber-neon'
    | 'aurora-borealis'
    | 'matrix-hypergrid'
    | 'inferno-ember'
    | 'solar-eclipse';

export interface AstroTheme {
    id: ThemeId;
    name: string;
    tagline: string;
    badge: string;
    accent: string;
    accent2: string;
    bg: string;
    surface: string;
    surface2: string;
    border: string;
    text: string;
    muted: string;
    glow: string;
    pitchHz: number;
}

export const ASTRO_THEMES: AstroTheme[] = [
    {
        id: 'cosmic-nebula',
        name: 'Cosmic Nebula',
        tagline: 'Deep-space parallax stars & plasma nebulae',
        badge: 'DEFAULT',
        accent: '#7c3aed',
        accent2: '#06b6d4',
        bg: '#050614',
        surface: 'rgba(13, 16, 38, 0.72)',
        surface2: 'rgba(22, 27, 60, 0.78)',
        border: 'rgba(139, 92, 246, 0.30)',
        text: '#f8fafc',
        muted: '#94a3b8',
        glow: 'rgba(124, 58, 237, 0.45)',
        pitchHz: 440,
    },
    {
        id: 'cyber-neon',
        name: 'Cyber Neon',
        tagline: 'Retrowave 3D synth grid & laser pulses',
        badge: 'SYNTH',
        accent: '#ec4899',
        accent2: '#22d3ee',
        bg: '#090314',
        surface: 'rgba(20, 7, 36, 0.76)',
        surface2: 'rgba(34, 12, 58, 0.82)',
        border: 'rgba(236, 72, 153, 0.35)',
        text: '#fdf4ff',
        muted: '#cbd5e1',
        glow: 'rgba(236, 72, 153, 0.48)',
        pitchHz: 523.25,
    },
    {
        id: 'aurora-borealis',
        name: 'Aurora Borealis',
        tagline: 'Flowing northern lights & arctic prism glass',
        badge: 'CHILL',
        accent: '#10b981',
        accent2: '#38bdf8',
        bg: '#031114',
        surface: 'rgba(6, 26, 33, 0.74)',
        surface2: 'rgba(10, 39, 48, 0.80)',
        border: 'rgba(16, 185, 129, 0.32)',
        text: '#ecfeff',
        muted: '#94a3b8',
        glow: 'rgba(16, 185, 129, 0.42)',
        pitchHz: 392,
    },
    {
        id: 'matrix-hypergrid',
        name: 'Matrix Hypergrid',
        tagline: 'Digital katakana rain & tactical radar',
        badge: 'HACKER',
        accent: '#22c55e',
        accent2: '#84cc16',
        bg: '#020b04',
        surface: 'rgba(4, 20, 8, 0.80)',
        surface2: 'rgba(8, 32, 14, 0.86)',
        border: 'rgba(34, 197, 94, 0.34)',
        text: '#f0fdf4',
        muted: '#86efac',
        glow: 'rgba(34, 197, 94, 0.44)',
        pitchHz: 329.63,
    },
    {
        id: 'inferno-ember',
        name: 'Inferno Ember',
        tagline: 'Volcanic rising sparks & crimson heatwave',
        badge: 'BLAZE',
        accent: '#f97316',
        accent2: '#ef4444',
        bg: '#120503',
        surface: 'rgba(28, 9, 6, 0.78)',
        surface2: 'rgba(44, 15, 10, 0.84)',
        border: 'rgba(249, 115, 22, 0.35)',
        text: '#fff7ed',
        muted: '#fdba74',
        glow: 'rgba(249, 115, 22, 0.48)',
        pitchHz: 493.88,
    },
    {
        id: 'solar-eclipse',
        name: 'Solar Eclipse',
        tagline: 'Obsidian luxury & golden orbital corona',
        badge: 'PRO',
        accent: '#f59e0b',
        accent2: '#fde047',
        bg: '#090806',
        surface: 'rgba(20, 17, 11, 0.78)',
        surface2: 'rgba(32, 27, 16, 0.84)',
        border: 'rgba(245, 158, 11, 0.34)',
        text: '#fefce8',
        muted: '#d6d3d1',
        glow: 'rgba(245, 158, 11, 0.45)',
        pitchHz: 587.33,
    },
];

export function getThemeById(id?: string | null): AstroTheme {
    return ASTRO_THEMES.find((t) => t.id === id) || ASTRO_THEMES[0];
}

export function applyThemeCssVars(theme: AstroTheme): void {
    const root = document.documentElement;
    root.style.setProperty('--ac-accent', theme.accent);
    root.style.setProperty('--ac-accent-2', theme.accent2);
    root.style.setProperty('--ac-bg', theme.bg);
    root.style.setProperty('--ac-surface', theme.surface);
    root.style.setProperty('--ac-surface-2', theme.surface2);
    root.style.setProperty('--ac-border', theme.border);
    root.style.setProperty('--ac-text', theme.text);
    root.style.setProperty('--ac-muted', theme.muted);
    root.style.setProperty('--ac-glow', theme.glow);
    root.setAttribute('data-astro-theme', theme.id);
}
