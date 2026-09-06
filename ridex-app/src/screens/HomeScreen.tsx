import React, { useRef, useEffect } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  Platform,
} from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { Map, Camera, Marker, type CameraRef } from '@maplibre/maplibre-react-native';
import { Colors } from '../theme/colors';
import { FontFamily, FontSize } from '../theme/typography';
import { Spacing, Radius, Shadow } from '../theme/spacing';
import { useRideStore } from '../store/useRideStore';
import { useLocation } from '../hooks/useLocation';
import { RootStackParamList } from '../navigation/AppNavigator';
import { STYLE_URL, JAMSHEDPUR_CENTER, JAMSHEDPUR_ZOOM } from '../components/MapLibreView';
import { RideWS } from '../services/websocket';

type Nav = NativeStackNavigationProp<RootStackParamList, 'Home'>;

const VEHICLE_TYPES = [
  { id: 'bike', label: 'Bike', emoji: '🏍️' },
  { id: 'car', label: 'Car', emoji: '🚗' },
  { id: 'taxi', label: 'Taxi', emoji: '🚕' },
];

const HomeScreen: React.FC = () => {
  const navigation = useNavigation<Nav>();
  const { riderName, pickupCoords, clearRider, resetRide } = useRideStore();
  const cameraRef = useRef<CameraRef>(null);
  const [selectedVehicle, setSelectedVehicle] = React.useState('bike');

  useLocation(); // fetches GPS + reverse geocodes pickup on mount

  useEffect(() => {
    if (pickupCoords && cameraRef.current) {
      // Fly to street-level zoom (16) so the neighborhood is clearly visible,
      // matching real apps like Uber/Ola behavior.
      cameraRef.current.flyTo({
        center: [pickupCoords.lng, pickupCoords.lat],
        zoom: 16,
        duration: 900,
      });
    }
  }, [pickupCoords]);

  return (
    <View style={styles.root}>
      {/* Full-screen map */}
      <Map
        style={StyleSheet.absoluteFill}
        mapStyle={STYLE_URL}
        logo={false}
        attribution={false}
      >
        <Camera
          ref={cameraRef}
          initialViewState={{ center: JAMSHEDPUR_CENTER, zoom: 14 }}
        />
        {pickupCoords && (
          <Marker id="user-location" lngLat={[pickupCoords.lng, pickupCoords.lat]}>
            {/* Uber-style location marker: outer accuracy halo + inner blue dot */}
            <View style={styles.locationMarker}>
              <View style={styles.accuracyRing} />
              <View style={styles.userDot} />
            </View>
          </Marker>
        )}
      </Map>

      {/* Top bar */}
      <View style={styles.topBar}>
        <View style={styles.avatarCircle}>
          <Text style={styles.avatarText}>
            {riderName?.charAt(0).toUpperCase() ?? '?'}
          </Text>
        </View>
        <View style={styles.topRight}>
          <TouchableOpacity 
            style={styles.iconBtn}
            onPress={() => {
              RideWS.disconnect();
              clearRider();
              resetRide();
              navigation.replace('Login');
            }}
          >
            <Text style={[styles.iconBtnText, { fontSize: 18 }]}>🚪</Text>
          </TouchableOpacity>
        </View>
      </View>

      {/* Bottom sheet */}
      <View style={styles.sheet}>
        <View style={styles.handle} />

        <TouchableOpacity
          style={styles.searchBox}
          onPress={() => navigation.navigate('Destination')}
          activeOpacity={0.85}
        >
          <Text style={styles.searchIcon}>🔍</Text>
          <Text style={styles.searchPlaceholder}>Where to?</Text>
        </TouchableOpacity>

        <Text style={styles.sectionTitle}>Select Vehicle</Text>
        <View style={styles.vehicleRow}>
          {VEHICLE_TYPES.map((v) => (
            <TouchableOpacity
              key={v.id}
              style={[styles.vehicleChip, selectedVehicle === v.id && styles.vehicleChipSelected]}
              onPress={() => setSelectedVehicle(v.id)}
              activeOpacity={0.8}
            >
              <Text style={styles.vehicleEmoji}>{v.emoji}</Text>
              <Text style={[styles.vehicleLabel, selectedVehicle === v.id && styles.vehicleLabelSelected]}>
                {v.label}
              </Text>
            </TouchableOpacity>
          ))}
        </View>

        <TouchableOpacity
          style={styles.continueBtn}
          onPress={() => navigation.navigate('Destination')}
          activeOpacity={0.85}
        >
          <Text style={styles.continueBtnText}>Continue</Text>
        </TouchableOpacity>
      </View>
    </View>
  );
};

