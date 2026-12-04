import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
    Folder,
    FileText,
    FileArchive,
    FileCode,
    Upload,
    FolderPlus,
    FilePlus,
    Download,
    Trash2,
    Edit3,
    RefreshCw,
    Link2,
    ChevronRight,
    Archive,
    Copy,
    X,
    Save,
    Home,
    ArrowUp,
} from 'lucide-react';
import { apiRequest } from '../../api';
import { formatBytes } from '../../themes';
import { ConfirmModal, useToast } from '../Toast';

interface FileEntry {
    name: string;
    mode: string;
    size: number;
    is_file: boolean;
    is_symlink?: boolean;
    mimetype?: string;
    modified_at?: string;
}

interface Props {
    serverId: string;
}

function joinPath(dir: string, name: string): string {
    const cleanDir = dir === '/' ? '' : dir.replace(/\/+$/, '');
    return `${cleanDir}/${name}`;
}

function isArchive(name: string): boolean {
    return /\.(zip|tar|tar\.gz|tgz|gz)$/i.test(name);
}

function fileIcon(entry: FileEntry) {
    if (!entry.is_file) return <Folder size={16} style={{ color: '#fbbf24' }} />;
    if (isArchive(entry.name)) return <FileArchive size={16} style={{ color: '#c084fc' }} />;
    if (/\.(yml|yaml|json|properties|toml|conf|cfg|js|ts|sh|xml|ini)$/i.test(entry.name)) {
        return <FileCode size={16} style={{ color: 'var(--ac-accent-2)' }} />;
    }
    return <FileText size={16} style={{ color: 'var(--ac-muted)' }} />;
}

async function fileChunkToBase64(blob: Blob): Promise<string> {
    const buf = await blob.arrayBuffer();
    const bytes = new Uint8Array(buf);
    let bin = '';
    const step = 0x8000;
    for (let i = 0; i < bytes.length; i += step) {
        bin += String.fromCharCode(...bytes.subarray(i, i + step));
    }
    return btoa(bin);
}

