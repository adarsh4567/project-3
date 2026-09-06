const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const config = require('../config');
const { prewarmAllRoutes } = require('./routeCache');
const DriverSimulator = require('./driverSimulator');
const kafka = require('./kafkaProducer');
const RideRequestManager = require('./rideRequestManager');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });

app.use(express.static(path.join(__dirname, '../public')));
app.use(express.json());

async function main() {
  console.log('Pre-warming OSRM routes for Jamshedpur...');
  await prewarmAllRoutes(config.LANDMARKS);
  console.log('All routes cached. Starting simulation...');

  const sim = new DriverSimulator(config.NUM_DRIVERS, io, config);
  const rideRequestManager = new RideRequestManager(io, sim);
  
  // Wire manager back into sim so drivers can auto-accept
  sim.rideRequestManager = rideRequestManager;
  sim.onRequest = (riderId, driverId, data) => rideRequestManager.addRequest(riderId, driverId, data);

  await sim.init();
  await kafka.connect();

  // On new client connect: send current snapshot immediately
  io.on('connection', (socket) => {
    console.log(`Client connected: ${socket.id}`);
    const state = sim.getCurrentState();
    socket.emit('driver:snapshot', state.drivers);
    socket.emit('rider:snapshot', state.riders);
    socket.emit('ride:activeRequests', rideRequestManager.getActiveRequests());

    // Listen for control events from UI
    socket.on('sim:pause', () => sim.pause());
    socket.on('sim:resume', () => sim.resume());
    
    // Zone-specific supply controls
    socket.on('sim:addDriverZone', (zoneId) => sim.addDriverToZone(zoneId));
    socket.on('sim:removeDriverZone', (zoneId) => sim.removeDriverFromZone(zoneId));

    // Zone-specific demand controls
    socket.on('sim:addRiderZone', (zoneId) => sim.addRiderToZone(zoneId));
    socket.on('sim:removeRiderZone', (zoneId) => sim.removeRiderFromZone(zoneId));

    // Location-specific supply controls (Custom Location)
    socket.on('sim:addDriverNear', ({ lat, lng }) => sim.addDriverNearLocation(lat, lng));
    socket.on('sim:removeDriverNear', ({ lat, lng }) => sim.removeDriverNearLocation(lat, lng));
    
    // Location-specific demand controls (Custom Location)
    socket.on('sim:addRiderNear', ({ lat, lng }) => sim.addRiderNearLocation(lat, lng));
    socket.on('sim:removeRiderNear', ({ lat, lng }) => sim.removeRiderNearLocation(lat, lng));
    
    // Virtual Stop controls
    socket.on('sim:saveVirtualStop', (stop) => {
      kafka.publish('virtual_stops', {
        event_type: 'virtual_stop',
        lng: stop.lng,
        lat: stop.lat,
        timestamp: Date.now()
      });
    });

    // Control Center Ride Management
    socket.on('sim:acceptRide', ({ driverId }) => {
      rideRequestManager.acceptRequest(driverId);
    });

    socket.on('sim:rejectRide', ({ driverId }) => {
      rideRequestManager.rejectRequest(driverId);
    });

    socket.on('sim:completeRide', ({ driverId }) => {
      rideRequestManager.completeRide(driverId);
    });
  });


  sim.start();

  const PORT = process.env.PORT || 3000;
  server.listen(PORT, () => {
    console.log(`RideX Simulator running at http://localhost:${PORT}`);
    console.log(`(Telemetry is emitted via Socket.IO - ready for Kafka pipeline integration)`);
  });
}

main().catch(err => {
  console.error("Failed to start server:", err);
});
