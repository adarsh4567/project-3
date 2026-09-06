import h3
import redis

# Connect to Redis
r = redis.Redis(host='localhost', port=6379, db=0)

# Jamshedpur center
center_lat, center_lng = 22.807098, 86.150678

# Get center R6 cell
center_hex = h3.latlng_to_cell(center_lat, center_lng, 6)

# Get k-ring (2 rings should cover the city)
hexes = h3.grid_disk(center_hex, 2)

for h in hexes:
    # Seed surge stats
    surge_key = f"surge:h3_r6:{h}"
    r.hset(surge_key, mapping={
        "surge_multiplier": "1.5",
        "demand_trend": "increasing",
        "supply_trend": "decreasing",
        "last_updated": "1788500000000"
    })
    
    # Seed driver profile
    profile_key = f"zone:{h}:driver_profile"
    r.hset(profile_key, mapping={
        "avg_acceptance_rate": "0.85",
        "avg_rating": "4.8",
        "active_drivers_count": "50"
    })

print(f"Seeded {len(hexes)} R6 zones in Redis for Jamshedpur.")
