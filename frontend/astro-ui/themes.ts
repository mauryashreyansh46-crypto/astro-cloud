export type ThemeId =
    | 'aurora-borealis'
    | 'cosmic-nebula'
    | 'inferno-ember'
    | 'solar-eclipse'
    | 'cyber-neon'
    | 'matrix-hypergrid';

export interface AstroTheme {
    id: ThemeId;
    name: string;
    shortName: string;
    biome: string;
    tagline: string;
    badge: string;
    accent: string;
    accent2: string;
    accentSoft: string;
    bg: string;
    bgElevated: string;
    surface: string;
    surface2: string;
    border: string;
    borderStrong: string;
    text: string;
    muted: string;
    glow: string;
    particleA: string;
    particleB: string;
    blockTop: string;
    blockLeft: string;
    blockRight: string;
    pitchHz: number;
}

export const ASTRO_THEMES: AstroTheme[] = [
    {
        id: 'aurora-borealis',
        name: 'Emerald Overworld',
        shortName: 'Emerald',
        biome: 'Overworld',
        tagline: 'Obsidian deepslate & beacon emerald glow',
        badge: 'DEFAULT',
        accent: '#10b981',
        accent2: '#2dd4bf',
        accentSoft: 'rgba(16, 185, 129, 0.14)',
        bg: '#070c0e',
        bgElevated: '#0c1418',
        surface: 'rgba(13, 21, 25, 0.84)',
        surface2: 'rgba(19, 31, 37, 0.90)',
        border: 'rgba(148, 163, 184, 0.14)',
        borderStrong: 'rgba(16, 185, 129, 0.42)',
        text: '#ecf6f4',
        muted: '#8ea4aa',
        glow: 'rgba(16, 185, 129, 0.32)',
        particleA: '#10b981',
        particleB: '#2dd4bf',
        blockTop: '#34d399',
        blockLeft: '#059669',
        blockRight: '#065f46',
        pitchHz: 392,
    },
    {
        id: 'cosmic-nebula',
        name: 'Amethyst Geode',
        shortName: 'Amethyst',
        biome: 'The End',
        tagline: 'Void obsidian & resonant crystal clusters',
        badge: 'END',
        accent: '#a855f7',
        accent2: '#38bdf8',
        accentSoft: 'rgba(168, 85, 247, 0.14)',
        bg: '#080712',
        bgElevated: '#100d21',
        surface: 'rgba(16, 13, 33, 0.84)',
        surface2: 'rgba(24, 20, 49, 0.90)',
        border: 'rgba(167, 139, 250, 0.15)',
        borderStrong: 'rgba(168, 85, 247, 0.44)',
        text: '#f5f3ff',
        muted: '#9b96b8',
        glow: 'rgba(168, 85, 247, 0.34)',
        particleA: '#a855f7',
        particleB: '#38bdf8',
        blockTop: '#c084fc',
        blockLeft: '#9333ea',
        blockRight: '#581c87',
        pitchHz: 440,
    },
    {
        id: 'inferno-ember',
        name: 'Nether Ember',
        shortName: 'Nether',
        biome: 'Nether',
        tagline: 'Forged basalt, crimson & molten blaze gold',
        badge: 'NETHER',
        accent: '#f43f5e',
        accent2: '#fb923c',
        accentSoft: 'rgba(244, 63, 94, 0.14)',
        bg: '#100707',
        bgElevated: '#1a0c0c',
        surface: 'rgba(26, 12, 12, 0.85)',
        surface2: 'rgba(39, 17, 16, 0.90)',
        border: 'rgba(251, 146, 60, 0.15)',
        borderStrong: 'rgba(244, 63, 94, 0.44)',
        text: '#fff5f2',
        muted: '#b99795',
        glow: 'rgba(244, 63, 94, 0.34)',
        particleA: '#fb923c',
        particleB: '#f43f5e',
        blockTop: '#fb7185',
        blockLeft: '#e11d48',
        blockRight: '#881337',
        pitchHz: 493.88,
    },
    {
        id: 'solar-eclipse',
        name: 'Gilded Blackstone',
        shortName: 'Gilded',
        biome: 'Bastion',
        tagline: 'Polished blackstone & ancient totem gold',
        badge: 'GILDED',
        accent: '#f59e0b',
        accent2: '#fde047',
        accentSoft: 'rgba(245, 158, 11, 0.14)',
        bg: '#0c0a06',
        bgElevated: '#16120b',
        surface: 'rgba(22, 18, 11, 0.85)',
        surface2: 'rgba(33, 27, 16, 0.90)',
        border: 'rgba(245, 158, 11, 0.16)',
        borderStrong: 'rgba(245, 158, 11, 0.44)',
        text: '#fefce8',
        muted: '#afa591',
        glow: 'rgba(245, 158, 11, 0.32)',
        particleA: '#f59e0b',
        particleB: '#fde047',
        blockTop: '#fbbf24',
        blockLeft: '#d97706',
        blockRight: '#78350f',
        pitchHz: 587.33,
    },
    {
        id: 'cyber-neon',
        name: 'Sculk Echo',
        shortName: 'Sculk',
        biome: 'Deep Dark',
        tagline: 'Ancient city sculk sensors & echo cyan',
        badge: 'SCULK',
        accent: '#06b6d4',
        accent2: '#38bdf8',
        accentSoft: 'rgba(6, 182, 212, 0.14)',
        bg: '#050a0f',
        bgElevated: '#0a141e',
        surface: 'rgba(10, 20, 30, 0.85)',
        surface2: 'rgba(15, 29, 43, 0.90)',
        border: 'rgba(56, 189, 248, 0.16)',
        borderStrong: 'rgba(6, 182, 212, 0.44)',
        text: '#ecfeff',
        muted: '#8aa5b4',
        glow: 'rgba(6, 182, 212, 0.34)',
        particleA: '#06b6d4',
        particleB: '#67e8f9',
        blockTop: '#22d3ee',
        blockLeft: '#0891b2',
        blockRight: '#155e75',
        pitchHz: 523.25,
    },
    {
        id: 'matrix-hypergrid',
        name: 'Sakura Grove',
        shortName: 'Sakura',
        biome: 'Cherry Grove',
        tagline: 'Twilight slate, cherry petals & moss jade',
        badge: 'SAKURA',
        accent: '#f472b6',
        accent2: '#34d399',
        accentSoft: 'rgba(244, 114, 182, 0.14)',
        bg: '#0d0810',
        bgElevated: '#170f1c',
        surface: 'rgba(23, 15, 28, 0.85)',
        surface2: 'rgba(34, 22, 41, 0.90)',
        border: 'rgba(244, 114, 182, 0.16)',
        borderStrong: 'rgba(244, 114, 182, 0.44)',
        text: '#fdf2f8',
        muted: '#b39cae',
        glow: 'rgba(244, 114, 182, 0.32)',
        particleA: '#f472b6',
        particleB: '#fbcfe8',
        blockTop: '#f9a8d4',
        blockLeft: '#db2777',
        blockRight: '#831843',
        pitchHz: 659.25,
    },
];

