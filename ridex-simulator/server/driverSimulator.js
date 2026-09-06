const { detectZone } = require('./zoneDetector');
const { getRoute } = require('./routeCache');
const kafka = require('./kafkaProducer');
const h3 = require('h3-js');
const WebSocket = require('ws');

class DriverSimulator {
  constructor(numDrivers, io, config) {
    this.numDrivers = numDrivers;
    this.io = io;
    this.config = config;
    this.drivers = [];
    this.riders = [];
    this.isRunning = false;
    this.timer = null;
    this.onRequest = null;
    this.rideRequestManager = null; // set externally after init
  }

  _setupDriverWS(driver) {
    // Explicitly use 127.0.0.1 to avoid Node.js IPv6 resolution issues
    const wsUrl = process.env.MATCHING_SERVICE_WS_URL || 'ws://127.0.0.1:8080/ws';
    
    const connect = () => {
      if (!this.drivers.find(d => d.id === driver.id)) return;
      
      console.log(`[Driver WS ${driver.id}] Attempting connection to ${wsUrl}...`);
      const ws = new WebSocket(`${wsUrl}?role=driver&driver_id=${driver.id}`);
      
      ws.on('open', () => {
        // console.log(`[Driver WS ${driver.id}] Connected to matching service`);
      });

      ws.on('message', (data) => {
        try {
          const msg = JSON.parse(data);
          if (msg.event === 'ride_request') {
            // Always notify the UI so operator sees the request
            if (this.onRequest) {
              this.onRequest(msg.rider_id, msg.driver_id || driver.id, msg);
            }

            console.log(`[RideRequest] Dispatched to driver ${driver.id} for rider ${msg.rider_id} (manual accept required via simulator dashboard)`);
          }
        } catch (e) {
          console.error(`[Driver WS ${driver.id}] Parse error:`, e);
        }
      });

      ws.on('error', (err) => {
        console.error(`[Driver WS ${driver.id}] Connection error:`, err.message);
      });
      
      ws.on('close', () => {
        setTimeout(connect, 3000);
      });
      
      driver.ws = ws;
    };
    
    connect();
  }

  async init() {
    // Bias 60% of initial drivers toward Shweta's area (Sonari/Telco landmarks)
    const shwetaLandmarks = this.config.LANDMARKS.filter(l => l.name.startsWith('sonari') || l.name.startsWith('telco'));
    const numNearShweta = Math.floor(this.numDrivers * 0.6);

    for (let i = 0; i < this.numDrivers; i++) {
      let startLandmark;
      if (i < numNearShweta && shwetaLandmarks.length > 0) {
        // Pick from Shweta-area landmarks
        startLandmark = shwetaLandmarks[i % shwetaLandmarks.length];
      } else {
        startLandmark = this.getRandomLandmark();
      }
      const endLandmark = this.getRandomLandmark(startLandmark);
      const routePoints = await getRoute(startLandmark, endLandmark);
      
      const driver = {
        id: `driver_${String(i + 1).padStart(3, '0')}`,
        routePoints: routePoints,
        currentIndex: 0,
        status: 'available',
        tripCountdown: 0,
        offlineCountdown: 0,
        lat: routePoints[0][1],
        lng: routePoints[0][0],
        heading: 0,
        speed: 0
      };
      this.drivers.push(driver);
      this._setupDriverWS(driver);
    }
  }

  getRandomLandmark(exclude = null) {
    const landmarks = this.config.LANDMARKS;
    let landmark;
    do {
      landmark = landmarks[Math.floor(Math.random() * landmarks.length)];
    } while (exclude && landmark.name === exclude.name);
    return landmark;
  }

