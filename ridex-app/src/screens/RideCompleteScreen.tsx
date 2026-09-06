import React, { useState } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  Platform,
  Animated,
} from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { Colors } from '../theme/colors';
import { FontFamily, FontSize } from '../theme/typography';
import { Spacing, Radius, Shadow } from '../theme/spacing';
import { useRideStore } from '../store/useRideStore';
import { RootStackParamList } from '../navigation/AppNavigator';

type Nav = NativeStackNavigationProp<RootStackParamList, 'RideComplete'>;

const RideCompleteScreen: React.FC = () => {
  const navigation = useNavigation<Nav>();
  const { match, estimate, resetRide } = useRideStore();
  const [rating, setRating] = useState(0);

  const fare = match?.fare ?? estimate?.direct.price ?? 0;

  const handleHome = () => {
    resetRide();
    navigation.replace('Home');
  };

  return (
    <View style={styles.root}>
      {/* Check circle */}
      <View style={styles.checkCircle}>
        <Text style={styles.checkIcon}>✓</Text>
      </View>

      <Text style={styles.title}>Ride Complete!</Text>
      <Text style={styles.fareText}>₹{fare.toFixed(0)} paid</Text>
      <Text style={styles.thanks}>Thank you for riding with RideX 🙌</Text>

      {/* Star rating */}
      <View style={styles.starsSection}>
        <Text style={styles.rateLabel}>Rate your experience</Text>
        <View style={styles.starsRow}>
          {[1, 2, 3, 4, 5].map((star) => (
            <TouchableOpacity key={star} onPress={() => setRating(star)} activeOpacity={0.8}>
              <Text style={[styles.star, rating >= star && styles.starFilled]}>
                {rating >= star ? '★' : '☆'}
              </Text>
            </TouchableOpacity>
          ))}
        </View>
      </View>

      <TouchableOpacity style={styles.homeBtn} onPress={handleHome} activeOpacity={0.85}>
        <Text style={styles.homeBtnText}>Back to Home</Text>
      </TouchableOpacity>
    </View>
  );
};

export default RideCompleteScreen;

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: Colors.black,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: Spacing.xl,
    paddingBottom: Platform.OS === 'ios' ? Spacing.xxxl : Spacing.xl,
  },
  checkCircle: {
    width: 96,
    height: 96,
    borderRadius: 48,
    backgroundColor: Colors.green,
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: Spacing.xl,
  },
  checkIcon: {
    fontSize: 48,
    color: Colors.white,
    fontFamily: FontFamily.bold,
    lineHeight: 56,
  },
  title: {
    fontFamily: FontFamily.bold,
    fontSize: FontSize.xxl,
    color: Colors.white,
    marginBottom: Spacing.sm,
  },
  fareText: {
    fontFamily: FontFamily.bold,
    fontSize: FontSize.xl,
    color: Colors.grey300,
    marginBottom: Spacing.sm,
  },
  thanks: {
    fontFamily: FontFamily.regular,
    fontSize: FontSize.base,
    color: Colors.grey500,
    textAlign: 'center',
    marginBottom: Spacing.xxl,
    lineHeight: 24,
  },
  starsSection: {
    alignItems: 'center',
    marginBottom: Spacing.xxxl,
  },
  rateLabel: {
    fontFamily: FontFamily.medium,
    fontSize: FontSize.sm,
    color: Colors.grey400,
    marginBottom: Spacing.md,
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  starsRow: {
    flexDirection: 'row',
    gap: Spacing.sm,
  },
  star: {
    fontSize: 36,
    color: Colors.grey600,
  },
  starFilled: {
    color: Colors.amber,
  },
  homeBtn: {
    backgroundColor: Colors.white,
    borderRadius: Radius.full,
    paddingVertical: Spacing.base,
    paddingHorizontal: Spacing.xxl,
    width: '100%',
    alignItems: 'center',
  },
  homeBtnText: {
    fontFamily: FontFamily.semiBold,
    fontSize: FontSize.base,
    color: Colors.black,
  },
});
