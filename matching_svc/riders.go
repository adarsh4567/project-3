package main

import (
	"context"
	"fmt"
	"net/http"
	"os"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"
)

// ── RiderStore — thin Postgres query layer for rider lookup ───────────────────

type RiderStore struct {
	connStr string
}

func NewRiderStore() *RiderStore {
	host := os.Getenv("PG_HOST")
	if host == "" {
		host = "localhost"
	}
	port := os.Getenv("PG_PORT")
	if port == "" {
		port = "5432"
	}
	user := os.Getenv("PG_USER")
	if user == "" {
		user = "myuser"
	}
	password := os.Getenv("PG_PASSWORD")
	if password == "" {
		password = "mysecurepassword"
	}
	dbname := os.Getenv("PG_DB")
	if dbname == "" {
		dbname = "mydatabase"
	}
	return &RiderStore{
		connStr: fmt.Sprintf("postgres://%s:%s@%s:%s/%s", user, password, host, port, dbname),
	}
}

type RiderProfile struct {
	RiderID string `json:"rider_id"`
	Name    string `json:"name"`
	Phone   string `json:"phone"`
	Email   string `json:"email"`
}

// GetByName looks up a rider by exact (case-insensitive) name match.
func (rs *RiderStore) GetByName(name string) (*RiderProfile, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	conn, err := pgx.Connect(ctx, rs.connStr)
	if err != nil {
		return nil, fmt.Errorf("postgres connect: %w", err)
	}
	defer conn.Close(ctx)

	var r RiderProfile
	err = conn.QueryRow(ctx,
		`SELECT rider_id::text, name, phone, email
		   FROM riders
		  WHERE LOWER(TRIM(name)) = LOWER(TRIM($1))
		  LIMIT 1`,
		strings.TrimSpace(name),
	).Scan(&r.RiderID, &r.Name, &r.Phone, &r.Email)

	if err == pgx.ErrNoRows {
		return nil, nil // not found
	}
	if err != nil {
		return nil, fmt.Errorf("query: %w", err)
	}
	return &r, nil
}

// ── Handler method — GET /riders?name=Shweta+Sharma ──────────────────────────

func (h *MatchHandler) GetRiderByName(c *gin.Context) {
	name := strings.TrimSpace(c.Query("name"))
	if name == "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "name query parameter is required"})
		return
	}

	store := NewRiderStore()
	rider, err := store.GetByName(name)
	if err != nil {
		fmt.Printf("[Riders] DB error for name=%q: %v\n", name, err)
		c.JSON(http.StatusInternalServerError, gin.H{"error": "database error"})
		return
	}
	if rider == nil {
		c.JSON(http.StatusNotFound, gin.H{"error": "rider not found"})
		return
	}

	fmt.Printf("[Riders] Login: name=%q → rider_id=%s\n", rider.Name, rider.RiderID)
	c.JSON(http.StatusOK, rider)
}
