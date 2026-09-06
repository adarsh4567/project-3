package main

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"sort"
	"time"

	"github.com/google/uuid"
	goredis "github.com/redis/go-redis/v9"
	h3 "github.com/uber/h3-go/v4"
)

// ── Notifier interface ────────────────────────────────────────────────────────
// Defined here — no separate file needed (same philosophy as pricing service).
// The WebSocket hub implements this and is injected at startup.

type Notifier interface {
	NotifyDriver(driverID string, req RideRequest) error
	AwaitDriverResponse(ctx context.Context, driverID string) bool
	NotifyRider(riderID string, event any) error
	PrepareRiderAck(riderID string)
	AwaitRiderResponse(ctx context.Context, riderID string) bool
}

// ── MatchSvc ─────────────────────────────────────────────────────────────────

type MatchSvc struct {
	redis    *goredis.Client
	notifier Notifier
}

func NewMatchSvc(r *goredis.Client, n Notifier) *MatchSvc {
	return &MatchSvc{redis: r, notifier: n}
}

// ── Expanding k-ring search radii ────────────────────────────────────────────
// k=0 → pickup cell only (~0.7km²)
// k=1 → pickup + 6 neighbours (~1-3km radius)
// k=2 → wider ring (~3-5km radius)

var kRings = []int{0, 1, 2}

// searchDriversInRing returns all FRESH available drivers across the H3 k-ring cells.
// A driver is considered stale if its TTL score in "drivers:ttl" is older than 60 seconds.
func (s *MatchSvc) searchDriversInRing(ctx context.Context, pickupH3 string, k int) ([]Driver, error) {
	cell := h3.Cell(h3.IndexFromString(pickupH3))
	cells, err := h3.GridDisk(cell, k)
	if err != nil {
		return nil, fmt.Errorf("GridDisk error: %w", err)
	}

	// Current time in milliseconds — used to filter stale drivers.
	// Flink stores TTL as (last_seen_ts_ms + 30000), so a driver is fresh if its
	// score >= (now_ms - 60000) i.e. seen within the last 60 seconds.
	nowMs := float64(time.Now().UnixMilli())
	freshnessThreshold := nowMs - 60_000 // 60 second grace window

	var drivers []Driver
	for _, c := range cells {
		key := fmt.Sprintf("drivers:available:%s", c.String())
		members, err := s.redis.ZRange(ctx, key, 0, -1).Result()
		if err != nil {
			continue
		}
		for _, driverID := range members {
			// ── Staleness check: skip drivers not seen in the last 60s ──────
			ttlScore, ttlErr := s.redis.ZScore(ctx, "drivers:ttl", driverID).Result()
			if ttlErr != nil || ttlScore < freshnessThreshold {
				// No TTL entry OR score too old — this is a ghost driver
				fmt.Printf("   [Stale] Skipping ghost driver %s (ttl_score=%.0f, threshold=%.0f)\n",
					driverID, ttlScore, freshnessThreshold)
				continue
			}

			pos, err := s.redis.GeoPos(ctx, key, driverID).Result()
			if err != nil || len(pos) == 0 || pos[0] == nil {
				continue
			}
			drivers = append(drivers, Driver{
				DriverID: driverID,
				Lat:      pos[0].Latitude,
				Lng:      pos[0].Longitude,
			})
		}
	}
	return drivers, nil
}

// fanOutDispatch sends the ride request to all drivers concurrently.
// Returns the first driverID that accepts. Cancels all others.
func (s *MatchSvc) fanOutDispatch(ctx context.Context, drivers []Driver, req RideRequest) (string, error) {
	dispatchCtx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()

	type result struct {
		driverID string
		accepted bool
	}

	results := make(chan result, len(drivers))

	for _, d := range drivers {
		go func(drv Driver) {
			if err := s.notifier.NotifyDriver(drv.DriverID, req); err != nil {
				results <- result{drv.DriverID, false}
				return
			}
			accepted := s.notifier.AwaitDriverResponse(dispatchCtx, drv.DriverID)
			results <- result{drv.DriverID, accepted}
		}(d)
	}

	for i := 0; i < len(drivers); i++ {
		select {
		case res := <-results:
			if res.accepted {
				cancel() // signal remaining goroutines to stop waiting
				return res.driverID, nil
			}
		case <-dispatchCtx.Done():
			return "", ErrDispatchTimeout
		}
	}
	return "", ErrDispatchTimeout
}

