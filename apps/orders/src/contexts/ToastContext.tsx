'use client';

import { createContext, useCallback, useContext, useState } from 'react';

interface Toast {
  id: number;
  message: string;
  variant: 'success' | 'error' | 'info';
}

interface ToastContextType {
  notify: (message: string, variant?: Toast['variant']) => void;
}

const ToastContext = createContext<ToastContextType | null>(null);

let counter = 0;

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  // How far up the message starts: above the page's button bar when there is one, so no button is covered.
  const [lift, setLift] = useState(0);

  const notify = useCallback((message: string, variant: Toast['variant'] = 'info') => {
    const id = ++counter;
    const bar = document.querySelector('[role="toolbar"]');
    setLift(bar ? Math.max(0, window.innerHeight - bar.getBoundingClientRect().top) : 0);
    setToasts(prev => [...prev, { id, message, variant }]);
    setTimeout(() => {
      setToasts(prev => prev.filter(t => t.id !== id));
    }, 3500);
  }, []);

  return (
    <ToastContext.Provider value={{ notify }}>
      {children}
      <div
        className="pointer-events-none fixed inset-x-0 bottom-[calc(env(safe-area-inset-bottom,0px)+0.75rem)] z-50 flex flex-col-reverse items-center gap-2 px-4"
        style={lift ? { bottom: lift + 8 } : undefined}
      >
        {toasts.map(t => (
          <div
            key={t.id}
            role="status"
            // Solid card ground, the tint laid over it: the message sits on top of buttons, whose words must not show through.
            className={`pointer-events-auto w-full max-w-sm rounded-xl border bg-card px-4 py-3 text-sm font-medium shadow-lg ${
              t.variant === 'success'
                ? 'border-success/30 bg-gradient-to-r from-success/10 to-success/10 text-success-ink'
                : t.variant === 'error'
                  ? 'border-destructive/30 bg-gradient-to-r from-destructive/10 to-destructive/10 text-destructive-ink'
                  : 'border-border text-foreground'
            }`}
          >
            {t.message}
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast() {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error('useToast must be used within a ToastProvider');
  return ctx;
}
