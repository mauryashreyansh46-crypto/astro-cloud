import { getThemeById } from './themes';

class AstroSoundEngine {
    private ctx: AudioContext | null = null;
    private enabled = true;
    private volume = 0.65;
    private lastHoverAt = 0;

    constructor() {
        try {
            const savedEnabled = localStorage.getItem('astro_sfx_enabled');
            const savedVol = localStorage.getItem('astro_sfx_volume');
            if (savedEnabled !== null) this.enabled = savedEnabled !== 'false';
            if (savedVol !== null) {
                const v = Number(savedVol);
                if (!Number.isNaN(v)) this.volume = Math.min(1, Math.max(0, v));
            }
        } catch {
            // ignore storage restrictions
        }
    }

    private ensureCtx(): AudioContext | null {
        if (!this.enabled || typeof window === 'undefined') return null;
        const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
        if (!AudioCtx) return null;
        if (!this.ctx) {
            this.ctx = new AudioCtx();
        }
        if (this.ctx.state === 'suspended') {
            void this.ctx.resume().catch(() => {});
        }
        return this.ctx;
    }

    isEnabled(): boolean {
        return this.enabled;
    }

    getVolume(): number {
        return this.volume;
    }

    setEnabled(val: boolean): void {
        this.enabled = val;
        try {
            localStorage.setItem('astro_sfx_enabled', String(val));
        } catch {
            // ignore
        }
        if (val) this.playClick();
    }

    setVolume(val: number): void {
        this.volume = Math.min(1, Math.max(0, val));
        try {
            localStorage.setItem('astro_sfx_volume', String(this.volume));
        } catch {
            // ignore
        }
    }

    private tone(
        freq: number,
        duration: number,
        type: OscillatorType = 'sine',
        gainPeak = 0.12,
        delay = 0,
        endFreq?: number
    ): void {
        const ctx = this.ensureCtx();
        if (!ctx) return;
        const now = ctx.currentTime + delay;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = type;
        osc.frequency.setValueAtTime(freq, now);
        if (endFreq && endFreq > 0) {
            osc.frequency.exponentialRampToValueAtTime(endFreq, now + duration);
        }
        const scaled = Math.max(0.0001, gainPeak * this.volume);
        gain.gain.setValueAtTime(0.0001, now);
        gain.gain.exponentialRampToValueAtTime(scaled, now + 0.012);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now);
        osc.stop(now + duration + 0.02);
    }

    playHover(): void {
        const now = Date.now();
        if (now - this.lastHoverAt < 65) return;
        this.lastHoverAt = now;
        this.tone(880, 0.045, 'sine', 0.035, 0, 1080);
    }

    playClick(): void {
        this.tone(620, 0.06, 'triangle', 0.08, 0, 920);
    }

    playThemeSwitch(themeId: string): void {
        const theme = getThemeById(themeId);
        const base = theme.pitchHz;
        this.tone(base, 0.18, 'sine', 0.10, 0, base * 1.25);
        this.tone(base * 1.5, 0.22, 'triangle', 0.08, 0.06, base * 2);
    }

    playSuccess(): void {
        this.tone(523.25, 0.14, 'triangle', 0.11, 0);
        this.tone(659.25, 0.14, 'triangle', 0.11, 0.07);
        this.tone(783.99, 0.24, 'sine', 0.12, 0.14);
    }

    playError(): void {
        this.tone(240, 0.13, 'sawtooth', 0.08, 0, 180);
        this.tone(180, 0.18, 'sawtooth', 0.08, 0.12, 130);
    }

    playLogin(): void {
        const notes = [440, 554.37, 659.25, 880];
        notes.forEach((n, i) => this.tone(n, 0.22, 'triangle', 0.10, i * 0.065));
    }

    playRegister(): void {
        const notes = [392, 493.88, 587.33, 783.99];
        notes.forEach((n, i) => this.tone(n, 0.20, 'sine', 0.10, i * 0.07));
    }

    playServerStart(): void {
        this.tone(160, 0.45, 'sawtooth', 0.08, 0, 640);
        this.tone(320, 0.45, 'triangle', 0.09, 0.08, 880);
        this.tone(880, 0.25, 'sine', 0.10, 0.35);
    }

    playServerStop(): void {
        this.tone(580, 0.35, 'triangle', 0.09, 0, 140);
        this.tone(280, 0.30, 'sine', 0.08, 0.1, 90);
    }

    playPlayerAction(): void {
        this.tone(740, 0.09, 'sine', 0.09, 0, 1120);
    }

    playCopyIp(): void {
        this.tone(880, 0.07, 'sine', 0.09, 0, 1320);
        this.tone(1320, 0.10, 'triangle', 0.08, 0.05);
    }

    playBotConnect(): void {
        this.tone(523.25, 0.12, 'triangle', 0.10, 0);
        this.tone(659.25, 0.12, 'triangle', 0.10, 0.08);
        this.tone(1046.5, 0.22, 'sine', 0.11, 0.16);
    }
}

export const sfx = new AstroSoundEngine();