// ── Public: MatchDirect ───────────────────────────────────────────────────────

func (s *MatchSvc) MatchDirect(ctx context.Context, req RideRequest) (*Match, error) {
	// Build the full rider list once — used for fan-out notifications.
	// For a direct ride this is just [req.RiderID]; for shared it's both riders.
	allRiderIDs := req.RiderIDs
	if len(allRiderIDs) == 0 {
		allRiderIDs = []string{req.RiderID}
	}

	for _, k := range kRings {
		drivers, err := s.searchDriversInRing(ctx, req.Pickup.H3Index, k)
		if err != nil || len(drivers) == 0 {
			fmt.Printf("[MatchDirect] Ring %d: No drivers found in H3 area\n", k)
			// Notify ALL riders (both for shared) that search is expanding.
			if k < len(kRings)-1 {
				for _, rID := range allRiderIDs {
					_ = s.notifier.NotifyRider(rID, map[string]any{
						"event": "search_expanding",
						"ring":  k + 1,
					})
				}
			}
			continue
		}

		// Sort drivers by proximity to pickup location
		sort.Slice(drivers, func(i, j int) bool {
			d1 := haversineKm(drivers[i].Lat, drivers[i].Lng, req.Pickup.Lat, req.Pickup.Lng)
			d2 := haversineKm(drivers[j].Lat, drivers[j].Lng, req.Pickup.Lat, req.Pickup.Lng)
			return d1 < d2
		})
		totalInRing := len(drivers)
		if len(drivers) > 5 {
			drivers = drivers[:5]
		}

		fmt.Printf("[MatchDirect] Ring %d: Found %d drivers in area. Dispatching to %d nearest drivers:\n", k, totalInRing, len(drivers))
		for _, d := range drivers {
			dist := haversineKm(d.Lat, d.Lng, req.Pickup.Lat, req.Pickup.Lng)
			fmt.Printf("   • %s (%.2f km away)\n", d.DriverID, dist)
		}

		driverID, err := s.fanOutDispatch(ctx, drivers, req)
		if err != nil {
			fmt.Printf("[MatchDirect] Ring %d: No drivers accepted (%v). Expanding search ring...\n", k, err)
			if k < len(kRings)-1 {
				for _, rID := range allRiderIDs {
					_ = s.notifier.NotifyRider(rID, map[string]any{
						"event": "search_expanding",
						"ring":  k + 1,
					})
				}
			}
			continue
		}

		fmt.Printf("[MatchDirect] ★ Driver %s ACCEPTED ride for riders %v!\n", driverID, allRiderIDs)
		match := &Match{
			MatchID:      uuid.NewString(),
			RiderIDs:     allRiderIDs,
			DriverID:     driverID,
			Fare:         req.FareOffered,
			DriverPayout: req.FareOffered * 0.75,
		}

		// NOTE: Do NOT call NotifyRider here.
		// For direct rides the handler goroutine sends "driver_dispatched".
		// For shared rides MatchShared → handler goroutine sends "driver_dispatched"
		// to both riders. Keeping notifications out of MatchDirect ensures there is
		// exactly ONE code path that delivers the final event to each rider.

		return match, nil
	}

	return nil, ErrNoDriversFound
}

// ── Public: MatchShared ───────────────────────────────────────────────────────
// Fix 1: This function no longer blocks the HTTP connection.
// The handler calls it in a goroutine and returns { status: SEARCHING } immediately.
// All notifications flow back through the Notifier (WebSocket push).

