import React from 'react';
import { NavigationContainer } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';

import LoginScreen from '../screens/LoginScreen';
import HomeScreen from '../screens/HomeScreen';
import DestinationScreen from '../screens/DestinationScreen';
import RideOptionsScreen from '../screens/RideOptionsScreen';
import SearchingScreen from '../screens/SearchingScreen';
import ActiveRideScreen from '../screens/ActiveRideScreen';
import RideCompleteScreen from '../screens/RideCompleteScreen';

export type RootStackParamList = {
  Login: undefined;
  Home: undefined;
  Destination: undefined;
  RideOptions: undefined;
  Searching: undefined;
  ActiveRide: undefined;
  RideComplete: undefined;
};

const Stack = createNativeStackNavigator<RootStackParamList>();

const AppNavigator: React.FC = () => {
  return (
    <NavigationContainer>
      <Stack.Navigator
        initialRouteName="Login"
        screenOptions={{
          headerShown: false,
          animation: 'slide_from_right',
          contentStyle: { backgroundColor: '#FFFFFF' },
        }}
      >
        <Stack.Screen name="Login" component={LoginScreen} />
        <Stack.Screen name="Home" component={HomeScreen} />
        <Stack.Screen name="Destination" component={DestinationScreen} />
        <Stack.Screen name="RideOptions" component={RideOptionsScreen} />
        <Stack.Screen
          name="Searching"
          component={SearchingScreen}
          options={{ animation: 'slide_from_bottom', gestureEnabled: false }}
        />
        <Stack.Screen
          name="ActiveRide"
          component={ActiveRideScreen}
          options={{ gestureEnabled: false }}
        />
        <Stack.Screen
          name="RideComplete"
          component={RideCompleteScreen}
          options={{ animation: 'slide_from_bottom', gestureEnabled: false }}
        />
      </Stack.Navigator>
    </NavigationContainer>
  );
};

export default AppNavigator;
