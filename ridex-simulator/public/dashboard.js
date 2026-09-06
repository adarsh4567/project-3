// Dashboard UI Logic

const zoneControlsDiv = document.getElementById('zone-controls');
const pauseBtn = document.getElementById('pause-btn');
const statusBar = document.getElementById('status-bar');

let isPaused = false;
let currentCounts = {};
let userLocation = null;

const ACTIVE_ZONE = 'kadma'; // the zone the user is testing today

// ─── Zone Controls UI ────────────────────────────────────────────────────────
function initZoneControls() {
  let html = `
    <!-- Virtual Stop Action -->
    <div class="zone-row" style="background: rgba(139, 92, 246, 0.15); border: 1px solid rgba(139, 92, 246, 0.4);">
      <div class="zone-name" id="vstop-status" style="cursor: pointer; color: #a78bfa; width: 100%; text-align: center; font-weight: bold;" onclick="enableVirtualStopMode()">
        📌 Drop Virtual Stop
      </div>
    </div>
    
    <!-- Custom Location Row -->
    <div class="zone-row" id="custom-loc-row">
      <div class="zone-name" id="loc-status" style="cursor: pointer; color: #38bdf8;" onclick="findMyLocation()">
        📍 Locate Me
      </div>
      <div class="zone-actions" id="loc-actions" style="display: none; flex-direction: column; gap: 4px;">
        <div style="display: flex; align-items: center; justify-content: space-between; width: 85px;">
          <span style="font-size: 11px; color: #94a3b8;" title="Supply (Drivers)">🚗</span>
          <button class="btn-sm btn-minus" onclick="removeDriverNear()" disabled>−</button>
          <button class="btn-sm btn-plus" onclick="addDriverNear()" disabled>+</button>
        </div>
        <div style="display: flex; align-items: center; justify-content: space-between; width: 85px;">
          <span style="font-size: 11px; color: #94a3b8;" title="Demand (Riders)">🧍</span>
          <button class="btn-sm btn-minus btn-demand" onclick="removeRiderNear()" disabled>−</button>
          <button class="btn-sm btn-plus btn-demand" onclick="addRiderNear()" disabled>+</button>
        </div>
      </div>
    </div>
    <hr style="border-color: rgba(255,255,255,0.08); margin: 6px 0;">
  `;

  for (const [zoneId, zone] of Object.entries(window.APP_CONFIG.ZONES)) {
    const isActive = zoneId === ACTIVE_ZONE;
    html += `
      <div class="zone-row ${isActive ? 'zone-row-active' : ''}" id="zone-row-${zoneId}">
        <div class="zone-name">
          ${zone.displayName}
          ${isActive ? '<span class="active-badge">ACTIVE</span>' : ''}
        </div>
        <div class="zone-actions" style="display: flex; flex-direction: column; gap: 4px;">
          <div style="display: flex; align-items: center; justify-content: space-between; width: 85px;">
            <span style="font-size: 11px; color: #94a3b8;">🚗</span>
            <button class="btn-sm btn-minus" onclick="removeDriver('${zoneId}')">−</button>
            <span class="zone-count" id="count-supply-${zoneId}">0</span>
            <button class="btn-sm btn-plus" onclick="addDriver('${zoneId}')">+</button>
          </div>
          <div style="display: flex; align-items: center; justify-content: space-between; width: 85px;">
            <span style="font-size: 11px; color: #94a3b8;">🧍</span>
            <button class="btn-sm btn-minus btn-demand" onclick="removeRider('${zoneId}')">−</button>
            <span class="zone-count" id="count-demand-${zoneId}" style="color: #ef4444;">0</span>
            <button class="btn-sm btn-plus btn-demand" onclick="addRider('${zoneId}')">+</button>
          </div>
        </div>
      </div>
    `;
  }
  zoneControlsDiv.innerHTML = html;
}

// ─── Geolocation ──────────────────────────────────────────────────────────────
window.findMyLocation = function() {
  const statusEl = document.getElementById('loc-status');
  if (!navigator.geolocation) {
    statusEl.textContent = '⚠ Not supported';
    return;
  }

  statusEl.textContent = '📍 Locating...';

  navigator.geolocation.getCurrentPosition(
    (position) => {
      userLocation = {
        lat: position.coords.latitude,
        lng: position.coords.longitude
      };

      statusEl.textContent = '📍 My Location';
      statusEl.style.color = '#22c55e';
      statusEl.style.cursor = 'default';
      statusEl.onclick = null;

      const actionsEl = document.getElementById('loc-actions');
      actionsEl.style.display = 'flex';
      actionsEl.querySelectorAll('button').forEach(b => b.disabled = false);

      if (window.showUserLocationPin) {
        window.showUserLocationPin(userLocation.lat, userLocation.lng);
      }
    },
    (err) => {
      statusEl.textContent = '⚠ Location denied';
      console.error(err);
    },
    { enableHighAccuracy: true }
  );
};

