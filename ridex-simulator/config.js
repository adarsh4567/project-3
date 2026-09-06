const config = {
  NUM_DRIVERS: 15,
  TICK_INTERVAL_MS: 1000,        // broadcast every 1 second
  STEPS_PER_TICK: 2,             // how many polyline points to advance per tick
  OSRM_BASE: 'http://router.project-osrm.org',
  ZONE_STATS_INTERVAL_MS: 30000, // aggregate zone stats every 30s
  TRIP_DURATION_STEPS: 40,       // ticks before driver completes a trip
  OFFLINE_PROBABILITY: 0.10,     // 10% chance driver goes offline after trip
  OFFLINE_RECOVERY_TICKS: 5,     // ticks before offline driver comes back

  // Auto-accept disabled: all ride requests require manual operator interaction in dashboard
  AUTO_ACCEPT_ENABLED: false,

  // Shweta Sharma's test location (Sonari area)
  SHWETA_PICKUP: { lat: 22.807098, lng: 86.150678 },

  // Jamshedpur bounding box
  BOUNDS: {
    minLng: 86.12, maxLng: 86.27,
    minLat: 22.76, maxLat: 22.87
  },

  // Road-side anchor points — verified on real Jamshedpur roads
  // Sonari/Telco area points added near Shweta's pickup for higher driver density
  LANDMARKS: [
    // === Shweta area (Sonari/Telco) — HIGH DENSITY ===
    { name: 'sonari_main_rd',      lng: 86.150678, lat: 22.807098 }, // Shweta exact pickup
    { name: 'sonari_rd_north',     lng: 86.1510,   lat: 22.8085 },
    { name: 'sonari_rd_south',     lng: 86.1500,   lat: 22.8055 },
    { name: 'sonari_rd_east',      lng: 86.1540,   lat: 22.8068 },
    { name: 'telco_gate2',         lng: 86.1520,   lat: 22.8090 },
    { name: 'sonari_airport_road', lng: 86.1681,   lat: 22.8513 },
    // === City-wide landmarks ===
    { name: 'bistupur_main',       lng: 86.2029, lat: 22.8046 },
    { name: 'bistupur_golmarket',  lng: 86.2010, lat: 22.8065 },
    { name: 'sakchi_market',       lng: 86.1944, lat: 22.7954 },
    { name: 'sakchi_chowk',        lng: 86.1960, lat: 22.7970 },
    { name: 'telco_gate1',         lng: 86.1731, lat: 22.8213 },
    { name: 'telco_colony',        lng: 86.1750, lat: 22.8240 },
    { name: 'kadma_main',          lng: 86.2278, lat: 22.8167 },
    { name: 'kadma_bazar',         lng: 86.2300, lat: 22.8190 },
    { name: 'golmuri_chowk',       lng: 86.1854, lat: 22.8087 },
    { name: 'jugsalai_bazar',      lng: 86.2096, lat: 22.7819 },
    { name: 'baridih_colony',      lng: 86.1573, lat: 22.8341 },
    { name: 'mango_chowk',         lng: 86.2481, lat: 22.8421 },
    { name: 'adityapur_main',      lng: 86.1289, lat: 22.7866 }
  ],

  // Zones for supply/demand aggregation and map heatmap
  ZONES: {
    bistupur: { center: [86.2029, 22.8046], radiusKm: 1.0,  displayName: 'Bistupur' },
    sakchi:   { center: [86.1944, 22.7954], radiusKm: 0.9,  displayName: 'Sakchi' },
    telco:    { center: [86.1731, 22.8213], radiusKm: 1.1,  displayName: 'Telco Colony' },
    kadma:    { center: [86.2278, 22.8167], radiusKm: 0.9,  displayName: 'Kadma' },
    golmuri:  { center: [86.1854, 22.8087], radiusKm: 0.8,  displayName: 'Golmuri' },
    jugsalai: { center: [86.2096, 22.7819], radiusKm: 0.8,  displayName: 'Jugsalai' },
    mango:    { center: [86.2481, 22.8421], radiusKm: 1.0,  displayName: 'Mango' },
    sonari:   { center: [86.1681, 22.8513], radiusKm: 0.9,  displayName: 'Sonari' }
  }
}

module.exports = config;
