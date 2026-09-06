package main

import (
	"context"
	"fmt"
	"math"
	"net/http"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	h3 "github.com/uber/h3-go/v4"
)

// ── HTTP Handlers ─────────────────────────────────────────────────────────────

type MatchHandler struct {
	svc            *MatchSvc
	hub            *WebSocketNotifier
	activeMu       sync.Mutex
	activeSearches map[string]context.CancelFunc // riderID -> cancelFunc
}

func NewMatchHandler(svc *MatchSvc, hub *WebSocketNotifier) *MatchHandler {
	return &MatchHandler{
		svc:            svc,
		hub:            hub,
		activeSearches: make(map[string]context.CancelFunc),
	}
}

func (h *MatchHandler) CancelSearch(riderID string) {
	h.activeMu.Lock()
	cancel, exists := h.activeSearches[riderID]
	if exists {
		delete(h.activeSearches, riderID)
	}
	h.activeMu.Unlock()

	if exists && cancel != nil {
		fmt.Printf("[Matching] Rider %s cancelled search — aborting background search context\n", riderID)
		cancel()
	}
}

// POST /match/direct — Non-blocking! Returns 202 Accepted immediately with SEARCHING status.
// The matching search runs in a background goroutine and pushes real-time updates over WebSocket.
func (h *MatchHandler) BookDirect(c *gin.Context) {
	var body struct {
		RiderID     string  `json:"rider_id" binding:"required"`
		PickupLat   float64 `json:"pickup_lat" binding:"required"`
		PickupLng   float64 `json:"pickup_lng" binding:"required"`
		DropLat     float64 `json:"drop_lat" binding:"required"`
		DropLng     float64 `json:"drop_lng" binding:"required"`
		FareOffered float64 `json:"fare_offered" binding:"required"`
	}
	if err := c.ShouldBindJSON(&body); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}

	cell, err := h3.LatLngToCell(h3.NewLatLng(body.PickupLat, body.PickupLng), 7)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid pickup coordinates"})
		return
	}
	pickupH3 := cell.String()

	req := RideRequest{
		RiderID:     body.RiderID,
		RiderIDs:    []string{body.RiderID},
		Pickup:      Location{Lat: body.PickupLat, Lng: body.PickupLng, H3Index: pickupH3},
		Drop:        Location{Lat: body.DropLat, Lng: body.DropLng},
		FareOffered: body.FareOffered,
		Type:        Direct,
	}

	searchID := uuid.NewString()

	fmt.Printf("\n============================================================\n")
	fmt.Printf("[Matching] Direct Ride Search Started (Async)\n")
	fmt.Printf("  SearchID: %s\n", searchID)
	fmt.Printf("  Rider:    %s\n", req.RiderID)
	fmt.Printf("  Pickup:   (%.6f, %.6f) [H3 R7: %s]\n", req.Pickup.Lat, req.Pickup.Lng, req.Pickup.H3Index)
	fmt.Printf("  Drop:     (%.6f, %.6f)\n", req.Drop.Lat, req.Drop.Lng)
	fmt.Printf("  Fare:     ₹%.2f\n", req.FareOffered)
	fmt.Printf("============================================================\n")

	// Return immediately with 202 Accepted — do NOT block HTTP connection!
	c.JSON(http.StatusAccepted, gin.H{
		"status":    "SEARCHING",
		"search_id": searchID,
		"message":   "Finding nearby drivers. Real-time updates will be sent via WebSocket.",
	})

	// Cancel any previous search for this rider
	h.CancelSearch(body.RiderID)

	matchCtx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	h.activeMu.Lock()
	h.activeSearches[body.RiderID] = cancel
	h.activeMu.Unlock()

	// Run matching in background goroutine
	go func() {
		defer func() {
			cancel()
			h.activeMu.Lock()
			delete(h.activeSearches, body.RiderID)
			h.activeMu.Unlock()
		}()

		match, err := h.svc.MatchDirect(matchCtx, req)
		if err != nil {
			fmt.Printf("[Matching] ✗ Direct match failed for search %s: %v\n", searchID, err)
			_ = h.hub.NotifyRider(body.RiderID, map[string]any{
				"event":     "match_failed",
				"search_id": searchID,
				"reason":    err.Error(),
			})
			return
		}

		fmt.Printf("[Matching] ★ Match complete for search %s: MatchID=%s, Driver=%s\n", searchID, match.MatchID, match.DriverID)
		_ = h.hub.NotifyRider(body.RiderID, map[string]any{
			"event":     "driver_dispatched",
			"search_id": searchID,
			"match":     match,
		})
	}()
}

