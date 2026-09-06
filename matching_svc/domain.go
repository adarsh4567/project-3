package main

import "errors"

// ── Ride types ───────────────────────────────────────────────────────────────

type RideType string

const (
	Direct RideType = "DIRECT"
	Shared RideType = "SHARED"
)

// ── Rider search status (used for atomic claiming guard) ─────────────────────

type RiderStatus string

const (
	StatusSearching RiderStatus = "SEARCHING"
	StatusClaimed   RiderStatus = "CLAIMED"
	StatusMatched   RiderStatus = "MATCHED"
)

// ── Drop order: who gets dropped first in a shared ride ──────────────────────

type DropOrder struct {
	First  string // riderID dropped first
	Second string // riderID dropped second
}

// ── Core domain structs ──────────────────────────────────────────────────────

type Location struct {
	Lat     float64
	Lng     float64
	H3Index string // R7 hex, computed by handler before calling service
}

type RideRequest struct {
	RiderID       string
	RiderIDs      []string // populated for shared rides: both rider IDs together
	Pickup        Location
	Drop          Location
	Bearing       float64  // direction of travel — used for shared compatibility check
	FareOffered   float64  // confirmed price from pricing service
	VirtualStopH3 string   // set only for shared rides
	Type          RideType
	Timestamp     int64    // when the request was created
	RedisKey      string   // the exact key where the rider was found in Redis
}

type Driver struct {
	DriverID string
	Lat      float64
	Lng      float64
}

type Match struct {
	MatchID      string
	RiderIDs     []string
	DriverID     string
	Fare         float64
	DriverPayout float64   // explicit: Fare * 0.75
	DropOrder    DropOrder // who gets dropped first
}

// ── Sentinel errors ──────────────────────────────────────────────────────────

var (
	ErrNoDriversFound      = errors.New("no drivers found in search area")
	ErrDispatchTimeout     = errors.New("no driver accepted within timeout")
	ErrNoSharedMatch       = errors.New("no compatible shared rider found within window")
	ErrRider2Rejected      = errors.New("second rider rejected the shared offer")
	ErrRiderAlreadyMatched = errors.New("rider already claimed by another match")
)
