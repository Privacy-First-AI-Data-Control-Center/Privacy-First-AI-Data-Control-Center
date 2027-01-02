import { useEffect, useRef, useState } from 'react';
import { apiClient } from './api';

// Pull a fresh snapshot after foregrounding or reconnecting; don't queue mutations.
export function useRefresh(refresh: () => void, delay = 15000) {
  const latest = useRef(refresh);
  useEffect(() => {
    latest.current = refresh;
  });
  useEffect(() => {
    const tick = () => {
      if (!document.hidden && navigator.onLine) latest.current();
    };
    const timer = setInterval(tick, delay);
    window.addEventListener('online', tick);
    document.addEventListener('visibilitychange', tick);
    return () => {
      clearInterval(timer);
      window.removeEventListener('online', tick);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [delay]);
}
export function useLive<T>(path: string | null, interval = 10000) {
  const [data, setData] = useState<T[]>();
  const [stale, setStale] = useState(!navigator.onLine);
  const [checked, setChecked] = useState(0);
  const [revision, reload] = useState(0);
  const [received, setReceived] = useState(-1);
  useEffect(() => {
    if (!path) return;
    let pending: AbortController | undefined;
    const stop = () => {
      pending?.abort();
      pending = undefined;
    };
    const offline = () => {
      stop();
      setStale(true);
    };
    async function refresh() {
      if (!navigator.onLine || document.hidden) {
        offline();
        return;
      }
      if (pending || !path) return;
      const controller = new AbortController();
      pending = controller;
      const timer = setTimeout(() => controller.abort(), 12000);
      try {
        const rows = await apiClient.request<T[]>(path, { signal: controller.signal });
        if (pending !== controller) return;
        if (!Array.isArray(rows)) throw new Error();
        setData(rows);
        setReceived(revision);
        setChecked(Date.now());
        setStale(false);
      } catch {
        if (pending === controller) setStale(true);
      } finally {
        clearTimeout(timer);
        if (pending === controller) pending = undefined;
      }
    }
    void refresh();
    const poll = setInterval(refresh, interval);
    window.addEventListener('online', refresh);
    window.addEventListener('offline', offline);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      stop();
      clearInterval(poll);
      window.removeEventListener('online', refresh);
      window.removeEventListener('offline', offline);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [path, interval, revision]);
  return { data, checked, stale, refreshing: received !== revision, refresh: () => reload((n) => n + 1) };
}
export interface Approval {
  id: string;
  deviceId: string;
  version: string;
  tool: string;
  action: string;
  status: string;
  expiresAt: string;
  createdAt: string;
}