// GET /ws — unified real-time WebSocket connection for riders & drivers
// Query params:
//
//	role: "rider" (default) or "driver"
//	id: rider_id or driver_id (also checks rider_id or driver_id query params)
func (h *MatchHandler) HandleWebSocket(c *gin.Context) {
	role := c.DefaultQuery("role", "rider")
	id := c.Query("id")
	if id == "" {
		if role == "driver" {
			id = c.Query("driver_id")
		} else {
			id = c.Query("rider_id")
		}
	}
	if id == "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "id parameter is required (or rider_id / driver_id)"})
		return
	}

	conn, err := upgrader.Upgrade(c.Writer, c.Request, nil)
	if err != nil {
		fmt.Printf("[WS] Upgrade error: %v\n", err)
		return
	}

	if role == "driver" {
		h.hub.RegisterDriverConn(id, conn)
		defer h.hub.UnregisterDriverConn(id, conn)
	} else {
		h.hub.RegisterRiderConn(id, conn)
		defer h.hub.UnregisterRiderConn(id, conn)
	}

	// Read loop: process incoming real-time acknowledgments over WebSocket
	for {
		var msg struct {
			Action   string   `json:"action"`
			Accepted bool     `json:"accepted"`
			DriverID string   `json:"driver_id"`
			RiderID  string   `json:"rider_id"`
			RiderIDs []string `json:"rider_ids"`
		}
		if err := conn.ReadJSON(&msg); err != nil {
			fmt.Printf("[WS] ReadJSON error for role=%s, id=%s: %v\n", role, id, err)
			break
		}
		fmt.Printf("[WS] Received message from %s (role=%s): action=%s\n", id, role, msg.Action)

		if msg.Action == "ride_complete" {
			driverID := id
			if msg.DriverID != "" {
				driverID = msg.DriverID
			}
			h.processRideComplete(driverID, msg.RiderID, msg.RiderIDs)
		} else if msg.Action == "driver_ack" || (role == "driver" && (msg.Action == "ack" || msg.Action == "")) {
			driverID := id
			if msg.DriverID != "" {
				driverID = msg.DriverID
			}
			fmt.Printf("[WS] Received driver ACK over WebSocket: driver=%s, accepted=%v\n", driverID, msg.Accepted)
			h.hub.DriverAck(driverID, msg.Accepted)
		} else if msg.Action == "rider_ack" || (role == "rider" && (msg.Action == "ack" || msg.Action == "")) {
			riderID := id
			if msg.RiderID != "" {
				riderID = msg.RiderID
			}
			fmt.Printf("[WS] Received rider ACK over WebSocket: rider=%s, accepted=%v\n", riderID, msg.Accepted)
			h.hub.RiderAck(riderID, msg.Accepted)
		} else if msg.Action == "cancel_search" {
			riderID := id
			if msg.RiderID != "" {
				riderID = msg.RiderID
			}
			fmt.Printf("[WS] Received cancel_search from rider %s\n", riderID)
			h.CancelSearch(riderID)
		}
	}
}

