import React, { useEffect, useRef, useState } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  Modal,
  Animated,
} from 'react-native';
import { Colors } from '../theme/colors';
import { FontFamily, FontSize } from '../theme/typography';
import { Spacing, Radius, Shadow } from '../theme/spacing';

interface Props {
  visible: boolean;
  fare: number;
  withRider: string;
  walkDistanceM?: number;
  onAccept: () => void;
  onDecline: () => void;
}

const AUTO_ACCEPT_SECS = 10;

const SharedOfferModal: React.FC<Props> = ({
  visible,
  fare,
  withRider,
  walkDistanceM,
  onAccept,
  onDecline,
}) => {
  const [countdown, setCountdown] = useState(AUTO_ACCEPT_SECS);
  const slideAnim = useRef(new Animated.Value(300)).current;

  useEffect(() => {
    if (visible) {
      setCountdown(AUTO_ACCEPT_SECS);
      Animated.spring(slideAnim, {
        toValue: 0,
        useNativeDriver: true,
        tension: 65,
        friction: 9,
      }).start();

      const interval = setInterval(() => {
        setCountdown((c) => {
          if (c <= 1) {
            clearInterval(interval);
            onAccept(); // auto-accept
            return 0;
          }
          return c - 1;
        });
      }, 1000);

      return () => clearInterval(interval);
    } else {
      Animated.spring(slideAnim, { toValue: 300, useNativeDriver: true }).start();
    }
  }, [visible]);

  return (
    <Modal transparent visible={visible} animationType="fade">
      <View style={styles.overlay}>
        <Animated.View style={[styles.sheet, { transform: [{ translateY: slideAnim }] }]}>
          {/* Handle */}
          <View style={styles.handle} />

          {/* Header */}
          <Text style={styles.emoji}>🎉</Text>
          <Text style={styles.title}>Co-rider Found!</Text>
          <Text style={styles.subtitle}>
            Share your ride and save 30%
          </Text>

          {/* Fare */}
          <View style={styles.fareBox}>
            <Text style={styles.fareLabel}>Your fare</Text>
            <Text style={styles.fareValue}>₹{fare.toFixed(0)}</Text>
            <View style={styles.discountBadge}>
              <Text style={styles.discountText}>30% off</Text>
            </View>
          </View>

          {/* Walk info */}
          {walkDistanceM ? (
            <Text style={styles.walkInfo}>
              🚶 Walk ~{Math.round(walkDistanceM)}m to shared pickup stop
            </Text>
          ) : null}

          {/* Countdown */}
          <Text style={styles.countdown}>
            Auto-accepting in {countdown}s…
          </Text>

          {/* Actions */}
          <TouchableOpacity style={styles.acceptBtn} onPress={onAccept} activeOpacity={0.85}>
            <Text style={styles.acceptText}>Accept Shared Ride</Text>
          </TouchableOpacity>

          <TouchableOpacity style={styles.declineBtn} onPress={onDecline} activeOpacity={0.85}>
            <Text style={styles.declineText}>Decline</Text>
          </TouchableOpacity>
        </Animated.View>
      </View>
    </Modal>
  );
};

export default SharedOfferModal;

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: Colors.overlay,
    justifyContent: 'flex-end',
  },
  sheet: {
    backgroundColor: Colors.white,
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    paddingHorizontal: Spacing.xl,
    paddingTop: Spacing.md,
    paddingBottom: Spacing.xxxl,
    alignItems: 'center',
    ...Shadow.sheet,
  },
  handle: {
    width: 40,
    height: 4,
    borderRadius: Radius.full,
    backgroundColor: Colors.grey300,
    marginBottom: Spacing.lg,
  },
  emoji: { fontSize: 40, marginBottom: Spacing.sm },
  title: {
    fontFamily: FontFamily.bold,
    fontSize: FontSize.xl,
    color: Colors.black,
    marginBottom: Spacing.xs,
  },
  subtitle: {
    fontFamily: FontFamily.regular,
    fontSize: FontSize.base,
    color: Colors.grey500,
    marginBottom: Spacing.lg,
  },
  fareBox: {
    alignItems: 'center',
    backgroundColor: Colors.grey50,
    borderRadius: Radius.lg,
    paddingVertical: Spacing.lg,
    paddingHorizontal: Spacing.xxl,
    marginBottom: Spacing.md,
    width: '100%',
  },
  fareLabel: {
    fontFamily: FontFamily.regular,
    fontSize: FontSize.sm,
    color: Colors.grey500,
  },
  fareValue: {
    fontFamily: FontFamily.bold,
    fontSize: FontSize.xxxl,
    color: Colors.black,
    marginVertical: Spacing.xs,
  },
  discountBadge: {
    backgroundColor: Colors.green,
    borderRadius: Radius.full,
    paddingHorizontal: Spacing.md,
    paddingVertical: 3,
  },
  discountText: {
    fontFamily: FontFamily.semiBold,
    fontSize: FontSize.xs,
    color: Colors.white,
  },
  walkInfo: {
    fontFamily: FontFamily.regular,
    fontSize: FontSize.sm,
    color: Colors.grey600,
    marginBottom: Spacing.sm,
    textAlign: 'center',
  },
  countdown: {
    fontFamily: FontFamily.regular,
    fontSize: FontSize.sm,
    color: Colors.grey400,
    marginBottom: Spacing.lg,
  },
  acceptBtn: {
    backgroundColor: Colors.black,
    borderRadius: Radius.full,
    paddingVertical: Spacing.base,
    width: '100%',
    alignItems: 'center',
    marginBottom: Spacing.md,
  },
  acceptText: {
    fontFamily: FontFamily.semiBold,
    fontSize: FontSize.base,
    color: Colors.white,
  },
  declineBtn: {
    borderRadius: Radius.full,
    paddingVertical: Spacing.md,
    width: '100%',
    alignItems: 'center',
    borderWidth: 1.5,
    borderColor: Colors.grey200,
  },
  declineText: {
    fontFamily: FontFamily.medium,
    fontSize: FontSize.base,
    color: Colors.grey600,
  },
});
