import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Save, Upload, Image as ImageIcon, Sparkles, Link2 } from 'lucide-react';
import { apiRequest } from '../../api';
import { parseMinecraftFormattedText } from '../../themes';
import { IsoBlock, McSignalBars } from '../BiomeBlocks';
import { useToast } from '../Toast';

interface Props {
    serverId: string;
    serverName: string;
}

const COLOR_SWATCHES = [
    { code: '§a', hex: '#55ff55', label: 'Green' },
    { code: '§b', hex: '#55ffff', label: 'Aqua' },
    { code: '§c', hex: '#ff5555', label: 'Red' },
    { code: '§d', hex: '#ff55ff', label: 'Pink' },
    { code: '§e', hex: '#ffff55', label: 'Yellow' },
    { code: '§f', hex: '#ffffff', label: 'White' },
    { code: '§6', hex: '#ffaa00', label: 'Gold' },
    { code: '§2', hex: '#00aa00', label: 'Dark Green' },
    { code: '§3', hex: '#00aaaa', label: 'Dark Aqua' },
    { code: '§9', hex: '#5555ff', label: 'Blue' },
    { code: '§5', hex: '#aa00aa', label: 'Purple' },
    { code: '§7', hex: '#aaaaaa', label: 'Gray' },
];

const FORMAT_CODES = [
    { code: '§l', label: 'Bold' },
    { code: '§o', label: 'Italic' },
    { code: '§n', label: 'Underline' },
    { code: '§m', label: 'Strike' },
    { code: '§r', label: 'Reset' },
];

