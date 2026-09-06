import React, { useEffect, useRef, useState } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  ScrollView,
  ActivityIndicator,
  Platform,
} from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { Map, Camera, Marker, GeoJSONSource, Layer, type CameraRef } from '@maplibre/maplibre-react-native';
import { Colors } from '../theme/colors';
import { FontFamily, FontSize } from '../theme/typography';
import { Spacing, Radius, Shadow } from '../theme/spacing';
import { getEstimate, getRoute } from '../services/api';
import { useRideStore } from '../store/useRideStore';
import RideOptionCard from '../components/RideOptionCard';
import { RootStackParamList } from '../navigation/AppNavigator';
import { STYLE_URL } from '../components/MapLibreView';

type Nav = NativeStackNavigationProp<RootStackParamList, 'RideOptions'>;

const RideOptionsScreen: React.FC = () => {
  const navigation = useNavigation<Nav>();
  const {
    riderId, pickupCoords, dropCoords, pickupName, dropName,
    selectedRideType, setSelectedRideType, setEstimate, setRoute, estimate, route,
  } = useRideStore();

  const [loading, setLoading] = useState(true);
  const cameraRef = useRef<CameraRef>(null);

  useEffect(() => {
    if (!riderId || !pickupCoords || !dropCoords) return;
    const load = async () => {
      setLoading(true);
      try {
        const [est, rt] = await Promise.all([
          getEstimate({
            rider_id: riderId,
            pickup_lat: String(pickupCoords.lat),
            pickup_lng: String(pickupCoords.lng),
            drop_lat: String(dropCoords.lat),
            drop_lng: String(dropCoords.lng),
          }),
          getRoute(pickupCoords, dropCoords),
        ]);
        setEstimate(est);
        if (rt) setRoute(rt);
      } catch (e) {
        console.error('Estimate/route failed', e);
      } finally {
        setLoading(false);
      }
    };
    load();
  }, []);

  // Helper: fit camera bounds to include pickup, drop, and optionally virtual stop
  const fitMapBounds = (includeVS: boolean = false) => {
    if (!pickupCoords || !dropCoords || !cameraRef.current) return;
    let lats: number[], lngs: number[];
    if (includeVS && estimate?.shared) {
      // Zoom in tightly on the walking segment (pickup + virtual stop)
      const vsLat = estimate.shared.pickup_virtual_stop.lat;
      const vsLng = estimate.shared.pickup_virtual_stop.lng;
      lats = [pickupCoords.lat, vsLat];
      lngs = [pickupCoords.lng, vsLng];
    } else {
      // Show the full route (pickup + drop)
      lats = [pickupCoords.lat, dropCoords.lat];
      lngs = [pickupCoords.lng, dropCoords.lng];
    }

    const bounds: [number, number, number, number] = [
      Math.min(...lngs), // west
      Math.min(...lats), // south
      Math.max(...lngs), // east
      Math.max(...lats), // north
    ];
    cameraRef.current.fitBounds(bounds, {
      padding: { top: 120, right: 80, bottom: 250, left: 80 },
      duration: 800,
    });
  };

  // Fit bounds when route arrives
  useEffect(() => {
    if (!pickupCoords || !dropCoords) return;
    const timer = setTimeout(() => fitMapBounds(selectedRideType === 'shared'), 600);
    return () => clearTimeout(timer);
  }, [route, pickupCoords, dropCoords]);

  // Re-fit when ride type switches (to include/exclude virtual stop in bounds)
  useEffect(() => {
    const timer = setTimeout(() => fitMapBounds(selectedRideType === 'shared'), 200);
    return () => clearTimeout(timer);
  }, [selectedRideType]);

  // Main route GeoJSON (pickup → drop)
  const routeGeoJson: GeoJSON.FeatureCollection | null = route
    ? {
        type: 'FeatureCollection',
        features: [{
          type: 'Feature',
          properties: {},
          geometry: { type: 'LineString', coordinates: route.polyline },
        }],
      }
    : null;

  // Walking path GeoJSON (pickup → virtual stop) — only for shared
  const vsPickup = estimate?.shared?.pickup_virtual_stop;
  const walkingGeoJson: GeoJSON.FeatureCollection | null =
    selectedRideType === 'shared' && vsPickup && pickupCoords
      ? {
          type: 'FeatureCollection',
          features: [{
            type: 'Feature',
            properties: {},
            geometry: {
              type: 'LineString',
              coordinates: [
                [pickupCoords.lng, pickupCoords.lat],
                [vsPickup.lng, vsPickup.lat],
              ],
            },
          }],
        }
      : null;

  // Distance & duration from estimate or fallback to route
  const distKm = estimate?.distance_km ?? route?.distance_km ?? 0;
  const durMins = estimate?.duration_mins ?? route?.duration_mins ?? 0;
  const surge = estimate?.direct.surge ?? 1.0;
  const baseFare = estimate?.base_fare ?? 0;

  return (
    <View style={styles.root}>
      {/* Map - top 50% */}
      <View style={styles.mapContainer}>
        <Map
          style={StyleSheet.absoluteFill}
          mapStyle={STYLE_URL}
          logo={false}
          attribution={false}
        >
          <Camera
            ref={cameraRef}
            // Provide an initial view near pickup so map never starts at globe-level
            initialViewState={pickupCoords ? {
              center: [pickupCoords.lng, pickupCoords.lat] as [number, number],
              zoom: 13,
            } : undefined}
          />

          {/* ── Main route: green with white casing ─────────────────────── */}
          {routeGeoJson && (
            <GeoJSONSource id="route" data={routeGeoJson}>
              <Layer
                id="route-casing"
                type="line"
                paint={{
                  'line-color': '#FFFFFF',
                  'line-width': 9,
                  'line-opacity': 0.95,
                  'line-cap': 'round',
                  'line-join': 'round',
                }}
              />
              <Layer
                id="route-line"
                type="line"
                paint={{
                  'line-color': '#22C55E',
                  'line-width': 5,
                  'line-opacity': 1,
                  'line-cap': 'round',
                  'line-join': 'round',
                }}
              />
            </GeoJSONSource>
          )}

          {/* ── Walking dashed line: pickup → virtual stop (shared only) ── */}
          {walkingGeoJson && (
            <GeoJSONSource id="walking-route" data={walkingGeoJson}>
              <Layer
                id="walking-line"
                type="line"
                paint={{
                  'line-color': '#1A73E8',
                  'line-width': 4,
                  'line-opacity': 0.85,
                  'line-dasharray': [2, 3],
                  'line-cap': 'round',
                }}
              />
            </GeoJSONSource>
          )}

          {/* ── Pickup marker: blue dot OR walking emoji for shared ─────── */}
          {pickupCoords && (
            <Marker id="pickup" lngLat={[pickupCoords.lng, pickupCoords.lat]}>
              {selectedRideType === 'shared' ? (
                <View style={styles.walkMarker}>
                  <Text style={styles.walkEmoji}>🚶</Text>
                </View>
              ) : (
                <View style={styles.pickupDot} />
              )}
            </Marker>
          )}

          {/* ── Drop marker ────────────────────────────────────────────── */}
          {dropCoords && (
            <Marker id="drop" lngLat={[dropCoords.lng, dropCoords.lat]}>
              <Text style={{ fontSize: 22 }}>📍</Text>
            </Marker>
          )}

          {/* ── Virtual stop marker (always shown when shared available) ─ */}
          {vsPickup && (
            <Marker id="virtual-stop" lngLat={[vsPickup.lng, vsPickup.lat]}>
              <View style={styles.virtualStopMarker}>
                <View style={styles.virtualStopDot} />
                <View style={styles.virtualStopBadge}>
                  <Text style={styles.virtualStopBadgeText}>Stop</Text>
                </View>
              </View>
            </Marker>
          )}
        </Map>

        <TouchableOpacity style={styles.backBtn} onPress={() => navigation.goBack()}>
          <Text style={styles.backIcon}>←</Text>
        </TouchableOpacity>
      </View>

      {/* Bottom card */}
      <View style={styles.card}>
        <View style={styles.handle} />
        <Text style={styles.sectionTitle}>Choose your ride</Text>

        {loading ? (
          <View style={styles.loadingWrap}>
            <ActivityIndicator color={Colors.black} size="large" />
            <Text style={styles.loadingText}>Getting best prices…</Text>
          </View>
        ) : estimate ? (
          <ScrollView showsVerticalScrollIndicator={false}>
            {/* Trip summary row */}
            <View style={styles.summaryRow}>
              <Text style={styles.summaryText}>
                📏 {distKm.toFixed(1)} km  ·  ⏱ {Math.round(durMins)} min
              </Text>
            </View>

            {/* Direct Cab */}
            <RideOptionCard
              type="direct"
              label="RideX Cab"
              sublabel="Comfortable sedan, just for you"
              price={estimate.direct.price}
              baseFare={baseFare}
              surge={surge}
              etaMins={estimate.direct.eta_mins}
              isSelected={selectedRideType === 'direct'}
              onSelect={() => setSelectedRideType('direct')}
            />

            {/* Shared Cab */}
            {estimate.shared ? (
              <RideOptionCard
                type="shared"
                label="RideX Share"
                sublabel="Share your cab with another rider"
                price={estimate.shared.price}
                baseFare={baseFare}
                surge={surge}
                etaMins={estimate.shared.eta_mins}
                isSelected={selectedRideType === 'shared'}
                onSelect={() => setSelectedRideType('shared')}
                savingsPct={Math.round(estimate.shared.discount_pct * 100)}
                badge={`~${Math.round(estimate.shared.pickup_virtual_stop.distance_m)}m walk to pickup stop`}
              />
            ) : (
              // Show disabled shared option when no virtual stop found
              <View style={styles.sharedUnavailable}>
                <Text style={styles.sharedUnavailableIcon}>🚗</Text>
                <View style={{ flex: 1 }}>
                  <Text style={styles.sharedUnavailableTitle}>RideX Share</Text>
                  <Text style={styles.sharedUnavailableText}>Not available for this route</Text>
                </View>
              </View>
            )}
          </ScrollView>
        ) : (
          <Text style={styles.errorText}>Could not load pricing. Check your network.</Text>
        )}

        <TouchableOpacity
          style={[styles.bookBtn, loading && styles.bookBtnDisabled]}
          onPress={() => navigation.navigate('Searching')}
          disabled={loading}
          activeOpacity={0.85}
        >
          <Text style={styles.bookBtnText}>Book a Ride</Text>
        </TouchableOpacity>
      </View>
    </View>
  );
};

