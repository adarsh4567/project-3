import axios from 'axios';

// Android emulator uses 10.0.2.2 to reach host localhost
const PRICING_BASE = 'http://10.0.2.2:8001';
const MATCHING_BASE = 'http://10.0.2.2:8080';
const NOMINATIM_BASE = 'https://nominatim.openstreetmap.org';
// Local OSRM running in Docker — port 5000
const OSRM_BASE = 'http://10.0.2.2:5000';

const pricingApi = axios.create({ baseURL: PRICING_BASE, timeout: 15000 });
const matchingApi = axios.create({ baseURL: MATCHING_BASE, timeout: 10000 });
const nominatimApi = axios.create({
  baseURL: NOMINATIM_BASE,
  timeout: 8000,
  headers: { 'User-Agent': 'RideXApp/1.0 (contact@ridex.com)' },
});

// ── Rider ─────────────────────────────────────────────────────────────────────

export interface RiderProfile {
  rider_id: string;
  name: string;
  phone: string;
  email: string;
}

export const getRiderByName = async (name: string): Promise<RiderProfile> => {
  const res = await matchingApi.get<RiderProfile>('/riders', {
    params: { name },
  });
  return res.data;
};

// ── Pricing ───────────────────────────────────────────────────────────────────

export interface VirtualStop {
  stop_id: string;
  lat: number;
  lng: number;
  distance_m: number;
}

export interface DirectOption {
  price: number;
  eta_mins: number;
  surge: number;
  driver_payout: number;
}

export interface SharedOption {
  price: number;
  eta_mins: number;
  discount_pct: number;
  pickup_virtual_stop: VirtualStop;
  drop_virtual_stop: VirtualStop;
}

export interface EstimateResponse {
  base_fare: number;
  distance_km: number;
  duration_mins: number;
  direct: DirectOption;
  shared: SharedOption | null;
}

export const getEstimate = async (params: {
  rider_id: string;
  pickup_lat: string;
  pickup_lng: string;
  drop_lat: string;
  drop_lng: string;
}): Promise<EstimateResponse> => {
  const res = await pricingApi.post<EstimateResponse>('/estimate', params);
  return res.data;
};

// ── Matching ──────────────────────────────────────────────────────────────────

export interface BookResponse {
  status: string;
  search_id: string;
}

export const bookDirectRide = async (params: {
  rider_id: string;
  pickup_lat: number;
  pickup_lng: number;
  drop_lat: number;
  drop_lng: number;
  fare_offered: number;
}): Promise<BookResponse> => {
  const res = await matchingApi.post<BookResponse>('/match/direct', params);
  return res.data;
};

export const bookSharedRide = async (params: {
  rider_id: string;
  pickup_lat: number;
  pickup_lng: number;
  drop_lat: number;
  drop_lng: number;
  fare_offered: number;
  bearing: number;
  virtual_stop_h3: string;
}): Promise<BookResponse> => {
  const res = await matchingApi.post<BookResponse>('/match/shared', params);
  return res.data;
};

// ── Geocoding (Nominatim) ─────────────────────────────────────────────────────

export interface NominatimResult {
  place_id: number;
  display_name: string;
  lat: string;
  lon: string;
}

export const reverseGeocode = async (lat: number, lng: number): Promise<string> => {
  const res = await nominatimApi.get('/reverse', {
    params: { lat, lon: lng, format: 'json' },
  });
  const data = res.data as any;
  // Return short name: road or neighbourhood
  return (
    data?.address?.road ||
    data?.address?.neighbourhood ||
    data?.address?.suburb ||
    data?.display_name?.split(',')[0] ||
    'Current Location'
  );
};

export const searchPlaces = async (query: string): Promise<NominatimResult[]> => {
  if (query.length < 3) return [];
  const res = await nominatimApi.get<NominatimResult[]>('/search', {
    params: { q: `${query}, Jamshedpur, India`, format: 'json', limit: 6, countrycodes: 'in' },
  });
  return res.data;
};

// ── OSRM Route ────────────────────────────────────────────────────────────────

export interface RouteResult {
  polyline: Array<[number, number]>; // [lng, lat] pairs
  distance_km: number;
  duration_mins: number;
}

export const getRoute = async (
  from: { lat: number; lng: number },
  to: { lat: number; lng: number }
): Promise<RouteResult | null> => {
  // Try local OSRM first (running in Docker at port 5000)
  try {
    const localUrl = `${OSRM_BASE}/route/v1/driving/${from.lng},${from.lat};${to.lng},${to.lat}?geometries=geojson&overview=full`;
    const res = await axios.get(localUrl, { timeout: 6000 });
    const route = res.data?.routes?.[0];
    if (route) {
      return {
        polyline: route.geometry.coordinates as Array<[number, number]>,
        distance_km: route.distance / 1000,
        duration_mins: route.duration / 60,
      };
    }
  } catch {
    // silent
  }

  // Try public OSRM
  try {
    const url = `http://router.project-osrm.org/route/v1/driving/${from.lng},${from.lat};${to.lng},${to.lat}?geometries=geojson&overview=full`;
    const res = await axios.get(url, { timeout: 8000 });
    const route = res.data?.routes?.[0];
    if (route) {
      return {
        polyline: route.geometry.coordinates as Array<[number, number]>,
        distance_km: route.distance / 1000,
        duration_mins: route.duration / 60,
      };
    }
  } catch {
    // silent
  }

  // Fallback: generate a visually plausible straight-line polyline
  // so the route always renders on the map even without network
  const mid1 = [from.lng + (to.lng - from.lng) * 0.33, from.lat + (to.lat - from.lat) * 0.33] as [number, number];
  const mid2 = [from.lng + (to.lng - from.lng) * 0.66, from.lat + (to.lat - from.lat) * 0.66] as [number, number];
  const dlat = Math.abs(to.lat - from.lat);
  const dlng = Math.abs(to.lng - from.lng);
  const dist = Math.sqrt(dlat * dlat + dlng * dlng) * 111;
  return {
    polyline: [[from.lng, from.lat], mid1, mid2, [to.lng, to.lat]],
    distance_km: dist,
    duration_mins: dist * 3,
  };
};
