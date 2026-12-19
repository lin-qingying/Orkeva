import { create } from 'zustand';

export type NotificationKind = 'info' | 'success' | 'warning' | 'error';

export interface AppNotification {
  id: string;
  kind: NotificationKind;
  message: string;
  actionLabel?: string;
  onAction?: () => void;
  canvasReadOnly?: true;
  announce?: true;
  createdAt: number;
}

interface NotificationState {
  items: AppNotification[];
  notify: (
    message: string,
    options?: { kind?: NotificationKind; actionLabel?: string; onAction?: () => void; durationMs?: number; canvasReadOnly?: true; announce?: true },
  ) => string;
  dismiss: (id: string) => void;
}

export const useNotificationStore = create<NotificationState>((set, get) => ({
  items: [],

  notify: (message, options) => {
    const id = `notif_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`;
    const item: AppNotification = {
      id,
      kind: options?.kind ?? 'info',
      message,
      actionLabel: options?.actionLabel,
      onAction: options?.onAction,
      ...(options?.canvasReadOnly ? { canvasReadOnly: true } : {}),
      ...(options?.announce ? { announce: true } : {}),
      createdAt: Date.now(),
    };
    set((s) => ({ items: [...s.items.slice(-3), item] }));

    const duration = options?.durationMs ?? 3200;
    if (duration > 0) {
      setTimeout(() => {
        if (get().items.some((x) => x.id === id)) {
          get().dismiss(id);
        }
      }, duration);
    }
    return id;
  },

  dismiss: (id) => set((s) => ({ items: s.items.filter((x) => x.id !== id) })),
}));
