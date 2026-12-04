import React, { createContext, useCallback, useContext, useState } from 'react';
import { CheckCircle2, AlertCircle, Info, X } from 'lucide-react';

export type ToastKind = 'success' | 'error' | 'info';

interface ToastItem {
    id: number;
    kind: ToastKind;
    message: string;
}

interface ToastContextValue {
    toast: (message: string, kind?: ToastKind) => void;
    success: (message: string) => void;
    error: (message: string) => void;
    info: (message: string) => void;
}

const ToastContext = createContext<ToastContextValue>({
    toast: () => {},
    success: () => {},
    error: () => {},
    info: () => {},
});

let nextToastId = 1;

export const ToastProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
    const [items, setItems] = useState<ToastItem[]>([]);

    const remove = useCallback((id: number) => {
        setItems((prev) => prev.filter((t) => t.id !== id));
    }, []);

    const toast = useCallback(
        (message: string, kind: ToastKind = 'info') => {
            const id = nextToastId++;
            setItems((prev) => [...prev.slice(-4), { id, kind, message }]);
            setTimeout(() => remove(id), kind === 'error' ? 5200 : 3400);
        },
        [remove]
    );

    const value: ToastContextValue = {
        toast,
        success: useCallback((m: string) => toast(m, 'success'), [toast]),
        error: useCallback((m: string) => toast(m, 'error'), [toast]),
        info: useCallback((m: string) => toast(m, 'info'), [toast]),
    };

    return (
        <ToastContext.Provider value={value}>
            {children}
            <div className="ac-toast-stack" role="status" aria-live="polite">
                {items.map((t) => (
                    <div key={t.id} className={`ac-toast ac-toast-${t.kind}`}>
                        {t.kind === 'success' && <CheckCircle2 size={17} style={{ color: '#4ade80', flexShrink: 0, marginTop: 1 }} />}
                        {t.kind === 'error' && <AlertCircle size={17} style={{ color: '#f87171', flexShrink: 0, marginTop: 1 }} />}
                        {t.kind === 'info' && <Info size={17} style={{ color: 'var(--ac-accent-2)', flexShrink: 0, marginTop: 1 }} />}
                        <span style={{ flex: 1, lineHeight: 1.4 }}>{t.message}</span>
                        <button
                            type="button"
                            onClick={() => remove(t.id)}
                            className="ac-btn-ghost"
                            style={{ border: 0, cursor: 'pointer', padding: 2, display: 'flex', color: 'var(--ac-muted)' }}
                            aria-label="Dismiss"
                        >
                            <X size={14} />
                        </button>
                    </div>
                ))}
            </div>
        </ToastContext.Provider>
    );
};

export function useToast(): ToastContextValue {
    return useContext(ToastContext);
}

export const ConfirmModal: React.FC<{
    open: boolean;
    title: string;
    message: string;
    confirmLabel?: string;
    danger?: boolean;
    busy?: boolean;
    onConfirm: () => void;
    onCancel: () => void;
}> = ({ open, title, message, confirmLabel = 'Confirm', danger = true, busy = false, onConfirm, onCancel }) => {
    if (!open) return null;
    return (
        <div className="ac-modal-overlay" onClick={busy ? undefined : onCancel}>
            <div className="ac-modal" style={{ maxWidth: 440 }} onClick={(e) => e.stopPropagation()}>
                <div className="ac-panel-header">
                    <h3 className="ac-h2">{title}</h3>
                    <button type="button" className="ac-btn ac-btn-ghost ac-btn-icon" onClick={onCancel} disabled={busy}>
                        <X size={16} />
                    </button>
                </div>
                <div className="ac-modal-body">
                    <p style={{ margin: 0, color: 'var(--ac-muted)', lineHeight: 1.55 }}>{message}</p>
                </div>
                <div className="ac-modal-footer">
                    <button type="button" className="ac-btn" onClick={onCancel} disabled={busy}>
                        Cancel
                    </button>
                    <button
                        type="button"
                        className={`ac-btn ${danger ? 'ac-btn-danger' : 'ac-btn-primary'}`}
                        onClick={onConfirm}
                        disabled={busy}
                    >
                        {busy ? 'Working…' : confirmLabel}
                    </button>
                </div>
            </div>
        </div>
    );
};
