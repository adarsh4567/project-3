import React from 'react';
import { View, Text, TouchableOpacity, StyleSheet } from 'react-native';
import { Colors } from '../theme/colors';
import { FontFamily, FontSize } from '../theme/typography';
import { Spacing, Radius, Shadow } from '../theme/spacing';

export type RideType = 'direct' | 'shared';

interface Props {
  type: RideType;
  price: number;
  baseFare: number;
  surge: number;
  etaMins: number;
  label: string;
  sublabel: string;
  isSelected: boolean;
  onSelect: () => void;
  badge?: string;
  savingsPct?: number; // for shared: show "Save X%" green badge instead of surge
}

const VEHICLE_ICONS: Record<RideType, string> = {
  direct: '🚗',
  shared: '🚙',
};

const RideOptionCard: React.FC<Props> = ({
  type,
  price,
  baseFare,
  surge,
  etaMins,
  label,
  sublabel,
  isSelected,
  onSelect,
  badge,
  savingsPct,
}) => {
  // Surge only shown for direct rides, not shared (shared already has built-in discount)
  const hasSurge = surge > 1.0 && type === 'direct';
  const hasSavings = savingsPct !== undefined && savingsPct > 0;

  return (
    <TouchableOpacity
      activeOpacity={0.8}
      onPress={onSelect}
      style={[styles.card, isSelected && styles.selected]}
    >
      <View style={styles.iconWrap}>
        <Text style={styles.icon}>{VEHICLE_ICONS[type]}</Text>
      </View>

      <View style={styles.info}>
        {/* Top row: label + price */}
        <View style={styles.row}>
          <View style={styles.labelWrap}>
            <Text style={styles.label}>{label}</Text>
            {hasSurge && (
              <View style={styles.surgeChip}>
                <Text style={styles.surgeChipText}>⚡ {surge.toFixed(1)}x surge</Text>
              </View>
            )}
            {hasSavings && (
              <View style={styles.savingsChip}>
                <Text style={styles.savingsChipText}>💰 Save {savingsPct}%</Text>
              </View>
            )}
          </View>
          <View style={styles.priceBlock}>
            <Text style={[styles.price, hasSurge && styles.surgePrice]}>₹{Math.round(price)}</Text>
            {hasSurge && (
              <Text style={styles.strikePrice}>₹{Math.round(baseFare)}</Text>
            )}
          </View>
        </View>

        {/* Sub row: sublabel + ETA */}
        <View style={styles.row}>
          <Text style={styles.sublabel}>{sublabel}</Text>
          <Text style={styles.eta}>{Math.round(etaMins)} min away</Text>
        </View>

        {/* Surge reason — only for direct rides */}
        {hasSurge && (
          <View style={styles.surgeReason}>
            <Text style={styles.surgeReasonText}>
              🔥 High demand in your area — surge pricing applied
            </Text>
          </View>
        )}

        {/* Virtual stop walk badge for shared */}
        {badge ? (
          <View style={styles.badge}>
            <Text style={styles.badgeText}>🚶 {badge}</Text>
          </View>
        ) : null}
      </View>
    </TouchableOpacity>
  );
};

export default RideOptionCard;

const styles = StyleSheet.create({
  card: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    backgroundColor: Colors.white,
    borderRadius: Radius.md,
    borderWidth: 1.5,
    borderColor: Colors.grey200,
    paddingHorizontal: Spacing.base,
    paddingVertical: Spacing.md,
    marginBottom: Spacing.sm,
    ...Shadow.card,
  },
  selected: {
    borderColor: Colors.black,
    backgroundColor: Colors.grey50,
  },
  iconWrap: {
    width: 48,
    height: 48,
    borderRadius: Radius.full,
    backgroundColor: Colors.grey100,
    justifyContent: 'center',
    alignItems: 'center',
    marginRight: Spacing.md,
    marginTop: 2,
  },
  icon: { fontSize: 24 },
  info: { flex: 1 },
  row: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
  },
  labelWrap: {
    flex: 1,
    flexDirection: 'column',
    gap: 4,
  },
  label: {
    fontFamily: FontFamily.semiBold,
    fontSize: FontSize.base,
    color: Colors.black,
  },
  savingsChip: {
    alignSelf: 'flex-start',
    backgroundColor: '#E8F5E9',
    borderRadius: Radius.full,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  savingsChipText: {
    fontFamily: FontFamily.semiBold,
    fontSize: 11,
    color: '#2E7D32',
  },
  surgeChip: {
    alignSelf: 'flex-start',
    backgroundColor: Colors.surgeBg,
    borderRadius: Radius.full,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  surgeChipText: {
    fontFamily: FontFamily.semiBold,
    fontSize: 11,
    color: Colors.surgeOrange,
  },
  sublabel: {
    fontFamily: FontFamily.regular,
    fontSize: FontSize.sm,
    color: Colors.grey500,
    marginTop: 4,
    flex: 1,
  },
  priceBlock: {
    alignItems: 'flex-end',
    marginLeft: Spacing.sm,
  },
  price: {
    fontFamily: FontFamily.bold,
    fontSize: FontSize.md,
    color: Colors.black,
  },
  surgePrice: {
    color: Colors.surgeOrange,
  },
  strikePrice: {
    fontFamily: FontFamily.regular,
    fontSize: FontSize.xs,
    color: Colors.grey400,
    textDecorationLine: 'line-through',
  },
  eta: {
    fontFamily: FontFamily.regular,
    fontSize: FontSize.sm,
    color: Colors.grey500,
    marginTop: 4,
  },
  surgeReason: {
    marginTop: Spacing.xs,
    backgroundColor: Colors.surgeBg,
    borderRadius: Radius.sm,
    paddingHorizontal: Spacing.sm,
    paddingVertical: 4,
  },
  surgeReasonText: {
    fontFamily: FontFamily.regular,
    fontSize: 11,
    color: Colors.surgeOrange,
  },
  badge: {
    marginTop: Spacing.xs,
    alignSelf: 'flex-start',
    backgroundColor: Colors.grey100,
    borderRadius: Radius.full,
    paddingHorizontal: Spacing.sm,
    paddingVertical: 2,
  },
  badgeText: {
    fontFamily: FontFamily.medium,
    fontSize: FontSize.xs,
    color: Colors.grey700,
  },
});
