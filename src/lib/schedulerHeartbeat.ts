/**
 * Client-Side Background Heartbeat & Overdue Watcher
 * Keeps the server awake and triggers any due scheduled overdue broadcasts
 * whenever any tab is active or loaded.
 */

type Listener = (status: { lastPing: string | null; success: boolean }) => void;

class SchedulerHeartbeat {
  private intervalId: any = null;
  private isChecking = false;
  private lastPingAtMs = 0;
  private readonly minPingGapMs = 3 * 60 * 1000;
  private readonly intervalMs = 10 * 60 * 1000;
  private listeners: Set<Listener> = new Set();
  private lastStatus: { lastPing: string | null; success: boolean } = {
    lastPing: null,
    success: true,
  };

  private handleVisibility = () => {
    if (document.visibilityState === "visible") {
      this.ping();
    }
  };

  private handleFocusOrOnline = () => {
    this.ping();
  };

  start() {
    if (typeof window === "undefined") return;
    if (this.intervalId) return;

    // Initial check on boot (server caches groups in memory)
    this.ping();

    // Regular heartbeat every 10 minutes
    this.intervalId = setInterval(() => {
      this.ping();
    }, this.intervalMs);

    document.addEventListener("visibilitychange", this.handleVisibility);
    window.addEventListener("focus", this.handleFocusOrOnline);
    window.addEventListener("online", this.handleFocusOrOnline);
  }

  stop() {
    if (this.intervalId) {
      clearInterval(this.intervalId);
      this.intervalId = null;
    }
    if (typeof window !== "undefined") {
      document.removeEventListener("visibilitychange", this.handleVisibility);
      window.removeEventListener("focus", this.handleFocusOrOnline);
      window.removeEventListener("online", this.handleFocusOrOnline);
    }
  }

  async ping(force = false): Promise<{ success: boolean; result?: any; status?: any }> {
    const now = Date.now();
    if (!force && this.lastPingAtMs > 0 && now - this.lastPingAtMs < this.minPingGapMs) {
      return { success: true };
    }
    if (this.isChecking) return { success: true };
    this.isChecking = true;
    this.lastPingAtMs = now;

    try {
      const res = await fetch("/api/discord/scheduler/check", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ source: "client-heartbeat", timestamp: new Date().toISOString() }),
      });

      const data = await res.json();
      this.lastStatus = {
        lastPing: new Date().toLocaleTimeString("th-TH"),
        success: Boolean(data?.success),
      };
      this.notify();
      return data;
    } catch (err) {
      this.lastStatus = {
        lastPing: new Date().toLocaleTimeString("th-TH"),
        success: false,
      };
      this.notify();
      return { success: false };
    } finally {
      this.isChecking = false;
    }
  }

  subscribe(listener: Listener) {
    this.listeners.add(listener);
    listener(this.lastStatus);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify() {
    for (const listener of this.listeners) {
      try {
        listener(this.lastStatus);
      } catch (_) {}
    }
  }

  getStatus() {
    return this.lastStatus;
  }

  getCronPingUrl(): string {
    if (typeof window !== "undefined") {
      return `${window.location.origin}/api/cron/overdue`;
    }
    return "/api/cron/overdue";
  }
}

export const schedulerHeartbeat = new SchedulerHeartbeat();
