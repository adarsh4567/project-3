const fetch = (...args) => import('node-fetch').then(({default: fetch}) => fetch(...args));
const config = require('../config');
const fs = require('fs');
const path = require('path');

const CACHE_FILE = path.join(__dirname, 'routes_cache.json');

// In-memory cache for fetched routes
// Key: "startLng,startLat|endLng,endLat", Value: Array of [lng, lat]
const routeCache = new Map();

// Try loading existing cache from disk
if (fs.existsSync(CACHE_FILE)) {
  try {
    const raw = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8'));
    for (const [k, v] of Object.entries(raw)) {
      routeCache.set(k, v);
    }
    console.log(`Loaded ${routeCache.size} routes from local disk cache (${CACHE_FILE})`);
  } catch (e) {
    console.warn("Could not parse routes_cache.json, will refetch.");
  }
}

async function getRoute(startLandmark, endLandmark, retries = 3) {
  const cacheKey = `${startLandmark.lng},${startLandmark.lat}|${endLandmark.lng},${endLandmark.lat}`;
  
  if (routeCache.has(cacheKey)) {
    return routeCache.get(cacheKey);
  }

  const url = `${config.OSRM_BASE}/route/v1/driving/${startLandmark.lng},${startLandmark.lat};${endLandmark.lng},${endLandmark.lat}?overview=full&geometries=geojson`;
  
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 5000); // 5s timeout
    
    const response = await fetch(url, { signal: controller.signal });
    clearTimeout(timeoutId);
    
    if (response.status === 429) {
      if (retries > 0) {
        console.log('OSRM Rate limited (429), retrying in 2s...');
        await delay(2000);
        return getRoute(startLandmark, endLandmark, retries - 1);
      }
      throw new Error('Rate limit exceeded after retries');
    }
    
    if (!response.ok) throw new Error(`OSRM request failed with status ${response.status}`);
    const data = await response.json();
    
    if (data.routes && data.routes.length > 0) {
      const coordinates = data.routes[0].geometry.coordinates;
      routeCache.set(cacheKey, coordinates);
      return coordinates;
    }
  } catch (error) {
    if (error.name === 'AbortError') {
       if (retries > 0) {
          console.log(`OSRM timeout, retrying (${retries} left)...`);
          await delay(1000);
          return getRoute(startLandmark, endLandmark, retries - 1);
       }
    }
    console.error(`Error fetching route from ${startLandmark.name} to ${endLandmark.name}:`, error.message);
  }

  // Fallback: straight line if route fails
  const fallback = [
    [startLandmark.lng, startLandmark.lat],
    [endLandmark.lng, endLandmark.lat]
  ];
  routeCache.set(cacheKey, fallback);
  return fallback;
}

const delay = ms => new Promise(res => setTimeout(res, ms));

async function prewarmAllRoutes(landmarks) {
  const pairs = [];
  for (let i = 0; i < landmarks.length; i++) {
    for (let j = 0; j < landmarks.length; j++) {
      if (i !== j) {
        pairs.push({ start: landmarks[i], end: landmarks[j] });
      }
    }
  }

  // If already loaded from disk, check how many missing
  const missing = pairs.filter(p => !routeCache.has(`${p.start.lng},${p.start.lat}|${p.end.lng},${p.end.lat}`));
  if (missing.length === 0) {
    console.log(`✓ All ${pairs.length} routes already cached from disk.`);
    return;
  }

  console.log(`Pre-warming ${missing.length} remaining routes (total ${pairs.length})...`);
  let done = pairs.length - missing.length;
  
  for (const pair of missing) {
    await getRoute(pair.start, pair.end);
    done++;
    if (done % 10 === 0 || done === pairs.length) {
      console.log(`Pre-warming progress: ${done}/${pairs.length} routes cached.`);
    }
    await delay(200); // 200ms delay to respect public OSRM limits
  }

  try {
    fs.writeFileSync(CACHE_FILE, JSON.stringify(Object.fromEntries(routeCache), null, 2));
    console.log(`✓ Saved ${routeCache.size} routes to disk (${CACHE_FILE})`);
  } catch (e) {
    console.warn("Could not save routes to disk:", e.message);
  }
}

module.exports = { getRoute, prewarmAllRoutes };
