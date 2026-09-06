import React, { useEffect, useRef, useState } from 'react';
import { View, StyleSheet, Text } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { Map, Camera, Marker, GeoJSONSource, Layer, type CameraRef } from '@maplibre/maplibre-react-native';
import { Colors } from '../theme/colors';
import { useRideStore } from '../store/useRideStore';
import { useWebSocket } from '../hooks/useWebSocket';
import { useDriverInterpolation } from '../hooks/useDriverInterpolation';
import DriverInfoCard from '../components/DriverInfoCard';
import { RootStackParamList } from '../navigation/AppNavigator';
import { STYLE_URL } from '../components/MapLibreView';

type Nav = NativeStackNavigationProp<RootStackParamList, 'ActiveRide'>;

const ActiveRideScreen: React.FC = () => {
  const navigation = useNavigation<Nav>();
  const {
    riderId, match, estimate, route,
    pickupCoords, dropCoords, pickupName, dropName,
    setRideStatus,
  } = useRideStore();

  const cameraRef = useRef<CameraRef>(null);
  const [elapsedSecs, setElapsedSecs] = useState(0);
  const durationSecs = (estimate?.duration_mins ?? 15) * 60;
  const progress = Math.min(elapsedSecs / durationSecs, 1);

  useEffect(() => {
    const t = setInterval(() => setElapsedSecs((s) => s + 1), 1000);
    return () => clearInterval(t);
  }, []);

  const driverPos = useDriverInterpolation({
    polyline: route?.polyline ?? null,
    durationMins: estimate?.duration_mins ?? 15,
    startOffset: 0,
  });

  useWebSocket(riderId, {
    ride_completed: () => {
      setRideStatus('completed');
      navigation.replace('RideComplete');
    },
  });

  useEffect(() => {
    if (pickupCoords && dropCoords && cameraRef.current) {
      const bounds: [number, number, number, number] = [
        Math.min(pickupCoords.lng, dropCoords.lng), // west
        Math.min(pickupCoords.lat, dropCoords.lat), // south
        Math.max(pickupCoords.lng, dropCoords.lng), // east
        Math.max(pickupCoords.lat, dropCoords.lat), // north
      ];
      cameraRef.current.fitBounds(bounds, {
        padding: { top: 80, right: 80, bottom: 260, left: 80 },
        duration: 800,
      });
    }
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

  return (
    <View style={styles.root}>
      <Map
        style={StyleSheet.absoluteFill}
        mapStyle={STYLE_URL}
        logo={false}
        attribution={false}
      >
        <Camera
          ref={cameraRef}
          initialViewState={pickupCoords ? {
            center: [pickupCoords.lng, pickupCoords.lat],
            zoom: 14,
          } : undefined}
        />

        {geoJson && (
          <GeoJSONSource id="active-route" data={geoJson}>
            <Layer
              id="active-line"
              type="line"
              paint={{
                'line-color': '#22C55E',
                'line-width': 4,
                'line-opacity': 0.85,
                'line-cap': 'round',
                'line-join': 'round',
              }}
            />
          </GeoJSONSource>
        )}

        {pickupCoords && (
          <Marker id="ar-pickup" lngLat={[pickupCoords.lng, pickupCoords.lat]}>
            <View style={styles.pickupDot} />
          </Marker>
        )}
        {dropCoords && (
          <Marker id="ar-drop" lngLat={[dropCoords.lng, dropCoords.lat]}>
            <View style={styles.dropDot} />
          </Marker>
        )}

        {driverPos && (
          <Marker id="driver-marker" lngLat={[driverPos.lng, driverPos.lat]}>
            <View style={styles.carMarkerWrapper}>
              <Text style={styles.carEmoji}>🚘</Text>
            </View>
          </Marker>
        )}
      </Map>

      <View style={styles.cardWrap}>
        <DriverInfoCard
          driverId={match?.driver_id ?? 'driver'}
          distanceKm={estimate?.distance_km ?? 0}
          durationMins={estimate?.duration_mins ?? 15}
          progress={progress}
          pickupName={pickupName || 'Pickup'}
          dropName={dropName || 'Destination'}
        />
      </View>
    </View>
  );
};

export default ActiveRideScreen;

const styles = StyleSheet.create({
  root: { flex: 1 },
  cardWrap: { position: 'absolute', bottom: 0, left: 0, right: 0 },
  pickupDot: {
    width: 12, height: 12, borderRadius: 6,
    backgroundColor: Colors.blue, borderWidth: 2.5, borderColor: Colors.white,
  },
  dropDot: {
    width: 14, height: 14, borderRadius: 7,
    backgroundColor: Colors.black, borderWidth: 2.5, borderColor: Colors.white,
  },
  carMarkerWrapper: {
    backgroundColor: Colors.white,
    borderRadius: 20,
    padding: 6,
    shadowColor: '#000',
    shadowOpacity: 0.2,
    shadowRadius: 5,
    shadowOffset: { width: 0, height: 3 },
    elevation: 5,
    transform: [{ rotate: '-15deg' }], // subtle tilt for dynamic feel
  },
  carEmoji: { fontSize: 26 },
});
