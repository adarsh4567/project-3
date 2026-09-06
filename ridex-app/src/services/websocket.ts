// WebSocket client — single persistent connection per session
// All real-time events flow through this module

const WS_BASE = 'ws://10.0.2.2:8080';

export type WsEventType =
  | 'connected'
  | 'search_expanding'
  | 'driver_dispatched'
  | 'match_failed'
  | 'shared_offer'
  | 'shared_confirmed'
  | 'co_rider_found'
  | 'co_rider_rejected'
  | 'ride_completed';

export interface WsEvent {
  event: WsEventType;
  [key: string]: any;
}

type EventCallback = (payload: WsEvent) => void;

class RideWebSocketClient {
  private ws: WebSocket | null = null;
  private riderId: string | null = null;
  private listeners: Map<WsEventType | '*', Set<EventCallback>> = new Map();
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectDelay = 2000;
  private shouldReconnect = false;
  private pingTimer: ReturnType<typeof setInterval> | null = null;

  connect(riderId: string) {
    this.riderId = riderId;
    this.shouldReconnect = true;
    this._connect();
  }

  private _connect() {
    if (!this.riderId) return;
    if (this.ws?.readyState === WebSocket.CONNECTING || this.ws?.readyState === WebSocket.OPEN) {
      console.log('[WS] Already connected or connecting, skipping new connection.');
      return;
    }

    const url = `${WS_BASE}/ws?role=rider&id=${this.riderId}`;
    console.log(`[WS] Connecting: ${url}`);

    this.ws = new WebSocket(url);

    this.ws.onopen = () => {
      console.log('[WS] Connected');
      this.reconnectDelay = 2000;
      this._emit({ event: 'connected', rider_id: this.riderId });

      if (this.pingTimer) clearInterval(this.pingTimer);
      this.pingTimer = setInterval(() => {
        this.send({ action: 'ping' });
      }, 15000);
    };

    this.ws.onmessage = (e) => {
      try {
        const payload: WsEvent = JSON.parse(e.data);
        console.log('[WS] Received:', payload.event, payload);
        this._emit(payload);
      } catch (err) {
        console.warn('[WS] Parse error:', err);
      }
    };

    this.ws.onerror = (e) => {
      console.warn('[WS] Error:', e);
    };

    this.ws.onclose = () => {
      console.log('[WS] Disconnected');
      if (this.pingTimer) clearInterval(this.pingTimer);
      if (this.shouldReconnect) {
        console.log(`[WS] Reconnecting in ${this.reconnectDelay}ms...`);
        this.reconnectTimer = setTimeout(() => {
          this.reconnectDelay = Math.min(this.reconnectDelay * 1.5, 15000);
          this._connect();
        }, this.reconnectDelay);
      }
    };
  }

  send(payload: object) {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(payload));
    } else {
      console.warn('[WS] Cannot send — not connected');
    }
  }

  on(event: WsEventType | '*', callback: EventCallback): () => void {
    if (!this.listeners.has(event)) {
      this.listeners.set(event, new Set());
    }
    this.listeners.get(event)!.add(callback);
    return () => {
      this.listeners.get(event)?.delete(callback);
    };
  }

  private _emit(payload: WsEvent) {
    this.listeners.get(payload.event)?.forEach((cb) => cb(payload));
    this.listeners.get('*')?.forEach((cb) => cb(payload));
  }

  disconnect() {
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.shouldReconnect = false;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.ws?.close();
    this.ws = null;
  }

  isConnected() {
    return this.ws?.readyState === WebSocket.OPEN || this.ws?.readyState === WebSocket.CONNECTING;
  }
}

// Singleton
export const RideWS = new RideWebSocketClient();