// ─── Virtual Stops ────────────────────────────────────────────────────────────
window.virtualStops = [];
window.isAddingStop = false;

window.enableVirtualStopMode = function() {
  window.isAddingStop = true;
  const statusEl = document.getElementById('vstop-status');
  statusEl.textContent = 'Click anywhere on map...';
  statusEl.style.color = '#fff';
  if (window.map) {
    window.map.getCanvas().style.cursor = 'crosshair';
  }
};

window.addVirtualStop = async function(lng, lat) {
  try {
    const res = await fetch(`http://router.project-osrm.org/nearest/v1/driving/${lng},${lat}`);
    const data = await res.json();
    if (data.waypoints && data.waypoints.length > 0) {
      const snapped = data.waypoints[0].location;
      const stop = { lng: snapped[0], lat: snapped[1] };
      window.virtualStops.push(stop);
      socket.emit('sim:saveVirtualStop', stop);
      
      // Render pin on map via map.js
      if (window.renderVirtualStop) {
        window.renderVirtualStop(stop.lng, stop.lat);
      }
      
      console.log('Virtual stop saved in local context:', stop);
      
      // Reset UI
      const statusEl = document.getElementById('vstop-status');
      statusEl.textContent = '📌 Drop Virtual Stop';
      statusEl.style.color = '#a78bfa';
    }
  } catch (err) {
    console.error('Failed to snap virtual stop to road', err);
  }
};

// ─── Supply/Demand Controls ──────────────────────────────────────────────────
window.addDriver = function(zoneId) { socket.emit('sim:addDriverZone', zoneId); };
window.removeDriver = function(zoneId) { socket.emit('sim:removeDriverZone', zoneId); };
window.addDriverNear = function() { if (userLocation) socket.emit('sim:addDriverNear', userLocation); };
window.removeDriverNear = function() { if (userLocation) socket.emit('sim:removeDriverNear', userLocation); };

window.addRider = function(zoneId) { socket.emit('sim:addRiderZone', zoneId); };
window.removeRider = function(zoneId) { socket.emit('sim:removeRiderZone', zoneId); };
window.addRiderNear = function() { if (userLocation) socket.emit('sim:addRiderNear', userLocation); };
window.removeRiderNear = function() { if (userLocation) socket.emit('sim:removeRiderNear', userLocation); };

// ─── Zone Count Updates ───────────────────────────────────────────────────────
socket.on('sim:zoneCounts', (counts) => {
  currentCounts = counts;
  
  // Update supply counts
  for (const [zoneId, count] of Object.entries(counts.supply || {})) {
    const el = document.getElementById(`count-supply-${zoneId}`);
    if (el) {
      el.textContent = count;
      if (zoneId === ACTIVE_ZONE) {
        el.style.color = '#f59e0b';
        el.style.fontWeight = 'bold';
      }
    }
  }

  // Update demand counts
  for (const [zoneId, count] of Object.entries(counts.demand || {})) {
    const el = document.getElementById(`count-demand-${zoneId}`);
    if (el) {
      el.textContent = count;
      if (zoneId === ACTIVE_ZONE) {
        el.style.fontWeight = 'bold';
      }
    }
  }
});

// ─── Pause / Resume ───────────────────────────────────────────────────────────
pauseBtn.addEventListener('click', () => {
  isPaused = !isPaused;
  if (isPaused) {
    socket.emit('sim:pause');
    pauseBtn.textContent = 'Resume';
    pauseBtn.classList.add('paused');
    statusBar.textContent = '● PAUSED';
    statusBar.classList.add('status-paused');
  } else {
    socket.emit('sim:resume');
    pauseBtn.textContent = 'Pause';
    pauseBtn.classList.remove('paused');
    statusBar.textContent = '● LIVE';
    statusBar.classList.remove('status-paused');
  }
});

// Boot
initZoneControls();

// ─── Ride Requests & Trips UI ────────────────────────────────────────────────
let pendingRequests = new Map(); // driverId -> request
let activeTrips = new Map(); // driverId -> riderId

const requestsContainer = document.getElementById('ride-requests-container');
const tripsContainer = document.getElementById('active-trips-container');