  async addDriverToZone(zoneId) {
    // Find a landmark that belongs to this zone by checking the name prefix
    const landmarksInZone = this.config.LANDMARKS.filter(l => l.name.startsWith(zoneId));
    let startLandmark = landmarksInZone.length > 0 
      ? landmarksInZone[Math.floor(Math.random() * landmarksInZone.length)]
      : this.getRandomLandmark(); // fallback

    const endLandmark = this.getRandomLandmark(startLandmark);
    
    // Generate a unique ID (could use a simple counter, but this ensures uniqueness)
    const newId = `driver_${Date.now().toString().slice(-6)}_${Math.floor(Math.random()*100)}`;
    
    // We add the driver immediately in 'offline' state while the route fetches
    const newDriver = {
      id: newId,
      routePoints: [[startLandmark.lng, startLandmark.lat]], // placeholder
      currentIndex: 0,
      status: 'offline', 
      tripCountdown: 0,
      offlineCountdown: 0,
      lat: startLandmark.lat,
      lng: startLandmark.lng,
      heading: 0,
      speed: 0
    };
    
    this.drivers.push(newDriver);
    this._setupDriverWS(newDriver);
    this.numDrivers = this.drivers.length;
    
    // Fetch route and activate
    const routePoints = await getRoute(startLandmark, endLandmark);
    newDriver.routePoints = routePoints;
    newDriver.status = 'available';
    
    // Emit immediate update so UI feels responsive
    this.io.emit('driver:location', this.formatDriverEvent(newDriver));
    this.broadcastCounts();
  }

  removeDriverFromZone(zoneId) {
    // Find a driver currently in this zone to remove
    const driverIndex = this.drivers.findIndex(d => {
      const dZoneId = detectZone(d.lat, d.lng, this.config.ZONES);
      return dZoneId === zoneId;
    });

    if (driverIndex !== -1) {
      const removedDriver = this.drivers[driverIndex];
      if (removedDriver.ws) {
        removedDriver.ws.close();
      }
      const removedId = removedDriver.id;
      this.drivers.splice(driverIndex, 1);
      this.numDrivers = this.drivers.length;
      
      // Notify clients to remove the driver marker
      this.io.emit('driver:removed', removedId);
      this.broadcastCounts();
    }
  }

  // Haversine helper for finding nearest elements
  _distance(lat1, lng1, lat2, lng2) {
    const R = 6371;
    const dLat = (lat2 - lat1) * Math.PI / 180;
    const dLng = (lng2 - lng1) * Math.PI / 180;
    const a = Math.sin(dLat/2)**2 + Math.cos(lat1 * Math.PI/180) * Math.cos(lat2 * Math.PI/180) * Math.sin(dLng/2)**2;
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
  }

  async addDriverNearLocation(lat, lng) {
    const startLandmark = { name: 'custom_loc', lat, lng };
    const endLandmark = this.getRandomLandmark();
    
    const newId = `driver_${Date.now().toString().slice(-6)}_${Math.floor(Math.random()*100)}`;
    
    // Fetch route first so we get the exact road-snapped starting coordinate from OSRM
    const routePoints = await getRoute(startLandmark, endLandmark);
    const snappedLng = routePoints[0][0];
    const snappedLat = routePoints[0][1];

    const newDriver = {
      id: newId,
      routePoints: routePoints,
      currentIndex: 0,
      status: 'available', 
      tripCountdown: 0,
      offlineCountdown: 0,
      lat: snappedLat,
      lng: snappedLng,
      heading: 0,
      speed: 0
    };
    this.drivers.push(newDriver);
    this._setupDriverWS(newDriver);
    this.numDrivers = this.drivers.length;
    
    this.io.emit('driver:location', this.formatDriverEvent(newDriver));
    this.broadcastCounts();
  }

  removeDriverNearLocation(lat, lng) {
    if (this.drivers.length === 0) return;

    let closestIdx = -1;
    let minDist = Infinity;
    
    for (let i = 0; i < this.drivers.length; i++) {
      const d = this.drivers[i];
      const dist = this._distance(lat, lng, d.lat, d.lng);
      if (dist < minDist) {
        minDist = dist;
        closestIdx = i;
      }
    }

    if (closestIdx !== -1) {
      const removedDriver = this.drivers[closestIdx];
      if (removedDriver.ws) {
        removedDriver.ws.close();
      }
      const removedId = removedDriver.id;
      this.drivers.splice(closestIdx, 1);
      this.numDrivers = this.drivers.length;
      
      this.io.emit('driver:removed', removedId);
      this.broadcastCounts();
    }
  }

  // ─── RIDER SIMULATION (DEMAND) ──────────────────────────────────────────────