export default HomeScreen;

const styles = StyleSheet.create({
  root: { flex: 1 },
  topBar: {
    position: 'absolute',
    top: Platform.OS === 'ios' ? 54 : 28,
    left: Spacing.base,
    right: Spacing.base,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  avatarCircle: {
    width: 42,
    height: 42,
    borderRadius: 21,
    backgroundColor: Colors.white,
    justifyContent: 'center',
    alignItems: 'center',
    ...Shadow.card,
  },
  avatarText: { fontFamily: FontFamily.bold, fontSize: FontSize.md, color: Colors.black },
  topRight: { flexDirection: 'row', gap: Spacing.sm },
  iconBtn: {
    width: 42,
    height: 42,
    borderRadius: 21,
    backgroundColor: Colors.white,
    justifyContent: 'center',
    alignItems: 'center',
    ...Shadow.card,
  },
  iconBtnText: { fontSize: 20 },
  sheet: {
    position: 'absolute',
    bottom: 0, left: 0, right: 0,
    backgroundColor: Colors.white,
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    paddingHorizontal: Spacing.base,
    paddingTop: Spacing.sm,
    paddingBottom: Spacing.xxxl,
    ...Shadow.sheet,
  },
  handle: {
    width: 40, height: 4,
    borderRadius: Radius.full,
    backgroundColor: Colors.sheetHandle,
    alignSelf: 'center',
    marginBottom: Spacing.md,
  },
  searchBox: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: Colors.grey100,
    borderRadius: Radius.md,
    paddingHorizontal: Spacing.md,
    paddingVertical: Spacing.md,
    marginBottom: Spacing.lg,
  },
  searchIcon: { fontSize: 18, marginRight: Spacing.sm },
  searchPlaceholder: { fontFamily: FontFamily.regular, fontSize: FontSize.base, color: Colors.grey500 },
  sectionTitle: {
    fontFamily: FontFamily.semiBold, fontSize: FontSize.sm, color: Colors.grey700,
    textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: Spacing.sm,
  },
  vehicleRow: { flexDirection: 'row', gap: Spacing.sm, marginBottom: Spacing.lg },
  vehicleChip: {
    flex: 1, alignItems: 'center', paddingVertical: Spacing.md,
    borderRadius: Radius.md, borderWidth: 1.5, borderColor: Colors.grey200, backgroundColor: Colors.white,
  },
  vehicleChipSelected: { borderColor: Colors.black, backgroundColor: Colors.black },
  vehicleEmoji: { fontSize: 24, marginBottom: 4 },
  vehicleLabel: { fontFamily: FontFamily.medium, fontSize: FontSize.sm, color: Colors.grey600 },
  vehicleLabelSelected: { color: Colors.white },
  continueBtn: {
    backgroundColor: Colors.black, borderRadius: Radius.full,
    paddingVertical: Spacing.base, alignItems: 'center',
  },
  continueBtnText: { fontFamily: FontFamily.semiBold, fontSize: FontSize.base, color: Colors.white },
  locationMarker: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  accuracyRing: {
    position: 'absolute',
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: 'rgba(26, 115, 232, 0.15)',
    borderWidth: 1,
    borderColor: 'rgba(26, 115, 232, 0.3)',
  },
  userDot: {
    width: 16, height: 16, borderRadius: 8,
    backgroundColor: Colors.blue, borderWidth: 2.5, borderColor: Colors.white,
    shadowColor: Colors.blue, shadowOpacity: 0.4, shadowRadius: 4, shadowOffset: { width: 0, height: 0 },
    elevation: 4,
  },
});
