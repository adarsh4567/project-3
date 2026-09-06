import React from 'react';
import { StyleSheet } from 'react-native';
import { Map, Camera, type CameraRef } from '@maplibre/maplibre-react-native';

export const STYLE_URL = 'https://basemaps.cartocdn.com/gl/positron-gl-style/style.json';

// Jamshedpur center [lng, lat]
export const JAMSHEDPUR_CENTER: [number, number] = [86.2029, 22.8046];
export const JAMSHEDPUR_ZOOM = 12;

interface Props {
  style?: object;
  children?: React.ReactNode;
  cameraRef?: React.RefObject<CameraRef | null>;
}

const MapLibreView: React.FC<Props> = ({ style, children, cameraRef }) => {
  return (
    <Map
      style={[styles.map, style]}
      mapStyle={STYLE_URL}
      logo={false}
      attribution={false}
    >
      <Camera
        ref={cameraRef}
        initialViewState={{ center: JAMSHEDPUR_CENTER, zoom: JAMSHEDPUR_ZOOM }}
      />
      {children}
    </Map>
  );
};

export default MapLibreView;

const styles = StyleSheet.create({
  map: { flex: 1 },
});
