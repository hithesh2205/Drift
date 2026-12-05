import { useEffect, useRef, useState } from "react";
import type { DriftMessage } from "../types";

export type SocketStatus = "connecting" | "live" | "offline";

/**
 * Connects to Drift's WebSocket and reconnects when it drops
 * (1s, 2s, 4s ... up to 10s between tries).
 *
 * Messages sent while we were disconnected are lost, so after a *re*connect
 * we call onReconnect, and the app refetches everything over REST.
 */
export function useDriftSocket(onMessage: (message: DriftMessage) => void, onReconnect: () => void): SocketStatus {
  const [status, setStatus] = useState<SocketStatus>("connecting");

  // Keep the latest callbacks in refs, so the socket isn't torn down and
  // reopened every time the parent re-renders.
  const onMessageRef = useRef(onMessage);
  const onReconnectRef = useRef(onReconnect);
  useEffect(() => {
    onMessageRef.current = onMessage;
    onReconnectRef.current = onReconnect;
  });

  useEffect(() => {
    let socket: WebSocket | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let failedAttempts = 0;
    let connectedBefore = false;
    let unmounted = false;

    function connect() {
      const protocol = window.location.protocol === "https:" ? "wss" : "ws";
      socket = new WebSocket(`${protocol}://${window.location.host}/__drift/ws`);

      socket.onopen = () => {
        setStatus("live");
        failedAttempts = 0;
        if (connectedBefore) onReconnectRef.current();
        connectedBefore = true;
      };

      socket.onmessage = (e) => {
        onMessageRef.current(JSON.parse(e.data as string) as DriftMessage);
      };

      socket.onclose = () => {
        if (unmounted) return;
        setStatus("offline");
        const delay = Math.min(1000 * 2 ** failedAttempts, 10_000);
        failedAttempts++;
        retryTimer = setTimeout(connect, delay);
      };
    }

    connect();
    return () => {
      unmounted = true;
      clearTimeout(retryTimer);
      socket?.close();
    };
  }, []);

  return status;
}
