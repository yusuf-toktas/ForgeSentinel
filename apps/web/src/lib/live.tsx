import type { BotStatus, LiveNotification, WsServerMessage } from '@forge/shared';
import { useQueryClient } from '@tanstack/react-query';
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { useToast } from '../components/toast';
import { useAuth } from './auth';

export interface BuilderProgress {
  runId: number;
  done: number;
  total: number;
  current: string;
  status: string;
}

interface LiveState {
  connected: boolean;
  bot: BotStatus | null;
  notifications: LiveNotification[];
  unread: number;
  markRead(): void;
  level: Record<string, 'normal' | 'elevated' | 'high'>;
  builder: Record<string, BuilderProgress | undefined>;
  revoked: string | null;
  subscribe(guildId: string | null): void;
}

const Ctx = createContext<LiveState | null>(null);

/** Which cached queries each live event makes stale (keys are ['g', guildId, <area>, …]). */
const INVALIDATES: Record<string, string[]> = {
  'case.created': ['cases', 'overview', 'member'],
  'case.updated': ['cases'],
  'incident.created': ['incidents', 'security', 'overview'],
  'incident.updated': ['incidents', 'security'],
  'lockdown.changed': ['lockdown', 'security', 'overview'],
  'security.level': ['security'],
  'builder.finished': ['builder-runs', 'context'],
  'ticket.updated': ['tickets', 'overview'],
  'appeal.updated': ['appeals', 'overview'],
  'member.joined': ['members'],
  'member.left': ['members'],
  'backup.finished': ['backups'],
  'permissions.changed': ['context'],
};

export function LiveProvider({ children }: { children: ReactNode }) {
  const { me } = useAuth();
  const qc = useQueryClient();
  const toast = useToast();
  const [connected, setConnected] = useState(false);
  const [bot, setBot] = useState<BotStatus | null>(null);
  const [notifications, setNotifications] = useState<LiveNotification[]>([]);
  const [unread, setUnread] = useState(0);
  const [level, setLevel] = useState<Record<string, 'normal' | 'elevated' | 'high'>>({});
  const [builder, setBuilder] = useState<Record<string, BuilderProgress | undefined>>({});
  const [revoked, setRevoked] = useState<string | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const guildRef = useRef<string | null>(null);

  const handle = useCallback(
    (msg: WsServerMessage) => {
      if (msg.type === 'hello' || msg.type === 'bot_status') setBot(msg.bot);
      if (msg.type === 'access_revoked') {
        setRevoked(msg.guildId);
        qc.invalidateQueries({ queryKey: ['guilds'] });
      }
      if (msg.type !== 'event') return;
      for (const area of INVALIDATES[msg.event] ?? []) qc.invalidateQueries({ queryKey: ['g', msg.guildId, area] });
      if (msg.event === 'config.updated') {
        const { module } = msg.data as { module: string };
        qc.invalidateQueries({ queryKey: ['g', msg.guildId, 'module', module] });
      }
      if (msg.event === 'security.level') {
        const { level: l } = msg.data as { level: 'normal' | 'elevated' | 'high' };
        setLevel((s) => ({ ...s, [msg.guildId]: l }));
      }
      if (msg.event === 'builder.progress') setBuilder((s) => ({ ...s, [msg.guildId]: msg.data as BuilderProgress }));
      if (msg.event === 'builder.finished') setBuilder((s) => ({ ...s, [msg.guildId]: { ...(s[msg.guildId] ?? { done: 0, total: 0, current: '' }), ...(msg.data as { runId: number; status: string }) } as BuilderProgress }));
      if (msg.event === 'notification') {
        const n = msg.data as LiveNotification;
        setNotifications((list) => [n, ...list].slice(0, 50));
        setUnread((u) => u + 1);
        toast({ level: n.level === 'danger' ? 'error' : n.level === 'success' ? 'success' : n.level === 'warning' ? 'warning' : 'info', title: n.title, body: n.body });
      }
    },
    [qc, toast],
  );

  // Connect only once a server page is open: public pages (server list, ban appeal) need no socket.
  const [wanted, setWanted] = useState(false);

  useEffect(() => {
    if (!me || !wanted) return;
    let closed = false;
    let attempt = 0;
    let timer: ReturnType<typeof setTimeout>;
    const connect = () => {
      const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/ws`);
      wsRef.current = ws;
      ws.onopen = () => {
        attempt = 0;
        setConnected(true);
        if (guildRef.current) ws.send(JSON.stringify({ type: 'subscribe', guildId: guildRef.current }));
      };
      ws.onmessage = (e) => {
        try {
          handle(JSON.parse(e.data as string) as WsServerMessage);
        } catch {
          /* ignore malformed */
        }
      };
      ws.onclose = (e) => {
        setConnected(false);
        if (closed || e.code === 4401) return;
        // Exponential backoff with jitter, capped at 30 s.
        const delay = Math.min(30_000, 1000 * 2 ** attempt++) * (0.7 + Math.random() * 0.6);
        timer = setTimeout(connect, delay);
      };
    };
    connect();
    const ping = setInterval(() => wsRef.current?.readyState === WebSocket.OPEN && wsRef.current.send(JSON.stringify({ type: 'ping' })), 25_000);
    return () => {
      closed = true;
      clearTimeout(timer);
      clearInterval(ping);
      wsRef.current?.close();
    };
  }, [me, wanted, handle]);

  const subscribe = useCallback((guildId: string | null) => {
    if (guildId) setWanted(true);
    const ws = wsRef.current;
    if (guildRef.current && guildRef.current !== guildId && ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'unsubscribe', guildId: guildRef.current }));
    guildRef.current = guildId;
    setRevoked(null);
    if (guildId && ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'subscribe', guildId }));
  }, []);

  return (
    <Ctx.Provider value={{ connected, bot, notifications, unread, markRead: () => setUnread(0), level, builder, revoked, subscribe }}>{children}</Ctx.Provider>
  );
}

export function useLive() {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error('LiveProvider missing');
  return ctx;
}
