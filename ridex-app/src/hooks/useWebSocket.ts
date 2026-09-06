import { useEffect, useRef, useState } from 'react';
import { AppState, AppStateStatus } from 'react-native';
import { RideWS, WsEventType, WsEvent } from '../services/websocket';

export const useWebSocket = (
  riderId: string | null,
  handlers: Partial<Record<WsEventType | '*', (payload: any) => void>>
) => {
  const handlersRef = useRef(handlers);
  handlersRef.current = handlers; // always latest

  useEffect(() => {
    if (!riderId) return;

    // Connect (idempotent — existing connection reused)
    const connectIfNeeded = () => {
      if (!RideWS.isConnected()) {
        console.log('[useWebSocket] Connecting WebSocket for rider:', riderId);
        RideWS.connect(riderId);
      }
    };

    connectIfNeeded();

    // Reconnect when app comes to foreground (e.g. switching back to emulator)
    const subscription = AppState.addEventListener('change', (nextAppState: AppStateStatus) => {
      if (nextAppState === 'active') {
        connectIfNeeded();
      }
    });

    // Register handlers
    const unsubscribers = Object.entries(handlersRef.current).map(([event, cb]) =>
      RideWS.on(event as WsEventType | '*', (payload) => cb?.(payload))
    );

    return () => {
      subscription.remove();
      unsubscribers.forEach((unsub) => unsub());
    };
  }, [riderId]);

  const send = (payload: object) => RideWS.send(payload);

  return { send };
};
