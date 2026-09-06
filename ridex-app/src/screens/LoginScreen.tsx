import React, { useState } from 'react';
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  StyleSheet,
  KeyboardAvoidingView,
  Platform,
  ActivityIndicator,
  Alert,
} from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { Colors } from '../theme/colors';
import { FontFamily, FontSize } from '../theme/typography';
import { Spacing, Radius } from '../theme/spacing';
import { getRiderByName } from '../services/api';
import { useRideStore } from '../store/useRideStore';
import { RideWS } from '../services/websocket';
import { RootStackParamList } from '../navigation/AppNavigator';

type Nav = NativeStackNavigationProp<RootStackParamList, 'Login'>;

const LoginScreen: React.FC = () => {
  const navigation = useNavigation<Nav>();
  const setRider = useRideStore((s) => s.setRider);
  const [name, setName] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const handleLogin = async () => {
    const trimmed = name.trim();
    if (!trimmed) {
      setError('Please enter your name');
      return;
    }
    setError('');
    setLoading(true);
    try {
      const rider = await getRiderByName(trimmed);
      setRider(rider.rider_id, rider.name);
      // Connect WebSocket immediately after login
      RideWS.connect(rider.rider_id);
      navigation.replace('Home');
    } catch (e: any) {
      if (e?.response?.status === 404) {
        setError('Rider not found. Check your exact name.');
      } else {
        setError('Connection error. Make sure services are running.');
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <KeyboardAvoidingView
      style={styles.root}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <View style={styles.container}>
        {/* Logo */}
        <View style={styles.logoWrap}>
          <Text style={styles.logo}>RideX</Text>
          <Text style={styles.tagline}>Your city, your ride.</Text>
        </View>

        {/* Form */}
        <View style={styles.card}>
          <Text style={styles.heading}>Welcome back</Text>
          <Text style={styles.subheading}>Enter the name on your account to continue</Text>

          <View style={[styles.inputWrap, error ? styles.inputError : null]}>
            <Text style={styles.inputIcon}>👤</Text>
            <TextInput
              style={styles.input}
              placeholder="e.g. Shweta Sharma"
              placeholderTextColor={Colors.grey400}
              value={name}
              onChangeText={(t) => { setName(t); setError(''); }}
              autoCapitalize="words"
              autoCorrect={false}
              returnKeyType="done"
              onSubmitEditing={handleLogin}
            />
          </View>

          {error ? <Text style={styles.errorText}>{error}</Text> : null}

          <TouchableOpacity
            style={[styles.btn, loading && styles.btnDisabled]}
            onPress={handleLogin}
            activeOpacity={0.85}
            disabled={loading}
          >
            {loading ? (
              <ActivityIndicator color={Colors.white} />
            ) : (
              <Text style={styles.btnText}>Continue</Text>
            )}
          </TouchableOpacity>
        </View>

        {/* Test hint */}
        <View style={styles.hint}>
          <Text style={styles.hintText}>Test accounts: Shweta Sharma · Siddharth Das</Text>
        </View>
      </View>
    </KeyboardAvoidingView>
  );
};

export default LoginScreen;

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: Colors.white },
  container: {
    flex: 1,
    paddingHorizontal: Spacing.xl,
    justifyContent: 'center',
  },
  logoWrap: { alignItems: 'center', marginBottom: Spacing.xxxl },
  logo: {
    fontFamily: FontFamily.bold,
    fontSize: 42,
    color: Colors.black,
    letterSpacing: -1,
  },
  tagline: {
    fontFamily: FontFamily.regular,
    fontSize: FontSize.base,
    color: Colors.grey500,
    marginTop: Spacing.xs,
  },
  card: {
    backgroundColor: Colors.grey50,
    borderRadius: 24,
    padding: Spacing.xl,
    marginBottom: Spacing.lg,
  },
  heading: {
    fontFamily: FontFamily.bold,
    fontSize: FontSize.xl,
    color: Colors.black,
    marginBottom: Spacing.xs,
  },
  subheading: {
    fontFamily: FontFamily.regular,
    fontSize: FontSize.sm,
    color: Colors.grey500,
    marginBottom: Spacing.lg,
    lineHeight: 20,
  },
  inputWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1.5,
    borderColor: Colors.grey200,
    borderRadius: Radius.md,
    backgroundColor: Colors.white,
    paddingHorizontal: Spacing.md,
    marginBottom: Spacing.sm,
  },
  inputError: { borderColor: Colors.red },
  inputIcon: { fontSize: 18, marginRight: Spacing.sm },
  input: {
    flex: 1,
    fontFamily: FontFamily.regular,
    fontSize: FontSize.base,
    color: Colors.black,
    paddingVertical: Spacing.md,
  },
  errorText: {
    fontFamily: FontFamily.regular,
    fontSize: FontSize.sm,
    color: Colors.red,
    marginBottom: Spacing.sm,
  },
  btn: {
    backgroundColor: Colors.black,
    borderRadius: Radius.full,
    paddingVertical: Spacing.base,
    alignItems: 'center',
    marginTop: Spacing.sm,
  },
  btnDisabled: { opacity: 0.5 },
  btnText: {
    fontFamily: FontFamily.semiBold,
    fontSize: FontSize.base,
    color: Colors.white,
  },
  hint: { alignItems: 'center' },
  hintText: {
    fontFamily: FontFamily.regular,
    fontSize: FontSize.xs,
    color: Colors.grey400,
  },
});