export function getThemeById(id?: string | null): AstroTheme {
    return ASTRO_THEMES.find((t) => t.id === id) || ASTRO_THEMES[0];
}

export function applyThemeCssVars(theme: AstroTheme): void {
    const r = document.documentElement.style;
    r.setProperty('--ac-accent', theme.accent);
    r.setProperty('--ac-accent-2', theme.accent2);
    r.setProperty('--ac-accent-soft', theme.accentSoft);
    r.setProperty('--ac-bg', theme.bg);
    r.setProperty('--ac-bg-elevated', theme.bgElevated);
    r.setProperty('--ac-surface', theme.surface);
    r.setProperty('--ac-surface-2', theme.surface2);
    r.setProperty('--ac-border', theme.border);
    r.setProperty('--ac-border-strong', theme.borderStrong);
    r.setProperty('--ac-text', theme.text);
    r.setProperty('--ac-muted', theme.muted);
    r.setProperty('--ac-glow', theme.glow);
    document.documentElement.setAttribute('data-theme', theme.id);
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', theme.bg);
}

export function formatBytes(bytes?: number | null, decimals = 1): string {
    const val = Number(bytes || 0);
    if (!Number.isFinite(val) || val <= 0) return '0 B';
    const k = 1024;
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    const i = Math.min(units.length - 1, Math.floor(Math.log(val) / Math.log(k)));
    const num = val / Math.pow(k, i);
    return `${i === 0 ? Math.round(num) : num.toFixed(decimals)} ${units[i]}`;
}

