import React, { useEffect } from 'react';
import { StatusBar } from 'expo-status-bar';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { StyleSheet } from 'react-native';
import AppNavigator from './src/navigation/AppNavigator';
import { restoreRiderSession } from './src/store/useRideStore';
import { RideWS } from './src/services/websocket';

export default function App() {
  useEffect(() => {
    // Restore saved rider session on app launch
    restoreRiderSession().then((rider) => {
      if (rider) {
        RideWS.connect(rider.id);
      }
    });
    return () => {
      RideWS.disconnect();
    };
  }, []);

  return (
    <GestureHandlerRootView style={styles.root}>
      <StatusBar style="dark" />
      <AppNavigator />
    </GestureHandlerRootView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
});
