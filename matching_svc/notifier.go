package main

import (
	"context"
	"fmt"
	"net/http"
	"os"
	"sync"
	"time"

	"github.com/gorilla/websocket"
)

// ── WebSocket Notifier ────────────────────────────────────────────────────────
// Satisfies the Notifier interface injected into MatchSvc.
// Supports both simulator driver pushes and real-time WebSocket streams for riders.

var upgrader = websocket.Upgrader{
	CheckOrigin: func(r *http.Request) bool { return true },
}

type WebSocketNotifier struct {
	mu          sync.RWMutex
	responses   map[string]chan bool         // key: "driver:{id}" or "rider:{id}"
	riderConns  map[string][]*websocket.Conn // key: riderID -> active WS connections
	driverConns map[string][]*websocket.Conn // key: driverID -> active WS connections
	simURL      string
	httpClient  *http.Client
}

func NewWebSocketNotifier() *WebSocketNotifier {
	simURL := os.Getenv("SIMULATOR_URL")
	if simURL == "" {
		simURL = "http://localhost:3000"
	}
	return &WebSocketNotifier{
		responses:   make(map[string]chan bool),
		riderConns:  make(map[string][]*websocket.Conn),
		driverConns: make(map[string][]*websocket.Conn),
		simURL:      simURL,
		httpClient:  &http.Client{Timeout: 5 * time.Second},
	}
}

func (n *WebSocketNotifier) RegisterRiderConn(riderID string, conn *websocket.Conn) {
	n.mu.Lock()
	defer n.mu.Unlock()
	n.riderConns[riderID] = append(n.riderConns[riderID], conn)
	fmt.Printf("[WS] Rider %s connected via WebSocket (active conns=%d)\n", riderID, len(n.riderConns[riderID]))
	_ = conn.WriteJSON(map[string]any{
		"event":    "connected",
		"role":     "rider",
		"message":  "Connected to Matching Service real-time rider notification stream",
		"rider_id": riderID,
	})
}

func (n *WebSocketNotifier) UnregisterRiderConn(riderID string, conn *websocket.Conn) {
	n.mu.Lock()
	defer n.mu.Unlock()
	conns := n.riderConns[riderID]
	for i, c := range conns {
		if c == conn {
			n.riderConns[riderID] = append(conns[:i], conns[i+1:]...)
			break
		}
	}
	conn.Close()
	fmt.Printf("[WS] Rider %s disconnected from WebSocket\n", riderID)
}

func (n *WebSocketNotifier) RegisterDriverConn(driverID string, conn *websocket.Conn) {
	n.mu.Lock()
	defer n.mu.Unlock()
	n.driverConns[driverID] = append(n.driverConns[driverID], conn)
	fmt.Printf("[WS] Driver %s connected via WebSocket (active conns=%d)\n", driverID, len(n.driverConns[driverID]))
	_ = conn.WriteJSON(map[string]any{
		"event":     "connected",
		"role":      "driver",
		"message":   "Connected to Matching Service real-time driver dispatch stream",
		"driver_id": driverID,
	})
}

func (n *WebSocketNotifier) UnregisterDriverConn(driverID string, conn *websocket.Conn) {
	n.mu.Lock()
	defer n.mu.Unlock()
	conns := n.driverConns[driverID]
	for i, c := range conns {
		if c == conn {
			n.driverConns[driverID] = append(conns[:i], conns[i+1:]...)
			break
		}
	}
	conn.Close()
	fmt.Printf("[WS] Driver %s disconnected from WebSocket\n", driverID)
}

func (n *WebSocketNotifier) NotifyDriverWS(driverID string, event any) error {
	n.mu.RLock()
	conns := n.driverConns[driverID]
	n.mu.RUnlock()
	for _, conn := range conns {
		if err := conn.WriteJSON(event); err != nil {
			fmt.Printf("[WS] Error writing to driver %s WS: %v\n", driverID, err)
		}
	}
	return nil
}

func (n *WebSocketNotifier) NotifyDriver(driverID string, req RideRequest) error {
	// Register the ack channel BEFORE sending the dispatch notification.
	// Always create a fresh channel so stale acks don't satisfy the wait.
	n.mu.Lock()
	n.responses["driver:"+driverID] = make(chan bool, 1)
	n.mu.Unlock()

	fmt.Printf("[WS/Sim] -> Dispatched ride request to driver %s: fare=%.2f\n", driverID, req.FareOffered)

	// Push directly over real-time Driver WebSocket connection if open
	_ = n.NotifyDriverWS(driverID, map[string]any{
		"event":     "ride_request",
		"driver_id": driverID,
		"rider_id":  req.RiderID,
		"rider_ids": req.RiderIDs,
		"fare":      req.FareOffered,
		"pickup":    map[string]float64{"lat": req.Pickup.Lat, "lng": req.Pickup.Lng},
		"drop":      map[string]float64{"lat": req.Drop.Lat, "lng": req.Drop.Lng},
		"type":      string(req.Type),
	})

	return nil
}

func (n *WebSocketNotifier) AwaitDriverResponse(ctx context.Context, driverID string) bool {
	n.mu.RLock()
	ch, ok := n.responses["driver:"+driverID]
	n.mu.RUnlock()
	if !ok {
		return false
	}
	select {
	case accepted := <-ch:
		return accepted
	case <-ctx.Done():
		return false
	}
}

func (n *WebSocketNotifier) NotifyRider(riderID string, event any) error {
	fmt.Printf("[WS] -> Rider %s event: %v\n", riderID, event)
	n.mu.RLock()
	conns := n.riderConns[riderID]
	n.mu.RUnlock()

	for _, conn := range conns {
		if err := conn.WriteJSON(event); err != nil {
			fmt.Printf("[WS] Error writing to rider %s WS: %v\n", riderID, err)
		}
	}
	return nil
}

// PrepareRiderAck pre-registers a response channel for riderID BEFORE the
// shared_offer notification is sent. Always create a fresh channel so stale
// responses from prior searches don't satisfy the wait.
func (n *WebSocketNotifier) PrepareRiderAck(riderID string) {
	n.mu.Lock()
	defer n.mu.Unlock()
	n.responses["rider:"+riderID] = make(chan bool, 1)
}

func (n *WebSocketNotifier) AwaitRiderResponse(ctx context.Context, riderID string) bool {
	n.mu.Lock()
	ch, exists := n.responses["rider:"+riderID]
	if !exists {
		ch = make(chan bool, 1)
		n.responses["rider:"+riderID] = ch
	}
	n.mu.Unlock()

	select {
	case accepted := <-ch:
		fmt.Printf("[WS] Rider %s responded to shared offer: accepted=%v\n", riderID, accepted)
		return accepted
	case <-ctx.Done():
		fmt.Printf("[WS] Rider %s ack timed out (30s) — treating as rejected\n", riderID)
		return false
	}
}

// DriverAck — called by a driver's WS message handler to register their response.
func (n *WebSocketNotifier) DriverAck(driverID string, accepted bool) {
	n.mu.RLock()
	ch, ok := n.responses["driver:"+driverID]
	n.mu.RUnlock()
	if ok {
		select {
		case ch <- accepted:
		default:
		}
	}
}

// RiderAck — called by a rider's WS message handler to register their response.
func (n *WebSocketNotifier) RiderAck(riderID string, accepted bool) {
	n.mu.RLock()
	ch, ok := n.responses["rider:"+riderID]
	n.mu.RUnlock()
	if ok {
		select {
		case ch <- accepted:
		default:
		}
	}
}