function renderRideUI() {
  // Render Pending
  if (pendingRequests.size === 0) {
    requestsContainer.innerHTML = '<div style="color: #64748b; font-size: 12px; font-style: italic;">No pending requests...</div>';
  } else {
    requestsContainer.innerHTML = Array.from(pendingRequests.values()).map(req => {
      const remainingSeconds = Math.max(0, Math.floor((15000 - (Date.now() - req.timestamp)) / 1000));
      const fare = req.data && req.data.fare ? `₹${Number(req.data.fare).toFixed(2)}` : '';
      const type = req.data && req.data.type ? req.data.type : 'DIRECT';
      const riderShort = req.riderId ? req.riderId.slice(-6) : '';
      return `
        <div class="ride-card" style="background: rgba(30, 41, 59, 0.9); border: 1px solid #334155; padding: 10px; border-radius: 6px;">
          <div style="display: flex; justify-content: space-between; align-items: center;">
            <div style="font-size: 12px; font-weight: bold; color: #38bdf8;">Driver ${req.driverId.slice(-6)}</div>
            ${fare ? `<span style="font-size: 11px; font-weight: bold; color: #10b981; background: rgba(16, 185, 129, 0.15); padding: 2px 6px; border-radius: 4px;">${fare}</span>` : ''}
          </div>
          <div style="font-size: 11px; color: #94a3b8; margin: 4px 0;">
            ${type} Ride • Rider ${riderShort}
          </div>
          <div style="display: flex; justify-content: space-between; align-items: center; margin-top: 8px;">
            <div style="font-size: 11px; color: #ef4444; font-family: monospace;">Wait: ${remainingSeconds}s</div>
            <div style="display: flex; gap: 4px;">
              <button onclick="rejectRide('${req.driverId}')" style="background: #475569; color: white; border: none; padding: 4px 8px; border-radius: 4px; cursor: pointer; font-size: 11px;">Reject</button>
              <button onclick="acceptRide('${req.driverId}')" style="background: #10b981; color: white; border: none; padding: 4px 8px; border-radius: 4px; cursor: pointer; font-size: 11px; font-weight: bold;">Accept</button>
            </div>
          </div>
        </div>
      `;
    }).join('');
  }

  // Render Active
  if (activeTrips.size === 0) {
    tripsContainer.innerHTML = '<div style="color: #64748b; font-size: 12px; font-style: italic;">No active trips...</div>';
  } else {
    tripsContainer.innerHTML = Array.from(activeTrips.entries()).map(([driverId, riderId]) => `
      <div class="ride-card" style="background: rgba(16, 185, 129, 0.1); border: 1px solid rgba(16, 185, 129, 0.3); padding: 10px; border-radius: 6px;">
        <div style="font-size: 12px; font-weight: bold; color: #10b981;">Driver ${driverId.slice(-6)} <span style="color: #94a3b8; font-weight: normal;">→</span> Rider ${riderId ? riderId.slice(-6) : ''}</div>
        <div style="font-size: 11px; color: #94a3b8; margin: 4px 0;">Trip In Progress</div>
        <button onclick="completeRide('${driverId}')" style="width: 100%; margin-top: 8px; background: #3b82f6; color: white; border: none; padding: 6px; border-radius: 4px; cursor: pointer; font-size: 11px; font-weight: bold;">Complete Ride</button>
      </div>
    `).join('');
  }
}

// Ensure the countdowns visually update
setInterval(() => {
  if (pendingRequests.size > 0) renderRideUI();
}, 1000);

socket.on('ride:activeRequests', (requests) => {
  pendingRequests.clear();
  requests.forEach(req => pendingRequests.set(req.driverId, req));
  renderRideUI();
});

socket.on('ride:request', (req) => {
  pendingRequests.set(req.driverId, req);
  renderRideUI();
});

socket.on('ride:rejected', ({ driverId }) => {
  pendingRequests.delete(driverId);
  renderRideUI();
});

socket.on('ride:matched', ({ driverId, riderId }) => {
  pendingRequests.delete(driverId);
  activeTrips.set(driverId, riderId);
  renderRideUI();
});

socket.on('ride:completed', ({ driverId }) => {
  activeTrips.delete(driverId);
  renderRideUI();
});

window.acceptRide = function(driverId) { socket.emit('sim:acceptRide', { driverId }); };
window.rejectRide = function(driverId) { socket.emit('sim:rejectRide', { driverId }); };
window.completeRide = function(driverId) { socket.emit('sim:completeRide', { driverId }); };


