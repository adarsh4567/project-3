import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { Colors } from '../theme/colors';
import { FontFamily, FontSize } from '../theme/typography';
import { Spacing, Radius, Shadow } from '../theme/spacing';

interface Props {
  driverId: string;
  distanceKm: number;
  durationMins: number;
  progress: number; // 0..1
  pickupName: string;
  dropName: string;
}

const DriverInfoCard: React.FC<Props> = ({
  driverId,
  distanceKm,
  durationMins,
  progress,
  pickupName,
  dropName,
}) => {
  const pct = Math.min(Math.round(progress * 100), 100);

  return (
    <View style={styles.card}>
      {/* Driver row */}
      <View style={styles.driverRow}>
        <View style={styles.avatar}>
          <Text style={styles.avatarText}>
            {driverId.charAt(driverId.length - 1).toUpperCase()}
          </Text>
        </View>
        <View style={styles.driverInfo}>
          <Text style={styles.driverName} numberOfLines={1}>
            {driverId.replace(/_/g, ' ')}
          </Text>
          <Text style={styles.vehicleLabel}>Bike Mode: RTR 160 4v</Text>
        </View>
        <View style={styles.ratingBadge}>
          <Text style={styles.ratingText}>⭐ 4.9</Text>
        </View>
      </View>

      {/* Progress bar */}
      <View style={styles.progressSection}>
        <View style={styles.progressLabelRow}>
          <Text style={styles.progressLabel}>Trip Progress</Text>
          <Text style={styles.progressPct}>{pct}%</Text>
        </View>
        <View style={styles.progressBg}>
          <View style={[styles.progressFill, { width: `${pct}%` }]} />
        </View>
      </View>

      {/* Stats */}
      <View style={styles.stats}>
        <View style={styles.statBox}>
          <Text style={styles.statValue}>{distanceKm.toFixed(1)} km</Text>
          <Text style={styles.statLabel}>Distance</Text>
        </View>
        <View style={styles.statDivider} />
        <View style={styles.statBox}>
          <Text style={styles.statValue}>{Math.round(durationMins)} min</Text>
          <Text style={styles.statLabel}>Time</Text>
        </View>
      </View>

      {/* Destination */}
      <View style={styles.destRow}>
        <Text style={styles.destLabel}>Destination</Text>
        <View style={styles.destRoute}>
          <Text style={styles.destPoint} numberOfLines={1}>
            📍 {pickupName}
          </Text>
          <Text style={styles.destArrow}> → </Text>
          <Text style={styles.destPoint} numberOfLines={1}>
            🏁 {dropName}
          </Text>
        </View>
      </View>
    </View>
  );
};

export default DriverInfoCard;

const styles = StyleSheet.create({
  card: {
    backgroundColor: Colors.white,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    paddingHorizontal: Spacing.base,
    paddingTop: Spacing.base,
    paddingBottom: Spacing.xl,
    ...Shadow.sheet,
  },
  driverRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: Spacing.md,
  },
  avatar: {
    width: 44,
    height: 44,
    borderRadius: Radius.full,
    backgroundColor: Colors.grey200,
    justifyContent: 'center',
    alignItems: 'center',
    marginRight: Spacing.md,
  },
  avatarText: {
    fontFamily: FontFamily.bold,
    fontSize: FontSize.md,
    color: Colors.grey700,
  },
  driverInfo: { flex: 1 },
  driverName: {
    fontFamily: FontFamily.semiBold,
    fontSize: FontSize.base,
    color: Colors.black,
    textTransform: 'capitalize',
  },
  vehicleLabel: {
    fontFamily: FontFamily.regular,
    fontSize: FontSize.sm,
    color: Colors.grey500,
    marginTop: 2,
  },
  ratingBadge: {
    backgroundColor: Colors.grey100,
    borderRadius: Radius.sm,
    paddingHorizontal: Spacing.sm,
    paddingVertical: Spacing.xs,
  },
  ratingText: {
    fontFamily: FontFamily.medium,
    fontSize: FontSize.sm,
    color: Colors.black,
  },
  progressSection: { marginBottom: Spacing.md },
  progressLabelRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginBottom: Spacing.xs,
  },
  progressLabel: {
    fontFamily: FontFamily.medium,
    fontSize: FontSize.sm,
    color: Colors.grey600,
  },
  progressPct: {
    fontFamily: FontFamily.semiBold,
    fontSize: FontSize.sm,
    color: Colors.black,
  },
  progressBg: {
    height: 6,
    backgroundColor: Colors.grey200,
    borderRadius: Radius.full,
    overflow: 'hidden',
  },
  progressFill: {
    height: '100%',
    backgroundColor: Colors.black,
    borderRadius: Radius.full,
  },
  stats: {
    flexDirection: 'row',
    borderRadius: Radius.md,
    borderWidth: 1,
    borderColor: Colors.grey200,
    overflow: 'hidden',
    marginBottom: Spacing.md,
  },
  statBox: {
    flex: 1,
    alignItems: 'center',
    paddingVertical: Spacing.md,
  },
  statDivider: {
    width: 1,
    backgroundColor: Colors.grey200,
  },
  statValue: {
    fontFamily: FontFamily.bold,
    fontSize: FontSize.xl,
    color: Colors.black,
  },
  statLabel: {
    fontFamily: FontFamily.regular,
    fontSize: FontSize.sm,
    color: Colors.grey500,
    marginTop: 2,
  },
  destRow: {},
  destLabel: {
    fontFamily: FontFamily.semiBold,
    fontSize: FontSize.sm,
    color: Colors.grey600,
    marginBottom: Spacing.xs,
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  destRoute: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
  },
  destPoint: {
    fontFamily: FontFamily.medium,
    fontSize: FontSize.sm,
    color: Colors.black,
    flex: 1,
  },
  destArrow: {
    fontFamily: FontFamily.regular,
    fontSize: FontSize.sm,
    color: Colors.grey400,
    marginHorizontal: 2,
  },
});