export const FilesTab: React.FC<Props> = ({ serverId }) => {
    const toast = useToast();
    const [dir, setDir] = useState('/');
    const [entries, setEntries] = useState<FileEntry[]>([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [selected, setSelected] = useState<Set<string>>(new Set());
    const [dragOver, setDragOver] = useState(false);

    // Upload progress
    const fileInputRef = useRef<HTMLInputElement | null>(null);
    const [uploadState, setUploadState] = useState<{ name: string; pct: number } | null>(null);

    // Editor modal
    const [editor, setEditor] = useState<{ path: string; name: string; content: string; isNew?: boolean } | null>(null);
    const [editorBusy, setEditorBusy] = useState(false);

    // Inline modals
    const [modal, setModal] = useState<
        | null
        | { type: 'mkdir'; value: string }
        | { type: 'newfile'; value: string }
        | { type: 'rename'; from: string; to: string }
        | { type: 'pull'; url: string; filename: string }
    >(null);
    const [deleteTarget, setDeleteTarget] = useState<string[] | null>(null);
    const [deleteBusy, setDeleteBusy] = useState(false);

    const loadDir = useCallback(
        async (targetDir: string) => {
            setLoading(true);
            setError(null);
            setSelected(new Set());
            try {
                const res = await apiRequest<any>(
                    `/api/client/servers/${serverId}/files/list?directory=${encodeURIComponent(targetDir)}`
                );
                const list: FileEntry[] = (res?.data || []).map((d: any) => d.attributes || d);
                list.sort((a, b) => {
                    if (a.is_file !== b.is_file) return a.is_file ? 1 : -1;
                    return a.name.localeCompare(b.name);
                });
                setEntries(list);
                setDir(targetDir);
            } catch (err: any) {
                setError(err?.message || 'Failed to read directory. If this is a remote VPS node, check that astro-node is connected.');
                setEntries([]);
            } finally {
                setLoading(false);
            }
        },
        [serverId]
    );

    useEffect(() => {
        void loadDir('/');
    }, [loadDir]);

    const openFile = async (entry: FileEntry) => {
        if (!entry.is_file) {
            void loadDir(joinPath(dir, entry.name));
            return;
        }
        if (entry.size > 4 * 1024 * 1024) {
            toast.info('File is larger than 4 MB — use Download instead.');
            return;
        }
        if (/\.(jar|png|jpg|jpeg|gif|webp|zip|gz|tar|mca|dat|ogg|mp3)$/i.test(entry.name)) {
            toast.info('Binary file — use Download or Extract.');
            return;
        }
        const full = joinPath(dir, entry.name);
        try {
            const content = await apiRequest<string>(
                `/api/client/servers/${serverId}/files/contents?file=${encodeURIComponent(full)}`,
                { headers: { Accept: 'text/plain, application/json' } }
            );
            setEditor({
                path: full,
                name: entry.name,
                content: typeof content === 'string' ? content : JSON.stringify(content, null, 2),
            });
        } catch (err: any) {
            toast.error(err?.message || 'Could not open file.');
        }
    };

    const saveEditor = async () => {
        if (!editor) return;
        setEditorBusy(true);
        try {
            await apiRequest(`/api/client/servers/${serverId}/files/write?file=${encodeURIComponent(editor.path)}`, {
                method: 'POST',
                headers: { 'Content-Type': 'text/plain; charset=utf-8' },
                body: editor.content,
            });
            toast.success(`Saved ${editor.name}`);
            setEditor(null);
            await loadDir(dir);
        } catch (err: any) {
            toast.error(err?.message || 'Failed to save file.');
        } finally {
            setEditorBusy(false);
        }
    };

    const uploadFiles = async (fileList: FileList | File[]) => {
        const files = Array.from(fileList);
        if (!files.length) return;

        // Chunk size 1.5 MB works seamlessly over both direct HTTP and reverse WebSocket remote node tunnel
        const CHUNK_SIZE = 1536 * 1024;
        for (const f of files) {
            try {
                const totalChunks = Math.max(1, Math.ceil(f.size / CHUNK_SIZE));
                for (let idx = 0; idx < totalChunks; idx++) {
                    const start = idx * CHUNK_SIZE;
                    const slice = f.slice(start, Math.min(f.size, start + CHUNK_SIZE));
                    const base64 = await fileChunkToBase64(slice);
                    setUploadState({ name: f.name, pct: Math.round(((idx + 0.5) / totalChunks) * 100) });
                    await apiRequest(`/api/client/servers/${serverId}/files/upload-chunk-remote`, {
                        method: 'POST',
                        body: JSON.stringify({
                            directory: dir,
                            filename: f.name,
                            base64,
                            append: idx > 0,
                        }),
                    });
                }
                setUploadState({ name: f.name, pct: 100 });
                toast.success(`Uploaded ${f.name}`);
            } catch (err: any) {
                toast.error(`Upload failed for ${f.name}: ${err?.message || 'error'}`);
            }
        }
        setUploadState(null);
        await loadDir(dir);
    };

    const downloadFile = async (name: string) => {
        const full = joinPath(dir, name);
        try {
            const res = await apiRequest<any>(
                `/api/client/servers/${serverId}/files/download?file=${encodeURIComponent(full)}`
            );
            const url = res?.attributes?.url || res?.url;
            if (url) {
                const a = document.createElement('a');
                a.href = url;
                a.download = name;
                document.body.appendChild(a);
                a.click();
                document.body.removeChild(a);
            } else {
                toast.error('Download URL unavailable.');
            }
        } catch (err: any) {
            toast.error(err?.message || 'Download failed.');
        }
    };

    const confirmDelete = async () => {
        if (!deleteTarget?.length) return;
        setDeleteBusy(true);
        try {
            await apiRequest(`/api/client/servers/${serverId}/files/delete`, {
                method: 'POST',
                body: JSON.stringify({ root: dir, files: deleteTarget }),
            });
            toast.success(`Deleted ${deleteTarget.length} item${deleteTarget.length > 1 ? 's' : ''}.`);
            setDeleteTarget(null);
            await loadDir(dir);
        } catch (err: any) {
            toast.error(err?.message || 'Delete failed.');
        } finally {
            setDeleteBusy(false);
        }
    };

    const handleCompress = async (names: string[]) => {
        try {
            await apiRequest(`/api/client/servers/${serverId}/files/compress`, {
                method: 'POST',
                body: JSON.stringify({ root: dir, files: names }),
            });
            toast.success('Archive created!');
            await loadDir(dir);
        } catch (err: any) {
            toast.error(err?.message || 'Compression failed.');
        }
    };

    const handleDecompress = async (name: string) => {
        try {
            await apiRequest(`/api/client/servers/${serverId}/files/decompress`, {
                method: 'POST',
                body: JSON.stringify({ root: dir, file: name }),
            });
            toast.success(`Extracted ${name}`);
            await loadDir(dir);
        } catch (err: any) {
            toast.error(err?.message || 'Extraction failed.');
        }
    };

    const handleCopy = async (name: string) => {
        try {
            await apiRequest(`/api/client/servers/${serverId}/files/copy`, {
                method: 'POST',
                body: JSON.stringify({ location: joinPath(dir, name) }),
            });
            toast.success(`Duplicated ${name}`);
            await loadDir(dir);
        } catch (err: any) {
            toast.error(err?.message || 'Copy failed.');
        }
    };

    const submitModal = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!modal) return;
        try {
            if (modal.type === 'mkdir') {
                await apiRequest(`/api/client/servers/${serverId}/files/create-folder`, {
                    method: 'POST',
                    body: JSON.stringify({ root: dir, name: modal.value.trim() }),
                });
                toast.success(`Created folder ${modal.value.trim()}`);
                setModal(null);
                await loadDir(dir);
            } else if (modal.type === 'newfile') {
                const name = modal.value.trim();
                setModal(null);
                setEditor({ path: joinPath(dir, name), name, content: '', isNew: true });
            } else if (modal.type === 'rename') {
                await apiRequest(`/api/client/servers/${serverId}/files/rename`, {
                    method: 'PUT',
                    body: JSON.stringify({ root: dir, files: [{ from: modal.from, to: modal.to.trim() }] }),
                });
                toast.success(`Renamed to ${modal.to.trim()}`);
                setModal(null);
                await loadDir(dir);
            } else if (modal.type === 'pull') {
                await apiRequest(`/api/client/servers/${serverId}/files/pull`, {
                    method: 'POST',
                    body: JSON.stringify({
                        url: modal.url.trim(),
                        directory: dir,
                        filename: modal.filename.trim() || undefined,
                    }),
                });
                toast.success('Remote file pulled successfully!');
                setModal(null);
                await loadDir(dir);
            }
        } catch (err: any) {
            toast.error(err?.message || 'Operation failed.');
        }
    };

    const crumbs = dir === '/' ? [] : dir.split('/').filter(Boolean);
    const parentDir = crumbs.length <= 1 ? '/' : '/' + crumbs.slice(0, -1).join('/');

    return (
        <div
            className="ac-card"
            onDragOver={(e) => {
                e.preventDefault();
                setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(e) => {
                e.preventDefault();
                setDragOver(false);
                if (e.dataTransfer.files?.length) void uploadFiles(e.dataTransfer.files);
            }}
            style={dragOver ? { borderColor: 'var(--ac-accent)', boxShadow: '0 0 0 2px var(--ac-accent-soft)' } : undefined}
        >
            {/* Toolbar */}
            <div className="ac-panel-header" style={{ flexWrap: 'wrap' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
                    <button type="button" className="ac-btn ac-btn-xs" onClick={() => void loadDir('/')} title="Root directory">
                        <Home size={12.5} /> /home/container
                    </button>
                    {crumbs.map((c, idx) => {
                        const target = '/' + crumbs.slice(0, idx + 1).join('/');
                        return (
                            <React.Fragment key={target}>
                                <ChevronRight size={13} style={{ color: 'var(--ac-muted)' }} />
                                <button type="button" className="ac-btn ac-btn-xs" onClick={() => void loadDir(target)}>
                                    {c}
                                </button>
                            </React.Fragment>
                        );
                    })}
                </div>

                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    {selected.size > 0 && (
                        <>
                            <button type="button" className="ac-btn ac-btn-xs" onClick={() => void handleCompress(Array.from(selected))}>
                                <Archive size={12} /> Archive ({selected.size})
                            </button>
                            <button type="button" className="ac-btn ac-btn-xs ac-btn-danger" onClick={() => setDeleteTarget(Array.from(selected))}>
                                <Trash2 size={12} /> Delete ({selected.size})
                            </button>
                        </>
                    )}
                    <input
                        ref={fileInputRef}
                        type="file"
                        multiple
                        hidden
                        onChange={(e) => {
                            if (e.target.files?.length) void uploadFiles(e.target.files);
                            e.target.value = '';
                        }}
                    />
                    <button type="button" className="ac-btn ac-btn-primary ac-btn-xs" onClick={() => fileInputRef.current?.click()}>
                        <Upload size={12} /> Upload
                    </button>
                    <button type="button" className="ac-btn ac-btn-xs" onClick={() => setModal({ type: 'mkdir', value: '' })}>
                        <FolderPlus size={12} /> Folder
                    </button>
                    <button type="button" className="ac-btn ac-btn-xs" onClick={() => setModal({ type: 'newfile', value: '' })}>
                        <FilePlus size={12} /> New File
                    </button>
                    <button type="button" className="ac-btn ac-btn-xs" onClick={() => setModal({ type: 'pull', url: '', filename: '' })}>
                        <Link2 size={12} /> Pull URL
                    </button>
                    <button type="button" className="ac-btn ac-btn-xs" onClick={() => void loadDir(dir)}>
                        <RefreshCw size={12} className={loading ? 'ac-spin' : ''} />
                    </button>
                </div>
            </div>

            {uploadState && (
                <div style={{ padding: '10px 18px', borderBottom: '1px solid var(--ac-border)', background: 'var(--ac-accent-soft)' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, marginBottom: 5 }}>
                        <span>Uploading <strong>{uploadState.name}</strong>…</span>
                        <span className="ac-mono">{uploadState.pct}%</span>
                    </div>
                    <div className="ac-meter">
                        <div className="ac-meter-fill" style={{ width: `${uploadState.pct}%` }} />
                    </div>
                </div>
            )}

            {error && (
                <div style={{ padding: 16, color: '#fca5a5', fontSize: 13, background: 'rgba(239,68,68,0.08)', borderBottom: '1px solid rgba(239,68,68,0.25)' }}>
                    {error}
                </div>
            )}

            <div className="ac-table-wrap">
                <table className="ac-table">
                    <thead>
                        <tr>
                            <th style={{ width: 34 }}>
                                <input
                                    type="checkbox"
                                    checked={entries.length > 0 && selected.size === entries.length}
                                    onChange={(e) => {
                                        if (e.target.checked) setSelected(new Set(entries.map((x) => x.name)));
                                        else setSelected(new Set());
                                    }}
                                />
                            </th>
                            <th>Name</th>
                            <th style={{ width: 110 }}>Size</th>
                            <th style={{ width: 100 }}>Mode</th>
                            <th style={{ width: 150 }}>Modified</th>
                            <th style={{ width: 200, textAlign: 'right' }}>Actions</th>
                        </tr>
                    </thead>
                    <tbody>
                        {dir !== '/' && (
                            <tr style={{ cursor: 'pointer' }} onClick={() => void loadDir(parentDir)}>
                                <td />
                                <td colSpan={5} style={{ color: 'var(--ac-accent)', fontWeight: 600 }}>
                                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                                        <ArrowUp size={14} /> .. (Parent folder)
                                    </span>
                                </td>
                            </tr>
                        )}
                        {loading ? (
                            <tr>
                                <td colSpan={6} style={{ textAlign: 'center', padding: 34, color: 'var(--ac-muted)' }}>
                                    Loading files…
                                </td>
                            </tr>
                        ) : entries.length === 0 ? (
                            <tr>
                                <td colSpan={6} style={{ textAlign: 'center', padding: 40, color: 'var(--ac-muted)' }}>
                                    Directory is empty. Drag & drop files here or click <strong>Upload</strong>.
                                </td>
                            </tr>
                        ) : (
                            entries.map((entry) => (
                                <tr key={entry.name}>
                                    <td>
                                        <input
                                            type="checkbox"
                                            checked={selected.has(entry.name)}
                                            onChange={(e) => {
                                                const next = new Set(selected);
                                                if (e.target.checked) next.add(entry.name);
                                                else next.delete(entry.name);
                                                setSelected(next);
                                            }}
                                        />
                                    </td>
                                    <td>
                                        <button
                                            type="button"
                                            onClick={() => void openFile(entry)}
                                            style={{
                                                display: 'inline-flex',
                                                alignItems: 'center',
                                                gap: 9,
                                                background: 'none',
                                                border: 0,
                                                color: 'var(--ac-text)',
                                                cursor: 'pointer',
                                                fontSize: 13,
                                                fontWeight: entry.is_file ? 500 : 600,
                                                padding: 0,
                                            }}
                                        >
                                            {fileIcon(entry)}
                                            <span>{entry.name}</span>
                                        </button>
                                    </td>
                                    <td className="ac-mono" style={{ fontSize: 12, color: 'var(--ac-muted)' }}>
                                        {entry.is_file ? formatBytes(entry.size, 1) : '—'}
                                    </td>
                                    <td className="ac-mono" style={{ fontSize: 11.5, color: 'var(--ac-muted)' }}>
                                        {entry.mode || '—'}
                                    </td>
                                    <td style={{ fontSize: 12, color: 'var(--ac-muted)' }}>
                                        {entry.modified_at ? new Date(entry.modified_at).toLocaleString() : '—'}
                                    </td>
                                    <td style={{ textAlign: 'right' }}>
                                        <div style={{ display: 'inline-flex', gap: 4 }}>
                                            {entry.is_file && isArchive(entry.name) && (
                                                <button type="button" className="ac-btn ac-btn-xs" onClick={() => void handleDecompress(entry.name)} title="Extract archive">
                                                    Extract
                                                </button>
                                            )}
                                            {entry.is_file && (
                                                <button type="button" className="ac-btn ac-btn-xs" onClick={() => void downloadFile(entry.name)} title="Download">
                                                    <Download size={12} />
                                                </button>
                                            )}
                                            {entry.is_file && (
                                                <button type="button" className="ac-btn ac-btn-xs" onClick={() => void handleCopy(entry.name)} title="Duplicate">
                                                    <Copy size={12} />
                                                </button>
                                            )}
                                            <button
                                                type="button"
                                                className="ac-btn ac-btn-xs"
                                                onClick={() => setModal({ type: 'rename', from: entry.name, to: entry.name })}
                                                title="Rename"
                                            >
                                                <Edit3 size={12} />
                                            </button>
                                            <button
                                                type="button"
                                                className="ac-btn ac-btn-xs ac-btn-danger"
                                                onClick={() => setDeleteTarget([entry.name])}
                                                title="Delete"
                                            >
                                                <Trash2 size={12} />
                                            </button>
                                        </div>
                                    </td>
                                </tr>
                            ))
                        )}
                    </tbody>
                </table>
            </div>

            {/* File Editor Modal */}
            {editor && (
                <div className="ac-modal-overlay" onClick={() => setEditor(null)}>
                    <div className="ac-modal ac-modal-xl" onClick={(e) => e.stopPropagation()}>
                        <div className="ac-panel-header">
                            <div>
                                <div className="ac-h2">{editor.name}</div>
                                <div className="ac-mono" style={{ fontSize: 11.5, color: 'var(--ac-muted)' }}>{editor.path}</div>
                            </div>
                            <div style={{ display: 'flex', gap: 8 }}>
                                <button type="button" className="ac-btn ac-btn-primary ac-btn-sm" onClick={() => void saveEditor()} disabled={editorBusy}>
                                    <Save size={14} /> {editorBusy ? 'Saving…' : 'Save (Ctrl+S)'}
                                </button>
                                <button type="button" className="ac-btn ac-btn-ghost ac-btn-icon" onClick={() => setEditor(null)}>
                                    <X size={16} />
                                </button>
                            </div>
                        </div>
                        <div style={{ padding: 0, flex: 1, display: 'flex' }}>
                            <textarea
                                value={editor.content}
                                onChange={(e) => setEditor({ ...editor, content: e.target.value })}
                                onKeyDown={(e) => {
                                    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
                                        e.preventDefault();
                                        void saveEditor();
                                    }
                                }}
                                spellCheck={false}
                                className="ac-mono"
                                style={{
                                    width: '100%',
                                    minHeight: '62vh',
                                    background: '#040709',
                                    color: '#e2f1f4',
                                    border: 0,
                                    outline: 'none',
                                    padding: 16,
                                    fontSize: 12.8,
                                    lineHeight: 1.6,
                                    resize: 'none',
                                }}
                            />
                        </div>
                    </div>
                </div>
            )}

            {/* Simple Action Modal */}
            {modal && (
                <div className="ac-modal-overlay" onClick={() => setModal(null)}>
                    <div className="ac-modal" style={{ maxWidth: 440 }} onClick={(e) => e.stopPropagation()}>
                        <div className="ac-panel-header">
                            <h3 className="ac-h2">
                                {modal.type === 'mkdir' && 'Create Folder'}
                                {modal.type === 'newfile' && 'Create New File'}
                                {modal.type === 'rename' && `Rename ${modal.from}`}
                                {modal.type === 'pull' && 'Pull Remote File (SSRF-Safe)'}
                            </h3>
                            <button type="button" className="ac-btn ac-btn-ghost ac-btn-icon" onClick={() => setModal(null)}>
                                <X size={16} />
                            </button>
                        </div>
                        <form onSubmit={submitModal}>
                            <div className="ac-modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                                {(modal.type === 'mkdir' || modal.type === 'newfile') && (
                                    <div>
                                        <label className="ac-label">{modal.type === 'mkdir' ? 'Folder Name' : 'File Name'}</label>
                                        <input
                                            autoFocus
                                            required
                                            className="ac-input"
                                            value={modal.value}
                                            onChange={(e) => setModal({ ...modal, value: e.target.value })}
                                            placeholder={modal.type === 'mkdir' ? 'plugins' : 'notes.txt'}
                                        />
                                    </div>
                                )}
                                {modal.type === 'rename' && (
                                    <div>
                                        <label className="ac-label">New Name</label>
                                        <input
                                            autoFocus
                                            required
                                            className="ac-input"
                                            value={modal.to}
                                            onChange={(e) => setModal({ ...modal, to: e.target.value })}
                                        />
                                    </div>
                                )}
                                {modal.type === 'pull' && (
                                    <>
                                        <div>
                                            <label className="ac-label">Public HTTP/HTTPS URL</label>
                                            <input
                                                autoFocus
                                                required
                                                type="url"
                                                className="ac-input"
                                                value={modal.url}
                                                onChange={(e) => setModal({ ...modal, url: e.target.value })}
                                                placeholder="https://cdn.modrinth.com/..."
                                            />
                                        </div>
                                        <div>
                                            <label className="ac-label">Save As Filename (optional)</label>
                                            <input
                                                className="ac-input"
                                                value={modal.filename}
                                                onChange={(e) => setModal({ ...modal, filename: e.target.value })}
                                                placeholder="plugin.jar"
                                            />
                                        </div>
                                    </>
                                )}
                            </div>
                            <div className="ac-modal-footer">
                                <button type="button" className="ac-btn" onClick={() => setModal(null)}>Cancel</button>
                                <button type="submit" className="ac-btn ac-btn-primary">Continue</button>
                            </div>
                        </form>
                    </div>
                </div>
            )}

            <ConfirmModal
                open={Boolean(deleteTarget)}
                title="Delete selected files?"
                message={`Permanently delete ${deleteTarget?.join(', ')}? This cannot be undone.`}
                confirmLabel="Delete"
                busy={deleteBusy}
                onConfirm={() => void confirmDelete()}
                onCancel={() => setDeleteTarget(null)}
            />
        </div>
    );
};