// processRideComplete — called when a ride completes via WS; emits real-time WebSocket notifications
func (h *MatchHandler) processRideComplete(driverID string, riderID string, riderIDs []string) {
	fmt.Printf("\n============================================================\n")
	fmt.Printf("[Ride] Ride Completion Event Received via WS\n")
	fmt.Printf("  Driver: %s\n", driverID)
	if len(riderIDs) > 0 {
		fmt.Printf("  Riders: %v\n", riderIDs)
	} else {
		fmt.Printf("  Rider:  %s\n", riderID)
	}
	fmt.Printf("============================================================\n")

	// 1. Notify Riders over WebSocket
	rIDs := riderIDs
	if len(rIDs) == 0 && riderID != "" {
		rIDs = []string{riderID}
	}

	for _, rID := range rIDs {
		_ = h.hub.NotifyRider(rID, map[string]any{
			"event":     "ride_completed",
			"driver_id": driverID,
			"rider_id":  rID,
			"message":   "Ride completed successfully. Thank you for riding with RideX!",
			"timestamp": time.Now().UnixMilli(),
		})
	}

	// 2. Notify Driver over WebSocket
	_ = h.hub.NotifyDriverWS(driverID, map[string]any{
		"event":     "ride_completed",
		"driver_id": driverID,
		"rider_id":  riderID,
		"message":   "Ride finished. You are now available for new dispatch requests.",
		"timestamp": time.Now().UnixMilli(),
	})

	// 3. Update Redis driver status back to available
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	_ = h.svc.redis.HSet(ctx, fmt.Sprintf("driver:%s:meta", driverID), "status", "available").Err()
}

