import { create } from 'zustand';
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { EstimateResponse, RouteResult } from '../services/api';

// ── Types ────────────────────────────────────────────────────────────────────

export type RideType = 'direct' | 'shared';

export type RideStatus =
  | 'idle'
  | 'estimating'
  | 'selecting'
  | 'searching'
  | 'matched'
  | 'riding'
  | 'completed';

export interface Coords {
  lat: number;
  lng: number;
}

export interface MatchResult {
  match_id: string;
  driver_id: string;
  fare: number;
  driver_payout: number;
  rider_ids: string[];
  drop_order?: { first: string; second: string };
}

export interface SharedOffer {
  with_rider: string;
  fare: number;
  virtual_stop_h3: string;
}

// ── Store ─────────────────────────────────────────────────────────────────────

interface RideStore {
  // Auth
  riderId: string | null;
  riderName: string | null;

  // Locations
  pickupCoords: Coords | null;
  dropCoords: Coords | null;
  pickupName: string;
  dropName: string;

  // Estimate
  estimate: EstimateResponse | null;
  route: RouteResult | null;

  // Booking
  selectedRideType: RideType;
  rideStatus: RideStatus;
  searchId: string | null;
  match: MatchResult | null;
  sharedOffer: SharedOffer | null;

  // Actions
  setRider: (id: string, name: string) => void;
  clearRider: () => void;
  setPickup: (coords: Coords, name: string) => void;
  setDrop: (coords: Coords, name: string) => void;
  setEstimate: (e: EstimateResponse) => void;
  setRoute: (r: RouteResult) => void;
  setSelectedRideType: (t: RideType) => void;
  setRideStatus: (s: RideStatus) => void;
  setSearchId: (id: string) => void;
  setMatch: (m: MatchResult) => void;
  setSharedOffer: (o: SharedOffer | null) => void;
  resetRide: () => void;
}

const RIDER_STORAGE_KEY = '@ridex_rider';

export const useRideStore = create<RideStore>((set, get) => ({
  riderId: null,
  riderName: null,
  pickupCoords: null,
  dropCoords: null,
  pickupName: '',
  dropName: '',
  estimate: null,
  route: null,
  selectedRideType: 'direct',
  rideStatus: 'idle',
  searchId: null,
  match: null,
  sharedOffer: null,

  setRider: (id, name) => {
    AsyncStorage.setItem(RIDER_STORAGE_KEY, JSON.stringify({ id, name }));
    set({ riderId: id, riderName: name });
  },

  clearRider: () => {
    AsyncStorage.removeItem(RIDER_STORAGE_KEY);
    set({ riderId: null, riderName: null });
  },

  setPickup: (coords, name) => set({ pickupCoords: coords, pickupName: name }),
  setDrop: (coords, name) => set({ dropCoords: coords, dropName: name }),
  setEstimate: (e) => set({ estimate: e }),
  setRoute: (r) => set({ route: r }),
  setSelectedRideType: (t) => set({ selectedRideType: t }),
  setRideStatus: (s) => set({ rideStatus: s }),
  setSearchId: (id) => set({ searchId: id }),
  setMatch: (m) => set({ match: m }),
  setSharedOffer: (o) => set({ sharedOffer: o }),

  resetRide: () =>
    set({
      pickupCoords: null,
      dropCoords: null,
      pickupName: '',
      dropName: '',
      estimate: null,
      route: null,
      selectedRideType: 'direct',
      rideStatus: 'idle',
      searchId: null,
      match: null,
      sharedOffer: null,
    }),
}));

// ── Restore session on app start ──────────────────────────────────────────────

export const restoreRiderSession = async (): Promise<{ id: string; name: string } | null> => {
  try {
    const raw = await AsyncStorage.getItem(RIDER_STORAGE_KEY);
    if (!raw) return null;
    const { id, name } = JSON.parse(raw);
    useRideStore.getState().setRider(id, name);
    return { id, name };
  } catch {
    return null;
  }
};
