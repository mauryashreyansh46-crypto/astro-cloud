import React from 'react';

interface BlockProps {
    size?: number;
    top?: string;
    left?: string;
    right?: string;
    glow?: boolean;
    className?: string;
    variant?: 'emerald' | 'grass' | 'amethyst' | 'nether' | 'gold' | 'sculk' | 'sakura' | 'stone' | 'paper';
}

const PRESETS: Record<string, { top: string; left: string; right: string; rim: string }> = {
    emerald: { top: '#34d399', left: '#059669', right: '#065f46', rim: '#a7f3d0' },
    grass: { top: '#4ade80', left: '#7c4a2d', right: '#5c341d', rim: '#86efac' },
    amethyst: { top: '#c084fc', left: '#9333ea', right: '#581c87', rim: '#e9d5ff' },
    nether: { top: '#fb7185', left: '#e11d48', right: '#881337', rim: '#fecdd3' },
    gold: { top: '#fbbf24', left: '#d97706', right: '#78350f', rim: '#fef08a' },
    sculk: { top: '#22d3ee', left: '#0891b2', right: '#0e3c4c', rim: '#a5f3fc' },
    sakura: { top: '#f9a8d4', left: '#db2777', right: '#831843', rim: '#fbcfe8' },
    stone: { top: '#64748b', left: '#475569', right: '#1e293b', rim: '#cbd5e1' },
    paper: { top: '#38bdf8', left: '#0284c7', right: '#0c4a6e', rim: '#bae6fd' },
};

export const IsoBlock: React.FC<BlockProps> = ({
    size = 34,
    top,
    left,
    right,
    glow = false,
    className,
    variant = 'emerald',
}) => {
    const p = PRESETS[variant] || PRESETS.emerald;
    const t = top || p.top;
    const l = left || p.left;
    const r = right || p.right;
    const isGrass = variant === 'grass';
    return (
        <svg
            width={size}
            height={size}
            viewBox="0 0 48 48"
            fill="none"
            className={className}
            style={glow ? { filter: `drop-shadow(0 4px 12px ${t}55)` } : undefined}
            aria-hidden="true"
        >
            {/* Top isometric face */}
            <polygon points="24,4 43,14 24,24 5,14" fill={t} />
            {/* Left face */}
            <polygon points="5,14 24,24 24,44 5,34" fill={l} />
            {/* Right face */}
            <polygon points="43,14 43,34 24,44 24,24" fill={r} />
            {isGrass && (
                <>
                    <polygon points="5,14 24,24 24,30 19,27 15,28 10,23 5,20" fill="#22c55e" />
                    <polygon points="43,14 43,20 37,24 33,27 29,28 24,30 24,24" fill="#16a34a" />
                </>
            )}
            {/* Pixel sheen lines */}
            <polygon points="24,8 35,14 24,20 13,14" fill="#ffffff" fillOpacity="0.16" />
            <polyline points="5,14 24,24 43,14" stroke="#ffffff" strokeOpacity="0.38" strokeWidth="1.2" />
            <line x1="24" y1="24" x2="24" y2="44" stroke="#000000" strokeOpacity="0.28" strokeWidth="1.2" />
            <polygon points="24,4 43,14 43,34 24,44 5,34 5,14" stroke="#ffffff" strokeOpacity="0.14" strokeWidth="1" />
        </svg>
    );
};

