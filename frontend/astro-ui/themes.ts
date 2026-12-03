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
        id: 'aurora-borealis',
        name: 'Emerald Overworld',
        tagline: 'Modrinth obsidian glass & vibrant emerald beacons',
        badge: 'MC PRO',
        accent: '#10b981',
        accent2: '#22d3ee',
        bg: '#050b0e',
        surface: 'rgba(10, 20, 26, 0.78)',
        surface2: 'rgba(16, 32, 40, 0.84)',
        border: 'rgba(16, 185, 129, 0.34)',
        text: '#ecfeff',
        muted: '#94a3b8',
        glow: 'rgba(16, 185, 129, 0.45)',
        pitchHz: 392,
    },
    {
        id: 'cosmic-nebula',
        name: 'End Portal Amethyst',
        tagline: 'End-void obsidian & enchanted amethyst crystals',
        badge: 'END',
        accent: '#8b5cf6',
        accent2: '#06b6d4',
        bg: '#060512',
        surface: 'rgba(15, 13, 34, 0.78)',
        surface2: 'rgba(26, 22, 56, 0.84)',
        border: 'rgba(139, 92, 246, 0.34)',
        text: '#f8fafc',
        muted: '#94a3b8',
        glow: 'rgba(139, 92, 246, 0.48)',
        pitchHz: 440,
    },
    {
        id: 'inferno-ember',
        name: 'Netherite Crimson',
        tagline: 'Forged basalt, molten blaze gold & crimson',
        badge: 'NETHER',
        accent: '#ef4444',
        accent2: '#f97316',
        bg: '#100605',
        surface: 'rgba(28, 11, 9, 0.80)',
        surface2: 'rgba(44, 17, 13, 0.86)',
        border: 'rgba(239, 68, 68, 0.36)',
        text: '#fff7ed',
        muted: '#fca5a5',
        glow: 'rgba(239, 68, 68, 0.48)',
        pitchHz: 493.88,
    },
    {
        id: 'solar-eclipse',
        name: 'Gilded Blackstone',
        tagline: 'Piglin bastion blackstone & totem gold trim',
        badge: 'GILDED',
        accent: '#f59e0b',
        accent2: '#fde047',
        bg: '#090806',
        surface: 'rgba(22, 18, 11, 0.80)',
        surface2: 'rgba(34, 28, 16, 0.86)',
        border: 'rgba(245, 158, 11, 0.36)',
        text: '#fefce8',
        muted: '#d6d3d1',
        glow: 'rgba(245, 158, 11, 0.46)',
        pitchHz: 587.33,
    },
    {
        id: 'cyber-neon',
        name: 'Sculk Echo',
        tagline: 'Deep Dark sculk sensors & chorus magenta',
        badge: 'SCULK',
        accent: '#ec4899',
        accent2: '#22d3ee',
        bg: '#070510',
        surface: 'rgba(16, 10, 30, 0.78)',
        surface2: 'rgba(28, 16, 50, 0.84)',
        border: 'rgba(34, 211, 238, 0.35)',
        text: '#fdf4ff',
        muted: '#cbd5e1',
        glow: 'rgba(34, 211, 238, 0.45)',
        pitchHz: 523.25,
    },
    {
        id: 'matrix-hypergrid',
        name: 'Redstone Creeper',
        tagline: 'Bedrock grid, creeper emerald & slime pulse',
        badge: 'CRAFT',
        accent: '#22c55e',
        accent2: '#84cc16',
        bg: '#030a05',
        surface: 'rgba(6, 20, 10, 0.80)',
        surface2: 'rgba(10, 32, 16, 0.86)',
        border: 'rgba(34, 197, 94, 0.36)',
        text: '#f0fdf4',
        muted: '#86efac',
        glow: 'rgba(34, 197, 94, 0.45)',
        pitchHz: 329.63,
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
