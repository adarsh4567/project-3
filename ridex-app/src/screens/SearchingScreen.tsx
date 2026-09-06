import React, { useEffect, useRef, useState } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  Platform,
  Animated,
  Easing,
} from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { Map, Camera, Marker, GeoJSONSource, Layer, type CameraRef } from '@maplibre/maplibre-react-native';
import { Colors } from '../theme/colors';
import { FontFamily, FontSize } from '../theme/typography';
import { Spacing, Radius, Shadow } from '../theme/spacing';
import { bookDirectRide, bookSharedRide } from '../services/api';
import { useRideStore } from '../store/useRideStore';
import { useWebSocket } from '../hooks/useWebSocket';
import SharedOfferModal from '../components/SharedOfferModal';
import { RideWS } from '../services/websocket';
import { RootStackParamList } from '../navigation/AppNavigator';
import { STYLE_URL } from '../components/MapLibreView';

type Nav = NativeStackNavigationProp<RootStackParamList, 'Searching'>;

const SearchingScreen: React.FC = () => {
  const navigation = useNavigation<Nav>();
  const {
    riderId, pickupCoords, dropCoords, estimate,
    selectedRideType, setSearchId, setMatch, setRideStatus,
    sharedOffer, setSharedOffer, route,
  } = useRideStore();

  const [statusText, setStatusText] = useState('Finding your driver…');
  const [statusSub, setStatusSub] = useState('Usually under 2 minutes');
  const [ringLevel, setRingLevel] = useState(0); // tracks k-ring expansion (0,1,2)
  const cameraRef = useRef<CameraRef>(null);
  const currentSearchIdRef = useRef<string | null>(null);

  // Animated values for 3 concentric expanding rings
  const ring1Anim = useRef(new Animated.Value(0)).current;
  const ring2Anim = useRef(new Animated.Value(0)).current;
  const ring3Anim = useRef(new Animated.Value(0)).current;

  useWebSocket(riderId, {
    search_expanding: (payload) => {
      const ring = payload?.ring ?? 1;
      setRingLevel(ring);
      setStatusText('Expanding search area…');
      setStatusSub(`Searching ring ${ring} — looking further for drivers`);
    },
    shared_offer: (payload) => {
      setSharedOffer({
        with_rider: payload.with_rider,
        fare: payload.fare,
        virtual_stop_h3: payload.virtual_stop_h3,
      });
    },
    co_rider_found: (payload) => {
      setStatusText('Co-rider found!');
      setStatusSub(payload.message || 'Waiting for their confirmation...');
    },
    co_rider_rejected: (payload) => {
      setStatusText('Matching you with a co-rider...');
      setStatusSub(payload.message || 'Continuing search...');
    },
    shared_confirmed: () => {
      setSharedOffer(null);
      setStatusText('Co-rider confirmed! Finding driver…');
    },
    driver_dispatched: (payload) => {
      const m = payload.match;
      setMatch({
        match_id: m.MatchID || m.match_id,
        driver_id: m.DriverID || m.driver_id,
        fare: m.Fare || m.fare,
        driver_payout: m.DriverPayout || m.driver_payout,
        rider_ids: m.RiderIDs || m.rider_ids || [],
        drop_order: m.DropOrder || m.drop_order,
      });
      setRideStatus('riding');
      navigation.replace('ActiveRide');
    },
    match_failed: (payload) => {
      // Ignore match_failed from old / stale searches
      if (currentSearchIdRef.current && payload.search_id && payload.search_id !== currentSearchIdRef.current) {
        console.log('[WS] Ignoring match_failed from stale search:', payload.search_id, 'current:', currentSearchIdRef.current);
        return;
      }
      setRideStatus('idle');
      navigation.goBack();
      setTimeout(() => alert(`No drivers found: ${payload.reason}`), 400);
    },
  });

  useEffect(() => {
    if (!riderId || !pickupCoords || !dropCoords || !estimate) return;

    const fare =
      selectedRideType === 'shared'
        ? estimate.shared?.price ?? estimate.direct.price
        : estimate.direct.price;

    if (selectedRideType === 'shared' && estimate.shared) {
      const { pickup_virtual_stop } = estimate.shared;
      const dLng = ((dropCoords.lng - pickupCoords.lng) * Math.PI) / 180;
      const lat1 = (pickupCoords.lat * Math.PI) / 180;
      const lat2 = (dropCoords.lat * Math.PI) / 180;
      const y = Math.sin(dLng) * Math.cos(lat2);
      const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLng);
      const bearing = ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;

      setStatusText('Matching you with a co-rider…');
      setStatusSub("We'll find someone going your way");

      bookSharedRide({
        rider_id: riderId,
        pickup_lat: pickupCoords.lat,
        pickup_lng: pickupCoords.lng,
        drop_lat: dropCoords.lat,
        drop_lng: dropCoords.lng,
        fare_offered: fare,
        bearing,
        virtual_stop_h3: pickup_virtual_stop.stop_id,
      }).then((res) => {
        currentSearchIdRef.current = res.search_id;
        setSearchId(res.search_id);
      });
    } else {
      bookDirectRide({
        rider_id: riderId,
        pickup_lat: pickupCoords.lat,
        pickup_lng: pickupCoords.lng,
        drop_lat: dropCoords.lat,
        drop_lng: dropCoords.lng,
        fare_offered:
          (selectedRideType as any) === 'direct_plus'
            ? Math.round(estimate.direct.price * 1.15)
            : estimate.direct.price,
      }).then((res) => {
        currentSearchIdRef.current = res.search_id;
        setSearchId(res.search_id);
      });
    }
  }, []);

  // ── Pulsing ring animation: 3 rings staggered ─────────────────────────────
  useEffect(() => {
    const makeRing = (anim: Animated.Value, delay: number) =>
      Animated.loop(
        Animated.sequence([
          Animated.delay(delay),
          Animated.timing(anim, {
            toValue: 1,
            duration: 2200,
            easing: Easing.out(Easing.quad),
            useNativeDriver: true,
          }),
          Animated.timing(anim, { toValue: 0, duration: 0, useNativeDriver: true }),
        ])
      );
    const r1 = makeRing(ring1Anim, 0);
    const r2 = makeRing(ring2Anim, 700);
    const r3 = makeRing(ring3Anim, 1400);
    r1.start(); r2.start(); r3.start();
    return () => { r1.stop(); r2.stop(); r3.stop(); };
  }, []);

  // ── Map: fit bounds to pickup/drop area ───────────────────────────────────
  useEffect(() => {
    if (!pickupCoords || !dropCoords || !cameraRef.current) return;
    const timer = setTimeout(() => {
      if (!cameraRef.current) return;
      const bounds: [number, number, number, number] = [
        Math.min(pickupCoords.lng, dropCoords.lng), // west
        Math.min(pickupCoords.lat, dropCoords.lat), // south
        Math.max(pickupCoords.lng, dropCoords.lng), // east
        Math.max(pickupCoords.lat, dropCoords.lat), // north
      ];
      cameraRef.current.fitBounds(bounds, {
        padding: { top: 80, right: 60, bottom: 260, left: 60 },
        duration: 700,
      });
    }, 800); // Wait for native map to fully mount
    return () => clearTimeout(timer);
  }, []);

  const geoJson: GeoJSON.FeatureCollection | null = route
    ? {
        type: 'FeatureCollection',
        features: [{
          type: 'Feature',
          properties: {},
          geometry: { type: 'LineString', coordinates: route.polyline },
        }],
      }
    : null;

  // Compute initial camera bounds from pickup/drop
  const initialCenter: [number, number] | undefined = pickupCoords
    ? [pickupCoords.lng, pickupCoords.lat]
    : undefined;
  // Approximate zoom that shows both pickup and drop area
  const initialZoom = pickupCoords && dropCoords ? 13 : 14;

  // Ring color based on k-ring expansion level
  const ringColor = ringLevel === 0 ? '#22C55E' : ringLevel === 1 ? '#F59E0B' : '#EF4444';

  const makeRingStyle = (anim: Animated.Value, baseSize: number) => ({
    position: 'absolute' as const,
    width: baseSize,
    height: baseSize,
    borderRadius: baseSize / 2,
    borderWidth: 2,
    borderColor: ringColor,
    opacity: anim.interpolate({ inputRange: [0, 0.3, 1], outputRange: [0, 0.7, 0] }),
    transform: [{ scale: anim.interpolate({ inputRange: [0, 1], outputRange: [0.3, 3.5] }) }],
  });

  return (
    <View style={styles.root}>
      <Map
        style={StyleSheet.absoluteFill}
        mapStyle={STYLE_URL}
        logo={false}
        attribution={false}
      >
        {/* Start camera near pickup/drop bounds — avoids globe-level zoom on mount */}
        <Camera
          ref={cameraRef}
          initialViewState={initialCenter ? {
            center: initialCenter,
            zoom: initialZoom,
          } : undefined}
        />
        {geoJson && (
          <GeoJSONSource id="route-search" data={geoJson}>
            <Layer
              id="route-line-search"
              type="line"
              paint={{
                'line-color': '#22C55E',
                'line-width': 4,
                'line-opacity': 0.45, // faded — searching mood
                'line-cap': 'round',
                'line-join': 'round',
              }}
            />
          </GeoJSONSource>
        )}
        {pickupCoords && (
          <Marker id="s-pickup" lngLat={[pickupCoords.lng, pickupCoords.lat]}>
            <View style={styles.markerContainer}>
              <View style={styles.ringOverlayMarker} pointerEvents="none">
                <Animated.View style={makeRingStyle(ring1Anim, 80)} />
                <Animated.View style={makeRingStyle(ring2Anim, 80)} />
                <Animated.View style={makeRingStyle(ring3Anim, 80)} />
              </View>
              <View style={styles.pickupDot} />
            </View>
          </Marker>
        )}
        {dropCoords && (
          <Marker id="s-drop" lngLat={[dropCoords.lng, dropCoords.lat]}>
            <Text style={{ fontSize: 22 }}>📍</Text>
          </Marker>
        )}
      </Map>

      <View style={styles.card}>
        <View style={styles.handle} />
        <Text style={styles.statusText}>{statusText}</Text>
        <Text style={styles.statusSub}>{statusSub}</Text>
        <TouchableOpacity
          style={styles.cancelBtn}
          onPress={() => {
            if (riderId) {
              RideWS.send({ action: 'cancel_search', rider_id: riderId });
            }
            setRideStatus('idle');
            navigation.goBack();
          }}
        >
          <Text style={styles.cancelText}>Cancel</Text>
        </TouchableOpacity>
      </View>

      {sharedOffer && (
        <SharedOfferModal
          visible={!!sharedOffer}
          fare={sharedOffer.fare}
          withRider={sharedOffer.with_rider}
          walkDistanceM={estimate?.shared?.pickup_virtual_stop.distance_m}
          onAccept={() => {
            RideWS.send({ action: 'rider_ack', accepted: true });
            setSharedOffer(null);
          }}
          onDecline={() => {
            RideWS.send({ action: 'rider_ack', accepted: false });
            setSharedOffer(null);
            setRideStatus('idle');
            navigation.goBack();
          }}
        />
      )}
    </View>
  );
};

