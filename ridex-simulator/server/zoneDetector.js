// Given lat/lng, returns zone_id string or "unknown"
// Uses Haversine formula to check distance from zone center

function haversineKm(lat1, lng1, lat2, lng2) {
  const R = 6371
  const dLat = (lat2 - lat1) * Math.PI / 180
  const dLng = (lng2 - lng1) * Math.PI / 180
  const a = Math.sin(dLat/2)**2 +
            Math.cos(lat1 * Math.PI/180) *
            Math.cos(lat2 * Math.PI/180) *
            Math.sin(dLng/2)**2
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a))
}

function detectZone(lat, lng, zones) {
  for (const [zoneId, zone] of Object.entries(zones)) {
    const [centerLng, centerLat] = zone.center
    const dist = haversineKm(lat, lng, centerLat, centerLng)
    if (dist <= zone.radiusKm) return zoneId
  }
  return 'unknown'
}

module.exports = { detectZone }