  async addRiderToZone(zoneId) {
    const landmarksInZone = this.config.LANDMARKS.filter(l => l.name.startsWith(zoneId));
    let startLandmark = landmarksInZone.length > 0 
      ? landmarksInZone[Math.floor(Math.random() * landmarksInZone.length)]
      : this.getRandomLandmark();

    const newId = `rider_${Date.now().toString().slice(-6)}_${Math.floor(Math.random()*100)}`;
    const newRider = {
      id: newId,
      lat: startLandmark.lat,
      lng: startLandmark.lng,
      status: 'searching'
    };
    
    this.riders.push(newRider);
    this.io.emit('rider:location', this.formatRiderEvent(newRider));
    this.broadcastCounts();
  }

  removeRiderFromZone(zoneId) {
    const riderIndex = this.riders.findIndex(r => detectZone(r.lat, r.lng, this.config.ZONES) === zoneId);
    if (riderIndex !== -1) {
      const removedId = this.riders[riderIndex].id;
      this.riders.splice(riderIndex, 1);
      this.io.emit('rider:removed', removedId);
      this.broadcastCounts();
    }
  }

  async addRiderNearLocation(lat, lng) {
    // Use OSRM /nearest to snap the GPS point to the nearest road
    let snappedLat = lat;
    let snappedLng = lng;
    try {
      const fetch = (...args) => import('node-fetch').then(({ default: f }) => f(...args));
      const res = await fetch(`${this.config.OSRM_BASE}/nearest/v1/driving/${lng},${lat}`);
      const data = await res.json();
      if (data.waypoints && data.waypoints.length > 0) {
        snappedLng = data.waypoints[0].location[0];
        snappedLat = data.waypoints[0].location[1];
      }
    } catch (e) {
      console.warn('OSRM nearest failed for rider, using raw GPS:', e.message);
    }

    const newId = `rider_${Date.now().toString().slice(-6)}_${Math.floor(Math.random()*100)}`;
    const newRider = {
      id: newId,
      lat: snappedLat,
      lng: snappedLng,
      status: 'searching'
    };
    
    this.riders.push(newRider);
    this.io.emit('rider:location', this.formatRiderEvent(newRider));
    this.broadcastCounts();
  }

  removeRiderNearLocation(lat, lng) {
    if (this.riders.length === 0) return;

    let closestIdx = -1;
    let minDist = Infinity;
    
    for (let i = 0; i < this.riders.length; i++) {
      const r = this.riders[i];
      const dist = this._distance(lat, lng, r.lat, r.lng);
      if (dist < minDist) {
        minDist = dist;
        closestIdx = i;
      }
    }

    if (closestIdx !== -1) {
      const removedId = this.riders[closestIdx].id;
      this.riders.splice(closestIdx, 1);
      this.io.emit('rider:removed', removedId);
      this.broadcastCounts();
    }
  }

  // Format the event object consistently
  formatDriverEvent(driver) {
    const zoneId = detectZone(driver.lat, driver.lng, this.config.ZONES);
    const hexId = h3.latLngToCell(driver.lat, driver.lng, 7);
    return {
      event_type: "driver_gps",
      driver_id: driver.id,
      lat: driver.lat,
      lng: driver.lng,
      zone_id: zoneId,
      hex_id: hexId,
      status: driver.status,
      speed_kmph: Math.round(driver.speed * 10) / 10,
      heading_deg: Math.round(driver.heading),
      timestamp: Date.now()
    };
  }

  formatRiderEvent(rider) {
    const zoneId = detectZone(rider.lat, rider.lng, this.config.ZONES);
    const hexId = h3.latLngToCell(rider.lat, rider.lng, 7);
    return {
      event_type: "ride_request",
      rider_id: rider.id,
      lat: rider.lat,
      lng: rider.lng,
      zone_id: zoneId,
      hex_id: hexId,
      status: rider.status,
      timestamp: Date.now()
    };
  }

  broadcastCounts() {
    // Count drivers and riders per zone
    const supplyCounts = {};
    const demandCounts = {};
    for (const zoneId of Object.keys(this.config.ZONES)) {
      supplyCounts[zoneId] = 0;
      demandCounts[zoneId] = 0;
    }
    
    for (const d of this.drivers) {
      const z = detectZone(d.lat, d.lng, this.config.ZONES);
      if (supplyCounts[z] !== undefined) {
        supplyCounts[z]++;
      }
    }
    
    for (const r of this.riders) {
      const z = detectZone(r.lat, r.lng, this.config.ZONES);
      if (demandCounts[z] !== undefined) {
        demandCounts[z]++;
      }
    }
    
    this.io.emit('sim:zoneCounts', { supply: supplyCounts, demand: demandCounts });
  }