func (s *MatchSvc) MatchShared(ctx context.Context, req RideRequest) (*Match, error) {
	// Phase 1 — save rider to shared pool (TTL: 5 min)
	poolKey := fmt.Sprintf("shared_pool:%s", req.VirtualStopH3)
	riderKey := poolKey + ":" + req.RiderID

	// Only clean up riderKey if this search wasn't claimed by a co-rider's goroutine.
	// When claimed, the winning goroutine takes over lifecycle cleanup.
	var matchedByOther bool
	defer func() {
		if !matchedByOther {
			s.redis.Del(context.Background(), riderKey)
		}
	}()

	// Pre-clean any stale keys or claims from previous searches for this rider
	s.redis.Del(ctx, riderKey)
	s.redis.Del(ctx, fmt.Sprintf("unmatched_shared:%s:%s", req.VirtualStopH3, req.RiderID))
	s.redis.Del(ctx, fmt.Sprintf("shared:claimed:%s", req.RiderID))

	payload, _ := json.Marshal(map[string]any{
		"rider_id":        req.RiderID,
		"bearing":         req.Bearing,
		"fare_offered":    req.FareOffered,
		"virtual_stop_h3": req.VirtualStopH3,
		"pickup_lat":      req.Pickup.Lat,
		"pickup_lng":      req.Pickup.Lng,
		"drop_lat":        req.Drop.Lat,
		"drop_lng":        req.Drop.Lng,
		"status":          string(StatusSearching),
		"timestamp":       req.Timestamp,
	})
	s.redis.Set(ctx, riderKey, payload, 5*time.Minute)

	// Publish to channel so any waiting subscribers wake up instantly (Fix 4)
	pubChannel := fmt.Sprintf("shared:channel:%s", req.VirtualStopH3)
	s.redis.Publish(ctx, pubChannel, payload)

	fmt.Printf("[MatchShared] Rider %s placed in pool for virtual stop %s (bearing: %.1f°, ts: %d). Waiting for co-rider...\n",
		req.RiderID, req.VirtualStopH3, req.Bearing, req.Timestamp)

	// Phase 2 — subscribe to the virtual stop channel, sleep until a new rider joins
	searchCtx, cancel := context.WithTimeout(ctx, 2*time.Minute)
	defer cancel()

	for {
		// First check if another goroutine has already claimed or matched us
		if s.isRiderClaimedOrMatched(ctx, poolKey, req.RiderID) {
			fmt.Printf("[MatchShared] Rider %s already claimed/matched by co-rider's search, exiting silently\n", req.RiderID)
			matchedByOther = true
			return nil, ErrRiderAlreadyMatched
		}

		rider2, err := s.findCompatibleRider(searchCtx, req, poolKey, pubChannel)
		if err != nil {
			if err == ErrRiderAlreadyMatched {
				fmt.Printf("[MatchShared] Rider %s already claimed/matched by co-rider's search, exiting silently\n", req.RiderID)
				matchedByOther = true
				return nil, ErrRiderAlreadyMatched
			}
			fmt.Printf("[MatchShared] Search window ended for rider %s: %v\n", req.RiderID, err)
			s.TrackUnmatchedShared(context.Background(), req)
			return nil, ErrNoSharedMatch
		}

		fmt.Printf("[MatchShared] ★ Compatible co-rider candidate: %s (bearing: %.1f°, ts: %d)\n",
			rider2.RiderID, rider2.Bearing, rider2.Timestamp)

		if s.isRiderClaimedOrMatched(ctx, poolKey, rider2.RiderID) {
			fmt.Printf("[MatchShared] Co-rider %s already claimed or in progress, retrying\n", rider2.RiderID)
			continue
		}

		claimed := s.claimRider(ctx, req.RiderID, rider2.RiderID)
		if !claimed {
			fmt.Printf("[MatchShared] Co-rider %s was claimed by another search, retrying\n", rider2.RiderID)
			continue
		}

		s.updateRiderStatus(ctx, poolKey+":"+req.RiderID, StatusClaimed)
		s.updateRiderStatus(ctx, rider2.RedisKey, StatusClaimed)

		offerCtx, offerCancel := context.WithTimeout(ctx, 30*time.Second)

		// Determine who is the first rider (waiting in pool) and who is the second rider (joined afterwards)
		// The rider with the LARGER timestamp joined later and gets the shared_offer popup.
		// The rider with the SMALLER timestamp was waiting in the pool and gets co_rider_found.
		var newerRider *RideRequest
		var olderRider *RideRequest

		if req.Timestamp > rider2.Timestamp {
			newerRider = &req
			olderRider = rider2
		} else if rider2.Timestamp > req.Timestamp {
			newerRider = rider2
			olderRider = &req
		} else {
			// In case of exact tie, rider2 was the one found in pool or received via channel
			newerRider = rider2
			olderRider = &req
		}

		fmt.Printf("\n------------------------------------------------------------\n")
		fmt.Printf("[MatchShared] Pair Identified:\n")
		fmt.Printf("  First Rider (waiting in pool)  : %s (ts=%d, fare=₹%.2f)\n", olderRider.RiderID, olderRider.Timestamp, olderRider.FareOffered)
		fmt.Printf("  Second Rider (joined afterwards): %s (ts=%d, fare=₹%.2f)\n", newerRider.RiderID, newerRider.Timestamp, newerRider.FareOffered)
		fmt.Printf("  -> Proposing shared offer to Second Rider: %s\n", newerRider.RiderID)
		fmt.Printf("  -> Notifying First Rider co-rider found : %s\n", olderRider.RiderID)
		fmt.Printf("------------------------------------------------------------\n")

		s.notifier.PrepareRiderAck(newerRider.RiderID)

		_ = s.notifier.NotifyRider(newerRider.RiderID, map[string]any{
			"event":           "shared_offer",
			"with_rider":      olderRider.RiderID,
			"fare":            newerRider.FareOffered,
			"virtual_stop_h3": req.VirtualStopH3,
		})

		_ = s.notifier.NotifyRider(olderRider.RiderID, map[string]any{
			"event":           "co_rider_found",
			"with_rider":      newerRider.RiderID,
			"virtual_stop_h3": req.VirtualStopH3,
			"message":         "Co-rider found! Waiting for their confirmation...",
		})

		accepted := s.notifier.AwaitRiderResponse(offerCtx, newerRider.RiderID)
		offerCancel()

		if !accepted {
			fmt.Printf("[MatchShared] ✗ Rider %s did not accept shared proposal within 30s\n", newerRider.RiderID)
			s.releaseClaim(ctx, req.RiderID, rider2.RiderID)
			s.redis.Del(ctx, poolKey+":"+newerRider.RiderID)
			s.updateRiderStatus(ctx, poolKey+":"+olderRider.RiderID, StatusSearching)

			_ = s.notifier.NotifyRider(olderRider.RiderID, map[string]any{
				"event":   "co_rider_rejected",
				"message": "Co-rider did not accept the match. Continuing search...",
			})

			// If THIS rider was the newerRider who declined/timed out, exit search.
			if newerRider.RiderID == req.RiderID {
				return nil, ErrRider2Rejected
			}
			// Otherwise THIS rider is the olderRider waiting in pool, continue searching
			continue
		}

		fmt.Printf("[MatchShared] ✓ Rider %s ACCEPTED shared ride proposal!\n", newerRider.RiderID)

		// Mark both riders MATCHED before driver dispatch so no other goroutine
		// can claim either of them during the driver search window.
		s.updateRiderStatus(ctx, poolKey+":"+req.RiderID, StatusMatched)
		s.updateRiderStatus(ctx, rider2.RedisKey, StatusMatched)

		// Notify BOTH riders immediately that the pair is confirmed.
		_ = s.notifier.NotifyRider(req.RiderID, map[string]any{
			"event":  "shared_confirmed",
			"status": "CONFIRMED",
		})
		_ = s.notifier.NotifyRider(rider2.RiderID, map[string]any{
			"event":  "shared_confirmed",
			"status": "CONFIRMED",
		})

		// Phase 4 — both confirmed → find driver using direct match
		combinedFare := req.FareOffered + rider2.FareOffered

		dropOrder := optimizeDropOrder(req, *rider2)
		fmt.Printf("[MatchShared] Combined fare: ₹%.2f (R1: ₹%.2f + R2: ₹%.2f)\n", combinedFare, req.FareOffered, rider2.FareOffered)
		fmt.Printf("[MatchShared] Drop Order: 1st -> %s, 2nd -> %s\n", dropOrder.First, dropOrder.Second)

		pickupLoc := req.Pickup
		if pickupLoc.H3Index == "" {
			pickupLoc.H3Index = req.VirtualStopH3
		}

		driverReq := RideRequest{
			RiderID:       req.RiderID,
			RiderIDs:      []string{req.RiderID, rider2.RiderID},
			Pickup:        pickupLoc,
			Drop:          req.Drop,
			FareOffered:   combinedFare,
			VirtualStopH3: req.VirtualStopH3,
			Type:          Shared,
		}

		match, err := s.MatchDirect(ctx, driverReq)
		if err != nil {
			fmt.Printf("[MatchShared] ✗ Driver match failed for shared pair: %v\n", err)
			s.releaseClaim(ctx, req.RiderID, rider2.RiderID)
			s.redis.Del(ctx, poolKey+":"+req.RiderID, rider2.RedisKey)

			// Notify Rider 2 that the match failed (Rider 1 will be notified by handler.go)
			_ = s.notifier.NotifyRider(rider2.RiderID, map[string]any{
				"event":  "match_failed",
				"reason": "Driver search failed after co-rider confirmed",
			})
			return nil, err
		}
		match.DropOrder = dropOrder

		// Clean up pool keys and locks on success
		s.redis.Del(ctx, poolKey+":"+req.RiderID, rider2.RedisKey)
		s.redis.Del(ctx, fmt.Sprintf("unmatched_shared:%s:%s", req.VirtualStopH3, req.RiderID))
		s.redis.Del(ctx, fmt.Sprintf("unmatched_shared:%s:%s", req.VirtualStopH3, rider2.RiderID))
		s.releaseClaim(ctx, req.RiderID, rider2.RiderID)

		return match, nil
	}
}

