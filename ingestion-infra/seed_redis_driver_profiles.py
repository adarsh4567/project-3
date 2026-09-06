"""
Seed Redis with realistic zone-level driver profile aggregates
for every H3 Resolution 7 hex inside the Jamshedpur bounding box.

Key format: zone:{h3_index}:driver_profile
"""

import h3
import redis
import random

# ─── Config ───────────────────────────────────────────────────────────────────

REDIS_HOST = "localhost"
REDIS_PORT = 6379

# Jamshedpur bounding box (from simulator config.js)
BOUNDS = {
    "min_lng": 86.12, "max_lng": 86.27,
    "min_lat": 22.76, "max_lat": 22.87
}

# Named zones for persona-aware seeding
# Zone name -> rough center -> used to vary driver behavior realistically
ZONE_PROFILES = {
    "bistupur": (86.2029, 22.8046, "high_demand"),
    "sakchi":   (86.1944, 22.7954, "high_demand"),
    "telco":    (86.1731, 22.8213, "medium"),
    "kadma":    (86.2278, 22.8167, "medium"),
    "golmuri":  (86.1854, 22.8087, "low"),
    "jugsalai": (86.2096, 22.7819, "low"),
    "mango":    (86.2481, 22.8421, "medium"),
    "sonari":   (86.1681, 22.8513, "low"),
}

# Persona-based realistic ranges
PERSONA_RANGES = {
    "high_demand": {
        "avg_min_accepted_fare":  (40, 60),    # Drivers here are competitive, lower floors
        "avg_min_surge_to_move":  (1.1, 1.4),  # Will move even at modest surge
        "avg_acceptance_rate":    (0.75, 0.90) # High acceptance in busy zones
    },
    "medium": {
        "avg_min_accepted_fare":  (50, 70),
        "avg_min_surge_to_move":  (1.3, 1.6),
        "avg_acceptance_rate":    (0.60, 0.78)
    },
    "low": {
        "avg_min_accepted_fare":  (60, 90),    # Fewer drivers, higher floor expectations
        "avg_min_surge_to_move":  (1.5, 2.0),
        "avg_acceptance_rate":    (0.45, 0.65) # Picky drivers, low demand zones
    }
}

# ─── Helpers ──────────────────────────────────────────────────────────────────

def get_zone_persona(lat: float, lng: float) -> str:
    """Map a hex center coordinate to the nearest named zone persona."""
    best_zone = "low"
    best_dist = float("inf")
    for name, (z_lng, z_lat, persona) in ZONE_PROFILES.items():
        dist = ((lat - z_lat) ** 2 + (lng - z_lng) ** 2) ** 0.5
        if dist < best_dist:
            best_dist = dist
            best_zone = persona
    return best_zone


def sample_in_range(r: tuple, decimals: int = 2) -> float:
    lo, hi = r
    return round(random.uniform(lo, hi), decimals)


def get_jamshedpur_hexes(resolution: int = 7) -> set:
    """
    Fill the Jamshedpur bounding box with H3 hexes using a lat/lng grid walk.
    Returns the set of unique hex IDs.
    """
    hexes = set()
    lat = BOUNDS["min_lat"]
    lat_step = 0.005

    while lat <= BOUNDS["max_lat"]:
        lng = BOUNDS["min_lng"]
        while lng <= BOUNDS["max_lng"]:
            cell = h3.latlng_to_cell(lat, lng, resolution)
            hexes.add(cell)
            lng += 0.005
        lat += lat_step

    return hexes


# ─── Main ─────────────────────────────────────────────────────────────────────

def seed():
    r = redis.Redis(host=REDIS_HOST, port=REDIS_PORT, decode_responses=True)
    r.ping()

    hexes = get_jamshedpur_hexes(resolution=6)
    print(f"Found {len(hexes)} unique H3 Resolution-6 hexes inside Jamshedpur bounding box.")

    pipe = r.pipeline()
    seeded = 0

    for hex_id in hexes:
        # Get the lat/lng of the hex center to assign a persona
        center = h3.cell_to_latlng(hex_id)
        lat, lng = center[0], center[1]
        persona = get_zone_persona(lat, lng)
        ranges = PERSONA_RANGES[persona]

        key = f"zone:{hex_id}:driver_profile"
        profile = {
            "avg_min_accepted_fare": sample_in_range(ranges["avg_min_accepted_fare"]),
            "avg_min_surge_to_move": sample_in_range(ranges["avg_min_surge_to_move"]),
            "avg_acceptance_rate":   sample_in_range(ranges["avg_acceptance_rate"], decimals=3),
            "persona":               persona
        }

        pipe.hset(key, mapping=profile)
        seeded += 1

    pipe.execute()
    print(f"Seeded {seeded} zone driver profiles into Redis.")
    print(f"\nSample keys (first 5):")
    for hex_id in list(hexes)[:5]:
        key = f"zone:{hex_id}:driver_profile"
        print(f"  {key}: {r.hgetall(key)}")


if __name__ == "__main__":
    seed()