export default SearchingScreen;

const styles = StyleSheet.create({
  root: { flex: 1 },
  markerContainer: {
    alignItems: 'center',
    justifyContent: 'center',
    width: 80,
    height: 80,
  },
  ringOverlayMarker: {
    position: 'absolute',
    alignItems: 'center',
    justifyContent: 'center',
  },
  card: {
    position: 'absolute',
    bottom: 0, left: 0, right: 0,
    backgroundColor: Colors.white,
    borderTopLeftRadius: 28, borderTopRightRadius: 28,
    paddingHorizontal: Spacing.xl,
    paddingTop: Spacing.sm,
    paddingBottom: Platform.OS === 'ios' ? Spacing.xxxl : Spacing.xl,
    alignItems: 'center',
    ...Shadow.sheet,
  },
  handle: {
    width: 40, height: 4, backgroundColor: Colors.grey300,
    borderRadius: Radius.full, marginBottom: Spacing.lg,
  },
  statusText: {
    fontFamily: FontFamily.bold, fontSize: FontSize.lg,
    color: Colors.black, textAlign: 'center', marginBottom: Spacing.xs,
  },
  statusSub: {
    fontFamily: FontFamily.regular, fontSize: FontSize.sm,
    color: Colors.grey500, textAlign: 'center', marginBottom: Spacing.xl,
  },
  cancelBtn: { paddingVertical: Spacing.md, paddingHorizontal: Spacing.xxl },
  cancelText: {
    fontFamily: FontFamily.medium, fontSize: FontSize.base,
    color: Colors.grey500, textDecorationLine: 'underline',
  },
  pickupDot: {
    width: 12, height: 12, borderRadius: 6,
    backgroundColor: Colors.blue, borderWidth: 2, borderColor: Colors.white,
  },
});
