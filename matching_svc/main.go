package main

import (
	"context"
	"fmt"
	"os"
	"time"

	"github.com/gin-gonic/gin"
	goredis "github.com/redis/go-redis/v9"
)

// ── main ──────────────────────────────────────────────────────────────────────

func main() {
	redisAddr := os.Getenv("REDIS_ADDR")
	if redisAddr == "" {
		redisAddr = "localhost:6379"
	}
	port := os.Getenv("PORT")
	if port == "" {
		port = "8080"
	}

	// Adapters
	redisClient := goredis.NewClient(&goredis.Options{
		Addr:         redisAddr,
		DialTimeout:  5 * time.Second,
		ReadTimeout:  5 * time.Second,
		WriteTimeout: 5 * time.Second,
	})

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := redisClient.Ping(ctx).Err(); err != nil {
		fmt.Printf("Redis connection failed: %v\n", err)
		os.Exit(1)
	}

	// DI wiring
	hub := NewWebSocketNotifier()
	svc := NewMatchSvc(redisClient, hub)
	handler := NewMatchHandler(svc, hub)

	// Router
	r := gin.Default()
	r.GET("/ws", handler.HandleWebSocket)
	r.POST("/match/direct", handler.BookDirect)
	r.POST("/match/shared", handler.BookShared)
	r.GET("/riders", handler.GetRiderByName)
	r.GET("/health", func(c *gin.Context) { c.JSON(200, gin.H{"status": "ok"}) })

	fmt.Printf("Matching service running on 0.0.0.0:%s\n", port)
	r.Run("0.0.0.0:" + port)
}
