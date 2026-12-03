import React, { useEffect, useRef, useState } from 'react';
import { Music, Play, Pause, SkipForward, SkipBack, Plus, Trash2, Volume2, Repeat } from 'lucide-react';
import { sfx } from '../soundEngine';

interface Track {
    id: string;
    name: string;
    url: string;
}

const STORAGE_KEY = 'astro_console_playlist';

function extractYouTubeId(url: string): string | null {
    try {
        const u = new URL(url);
        if (u.hostname.includes('youtu.be')) {
            return u.pathname.replace(/^\//, '').split('/')[0] || null;
        }
        if (u.hostname.includes('youtube.com')) {
            if (u.pathname.startsWith('/shorts/')) {
                return u.pathname.split('/')[2] || null;
            }
            return u.searchParams.get('v');
        }
    } catch {
        // ignore invalid URL
    }
    return null;
}

export const ConsoleMusicPlayer: React.FC = () => {
    const audioRef = useRef<HTMLAudioElement | null>(null);
    const [tracks, setTracks] = useState<Track[]>(() => {
        try {
            const raw = localStorage.getItem(STORAGE_KEY);
            if (raw) {
                const parsed = JSON.parse(raw);
                if (Array.isArray(parsed)) return parsed;
            }
        } catch {
            // ignore
        }
        return [];
    });
    const [currentIdx, setCurrentIdx] = useState(0);
    const [playing, setPlaying] = useState(false);
    const [loop, setLoop] = useState(false);
    const [volume, setVolume] = useState(0.5);
    const [trackName, setTrackName] = useState('');
    const [trackUrl, setTrackUrl] = useState('');
    const [err, setErr] = useState('');

    useEffect(() => {
        try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(tracks));
        } catch {
            // ignore
        }
    }, [tracks]);

    useEffect(() => {
        if (audioRef.current) {
            audioRef.current.volume = volume;
        }
    }, [volume]);

    const currentTrack = tracks[currentIdx] || null;
    const ytId = currentTrack ? extractYouTubeId(currentTrack.url) : null;
    const isSpotify = Boolean(currentTrack?.url.includes('open.spotify.com/'));
    const isSoundCloud = Boolean(currentTrack?.url.includes('soundcloud.com/'));
    const isEmbed = Boolean(ytId || isSpotify || isSoundCloud);

    const togglePlay = () => {
        if (!currentTrack) return;
        sfx.playClick();
        if (isEmbed) {
            setErr('');
            setPlaying((p) => !p);
            return;
        }
        const el = audioRef.current;
        if (!el) return;
        if (playing) {
            el.pause();
            setPlaying(false);
        } else {
            setErr('');
            void el
                .play()
                .then(() => setPlaying(true))
                .catch(() => {
                    setErr('Could not play audio URL (use a YouTube link or direct MP3/OGG stream URL).');
                    setPlaying(false);
                });
        }
    };

    const addTrack = (e: React.FormEvent) => {
        e.preventDefault();
        if (!trackName.trim() || !trackUrl.trim()) return;
        sfx.playSuccess();
        const next = [...tracks, { id: String(Date.now()), name: trackName.trim(), url: trackUrl.trim() }];
        setTracks(next);
        setTrackName('');
        setTrackUrl('');
        if (next.length === 1) setCurrentIdx(0);
    };

    const removeTrack = (idx: number) => {
        sfx.playClick();
        const next = tracks.filter((_, i) => i !== idx);
        setTracks(next);
        if (currentIdx >= next.length) {
            setCurrentIdx(Math.max(0, next.length - 1));
            setPlaying(false);
        }
    };

    const nextTrack = () => {
        if (tracks.length === 0) return;
        sfx.playClick();
        setCurrentIdx((i) => (i + 1) % tracks.length);
        setPlaying(true);
    };

    const prevTrack = () => {
        if (tracks.length === 0) return;
        sfx.playClick();
        setCurrentIdx((i) => (i - 1 + tracks.length) % tracks.length);
        setPlaying(true);
    };

    useEffect(() => {
        const el = audioRef.current;
        if (!el || !currentTrack) return;
        if (playing) {
            void el.play().catch(() => setPlaying(false));
        }
    }, [currentIdx, currentTrack?.url]);

    return (
        <div className="ac-card" style={{ padding: 14, display: 'grid', gap: 10 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <Music size={16} color="var(--ac-accent-2)" />
                    <span className="ac-display" style={{ fontSize: 13.5, fontWeight: 700 }}>
                        Console Music Player
                    </span>
                    {playing && (
                        <span className="ac-badge" style={{ borderColor: '#10b981', color: '#6ee7b7', fontSize: 9.5 }}>
                            PLAYING
                        </span>
                    )}
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <button type="button" className="ac-btn" style={{ padding: '5px 8px' }} onClick={prevTrack} disabled={!tracks.length}>
                        <SkipBack size={13} />
                    </button>
                    <button type="button" className="ac-btn ac-btn-primary" style={{ padding: '5px 10px' }} onClick={togglePlay} disabled={!currentTrack}>
                        {playing ? <Pause size={13} /> : <Play size={13} />}
                    </button>
                    <button type="button" className="ac-btn" style={{ padding: '5px 8px' }} onClick={nextTrack} disabled={!tracks.length}>
                        <SkipForward size={13} />
                    </button>
                    <button
                        type="button"
                        className={`ac-btn ${loop ? 'ac-btn-primary' : ''}`}
                        style={{ padding: '5px 8px' }}
                        onClick={() => { sfx.playClick(); setLoop((v) => !v); }}
                        title="Loop track"
                    >
                        <Repeat size={13} />
                    </button>
                    <Volume2 size={14} color="var(--ac-muted)" style={{ marginLeft: 4 }} />
                    <input
                        type="range"
                        min={0}
                        max={1}
                        step={0.05}
                        value={volume}
                        onChange={(e) => setVolume(Number(e.target.value))}
                        style={{ width: 64, accentColor: 'var(--ac-accent-2)' }}
                    />
                </div>
            </div>

            {currentTrack && (
                <div className="ac-glass" style={{ padding: '7px 10px', borderRadius: 8, fontSize: 12, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span>Now: <strong>{currentTrack.name}</strong></span>
                    <span className="ac-mono" style={{ fontSize: 10.5, color: 'var(--ac-muted)', maxWidth: 200, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {currentTrack.url}
                    </span>
                </div>
            )}

            {err && <div style={{ fontSize: 11.5, color: '#fca5a5' }}>{err}</div>}

            {isEmbed && playing ? (
                <iframe
                    key={`${currentTrack?.url}-${currentIdx}`}
                    width="100%"
                    height="180"
                    style={{ borderRadius: 8, border: '1px solid var(--ac-border)' }}
                    src={
                        ytId
                            ? `https://www.youtube.com/embed/${encodeURIComponent(ytId)}?autoplay=1&rel=0&loop=${loop ? 1 : 0}&playlist=${encodeURIComponent(ytId)}`
                            : isSpotify
                            ? currentTrack!.url.replace('open.spotify.com/', 'open.spotify.com/embed/')
                            : `https://w.soundcloud.com/player/?url=${encodeURIComponent(currentTrack!.url)}&auto_play=true`
                    }
                    title={currentTrack?.name || 'Music Player'}
                    referrerPolicy="strict-origin-when-cross-origin"
                    allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                    allowFullScreen
                />
            ) : (
                <audio
                    ref={audioRef}
                    src={isEmbed ? '' : currentTrack?.url || ''}
                    loop={loop}
                    onEnded={() => {
                        if (!loop && tracks.length > 1) nextTrack();
                        else if (!loop) setPlaying(false);
                    }}
                />
            )}

            <form onSubmit={addTrack} style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                <input
                    className="ac-input"
                    style={{ flex: '1 1 130px', padding: '6px 9px', fontSize: 12 }}
                    placeholder="Track Name (e.g. Lofi Beats)"
                    value={trackName}
                    onChange={(e) => setTrackName(e.target.value)}
                    required
                />
                <input
                    className="ac-input"
                    style={{ flex: '2 1 200px', padding: '6px 9px', fontSize: 12 }}
                    placeholder="Direct Audio URL (https://.../song.mp3)"
                    value={trackUrl}
                    onChange={(e) => setTrackUrl(e.target.value)}
                    required
                />
                <button type="submit" className="ac-btn ac-btn-primary" style={{ padding: '6px 11px', fontSize: 12 }}>
                    <Plus size={13} /> Add
                </button>
            </form>

            {tracks.length > 0 && (
                <div style={{ display: 'grid', gap: 4, maxHeight: 110, overflowY: 'auto' }}>
                    {tracks.map((t, idx) => (
                        <div
                            key={t.id}
                            className="ac-glass"
                            style={{
                                padding: '5px 9px',
                                borderRadius: 7,
                                display: 'flex',
                                justifyContent: 'space-between',
                                alignItems: 'center',
                                borderColor: idx === currentIdx ? 'var(--ac-accent-2)' : undefined,
                            }}
                        >
                            <button
                                type="button"
                                onClick={() => { sfx.playClick(); setCurrentIdx(idx); setPlaying(true); }}
                                style={{ background: 'none', border: 'none', color: 'var(--ac-text)', cursor: 'pointer', fontSize: 12, textAlign: 'left', flex: 1 }}
                            >
                                {idx === currentIdx && playing ? '▶ ' : ''}{t.name}
                            </button>
                            <button type="button" className="ac-btn ac-btn-danger" style={{ padding: '2px 6px' }} onClick={() => removeTrack(idx)}>
                                <Trash2 size={11} />
                            </button>
                        </div>
                    ))}
                </div>
            )}
        </div>
    );
};
