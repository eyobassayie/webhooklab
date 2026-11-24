import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { io, type Socket } from "socket.io-client";
import { DELIVERY_EVENT_TYPES, SOCKET_EVENTS, type SocketAck } from "@webhooklab/shared";
import { API_BASE, refreshSession } from "../lib/api";
import { useSession } from "./session";

export type LiveStatus = "connecting" | "live" | "offline";
export type LiveEventType = typeof SOCKET_EVENTS.EVENT_RECEIVED | (typeof DELIVERY_EVENT_TYPES)[number];
type Listener = (type: LiveEventType, payload: unknown) => void;

const LIVE_TYPES = new Set<string>([SOCKET_EVENTS.EVENT_RECEIVED, ...DELIVERY_EVENT_TYPES]);
const AUTH_ERRORS = new Set(["UNAUTHORIZED", "INVALID_TOKEN"]);

interface RealtimeValue {
  status: LiveStatus;
  /** Increments each time the room is re-joined after a disconnect: refetch on change. */
  reconnects: number;
  subscribe(listener: Listener): () => void;
}

const RealtimeContext = createContext<RealtimeValue | null>(null);

export function RealtimeProvider({ children }: { children: ReactNode }) {
  const { user, workspace } = useSession();
  const [status, setStatus] = useState<LiveStatus>("connecting");
  const [reconnects, setReconnects] = useState(0);
  const socketRef = useRef<Socket | null>(null);
  const listeners = useRef(new Set<Listener>());
  const workspaceRef = useRef<string | null>(null);
  const joinedOnce = useRef(false);

  // Joins the current workspace room; "live" only once the server confirms membership.
  const join = async (socket: Socket, workspaceId: string) => {
    try {
      const ack = (await socket.timeout(5_000).emitWithAck(SOCKET_EVENTS.JOIN_WORKSPACE, { workspaceId })) as SocketAck;
      if (workspaceRef.current !== workspaceId) return;
      setStatus(ack.ok ? "live" : "offline");
    } catch {
      if (workspaceRef.current === workspaceId) setStatus("offline");
    }
  };

  useEffect(() => {
    if (!user) return;
    const socket = io(API_BASE || undefined, { withCredentials: true, autoConnect: false });
    socketRef.current = socket;
    let authRetries = 0;

    socket.on("connect", () => {
      authRetries = 0;
      const id = workspaceRef.current;
      if (!id) return;
      void join(socket, id).then(() => {
        // After a drop, pages refetch over REST to catch anything missed meanwhile.
        if (joinedOnce.current) setReconnects((n) => n + 1);
        joinedOnce.current = true;
      });
    });
    socket.on("disconnect", () => setStatus("connecting"));
    socket.on("connect_error", (err: Error & { data?: { code?: string } }) => {
      // The handshake authenticates with the access-token cookie. If it expired,
      // refresh it and reconnect (middleware rejections don't auto-retry).
      if (AUTH_ERRORS.has(err.data?.code ?? "") && authRetries < 2) {
        authRetries++;
        setStatus("connecting");
        void refreshSession().then((ok) => (ok ? socket.connect() : setStatus("offline")));
        return;
      }
      setStatus(socket.active ? "connecting" : "offline");
    });
    socket.onAny((type: string, payload: unknown) => {
      if (!LIVE_TYPES.has(type)) return;
      for (const listener of listeners.current) listener(type as LiveEventType, payload);
    });

    socket.connect();
    return () => {
      socket.removeAllListeners();
      socket.disconnect();
      socketRef.current = null;
      joinedOnce.current = false;
    };
  }, [user?.id]);

  // Workspace switch: leave the old room, join the new one.
  useEffect(() => {
    const previous = workspaceRef.current;
    const next = workspace?.id ?? null;
    workspaceRef.current = next;
    const socket = socketRef.current;
    if (!socket?.connected || previous === next) return;
    if (previous) socket.emit(SOCKET_EVENTS.LEAVE_WORKSPACE, { workspaceId: previous });
    if (next) {
      setStatus("connecting");
      void join(socket, next);
    }
  }, [workspace?.id]);

  const value = useMemo<RealtimeValue>(
    () => ({
      status,
      reconnects,
      subscribe(listener) {
        listeners.current.add(listener);
        return () => listeners.current.delete(listener);
      },
    }),
    [status, reconnects],
  );

  return <RealtimeContext.Provider value={value}>{children}</RealtimeContext.Provider>;
}

export function useRealtime() {
  const ctx = useContext(RealtimeContext);
  if (!ctx) throw new Error("useRealtime must be used inside RealtimeProvider");
  return ctx;
}

/** Calls `handler` for each live event of the given types. */
export function useLiveEvent(types: readonly LiveEventType[], handler: (type: LiveEventType, payload: unknown) => void) {
  const { subscribe } = useRealtime();
  const handlerRef = useRef(handler);
  handlerRef.current = handler;
  const key = types.join(",");
  useEffect(
    () =>
      subscribe((type, payload) => {
        if (types.includes(type)) handlerRef.current(type, payload);
      }),
    [subscribe, key],
  );
}

/**
 * Re-runs `refetch` (trailing, at most once per `waitMs`) when live events of
 * the given types arrive, and after every socket reconnect.
 */
export function useLiveRefetch(types: readonly LiveEventType[], refetch: () => void, waitMs = 400) {
  const { reconnects } = useRealtime();
  const refetchRef = useRef(refetch);
  refetchRef.current = refetch;
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useLiveEvent(types, () => {
    if (timer.current) return;
    timer.current = setTimeout(() => {
      timer.current = null;
      refetchRef.current();
    }, waitMs);
  });

  useEffect(() => {
    if (reconnects > 0) refetchRef.current();
  }, [reconnects]);

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);
}

export const DELIVERY_LIVE_TYPES = DELIVERY_EVENT_TYPES;
export const ALL_LIVE_TYPES: readonly LiveEventType[] = [SOCKET_EVENTS.EVENT_RECEIVED, ...DELIVERY_EVENT_TYPES];