export function formatMb(mb?: number | null): string {
    const val = Number(mb || 0);
    if (!val || val <= 0) return 'Unlimited';
    if (val >= 1024) return `${(val / 1024).toFixed(val % 1024 === 0 ? 0 : 1)} GB`;
    return `${val} MB`;
}

export function formatUptime(msOrSec?: number | null, isSeconds = false): string {
    const raw = Number(msOrSec || 0);
    if (!Number.isFinite(raw) || raw <= 0) return '0s';
    const totalSec = Math.floor(isSeconds ? raw : raw / 1000);
    const d = Math.floor(totalSec / 86400);
    const h = Math.floor((totalSec % 86400) / 3600);
    const m = Math.floor((totalSec % 3600) / 60);
    const s = totalSec % 60;
    if (d > 0) return `${d}d ${h}h ${m}m`;
    if (h > 0) return `${h}h ${m}m`;
    if (m > 0) return `${m}m ${s}s`;
    return `${s}s`;
}

export interface McFormattedSegment {
    text: string;
    color?: string;
    bold?: boolean;
    italic?: boolean;
    underline?: boolean;
    strike?: boolean;
}

const MC_COLORS: Record<string, string> = {
    '0': '#000000',
    '1': '#0000aa',
    '2': '#00aa00',
    '3': '#00aaaa',
    '4': '#aa0000',
    '5': '#aa00aa',
    '6': '#ffaa00',
    '7': '#aaaaaa',
    '8': '#555555',
    '9': '#5555ff',
    a: '#55ff55',
    b: '#55ffff',
    c: '#ff5555',
    d: '#ff55ff',
    e: '#ffff55',
    f: '#ffffff',
};

export function parseMinecraftFormattedText(input: string): McFormattedSegment[] {
    const normalized = input.replace(/\\u00a7/gi, '§').replace(/&([0-9a-fk-or])/gi, '§$1');
    const out: McFormattedSegment[] = [];
    let color: string | undefined = '#d4d4d8';
    let bold = false;
    let italic = false;
    let underline = false;
    let strike = false;
    let buf = '';

    const flush = () => {
        if (buf.length > 0) {
            out.push({ text: buf, color, bold, italic, underline, strike });
            buf = '';
        }
    };

    for (let i = 0; i < normalized.length; i++) {
        if (normalized[i] === '§' && i + 1 < normalized.length) {
            const code = normalized[i + 1].toLowerCase();
            if (MC_COLORS[code]) {
                flush();
                color = MC_COLORS[code];
                bold = italic = underline = strike = false;
                i++;
                continue;
            }
            if (code === 'l') { flush(); bold = true; i++; continue; }
            if (code === 'o') { flush(); italic = true; i++; continue; }
            if (code === 'n') { flush(); underline = true; i++; continue; }
            if (code === 'm') { flush(); strike = true; i++; continue; }
            if (code === 'r') { flush(); color = '#d4d4d8'; bold = italic = underline = strike = false; i++; continue; }
            if (code === 'k') { i++; continue; }
        }
        buf += normalized[i];
    }
    flush();
    return out;
}
