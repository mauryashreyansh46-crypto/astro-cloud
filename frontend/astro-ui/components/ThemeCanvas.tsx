import React, { useEffect, useRef } from 'react';
import { getThemeById, ThemeId } from '../themes';

interface Props {
    themeId: ThemeId;
}

export const ThemeCanvas: React.FC<Props> = ({ themeId }) => {
    const canvasRef = useRef<HTMLCanvasElement | null>(null);

    useEffect(() => {
        const canvas = canvasRef.current;
        if (!canvas) return;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        const theme = getThemeById(themeId);
        let rafId = 0;
        let width = (canvas.width = window.innerWidth);
        let height = (canvas.height = window.innerHeight);

        const mouse = { x: width / 2, y: height / 2, active: false };
        const trail: Array<{ x: number; y: number; life: number }> = [];

        const onResize = () => {
            width = canvas.width = window.innerWidth;
            height = canvas.height = window.innerHeight;
        };
        const onMouseMove = (e: MouseEvent) => {
            mouse.x = e.clientX;
            mouse.y = e.clientY;
            mouse.active = true;
            trail.push({ x: e.clientX, y: e.clientY, life: 1 });
            if (trail.length > 22) trail.shift();
        };

        window.addEventListener('resize', onResize);
        window.addEventListener('mousemove', onMouseMove);

        // Theme particle state
        const stars = Array.from({ length: 130 }, () => ({
            x: Math.random() * width,
            y: Math.random() * height,
            z: 0.4 + Math.random() * 1.8,
            r: 0.6 + Math.random() * 1.9,
            twinkle: Math.random() * Math.PI * 2,
        }));

        const meteors: Array<{ x: number; y: number; vx: number; vy: number; len: number; alpha: number }> = [];

        const matrixCols = Math.max(20, Math.floor(width / 20));
        const matrixDrops = Array.from({ length: matrixCols }, () => Math.random() * -50);
        const matrixChars = '01ASTROCLOUDXYZ9876543210ABCDEF#@*';

        const embers = Array.from({ length: 85 }, () => ({
            x: Math.random() * width,
            y: height + Math.random() * 200,
            vx: (Math.random() - 0.5) * 0.9,
            vy: -(0.8 + Math.random() * 2.2),
            r: 1.2 + Math.random() * 3,
            alpha: 0.4 + Math.random() * 0.6,
        }));

        let tick = 0;
        let lastFrameTime = 0;

        const draw = (now: number) => {
            rafId = requestAnimationFrame(draw);
            if (document.hidden || now - lastFrameTime < 55) return;
            lastFrameTime = now;
            tick += 0.045;
            ctx.clearRect(0, 0, width, height);

            if (themeId === 'cosmic-nebula') {
                // Parallax stars + shooting meteors + orbital HUD ring
                for (const s of stars) {
                    s.twinkle += 0.04;
                    s.x -= 0.18 * s.z;
                    if (s.x < 0) s.x = width;
                    const dx = (mouse.x - width / 2) * 0.004 * s.z;
                    const dy = (mouse.y - height / 2) * 0.004 * s.z;
                    const a = 0.35 + 0.55 * Math.sin(s.twinkle);
                    ctx.fillStyle = `rgba(226, 232, 240, ${Math.max(0.1, a)})`;
                    ctx.beginPath();
                    ctx.arc(s.x - dx, s.y - dy, s.r, 0, Math.PI * 2);
                    ctx.fill();
                }

                if (Math.random() < 0.025 && meteors.length < 4) {
                    meteors.push({
                        x: Math.random() * width,
                        y: Math.random() * (height * 0.4),
                        vx: 7 + Math.random() * 6,
                        vy: 3 + Math.random() * 4,
                        len: 60 + Math.random() * 80,
                        alpha: 1,
                    });
                }
                for (let i = meteors.length - 1; i >= 0; i--) {
                    const m = meteors[i];
                    m.x += m.vx;
                    m.y += m.vy;
                    m.alpha -= 0.018;
                    if (m.alpha <= 0) {
                        meteors.splice(i, 1);
                        continue;
                    }
                    const grad = ctx.createLinearGradient(m.x, m.y, m.x - m.len, m.y - m.len * 0.45);
                    grad.addColorStop(0, `rgba(6, 182, 212, ${m.alpha})`);
                    grad.addColorStop(1, 'rgba(124, 58, 237, 0)');
                    ctx.strokeStyle = grad;
                    ctx.lineWidth = 2;
                    ctx.beginPath();
                    ctx.moveTo(m.x, m.y);
                    ctx.lineTo(m.x - m.len, m.y - m.len * 0.45);
                    ctx.stroke();
                }
            } else if (themeId === 'cyber-neon') {
                // Retrowave 3D scrolling grid + horizon glow
                const horizonY = height * 0.58;
                const sunGrad = ctx.createRadialGradient(width / 2, horizonY, 10, width / 2, horizonY, 260);
                sunGrad.addColorStop(0, 'rgba(236, 72, 153, 0.32)');
                sunGrad.addColorStop(0.5, 'rgba(34, 211, 238, 0.14)');
                sunGrad.addColorStop(1, 'transparent');
                ctx.fillStyle = sunGrad;
                ctx.fillRect(0, 0, width, height);

                ctx.strokeStyle = 'rgba(236, 72, 153, 0.22)';
                ctx.lineWidth = 1;
                const numLines = 18;
                for (let i = -numLines; i <= numLines; i++) {
                    ctx.beginPath();
                    ctx.moveTo(width / 2 + i * 28, horizonY);
                    ctx.lineTo(width / 2 + i * 165, height);
                    ctx.stroke();
                }

                const offset = (tick * 45) % 40;
                for (let y = horizonY; y < height; y += 22) {
                    const progress = (y - horizonY) / (height - horizonY);
                    const yy = horizonY + Math.pow(progress, 1.45) * (height - horizonY) + offset * progress;
                    if (yy > height) continue;
                    ctx.strokeStyle = `rgba(34, 211, 238, ${0.08 + progress * 0.25})`;
                    ctx.beginPath();
                    ctx.moveTo(0, yy);
                    ctx.lineTo(width, yy);
                    ctx.stroke();
                }
            } else if (themeId === 'aurora-borealis') {
                // Flowing sine curtains
                for (let layer = 0; layer < 3; layer++) {
                    ctx.beginPath();
                    const baseY = height * (0.28 + layer * 0.14);
                    ctx.moveTo(0, baseY);
                    for (let x = 0; x <= width; x += 30) {
                        const y =
                            baseY +
                            Math.sin(x * 0.004 + tick * (0.7 + layer * 0.2) + layer) * 65 +
                            Math.cos(x * 0.009 - tick * 0.5) * 28;
                        ctx.lineTo(x, y);
                    }
                    ctx.lineTo(width, height);
                    ctx.lineTo(0, height);
                    ctx.closePath();
                    const g = ctx.createLinearGradient(0, baseY - 80, 0, baseY + 260);
                    g.addColorStop(0, layer === 1 ? 'rgba(56, 189, 248, 0.16)' : 'rgba(16, 185, 129, 0.16)');
                    g.addColorStop(1, 'transparent');
                    ctx.fillStyle = g;
                    ctx.fill();
                }
            } else if (themeId === 'matrix-hypergrid') {
                ctx.font = '14px "JetBrains Mono", monospace';
                for (let i = 0; i < matrixDrops.length; i++) {
                    const char = matrixChars[Math.floor(Math.random() * matrixChars.length)];
                    const x = i * 20;
                    const y = matrixDrops[i] * 20;
                    ctx.fillStyle = y > 0 && Math.random() > 0.85 ? 'rgba(187, 247, 208, 0.85)' : 'rgba(34, 197, 94, 0.34)';
                    ctx.fillText(char, x, y);
                    if (y > height && Math.random() > 0.975) {
                        matrixDrops[i] = 0;
                    }
                    matrixDrops[i] += 0.45;
                }
            } else if (themeId === 'inferno-ember') {
                for (const e of embers) {
                    e.x += e.vx + Math.sin(tick * 2 + e.y * 0.01) * 0.35;
                    e.y += e.vy;
                    if (e.y < -20) {
                        e.y = height + 20;
                        e.x = Math.random() * width;
                    }
                    ctx.fillStyle = `rgba(249, 115, 22, ${e.alpha})`;
                    ctx.beginPath();
                    ctx.arc(e.x, e.y, e.r, 0, Math.PI * 2);
                    ctx.fill();
                }
            } else if (themeId === 'solar-eclipse') {
                const cx = width * 0.5;
                const cy = height * 0.42;
                const radius = Math.min(width, height) * 0.19;

                const corona = ctx.createRadialGradient(cx, cy, radius * 0.85, cx, cy, radius * 2.1);
                corona.addColorStop(0, 'rgba(245, 158, 11, 0.38)');
                corona.addColorStop(0.45, 'rgba(253, 224, 71, 0.10)');
                corona.addColorStop(1, 'transparent');
                ctx.fillStyle = corona;
                ctx.beginPath();
                ctx.arc(cx, cy, radius * 2.1, 0, Math.PI * 2);
                ctx.fill();

                ctx.strokeStyle = 'rgba(245, 158, 11, 0.35)';
                ctx.lineWidth = 1.5;
                ctx.beginPath();
                ctx.arc(cx, cy, radius + Math.sin(tick * 2) * 3, 0, Math.PI * 2);
                ctx.stroke();

                for (const s of stars) {
                    s.twinkle += 0.025;
                    ctx.fillStyle = `rgba(253, 224, 71, ${0.18 + 0.25 * Math.sin(s.twinkle)})`;
                    ctx.beginPath();
                    ctx.arc(s.x, s.y, s.r * 0.9, 0, Math.PI * 2);
                    ctx.fill();
                }
            }

            // Interactive cursor trail particles
            for (let i = trail.length - 1; i >= 0; i--) {
                const t = trail[i];
                t.life -= 0.05;
                if (t.life <= 0) {
                    trail.splice(i, 1);
                    continue;
                }
                ctx.fillStyle = theme.accent2;
                ctx.globalAlpha = t.life * 0.28;
                ctx.beginPath();
                ctx.arc(t.x, t.y, 4 * t.life, 0, Math.PI * 2);
                ctx.fill();
            }
            ctx.globalAlpha = 1;
        };

        rafId = requestAnimationFrame(draw);
        return () => {
            cancelAnimationFrame(rafId);
            window.removeEventListener('resize', onResize);
            window.removeEventListener('mousemove', onMouseMove);
        };
    }, [themeId]);

    return (
        <>
            <div className="ac-broll-aurora" />
            <canvas
                ref={canvasRef}
                style={{
                    position: 'fixed',
                    inset: 0,
                    width: '100%',
                    height: '100%',
                    pointerEvents: 'none',
                    zIndex: 0,
                }}
            />
            <div className="ac-scan-overlay" />
        </>
    );
};