  async tick() {
    for (let driver of this.drivers) {
      // STATUS MACHINE
      if (driver.status === 'offline') {
        driver.offlineCountdown--;
        if (driver.offlineCountdown <= 0) {
          await this.assignNewRoute(driver, 'available');
        }
      } else if (driver.status === 'on_trip') {
        driver.tripCountdown--;
        if (driver.tripCountdown <= 0) {
          if (Math.random() < this.config.OFFLINE_PROBABILITY) {
            driver.status = 'offline';
            driver.offlineCountdown = this.config.OFFLINE_RECOVERY_TICKS;
          } else {
            await this.assignNewRoute(driver, 'available');
          }
        }
      } else if (driver.status === 'matched') {
        // Holding position until routing begins (rideRequestManager will update status to en_route_pickup)
      } else if (driver.status === 'en_route_pickup') {
        // Driver is actively moving toward pickup — routePoints managed by rideRequestManager
        // Nothing extra needed; position update below handles movement
      } else if (driver.status === 'available') {
        if (driver.currentIndex >= driver.routePoints.length - 1) {
          // Reached end of available route -> simulate pickup -> on_trip
          await this.assignNewRoute(driver, 'on_trip');
          driver.tripCountdown = this.config.TRIP_DURATION_STEPS;
        }
      }

      // POSITION UPDATE: move for all statuses except offline and matched (stopped holding)
      if (driver.status !== 'offline' && driver.status !== 'matched') {
        const prevIndex = driver.currentIndex;
        driver.currentIndex = Math.min(driver.currentIndex + this.config.STEPS_PER_TICK, driver.routePoints.length - 1);
        
        const prevPt = driver.routePoints[prevIndex];
        const currPt = driver.routePoints[driver.currentIndex];
        
        if (prevPt && currPt) {
          driver.lng = currPt[0];
          driver.lat = currPt[1];
          
          const dLng = currPt[0] - prevPt[0];
          const dLat = currPt[1] - prevPt[1];
          if (dLng !== 0 || dLat !== 0) {
            driver.heading = Math.atan2(dLng, dLat) * (180 / Math.PI);
          }
          
          const dist = Math.sqrt(dLng*dLng + dLat*dLat);
          driver.speed = (dist / (this.config.TICK_INTERVAL_MS / 1000)) * 100000;
        }
      } else if (driver.status === 'matched') {
        driver.speed = 0;
      }

      const event = this.formatDriverEvent(driver);
      this.io.emit('driver:location', event);
      kafka.publish('driver_gps', event);
    }
    
    // Process Riders
    for (let rider of this.riders) {
      const riderEvent = this.formatRiderEvent(rider);
      this.io.emit('rider:location', riderEvent);
      kafka.publish('ride_requests', riderEvent);
    }
    
    // Send updated counts to frontend
    this.broadcastCounts();
  }

  async assignNewRoute(driver, newStatus) {
    const startLandmark = this.getRandomLandmark();
    const endLandmark = this.getRandomLandmark(startLandmark);
    driver.routePoints = await getRoute(startLandmark, endLandmark);
    driver.currentIndex = 0;
    driver.status = newStatus;
  }

  start() {
    if (this.isRunning) return;
    this.isRunning = true;
    this.timer = setInterval(() => {
      this.tick().catch(console.error);
    }, this.config.TICK_INTERVAL_MS);
    console.log(`Simulator running: ${this.numDrivers} drivers active`);
  }

  pause() {
    if (!this.isRunning) return;
    this.isRunning = false;
    clearInterval(this.timer);
    console.log('Simulator paused');
  }

  resume() {
    this.start();
  }

  getCurrentState() {
    return {
      drivers: this.drivers.map(driver => this.formatDriverEvent(driver)),
      riders: this.riders.map(rider => this.formatRiderEvent(rider))
    };
  }
}

module.exports = DriverSimulator;
