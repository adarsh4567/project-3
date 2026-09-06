import { useEffect, useRef } from 'react';
import * as ExpoLocation from 'expo-location';
import { reverseGeocode } from '../services/api';
import { useRideStore } from '../store/useRideStore';

export const useLocation = () => {
  const setPickup = useRideStore((s) => s.setPickup);
  const locationRef = useRef<{ lat: number; lng: number } | null>(null);

  const requestAndFetch = async () => {
    const { status } = await ExpoLocation.requestForegroundPermissionsAsync();
    if (status !== 'granted') return null;

    const riderName = useRideStore.getState().riderName;
    let coords;

    if (riderName === 'Shweta Sharma') {
      // Simulate real-world GPS delay slightly for authenticity
      await new Promise((res) => setTimeout(res, 500));
      coords = { lat: 22.807098, lng: 86.150678 };
    } else if (riderName === 'Siddharth Das') {
      await new Promise((res) => setTimeout(res, 500));
      coords = { lat: 22.806771, lng: 86.151012 };
    } else {
      let loc;
      try {
        loc = await ExpoLocation.getCurrentPositionAsync({
          accuracy: ExpoLocation.Accuracy.Balanced,
        });
      } catch (error) {
        console.warn("Location unavailable, falling back to Jamshedpur center", error);
        // Fallback to Jamshedpur coordinates if emulator lacks GPS
        loc = { coords: { latitude: 22.804566, longitude: 86.202957 } };
      }
      coords = { lat: loc.coords.latitude, lng: loc.coords.longitude };
    }
    locationRef.current = coords;

    // Resolve a realistic pickup name
    // For test riders use hardcoded street names to avoid Nominatim network dependency
    if (riderName === 'Shweta Sharma') {
      setPickup(coords, 'Sonari Main Road, Jamshedpur');
    } else if (riderName === 'Siddharth Das') {
      setPickup(coords, 'Birsanagar Road, Jamshedpur');
    } else {
      // Reverse geocode for real users
      try {
        const name = await reverseGeocode(coords.lat, coords.lng);
        setPickup(coords, name);
      } catch (e) {
        setPickup(coords, 'Current Location');
      }
    }
    return coords;
  };

  useEffect(() => {
    requestAndFetch();
  }, []);

  return {
    currentLocation: locationRef.current,
    refreshLocation: requestAndFetch,
  };
};
