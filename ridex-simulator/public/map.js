const socket = io();

// Constants
const STATUS_COLORS = {
  available: '#22c55e', // green
  on_trip:   '#f97316', // orange
  offline:   '#6b7280'  // grey
};

const ZONES = window.APP_CONFIG.ZONES;

// ~300m in degrees squared — if new position is farther than this from current target,
// snap instead of lerp to avoid drivers "flying" across the map when a new route is assigned
const JUMP_THRESHOLD_SQ = 0.00008;

// Map Initialization
const map = new maplibregl.Map({
  container: 'map',
  style: 'https://tiles.openfreemap.org/styles/liberty',
  center: window.APP_CONFIG.CENTER,
  zoom: 13
});

let drivers = {}; // driver state for lerping
let markers = {}; // MapLibre DOM markers
let lastTickTime = Date.now();
let mapLoaded = false;

map.on('load', () => {
  mapLoaded = true;
  addZonePolygons();
  requestAnimationFrame(animateDrivers);
});

// ─── Zone Polygons ─────────────────────────────────────────────────────────
function addZonePolygons() {
  const features = [];

  for (const [zoneId, zone] of Object.entries(ZONES)) {
    const circle = turf.circle(zone.center, zone.radiusKm, { steps: 64, units: 'kilometers' });
    circle.properties = { id: zoneId };
    features.push(circle);
  }

  map.addSource('zones', {
    type: 'geojson',
    data: turf.featureCollection(features)
  });

  // All zones — subtle blue fill
  map.addLayer({
    id: 'zones-fill',
    type: 'fill',
    source: 'zones',
    filter: ['!=', ['get', 'id'], 'kadma'],   // exclude kadma — it gets its own layer
    paint: {
      'fill-color': '#3b82f6',
      'fill-opacity': 0.08
    }
  });

  map.addLayer({
    id: 'zones-line',
    type: 'line',
    source: 'zones',
    filter: ['!=', ['get', 'id'], 'kadma'],
    paint: {
      'line-color': '#94a3b8',
      'line-width': 1,
      'line-opacity': 0.3
    }
  });

  // Kadma — amber highlight with pulsing (opacity animated in rAF loop)
  map.addLayer({
    id: 'kadma-fill',
    type: 'fill',
    source: 'zones',
    filter: ['==', ['get', 'id'], 'kadma'],
    paint: {
      'fill-color': '#f59e0b',
      'fill-opacity': 0.25
    }
  });

  map.addLayer({
    id: 'kadma-line',
    type: 'line',
    source: 'zones',
    filter: ['==', ['get', 'id'], 'kadma'],
    paint: {
      'line-color': '#f59e0b',
      'line-width': 2.5,
      'line-opacity': 0.9
    }
  });

  // Kadma label
  map.addLayer({
    id: 'kadma-label',
    type: 'symbol',
    source: 'zones',
    filter: ['==', ['get', 'id'], 'kadma'],
    layout: {
      'text-field': '📍 KADMA  [ACTIVE ZONE]',
      'text-size': 12,
      'text-anchor': 'center',
      'text-offset': [0, -2]
    },
    paint: {
      'text-color': '#f59e0b',
      'text-halo-color': '#000',
      'text-halo-width': 1.5
    }
  });
}

// ─── Driver Marker Management ───────────────────────────────────────────────
function updateDriverMarker(driverData) {
  const { driver_id, lat, lng, status, heading_deg } = driverData;

  if (!drivers[driver_id]) {
    // Brand new driver — place marker at reported position
    const el = document.createElement('div');
    el.className = 'driver-marker';

    const icon = document.createElement('div');
    icon.className = 'driver-icon';
    el.appendChild(icon);

    const statusIndicator = document.createElement('div');
    statusIndicator.className = 'status-indicator';
    statusIndicator.style.backgroundColor = STATUS_COLORS[status] || STATUS_COLORS.offline;
    el.appendChild(statusIndicator);

    const marker = new maplibregl.Marker({ element: el })
      .setLngLat([lng, lat])
      .addTo(map);

    markers[driver_id] = marker;
    drivers[driver_id] = {
      id: driver_id,
      // Start and target are both at current position so no initial lerp
      currentLng: lng, currentLat: lat,
      startLng: lng,   startLat: lat,
      targetLng: lng,  targetLat: lat,
      heading: heading_deg,
      status: status,
      element: el,
      icon: icon,
      statusIndicator: statusIndicator
    };
  } else {
    const d = drivers[driver_id];

    // Jump detection: if the server's new target is far from our current expected position,
    // the driver got a brand new route — snap instantly instead of flying across the map.
    const dLng = lng - d.targetLng;
    const dLat = lat - d.targetLat;
    const distSq = dLng * dLng + dLat * dLat;

    if (distSq > JUMP_THRESHOLD_SQ) {
      // Snap: start and target both set to new position
      d.startLng = lng; d.startLat = lat;
      d.targetLng = lng; d.targetLat = lat;
      d.currentLng = lng; d.currentLat = lat;
    } else {
      // Smooth lerp: advance start to previous target, set new target
      d.startLng = d.currentLng;
      d.startLat = d.currentLat;
      d.targetLng = lng;
      d.targetLat = lat;
    }

    d.heading = heading_deg;

    if (d.status !== status) {
      d.status = status;
      d.element.style.backgroundColor = STATUS_COLORS[status] || STATUS_COLORS.offline;
    }
  }
}

function removeDriverMarker(driver_id) {
  if (markers[driver_id]) {
    markers[driver_id].remove();
    delete markers[driver_id];
  }
  delete drivers[driver_id];
}

