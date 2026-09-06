const { getRoute } = require('./routeCache');

class RideRequestManager {
  constructor(io, sim) {
    this.io = io;
    this.sim = sim; // reference to DriverSimulator
    this.activeRequests = new Map(); // driverId -> requestData
    this.activeTrips = new Map(); // driverId -> { riderId, timestamp }
  }

  // Called when matching service sends a request to a driver
  addRequest(riderId, driverId, requestData) {
    // If driver already has a pending request, reject the new one
    if (this.activeRequests.has(driverId)) {
      return false; 
    }

    const request = {
      riderId,
      driverId,
      timestamp: Date.now(),
      data: requestData,
      timeoutId: setTimeout(() => {
        this.autoRejectRequest(driverId);
      }, 15000) // 15 seconds auto-reject
    };

    this.activeRequests.set(driverId, request);
    
    // Notify UI (do NOT include timeoutId circular reference)
    this.io.emit('ride:request', {
      riderId: request.riderId,
      driverId: request.driverId,
      timestamp: request.timestamp,
      data: request.data
    });
    return true;
  }

  // Operator manually accepts on behalf of driver
  acceptRequest(driverId) {
    const req = this.activeRequests.get(driverId);
    if (!req) return false;

    clearTimeout(req.timeoutId);
    this.activeRequests.delete(driverId);

    // Transition driver to matched
    const driver = this.sim.drivers.find(d => d.id === driverId);
    if (driver) {
      driver.status = 'matched';
      driver.matchedRiderId = req.riderId;
    }

    // Transition rider to matched
    const rider = this.sim.riders.find(r => r.id === req.riderId);
    if (rider) {
      rider.status = 'matched';
      rider.matchedDriverId = driverId;
    }

    // Track in activeTrips Map
    this.activeTrips.set(driverId, { riderId: req.riderId, riderIds: req.data.rider_ids, timestamp: Date.now() });

    this.io.emit('ride:matched', { riderId: req.riderId, driverId });
    this.io.emit('match:driverAccepted', { driverId, riderId: req.riderId });

    // Send positive ACK to Go Matching Service
    this.sendAckToMatchingService(driverId, true);

    // Dismiss other pending driver cards for this same rider
    for (const [otherDriverId, otherReq] of this.activeRequests.entries()) {
      if (otherReq.riderId === req.riderId) {
        clearTimeout(otherReq.timeoutId);
        this.activeRequests.delete(otherDriverId);
        this.io.emit('ride:rejected', { driverId: otherDriverId, riderId: req.riderId });
        this.sendAckToMatchingService(otherDriverId, false);
      }
    }

    // Route driver toward pickup, then to drop
    if (req.data && req.data.pickup && req.data.drop) {
      this.routeDriverToPickupThenDrop(driverId, req.riderId, req.data.pickup, req.data.drop);
    }

    return true;
  }

  // Route the driver to the pickup point, then to the drop point
  async routeDriverToPickupThenDrop(driverId, riderId, pickup, drop) {
    const driver = this.sim.drivers.find(d => d.id === driverId);
    if (!driver) return;

    try {
      console.log(`[RouteDriver] ${driverId} routing to pickup (${pickup.lat}, ${pickup.lng})`);
      driver.status = 'en_route_pickup';

      // Get route from current driver position to pickup
      const pickupRoute = await getRoute(
        { lat: driver.lat, lng: driver.lng },
        { lat: pickup.lat, lng: pickup.lng }
      );

      if (!pickupRoute || pickupRoute.length === 0) {
        console.warn(`[RouteDriver] No route found to pickup for driver ${driverId}`);
        return;
      }

      // Drive driver along pickup route
      driver.routePoints = pickupRoute;
      driver.currentIndex = 0;
      driver.status = 'en_route_pickup';

      // Wait for driver to reach pickup (~route steps * tick interval)
      const ticksToPickup = Math.ceil(pickupRoute.length / (this.sim.config.STEPS_PER_TICK || 2));
      const msToPickup = ticksToPickup * (this.sim.config.TICK_INTERVAL_MS || 1000);

      console.log(`[RouteDriver] ${driverId} will reach pickup in ~${Math.round(msToPickup/1000)}s`);

      await new Promise(resolve => setTimeout(resolve, msToPickup + 1000));

      // Arrived at pickup — notify rider
      console.log(`[RouteDriver] ${driverId} arrived at pickup. Now routing to drop.`);
      this.io.emit('driver:arrivedPickup', { driverId, riderId });

      // Get route from pickup to drop
      const dropRoute = await getRoute(
        { lat: pickup.lat, lng: pickup.lng },
        { lat: drop.lat, lng: drop.lng }
      );

      if (!dropRoute || dropRoute.length === 0) {
        console.warn(`[RouteDriver] No route found to drop for driver ${driverId}`);
        return;
      }

      driver.routePoints = dropRoute;
      driver.currentIndex = 0;
      driver.status = 'on_trip';
      driver.tripCountdown = Math.ceil(dropRoute.length / (this.sim.config.STEPS_PER_TICK || 2)) + 5;

      console.log(`[RouteDriver] ${driverId} en route to drop. Trip countdown: ${driver.tripCountdown} ticks`);

    } catch (err) {
      console.error(`[RouteDriver] Error routing driver ${driverId}:`, err.message);
    }
  }