export const MotdIconTab: React.FC<Props> = ({ serverId, serverName }) => {
    const toast = useToast();
    const [line1, setLine1] = useState(`§a§l${serverName || 'Minecraft SMP'} §7• §b1.21.4`);
    const [line2, setLine2] = useState('§7Survival • Economy • Cross-Play Ready');
    const [activeLine, setActiveLine] = useState<1 | 2>(1);
    const [hasIcon, setHasIcon] = useState(false);
    const [iconRev, setIconRev] = useState(0);
    const [iconUrl, setIconUrl] = useState('');
    const [savingMotd, setSavingMotd] = useState(false);
    const [savingIcon, setSavingIcon] = useState(false);
    const fileRef = useRef<HTMLInputElement | null>(null);

    const load = useCallback(async () => {
        try {
            const res = await apiRequest<any>(`/api/client/servers/${serverId}/motd`);
            const raw = String(res?.motd || '').replace(/\\u00a7/gi, '§');
            const parts = raw.split(/\\n|\n/);
            setLine1(parts[0] || '');
            setLine2(parts[1] || '');
            setHasIcon(Boolean(res?.hasIcon));
            setIconRev((r) => r + 1);
        } catch {
            // keep default
        }
    }, [serverId]);

    useEffect(() => {
        void load();
    }, [load]);

    const insertCode = (code: string) => {
        if (activeLine === 1) setLine1((v) => v + code);
        else setLine2((v) => v + code);
    };

    const saveMotd = async () => {
        setSavingMotd(true);
        try {
            const combined = line2.trim() ? `${line1}\\n${line2}` : line1;
            await apiRequest(`/api/client/servers/${serverId}/motd`, {
                method: 'POST',
                body: JSON.stringify({ motd: combined }),
            });
            toast.success('MOTD saved to server.properties! Restart server to apply.');
        } catch (err: any) {
            toast.error(err?.message || 'Failed to save MOTD.');
        } finally {
            setSavingMotd(false);
        }
    };

    const handleFileUpload = async (file: File) => {
        setSavingIcon(true);
        try {
            // Resize cleanly to exact Minecraft 64x64 PNG client-side using Canvas!
            const dataUrl = await new Promise<string>((resolve, reject) => {
                const img = new Image();
                const reader = new FileReader();
                reader.onload = () => {
                    img.onload = () => {
                        const canvas = document.createElement('canvas');
                        canvas.width = 64;
                        canvas.height = 64;
                        const ctx = canvas.getContext('2d');
                        if (!ctx) return reject(new Error('Canvas unavailable'));
                        ctx.imageSmoothingEnabled = true;
                        ctx.drawImage(img, 0, 0, 64, 64);
                        resolve(canvas.toDataURL('image/png'));
                    };
                    img.onerror = () => reject(new Error('Invalid image file'));
                    img.src = String(reader.result);
                };
                reader.onerror = () => reject(new Error('Failed to read image'));
                reader.readAsDataURL(file);
            });

            await apiRequest(`/api/client/servers/${serverId}/icon`, {
                method: 'POST',
                body: JSON.stringify({ iconBase64: dataUrl }),
            });
            setHasIcon(true);
            setIconRev((r) => r + 1);
            toast.success('Uploaded 64×64 server-icon.png! Restart server to display.');
        } catch (err: any) {
            toast.error(err?.message || 'Icon upload failed.');
        } finally {
            setSavingIcon(false);
        }
    };

    const handleUrlUpload = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!iconUrl.trim()) return;
        setSavingIcon(true);
        try {
            await apiRequest(`/api/client/servers/${serverId}/icon`, {
                method: 'POST',
                body: JSON.stringify({ iconUrl: iconUrl.trim() }),
            });
            setHasIcon(true);
            setIconRev((r) => r + 1);
            setIconUrl('');
            toast.success('Fetched & saved server-icon.png!');
        } catch (err: any) {
            toast.error(err?.message || 'Failed to import icon URL.');
        } finally {
            setSavingIcon(false);
        }
    };

    const renderMcLine = (txt: string) => {
        const segs = parseMinecraftFormattedText(txt);
        if (!segs.length) return <span style={{ opacity: 0.3 }}>&nbsp;</span>;
        return segs.map((s, i) => (
            <span
                key={i}
                style={{
                    color: s.color,
                    fontWeight: s.bold ? 700 : 400,
                    fontStyle: s.italic ? 'italic' : 'normal',
                    textDecoration: [s.underline ? 'underline' : '', s.strike ? 'line-through' : ''].filter(Boolean).join(' ') || 'none',
                }}
            >
                {s.text}
            </span>
        ));
    };

    return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            {/* Live Multiplayer Server List Preview */}
            <div className="ac-card ac-card-pad">
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
                    <span style={{ fontSize: 11.5, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.07em', color: 'var(--ac-muted)' }}>
                        Live Minecraft Multiplayer Preview
                    </span>
                    <span className="ac-pixel" style={{ fontSize: 9, color: 'var(--ac-accent)' }}>64×64 PNG</span>
                </div>
                <div className="ac-mc-preview">
                    {hasIcon ? (
                        <img
                            src={`/api/client/servers/${serverId}/icon?v=${iconRev}`}
                            alt="Server icon"
                            width={64}
                            height={64}
                            style={{ width: 64, height: 64, borderRadius: 4, imageRendering: 'pixelated', flexShrink: 0, border: '1px solid #3f3f46' }}
                            onError={() => setHasIcon(false)}
                        />
                    ) : (
                        <div style={{ width: 64, height: 64, borderRadius: 4, background: '#27272a', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                            <IsoBlock size={40} variant="grass" />
                        </div>
                    )}
                    <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                            <span style={{ fontWeight: 700, color: '#fff', fontSize: 15 }}>{serverName}</span>
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 12.5, color: '#a1a1aa' }} className="ac-mono">
                                <span>0/20</span>
                                <McSignalBars online />
                            </span>
                        </div>
                        <div className="ac-mono" style={{ fontSize: 13.5, lineHeight: 1.45, textShadow: '1px 1px 0 #000' }}>
                            <div>{renderMcLine(line1)}</div>
                            <div>{renderMcLine(line2)}</div>
                        </div>
                    </div>
                </div>
            </div>

            <div className="ac-grid-2">
                {/* MOTD Editor */}
                <div className="ac-card ac-card-pad" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <Sparkles size={16} style={{ color: 'var(--ac-accent)' }} />
                        <h2 className="ac-h2">MOTD Editor</h2>
                    </div>

                    <div>
                        <label className="ac-label">Color & Format Toolbar (inserts into Line {activeLine})</label>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, marginBottom: 7 }}>
                            {COLOR_SWATCHES.map((c) => (
                                <button
                                    key={c.code}
                                    type="button"
                                    title={`${c.label} (${c.code})`}
                                    onClick={() => insertCode(c.code)}
                                    style={{
                                        width: 24,
                                        height: 24,
                                        borderRadius: 6,
                                        background: c.hex,
                                        border: '1px solid rgba(0,0,0,0.45)',
                                        cursor: 'pointer',
                                        boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.4)',
                                    }}
                                />
                            ))}
                        </div>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                            {FORMAT_CODES.map((f) => (
                                <button key={f.code} type="button" className="ac-btn ac-btn-xs ac-mono" onClick={() => insertCode(f.code)}>
                                    {f.label} ({f.code})
                                </button>
                            ))}
                        </div>
                    </div>

                    <div>
                        <label className="ac-label">Line 1</label>
                        <input
                            className="ac-input ac-mono"
                            value={line1}
                            onFocus={() => setActiveLine(1)}
                            onChange={(e) => setLine1(e.target.value)}
                            placeholder="§a§lMy Awesome Server"
                        />
                    </div>
                    <div>
                        <label className="ac-label">Line 2</label>
                        <input
                            className="ac-input ac-mono"
                            value={line2}
                            onFocus={() => setActiveLine(2)}
                            onChange={(e) => setLine2(e.target.value)}
                            placeholder="§7Join now!"
                        />
                    </div>
                    <button type="button" className="ac-btn ac-btn-primary" onClick={() => void saveMotd()} disabled={savingMotd} style={{ alignSelf: 'flex-start' }}>
                        <Save size={14} /> {savingMotd ? 'Saving…' : 'Save MOTD'}
                    </button>
                </div>

                {/* Server Icon Uploader */}
                <div className="ac-card ac-card-pad" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <ImageIcon size={16} style={{ color: 'var(--ac-accent-2)' }} />
                        <h2 className="ac-h2">Server Icon (server-icon.png)</h2>
                    </div>

                    <div className="ac-dropzone">
                        <input
                            ref={fileRef}
                            type="file"
                            accept="image/png,image/jpeg,image/webp,image/gif"
                            hidden
                            onChange={(e) => {
                                const f = e.target.files?.[0];
                                if (f) void handleFileUpload(f);
                                e.target.value = '';
                            }}
                        />
                        <Upload size={22} style={{ color: 'var(--ac-accent)', marginBottom: 6 }} />
                        <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 4 }}>Upload any PNG, JPG, or WebP</div>
                        <div style={{ fontSize: 11.5, color: 'var(--ac-muted)', marginBottom: 12 }}>
                            Automatically resized to exact <strong>64×64 PNG</strong> required by Minecraft Java.
                        </div>
                        <button type="button" className="ac-btn ac-btn-primary ac-btn-sm" disabled={savingIcon} onClick={() => fileRef.current?.click()}>
                            {savingIcon ? 'Uploading…' : 'Choose Image File'}
                        </button>
                    </div>

                    <form onSubmit={handleUrlUpload} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                        <label className="ac-label">Or Import Direct PNG URL (SSRF-Safe, ≤ 5 MB)</label>
                        <div style={{ display: 'flex', gap: 8 }}>
                            <input
                                className="ac-input ac-input-sm"
                                type="url"
                                value={iconUrl}
                                onChange={(e) => setIconUrl(e.target.value)}
                                placeholder="https://example.com/icon-64x64.png"
                            />
                            <button type="submit" className="ac-btn ac-btn-sm" disabled={savingIcon || !iconUrl.trim()}>
                                <Link2 size={13} /> Import
                            </button>
                        </div>
                    </form>
                </div>
            </div>
        </div>
    );
};
