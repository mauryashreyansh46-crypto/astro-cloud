import React, { useEffect, useRef } from 'react';
import { getThemeById, ThemeId } from '../themes';

interface Props {
    themeId: ThemeId;
    disabled?: boolean;
}

interface Particle {
    x: number;
    y: number;
    vx: number;
    vy: number;
    size: number;
    alpha: number;
    hue: 'a' | 'b';
    rot: number;
    vrot: number;
}

export const ThemeCanvas: React.FC<Props> = ({ themeId, disabled = false }) => {
    const canvasRef = useRef<HTMLCanvasElement | null>(null);

    useEffect(() => {
        if (disabled) return;
        if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
            return;
        }
        const canvas = canvasRef.current;
        if (!canvas) return;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        const theme = getThemeById(themeId);
        let rafId = 0;
        let lastFrame = 0;
        const FRAME_MS = 1000 / 30; // Strict 30fps cap for crisp low-CPU background motion
        let width = 0;
        let height = 0;

        const resize = () => {
            const dpr = Math.min(1.5, window.devicePixelRatio || 1);
            width = window.innerWidth;
            height = window.innerHeight;
            canvas.width = Math.floor(width * dpr);
            canvas.height = Math.floor(height * dpr);
            canvas.style.width = `${width}px`;
            canvas.style.height = `${height}px`;
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        };
        resize();
        window.addEventListener('resize', resize);

        const count = Math.min(34, Math.max(16, Math.floor((width * height) / 48000)));
        const isSakura = themeId === 'matrix-hypergrid';
        const isNether = themeId === 'inferno-ember';

        const particles: Particle[] = Array.from({ length: count }, () => ({
            x: Math.random() * width,
            y: Math.random() * height,
            vx: isSakura ? 0.35 + Math.random() * 0.45 : (Math.random() - 0.5) * 0.25,
            vy: isSakura
                ? 0.45 + Math.random() * 0.55
                : isNether
                ? -(0.45 + Math.random() * 0.65)
                : -(0.14 + Math.random() * 0.28),
            size: 2.2 + Math.random() * 4.2,
            alpha: 0.14 + Math.random() * 0.32,
            hue: Math.random() > 0.42 ? 'a' : 'b',
            rot: Math.random() * Math.PI * 2,
            vrot: (Math.random() - 0.5) * 0.02,
        }));

        const render = (now: number) => {
            rafId = requestAnimationFrame(render);
            if (document.hidden || now - lastFrame < FRAME_MS) return;
            lastFrame = now;

            ctx.clearRect(0, 0, width, height);

            for (const p of particles) {
                p.x += p.vx;
                p.y += p.vy;
                p.rot += p.vrot;

                if (p.y < -12) { p.y = height + 10; p.x = Math.random() * width; }
                if (p.y > height + 12) { p.y = -10; p.x = Math.random() * width; }
                if (p.x < -12) p.x = width + 10;
                if (p.x > width + 12) p.x = -10;

                ctx.save();
                ctx.translate(p.x, p.y);
                ctx.rotate(p.rot);
                ctx.globalAlpha = p.alpha;
                ctx.fillStyle = p.hue === 'a' ? theme.particleA : theme.particleB;
                // Voxel square motes inspired by Minecraft XP / beacon / blossom particles
                ctx.fillRect(-p.size / 2, -p.size / 2, p.size, p.size);
                ctx.restore();
            }
        };

        rafId = requestAnimationFrame(render);

        return () => {
            cancelAnimationFrame(rafId);
            window.removeEventListener('resize', resize);
        };
    }, [themeId, disabled]);

    if (disabled) return null;
    return <canvas ref={canvasRef} className="ac-canvas" aria-hidden="true" />;
};