// ── releaseClaim releases the distributed locks for a pair of riders ────────
func (s *MatchSvc) releaseClaim(ctx context.Context, id1, id2 string) {
	r1, r2 := id1, id2
	if r1 > r2 {
		r1, r2 = r2, r1
	}
	s.redis.Del(ctx,
		fmt.Sprintf("shared:pair:%s:%s", r1, r2),
		fmt.Sprintf("shared:claimed:%s", id1),
		fmt.Sprintf("shared:claimed:%s", id2),
	)
}

// ── claimRider — Fix 2: atomic SET NX distributed lock ───────────────────────
func (s *MatchSvc) claimRider(ctx context.Context, claimerID, targetID string) bool {
	// Deterministic pair key so neither can claim the other simultaneously
	r1, r2 := claimerID, targetID
	if r1 > r2 {
		r1, r2 = r2, r1
	}
	pairKey := fmt.Sprintf("shared:pair:%s:%s", r1, r2)
	res1, err1 := s.redis.SetNX(ctx, pairKey, claimerID, 35*time.Second).Result()
	if err1 != nil || !res1 {
		return false
	}
	targetKey := fmt.Sprintf("shared:claimed:%s", targetID)
	res2, err2 := s.redis.SetNX(ctx, targetKey, claimerID, 35*time.Second).Result()
	if err2 != nil || !res2 {
		s.redis.Del(ctx, pairKey)
		return false
	}
	claimerKey := fmt.Sprintf("shared:claimed:%s", claimerID)
	_ = s.redis.SetNX(ctx, claimerKey, claimerID, 35*time.Second).Err()
	return true
}