export default RideOptionsScreen;

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: Colors.white },
  mapContainer: { height: '50%', position: 'relative' },
  backBtn: {
    position: 'absolute',
    top: Platform.OS === 'ios' ? 54 : 28,
    left: Spacing.base,
    width: 40, height: 40, borderRadius: 20,
    backgroundColor: Colors.white,
    justifyContent: 'center', alignItems: 'center',
    ...Shadow.card,
  },
  backIcon: { fontFamily: FontFamily.bold, fontSize: FontSize.lg, color: Colors.black },
  pickupDot: {
    width: 14, height: 14, borderRadius: 7,
    backgroundColor: Colors.blue, borderWidth: 2.5, borderColor: Colors.white,
    shadowColor: Colors.blue, shadowOpacity: 0.4, shadowRadius: 4,
    shadowOffset: { width: 0, height: 0 }, elevation: 3,
  },
  walkMarker: {
    backgroundColor: Colors.white, borderRadius: 20, padding: 4,
    shadowColor: '#000', shadowOpacity: 0.15, shadowRadius: 4,
    shadowOffset: { width: 0, height: 2 }, elevation: 4,
  },
  walkEmoji: { fontSize: 20 },
  virtualStopMarker: { alignItems: 'center' },
  virtualStopDot: {
    width: 12, height: 12, borderRadius: 6,
    backgroundColor: Colors.blue, borderWidth: 2, borderColor: Colors.white,
    shadowColor: Colors.blue, shadowOpacity: 0.4, shadowRadius: 3,
    shadowOffset: { width: 0, height: 0 }, elevation: 2,
  },
  virtualStopBadge: {
    backgroundColor: Colors.blue, borderRadius: 6,
    paddingHorizontal: 5, paddingVertical: 1, marginTop: 4,
  },
  virtualStopBadgeText: { color: '#fff', fontSize: 9, fontFamily: FontFamily.semiBold },
  card: {
    flex: 1,
    backgroundColor: Colors.white,
    borderTopLeftRadius: 24, borderTopRightRadius: 24,
    marginTop: -20,
    paddingHorizontal: Spacing.base,
    paddingTop: Spacing.sm,
    ...Shadow.sheet,
  },
  handle: {
    width: 40, height: 4, backgroundColor: Colors.grey300,
    borderRadius: Radius.full, alignSelf: 'center', marginBottom: Spacing.md,
  },
  sectionTitle: { fontFamily: FontFamily.bold, fontSize: FontSize.lg, color: Colors.black, marginBottom: Spacing.md },
  loadingWrap: { alignItems: 'center', paddingVertical: Spacing.xxl },
  loadingText: { fontFamily: FontFamily.regular, fontSize: FontSize.sm, color: Colors.grey500, marginTop: Spacing.md },
  errorText: { fontFamily: FontFamily.regular, fontSize: FontSize.base, color: Colors.red, textAlign: 'center', marginVertical: Spacing.lg },
  summaryRow: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: Colors.grey100,
    borderRadius: Radius.sm,
    paddingHorizontal: Spacing.md,
    paddingVertical: Spacing.sm,
    marginBottom: Spacing.sm,
  },
  summaryText: { fontFamily: FontFamily.regular, fontSize: FontSize.sm, color: Colors.grey600 },
  sharedUnavailable: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: Colors.grey50,
    borderRadius: Radius.md,
    borderWidth: 1.5,
    borderColor: Colors.grey200,
    borderStyle: 'dashed',
    paddingHorizontal: Spacing.base,
    paddingVertical: Spacing.md,
    marginBottom: Spacing.sm,
    gap: Spacing.md,
    opacity: 0.55,
  },
  sharedUnavailableIcon: { fontSize: 28 },
  sharedUnavailableTitle: { fontFamily: FontFamily.semiBold, fontSize: FontSize.base, color: Colors.grey700 },
  sharedUnavailableText: { fontFamily: FontFamily.regular, fontSize: FontSize.sm, color: Colors.grey500, marginTop: 2 },
  bookBtn: {
    backgroundColor: Colors.black, borderRadius: Radius.full,
    paddingVertical: Spacing.base, alignItems: 'center',
    marginTop: Spacing.sm, marginBottom: Platform.OS === 'ios' ? Spacing.xl : Spacing.base,
  },
  bookBtnDisabled: { opacity: 0.4 },
  bookBtnText: { fontFamily: FontFamily.semiBold, fontSize: FontSize.base, color: Colors.white },
});

