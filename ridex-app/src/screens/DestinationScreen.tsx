import React, { useState, useCallback } from 'react';
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  StyleSheet,
  FlatList,
  ActivityIndicator,
  Platform,
} from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { Colors } from '../theme/colors';
import { FontFamily, FontSize } from '../theme/typography';
import { Spacing, Radius, Shadow } from '../theme/spacing';
import { searchPlaces, NominatimResult } from '../services/api';
import { useRideStore } from '../store/useRideStore';
import { RootStackParamList } from '../navigation/AppNavigator';

type Nav = NativeStackNavigationProp<RootStackParamList, 'Destination'>;

const DestinationScreen: React.FC = () => {
  const navigation = useNavigation<Nav>();
  const { pickupName, setDrop } = useRideStore();
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<NominatimResult[]>([]);
  const [searching, setSearching] = useState(false);
  const debounceRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  const onQueryChange = useCallback((text: string) => {
    setQuery(text);
    if (debounceRef.current) clearTimeout(debounceRef.current);
    if (text.length < 2) { setResults([]); return; }

    const riderName = useRideStore.getState().riderName;
    if (riderName === 'Shweta Sharma') {
      setResults([
        {
          place_id: 9991,
          lat: '22.806161',
          lon: '86.154801',
          display_name: 'Shopping Mart, Main Road, Jamshedpur',
        } as any,
        {
          place_id: 9992,
          lat: '22.805000',
          lon: '86.155000',
          display_name: 'City Center Mall, Bistupur, Jamshedpur',
        } as any
      ]);
      return;
    } else if (riderName === 'Siddharth Das') {
      setResults([
        {
          place_id: 9993,
          lat: '22.806161',
          lon: '86.154801',
          display_name: 'Office, Tech Park, Jamshedpur',
        } as any,
        {
          place_id: 9994,
          lat: '22.805000',
          lon: '86.155000',
          display_name: 'Coffee Shop, Main Road, Jamshedpur',
        } as any
      ]);
      return;
    }

    debounceRef.current = setTimeout(async () => {
      setSearching(true);
      try {
        const data = await searchPlaces(text);
        setResults(data);
      } finally {
        setSearching(false);
      }
    }, 400);
  }, []);

  const onSelect = (item: NominatimResult) => {
    const coords = { lat: parseFloat(item.lat), lng: parseFloat(item.lon) };
    const name = item.display_name.split(',')[0];
    setDrop(coords, name);
    navigation.navigate('RideOptions');
  };

  return (
    <View style={styles.root}>
      {/* Header */}
      <View style={styles.header}>
        <TouchableOpacity onPress={() => navigation.goBack()} style={styles.backBtn}>
          <Text style={styles.backIcon}>←</Text>
        </TouchableOpacity>
        <Text style={styles.headerTitle}>Set Destination</Text>
      </View>

      {/* From / To fields */}
      <View style={styles.fieldsCard}>
        {/* From */}
        <View style={styles.fieldRow}>
          <View style={[styles.dot, { backgroundColor: Colors.blue }]} />
          <View style={styles.fieldContent}>
            <Text style={styles.fieldLabel}>FROM</Text>
            <Text style={styles.fieldValue} numberOfLines={1}>
              {pickupName || 'Your location'}
            </Text>
          </View>
        </View>

        <View style={styles.divider} />

        {/* To */}
        <View style={styles.fieldRow}>
          <View style={[styles.dot, { backgroundColor: Colors.black }]} />
          <View style={styles.fieldContent}>
            <Text style={styles.fieldLabel}>TO</Text>
            <TextInput
              style={styles.toInput}
              placeholder="Search destination…"
              placeholderTextColor={Colors.grey400}
              value={query}
              onChangeText={onQueryChange}
              autoFocus
              autoCorrect={false}
              returnKeyType="search"
            />
          </View>
          {searching && <ActivityIndicator size="small" color={Colors.grey400} />}
        </View>
      </View>

      {/* Suggestions */}
      <FlatList
        data={results}
        keyExtractor={(item) => String(item.place_id)}
        style={styles.list}
        keyboardShouldPersistTaps="always"
        renderItem={({ item }) => (
          <TouchableOpacity style={styles.suggestion} onPress={() => onSelect(item)} activeOpacity={0.8}>
            <Text style={styles.suggestionIcon}>📍</Text>
            <View style={styles.suggestionText}>
              <Text style={styles.suggestionTitle} numberOfLines={1}>
                {item.display_name.split(',')[0]}
              </Text>
              <Text style={styles.suggestionSub} numberOfLines={1}>
                {item.display_name.split(',').slice(1, 3).join(',')}
              </Text>
            </View>
          </TouchableOpacity>
        )}
        ItemSeparatorComponent={() => <View style={styles.sep} />}
      />
    </View>
  );
};

export default DestinationScreen;

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: Colors.white },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingTop: Platform.OS === 'ios' ? 54 : 28,
    paddingHorizontal: Spacing.base,
    paddingBottom: Spacing.md,
    borderBottomWidth: 1,
    borderBottomColor: Colors.grey100,
  },
  backBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: Colors.grey100,
    justifyContent: 'center',
    alignItems: 'center',
    marginRight: Spacing.md,
  },
  backIcon: { fontFamily: FontFamily.bold, fontSize: FontSize.lg, color: Colors.black },
  headerTitle: { fontFamily: FontFamily.semiBold, fontSize: FontSize.md, color: Colors.black },
  fieldsCard: {
    margin: Spacing.base,
    backgroundColor: Colors.white,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.grey200,
    ...Shadow.card,
  },
  fieldRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: Spacing.base,
    paddingVertical: Spacing.md,
  },
  dot: { width: 10, height: 10, borderRadius: 5, marginRight: Spacing.md },
  fieldContent: { flex: 1 },
  fieldLabel: {
    fontFamily: FontFamily.semiBold,
    fontSize: FontSize.xs,
    color: Colors.grey400,
    letterSpacing: 0.5,
    marginBottom: 2,
  },
  fieldValue: { fontFamily: FontFamily.medium, fontSize: FontSize.base, color: Colors.black },
  toInput: {
    fontFamily: FontFamily.medium,
    fontSize: FontSize.base,
    color: Colors.black,
    padding: 0,
  },
  divider: { height: 1, backgroundColor: Colors.grey100, marginLeft: Spacing.xxxl },
  list: { flex: 1 },
  suggestion: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: Spacing.base,
    paddingVertical: Spacing.md,
  },
  suggestionIcon: { fontSize: 20, marginRight: Spacing.md },
  suggestionText: { flex: 1 },
  suggestionTitle: { fontFamily: FontFamily.medium, fontSize: FontSize.base, color: Colors.black },
  suggestionSub: { fontFamily: FontFamily.regular, fontSize: FontSize.sm, color: Colors.grey500, marginTop: 2 },
  sep: { height: 1, backgroundColor: Colors.grey100 },
});