func (s *MatchSvc) updateRiderStatus(ctx context.Context, riderKey string, status RiderStatus) {
	data, err := s.redis.Get(ctx, riderKey).Result()
	if err != nil {
		return
	}
	var m map[string]any
	if json.Unmarshal([]byte(data), &m) != nil {
		return
	}
	m["status"] = string(status)
	updated, _ := json.Marshal(m)
	s.redis.Set(ctx, riderKey, updated, 5*time.Minute)
}

// ── getRiderStatus — Fix 5: read status before offering ──────────────────────

func (s *MatchSvc) getRiderStatus(ctx context.Context, riderKey string) RiderStatus {
	data, err := s.redis.Get(ctx, riderKey).Result()
	if err != nil {
		return StatusMatched // treat missing key as already gone
	}
	var m map[string]any
	if json.Unmarshal([]byte(data), &m) != nil {
		return StatusMatched
	}
	if s, ok := m["status"].(string); ok {
		return RiderStatus(s)
	}
	return StatusSearching
}

// isRiderClaimedOrMatched checks if a rider has already been claimed or matched,
// either in pool status or via distributed claim lock.
func (s *MatchSvc) isRiderClaimedOrMatched(ctx context.Context, poolKey, riderID string) bool {
	status := s.getRiderStatus(ctx, poolKey+":"+riderID)
	if status == StatusClaimed || status == StatusMatched {
		return true
	}
	if s.redis.Exists(ctx, fmt.Sprintf("shared:claimed:%s", riderID)).Val() > 0 {
		return true
	}
	return false
}