// ─── Socket Listeners ───────────────────────────────────────────────────────
socket.on('driver:snapshot', (snapshot) => {
  lastTickTime = Date.now();
  snapshot.forEach(updateDriverMarker);
});

socket.on('driver:location', (driverData) => {
  if (Date.now() - lastTickTime > 900) lastTickTime = Date.now();
  updateDriverMarker(driverData);
});

socket.on('driver:removed', removeDriverMarker);

// ─── Rider Marker Management (Demand) ───────────────────────────────────────
let riderMarkers = {};

function updateRiderMarker(riderData) {
  const { rider_id, lat, lng } = riderData;
  if (!riderMarkers[rider_id]) {
    // Outer container — must have explicit size or MapLibre drops it
    const el = document.createElement('div');
    el.style.width = '24px';
    el.style.height = '24px';
    el.style.display = 'flex';
    el.style.alignItems = 'center';
    el.style.justifyContent = 'center';
    el.style.fontSize = '18px';
    el.style.lineHeight = '1';
    el.style.filter = 'drop-shadow(0 0 4px rgba(239,68,68,0.9))';
    el.innerHTML = '🧍';
    
    const marker = new maplibregl.Marker({ element: el, anchor: 'bottom' })
      .setLngLat([lng, lat])
      .addTo(map);
      
    riderMarkers[rider_id] = marker;
  }
}

function removeRiderMarker(rider_id) {
  if (riderMarkers[rider_id]) {
    riderMarkers[rider_id].remove();
    delete riderMarkers[rider_id];
  }
}

socket.on('rider:snapshot', (snapshot) => {
  snapshot.forEach(updateRiderMarker);
});

socket.on('rider:location', updateRiderMarker);
socket.on('rider:removed', removeRiderMarker);

// ─── User Location Pin ───────────────────────────────────────────────────────
let userMarker = null;

window.showUserLocationPin = function(lat, lng) {
  if (!userMarker) {
    const el = document.createElement('div');
    el.style.width = '16px';
    el.style.height = '16px';
    el.style.backgroundColor = '#38bdf8'; // light blue
    el.style.border = '3px solid white';
    el.style.borderRadius = '50%';
    el.style.boxShadow = '0 0 10px rgba(56, 189, 248, 0.8)';
    
    // Add a pulsing ring
    const ring = document.createElement('div');
    ring.className = 'pulse-ring';
    el.appendChild(ring);

    userMarker = new maplibregl.Marker({ element: el })
      .setLngLat([lng, lat])
      .addTo(map);
  } else {
    userMarker.setLngLat([lng, lat]);
  }
  
  // Center map on user
  map.flyTo({ center: [lng, lat], zoom: 14 });
};

// ─── Animation Loop ─────────────────────────────────────────────────────────
function lerp(start, end, t) {
  return start * (1 - t) + end * t;
}

function animateDrivers() {
  const now = Date.now();
  const progress = Math.min((now - lastTickTime) / 1000, 1);

  for (const [id, d] of Object.entries(drivers)) {
    if (!markers[id]) continue;

    d.currentLng = lerp(d.startLng, d.targetLng, progress);
    d.currentLat = lerp(d.startLat, d.targetLat, progress);

    markers[id].setLngLat([d.currentLng, d.currentLat]);
    
    // Rotate the inner icon emoji instead of the maplibregl outer container
    if (d.icon) {
      d.icon.style.transform = `rotate(${d.heading}deg)`;
    }
  }

  // Pulse Kadma zone fill opacity
  if (mapLoaded && map.getLayer('kadma-fill')) {
    const pulse = 0.18 + 0.15 * Math.sin(now / 600);
    map.setPaintProperty('kadma-fill', 'fill-opacity', pulse);
  }

  requestAnimationFrame(animateDrivers);
}

// ─── Virtual Stops Rendering ──────────────────────────────────────────────────
window.renderVirtualStop = function(lng, lat) {
  const el = document.createElement('div');
  el.className = 'virtual-stop-marker';
  el.innerHTML = '🚏';
  el.style.fontSize = '24px';
  el.style.textShadow = '0 2px 4px rgba(0,0,0,0.5)';
  
  new maplibregl.Marker({ element: el })
    .setLngLat([lng, lat])
    .addTo(map);
};

map.on('click', (e) => {
  if (window.isAddingStop) {
    window.isAddingStop = false;
    map.getCanvas().style.cursor = '';
    
    // addVirtualStop is defined in dashboard.js
    if (window.addVirtualStop) {
      window.addVirtualStop(e.lngLat.lng, e.lngLat.lat);
    }
  }

  // --- Map Click Logger Logic ---
  if (window.mapClickLoggingEnabled) {
    const lat = e.lngLat.lat.toFixed(6);
    const lng = e.lngLat.lng.toFixed(6);
    console.log(`[MAP CLICK] Lat: ${lat}, Lng: ${lng} | Location(lat="${lat}", long="${lng}")`);
  }
});

// Setup click listener for the button
window.mapClickLoggingEnabled = false;
const locateBtn = document.getElementById('locate-btn');
if (locateBtn) {
  locateBtn.addEventListener('click', (e) => {
    window.mapClickLoggingEnabled = !window.mapClickLoggingEnabled;
    if (window.mapClickLoggingEnabled) {
      e.target.style.backgroundColor = '#22c55e'; // green
      e.target.textContent = 'Disable Map Click Logger';
      console.log("📍 Map click logging ENABLED. Click anywhere on the map.");
    } else {
      e.target.style.backgroundColor = '#3b82f6'; // blue
      e.target.textContent = 'Enable Map Click Logger';
      console.log("📍 Map click logging DISABLED.");
    }
  });
}