export const AstroLogoMark: React.FC<{ size?: number; logoUrl?: string }> = ({ size = 34, logoUrl }) => {
    if (logoUrl) {
        return (
            <img
                src={logoUrl}
                alt="Logo"
                width={size}
                height={size}
                style={{ width: size, height: size, borderRadius: 9, objectFit: 'cover', flexShrink: 0 }}
            />
        );
    }
    return (
        <svg
            width={size}
            height={size}
            viewBox="0 0 48 48"
            fill="none"
            style={{ flexShrink: 0, filter: 'drop-shadow(0 3px 10px var(--ac-glow))' }}
            aria-hidden="true"
        >
            <polygon points="24,3 44,14 24,25 4,14" fill="var(--ac-accent-2)" />
            <polygon points="4,14 24,25 24,45 4,34" fill="var(--ac-accent)" />
            <polygon points="44,14 44,34 24,45 24,25" fill="#062c25" />
            {/* Inner beacon core */}
            <polygon points="24,10 34,15.5 24,21 14,15.5" fill="#ffffff" fillOpacity="0.38" />
            <polygon points="24,27 32,22.5 32,31.5 24,36" fill="var(--ac-accent)" fillOpacity="0.55" />
            <polyline points="4,14 24,25 44,14" stroke="#ffffff" strokeOpacity="0.55" strokeWidth="1.3" />
            <line x1="24" y1="25" x2="24" y2="45" stroke="#ffffff" strokeOpacity="0.22" strokeWidth="1.2" />
        </svg>
    );
};

export const SoftwareBlock: React.FC<{ software?: string; size?: number }> = ({ software = '', size = 34 }) => {
    const s = software.toLowerCase();
    if (s.includes('purpur') || s.includes('quilt')) return <IsoBlock size={size} variant="amethyst" />;
    if (s.includes('forge') || s.includes('neo') || s.includes('mohist')) return <IsoBlock size={size} variant="gold" />;
    if (s.includes('fabric') || s.includes('arclight')) return <IsoBlock size={size} variant="sakura" />;
    if (s.includes('velocity') || s.includes('bungee') || s.includes('waterfall') || s.includes('folia')) return <IsoBlock size={size} variant="sculk" />;
    if (s.includes('vanilla') || s.includes('leaf')) return <IsoBlock size={size} variant="grass" />;
    if (s.includes('spigot') || s.includes('nether')) return <IsoBlock size={size} variant="nether" />;
    if (s.includes('pufferfish')) return <IsoBlock size={size} variant="paper" />;
    if (s.includes('paper')) return <IsoBlock size={size} variant="emerald" />;
    return <IsoBlock size={size} variant="paper" />;
};

export const McSignalBars: React.FC<{ online?: boolean }> = ({ online = true }) => (
    <svg width="18" height="14" viewBox="0 0 18 14" fill="none" aria-hidden="true">
        {[
            { x: 0, h: 4 },
            { x: 4, h: 6.5 },
            { x: 8, h: 9 },
            { x: 12, h: 11.5 },
            { x: 16, h: 14 },
        ].map((b, i) => (
            <rect
                key={i}
                x={b.x}
                y={14 - b.h}
                width="2.5"
                height={b.h}
                fill={online ? '#4ade80' : '#52525b'}
                rx="0.5"
            />
        ))}
    </svg>
);

export const Sparkline: React.FC<{ data: number[]; color?: string; max?: number; height?: number }> = ({
    data,
    color = 'var(--ac-accent)',
    max,
    height = 28,
}) => {
    if (!data || data.length < 2) {
        return <div style={{ height, opacity: 0.25, borderBottom: `1px dashed ${color}` }} />;
    }
    const w = 120;
    const h = height;
    const peak = max ?? Math.max(10, ...data);
    const pts = data.map((v, i) => {
        const x = (i / (data.length - 1)) * w;
        const y = h - Math.max(0, Math.min(1, v / peak)) * (h - 4) - 2;
        return `${x.toFixed(1)},${y.toFixed(1)}`;
    });
    const area = `0,${h} ${pts.join(' ')} ${w},${h}`;
    return (
        <svg viewBox={`0 0 ${w} ${h}`} width="100%" height={h} preserveAspectRatio="none" aria-hidden="true">
            <polygon points={area} fill={color} fillOpacity="0.14" />
            <polyline points={pts.join(' ')} fill="none" stroke={color} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
    );
};