// ── findCompatibleRider — Fix 4: Pub/Sub instead of polling ──────────────────
// Goroutine sleeps until Redis publishes a new rider joining the same stop.
// Zero Redis queries while waiting. Wakes up instantly on new arrival.

func (s *MatchSvc) findCompatibleRider(ctx context.Context, req RideRequest, poolKey, pubChannel string) (*RideRequest, error) {
	// First check if we have already been claimed or matched before subscribing
	if s.isRiderClaimedOrMatched(ctx, poolKey, req.RiderID) {
		return nil, ErrRiderAlreadyMatched
	}

	sub := s.redis.Subscribe(ctx, pubChannel)
	defer sub.Close()

	ch := sub.Channel()

	// Check existing live pool immediately in case a co-rider is already waiting
	if r2 := s.scanPool(ctx, req, poolKey); r2 != nil {
		return r2, nil
	}

	ticker := time.NewTicker(300 * time.Millisecond)
	defer ticker.Stop()

	for {
		select {
		case <-ctx.Done():
			return nil, ErrNoSharedMatch
		case <-ticker.C:
			// If another goroutine has claimed or matched us, exit cleanly.
			if s.isRiderClaimedOrMatched(ctx, poolKey, req.RiderID) {
				return nil, ErrRiderAlreadyMatched
			}
		case msg, ok := <-ch:
			if !ok {
				return nil, ErrNoSharedMatch
			}
			r2 := s.parseAndCheck(req, msg.Payload)
			if r2 != nil {
				r2.RedisKey = poolKey + ":" + r2.RiderID
				return r2, nil
			}
		}
	}
}

// scanPool checks riders already in the Redis pool at the time of subscription.
func (s *MatchSvc) scanPool(ctx context.Context, req RideRequest, poolKey string) *RideRequest {
	keys, _ := s.redis.Keys(ctx, poolKey+":*").Result()
	for _, key := range keys {
		data, err := s.redis.Get(ctx, key).Result()
		if err != nil {
			continue
		}
		r2 := s.parseAndCheck(req, data)
		if r2 != nil {
			if s.isRiderClaimedOrMatched(ctx, poolKey, r2.RiderID) {
				continue
			}
			r2.RedisKey = key
			return r2
		}
	}
	return nil
}

// parseAndCheck parses a pool entry JSON and checks bearing compatibility.
func (s *MatchSvc) parseAndCheck(req RideRequest, payload string) *RideRequest {
	var m map[string]any
	if json.Unmarshal([]byte(payload), &m) != nil {
		return nil
	}
	riderID, _ := m["rider_id"].(string)
	if riderID == "" || riderID == req.RiderID {
		return nil
	}

	status, _ := m["status"].(string)
	if status != "" && status != string(StatusSearching) {
		return nil
	}

	bearing2, _ := m["bearing"].(float64)
	if !isBearingCompatible(req.Bearing, bearing2) {
		return nil
	}

	fare, _ := m["fare_offered"].(float64)
	pLat, _ := m["pickup_lat"].(float64)
	pLng, _ := m["pickup_lng"].(float64)
	dLat, _ := m["drop_lat"].(float64)
	dLng, _ := m["drop_lng"].(float64)
	vStop, _ := m["virtual_stop_h3"].(string)
	rType, _ := m["type"].(string)
	if rType == "" {
		rType = string(Shared)
	}

	var ts int64
	switch v := m["timestamp"].(type) {
	case float64:
		ts = int64(v)
	case int64:
		ts = v
	case int:
		ts = int64(v)
	case json.Number:
		ts, _ = v.Int64()
	case string:
		fmt.Sscanf(v, "%d", &ts)
	}

	return &RideRequest{
		RiderID:       riderID,
		FareOffered:   fare,
		VirtualStopH3: vStop,
		Pickup:        Location{Lat: pLat, Lng: pLng},
		Drop:          Location{Lat: dLat, Lng: dLng},
		Bearing:       bearing2,
		Type:          RideType(rType),
		Timestamp:     ts,
	}
}