// POST /match/shared — Fix 1: returns immediately with { status: SEARCHING }.
// The 5-minute matching window runs in a goroutine.
// Result is pushed to the rider over WebSocket when found.
func (h *MatchHandler) BookShared(c *gin.Context) {
	var body struct {
		RiderID       string  `json:"rider_id" binding:"required"`
		PickupLat     float64 `json:"pickup_lat" binding:"required"`
		PickupLng     float64 `json:"pickup_lng" binding:"required"`
		DropLat       float64 `json:"drop_lat" binding:"required"`
		DropLng       float64 `json:"drop_lng" binding:"required"`
		Bearing       float64 `json:"bearing"`
		FareOffered   float64 `json:"fare_offered" binding:"required"`
		VirtualStopH3 string  `json:"virtual_stop_h3"`
	}
	if err := c.ShouldBindJSON(&body); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}

	cell, err := h3.LatLngToCell(h3.NewLatLng(body.PickupLat, body.PickupLng), 7)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid pickup coordinates"})
		return
	}
	pickupH3 := cell.String()

	// Default VirtualStopH3 to pickup H3 if not explicitly provided
	if body.VirtualStopH3 == "" {
		body.VirtualStopH3 = pickupH3
	}

	// Calculate bearing from pickup to drop if not provided
	if body.Bearing == 0 {
		dLng := (body.DropLng - body.PickupLng) * math.Pi / 180
		lat1 := body.PickupLat * math.Pi / 180
		lat2 := body.DropLat * math.Pi / 180
		y := math.Sin(dLng) * math.Cos(lat2)
		x := math.Cos(lat1)*math.Sin(lat2) - math.Sin(lat1)*math.Cos(lat2)*math.Cos(dLng)
		b := math.Atan2(y, x) * 180 / math.Pi
		body.Bearing = math.Mod(b+360, 360)
	}

	req := RideRequest{
		RiderID:       body.RiderID,
		RiderIDs:      []string{body.RiderID},
		Pickup:        Location{Lat: body.PickupLat, Lng: body.PickupLng, H3Index: pickupH3},
		Drop:          Location{Lat: body.DropLat, Lng: body.DropLng},
		Bearing:       body.Bearing,
		FareOffered:   body.FareOffered,
		VirtualStopH3: body.VirtualStopH3,
		Type:          Shared,
		Timestamp:     time.Now().UnixMilli(),
	}

	searchID := uuid.NewString()

	fmt.Printf("\n============================================================\n")
	fmt.Printf("[Matching] Shared Ride Search Started (Async)\n")
	fmt.Printf("  SearchID:     %s\n", searchID)
	fmt.Printf("  Rider:        %s\n", req.RiderID)
	fmt.Printf("  Pickup:       (%.6f, %.6f) [H3 R7: %s]\n", req.Pickup.Lat, req.Pickup.Lng, req.Pickup.H3Index)
	fmt.Printf("  Drop:         (%.6f, %.6f)\n", req.Drop.Lat, req.Drop.Lng)
	fmt.Printf("  Bearing:      %.1f°\n", req.Bearing)
	fmt.Printf("  Virtual Stop: %s\n", req.VirtualStopH3)
	fmt.Printf("  Fare Offered: ₹%.2f\n", req.FareOffered)
	fmt.Printf("============================================================\n")

	// Return immediately — do NOT block HTTP connection!
	c.JSON(http.StatusAccepted, gin.H{
		"status":          "SEARCHING",
		"search_id":       searchID,
		"virtual_stop_h3": req.VirtualStopH3,
		"bearing":         req.Bearing,
		"message":         "Searching for compatible co-riders at virtual stop. You will be notified via WebSocket.",
	})

	// Cancel any previous search for this rider
	h.CancelSearch(body.RiderID)

	matchCtx, cancel := context.WithTimeout(context.Background(), 5*time.Minute+10*time.Second)
	h.activeMu.Lock()
	h.activeSearches[body.RiderID] = cancel
	h.activeMu.Unlock()

	// Background goroutine handles the full matching window.
	// All updates flow back to riders through WebSocket pushes (NotifyRider).
	go func() {
		defer func() {
			cancel()
			h.activeMu.Lock()
			delete(h.activeSearches, body.RiderID)
			h.activeMu.Unlock()
		}()

		match, err := h.svc.MatchShared(matchCtx, req)
		if err != nil {
			// ErrRiderAlreadyMatched means the OTHER rider's goroutine won the
			// atomic claim and is handling the full dispatch. This goroutine must
			// exit silently — driver_dispatched will be sent to both riders by the
			// winning goroutine's handler below.
			if err == ErrRiderAlreadyMatched {
				fmt.Printf("[Matching] Rider %s was claimed by co-rider's goroutine, exiting silently\n", body.RiderID)
				return
			}

			// ErrRider2Rejected: Rider 2 declined the offer.
			// Rider 2 was already notified inside MatchShared.
			// Rider 1 (this rider) must be told to resume searching.
			if err == ErrRider2Rejected {
				fmt.Printf("[Matching] Co-rider rejected for rider %s, resuming search\n", body.RiderID)
				_ = h.hub.NotifyRider(body.RiderID, map[string]any{
					"event":     "co_rider_rejected",
					"search_id": searchID,
					"message":   "Co-rider declined the offer. Continuing to search...",
				})
				return
			}

			fmt.Printf("[Matching] ✗ Shared match failed for rider %s: %v\n", body.RiderID, err)
			_ = h.hub.NotifyRider(body.RiderID, map[string]any{
				"event":     "match_failed",
				"search_id": searchID,
				"reason":    err.Error(),
			})
			return
		}

		fmt.Printf("[Matching] ★ Shared match complete: MatchID=%s, Driver=%s, Riders=%v\n", match.MatchID, match.DriverID, match.RiderIDs)
		// Send driver_dispatched to ALL matched riders (both Rider 1 and Rider 2).
		// This is the single authoritative dispatch notification — MatchDirect
		// intentionally does NOT send any rider notifications, so this is the
		// only place driver_dispatched fires for a shared ride.
		for _, rID := range match.RiderIDs {
			_ = h.hub.NotifyRider(rID, map[string]any{
				"event":      "driver_dispatched",
				"search_id":  searchID,
				"match":      match,
				"drop_order": match.DropOrder,
			})
		}
	}()
}

// GetRiderByName returns a rider record by name query param.