  // Operator manually rejects, or timeout occurs
  rejectRequest(driverId) {
    const req = this.activeRequests.get(driverId);
    if (!req) return false;

    clearTimeout(req.timeoutId);
    this.activeRequests.delete(driverId);

    // Notify UI to clear card
    this.io.emit('ride:rejected', { driverId, riderId: req.riderId });
    this.io.emit('match:driverRejected', { driverId, riderId: req.riderId });

    // Send negative ACK to Go Matching Service
    this.sendAckToMatchingService(driverId, false);
    return true;
  }

  sendAckToMatchingService(driverId, accepted) {
    try {
      const driver = this.sim.drivers.find(d => d.id === driverId);
      if (driver && driver.ws && driver.ws.readyState === 1) { // 1 is OPEN
        if (!accepted) {
          console.trace(`[RideRequestManager] Sending negative ACK for driver ${driverId}`);
        }
        driver.ws.send(JSON.stringify({
          action: 'driver_ack',
          driver_id: driverId,
          accepted: accepted
        }));
        console.log(`[RideRequestManager] WS Ack sent to matching service: driver=${driverId}, accepted=${accepted}`);
      } else {
        console.warn(`[RideRequestManager] Cannot send WS Ack: Driver ${driverId} WS not open`);
      }
    } catch (err) {
      console.error(`[RideRequestManager] Error sending WS ack to matching service:`, err);
    }
  }

  sendRideCompletedToMatchingService(driverId, riderId, riderIds) {
    try {
      const driver = this.sim.drivers.find(d => d.id === driverId);
      if (driver && driver.ws && driver.ws.readyState === 1) {
        driver.ws.send(JSON.stringify({
          action: 'ride_complete',
          driver_id: driverId,
          rider_id: riderId || '',
          rider_ids: riderIds || null
        }));
        console.log(`[RideRequestManager] WS Ride complete notification sent to matching service: driver=${driverId}`);
      } else {
        console.warn(`[RideRequestManager] Cannot send WS Ride Complete: Driver ${driverId} WS not open`);
      }
    } catch (err) {
      console.error(`[RideRequestManager] Error sending WS ride complete to matching service:`, err);
    }
  }

  autoRejectRequest(driverId) {
    console.log(`[RideRequestManager] Auto-rejecting request for driver ${driverId} due to timeout`);
    this.rejectRequest(driverId);
  }

  // Ride completes
  completeRide(driverId) {
    const trip = this.activeTrips.get(driverId);
    let riderId = trip ? trip.riderId : null;
    let riderIds = trip ? trip.riderIds : null;
    this.activeTrips.delete(driverId);

    const driver = this.sim.drivers.find(d => d.id === driverId);
    if (driver) {
      if (!riderId) riderId = driver.matchedRiderId;
      driver.matchedRiderId = null;
      driver.status = 'available';
      this.sim.assignNewRoute(driver, 'available');
    }

    // Remove rider from sim if present
    if (riderId) {
      const riderIdx = this.sim.riders.findIndex(r => r.id === riderId);
      if (riderIdx !== -1) {
        this.sim.riders.splice(riderIdx, 1);
        this.io.emit('rider:removed', riderId);
      }
    }

    // Notify Matching Service to broadcast completion over WebSocket
    this.sendRideCompletedToMatchingService(driverId, riderId, riderIds);

    // ALWAYS emit ride:completed to UI so trip card is dismissed immediately
    this.io.emit('ride:completed', { driverId, riderId });
    console.log(`[RideRequestManager] ✓ Ride completed successfully: driver=${driverId}, rider=${riderId}`);
    return true;
  }

  getActiveRequests() {
    return Array.from(this.activeRequests.values()).map(req => {
      // Don't send the timeout object
      return {
        riderId: req.riderId,
        driverId: req.driverId,
        timestamp: req.timestamp,
        data: req.data
      };
    });
  }
}

module.exports = RideRequestManager;