// ── TrackUnmatchedShared ───────────────────────────────────────────────────────

func (s *MatchSvc) TrackUnmatchedShared(ctx context.Context, req RideRequest) {
	if req.Type != Shared {
		return
	}

	poolKey := fmt.Sprintf("unmatched_shared:%s", req.VirtualStopH3)
	riderKey := poolKey + ":" + req.RiderID

	payload, _ := json.Marshal(map[string]any{
		"rider_id":        req.RiderID,
		"bearing":         req.Bearing,
		"fare_offered":    req.FareOffered,
		"pickup_lat":      req.Pickup.Lat,
		"pickup_lng":      req.Pickup.Lng,
		"drop_lat":        req.Drop.Lat,
		"drop_lng":        req.Drop.Lng,
		"status":          string(StatusSearching),
		"type":            string(Shared),
		"virtual_stop_h3": req.VirtualStopH3,
		"timestamp":       req.Timestamp,
	})
	s.redis.Set(ctx, riderKey, payload, 5*time.Minute)
}

func calculateBearing(lat1, lng1, lat2, lng2 float64) float64 {
	dLng := (lng2 - lng1) * math.Pi / 180
	l1 := lat1 * math.Pi / 180
	l2 := lat2 * math.Pi / 180
	y := math.Sin(dLng) * math.Cos(l2)
	x := math.Cos(l1)*math.Sin(l2) - math.Sin(l1)*math.Cos(l2)*math.Cos(dLng)
	b := math.Atan2(y, x) * 180 / math.Pi
	return math.Mod(b+360, 360)
}

// ── optimizeDropOrder — Fix 6: decide who gets dropped first ─────────────────
// Simple heuristic: the rider whose drop is closer to the virtual stop
// (i.e., shorter extra detour) gets dropped second; the farther one first.

func optimizeDropOrder(r1, r2 RideRequest) DropOrder {
	d1 := haversineKm(r1.Pickup.Lat, r1.Pickup.Lng, r1.Drop.Lat, r1.Drop.Lng)
	d2 := haversineKm(r2.Pickup.Lat, r2.Pickup.Lng, r2.Drop.Lat, r2.Drop.Lng)
	if d1 >= d2 {
		// r1 travels further → drop r2 first (shorter stop), then r1
		return DropOrder{First: r2.RiderID, Second: r1.RiderID}
	}
	return DropOrder{First: r1.RiderID, Second: r2.RiderID}
}

// haversineKm returns the great-circle distance in km between two lat/lng points.
func haversineKm(lat1, lng1, lat2, lng2 float64) float64 {
	const R = 6371.0
	dLat := (lat2 - lat1) * math.Pi / 180
	dLng := (lng2 - lng1) * math.Pi / 180
	a := math.Sin(dLat/2)*math.Sin(dLat/2) +
		math.Cos(lat1*math.Pi/180)*math.Cos(lat2*math.Pi/180)*
			math.Sin(dLng/2)*math.Sin(dLng/2)
	return R * 2 * math.Atan2(math.Sqrt(a), math.Sqrt(1-a))
}

// isBearingCompatible returns true if two bearings are within 45° of each other.
func isBearingCompatible(b1, b2 float64) bool {
	diff := math.Abs(b1 - b2)
	return math.Min(diff, 360-diff) < 45.0
}
