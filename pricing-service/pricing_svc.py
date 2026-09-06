import requests
import h3
import asyncio
import time

class Location():
    def __init__(self,lat:str,long:str):
        self.lat = lat
        self.long = long


class PricingSvc():

    def __init__(self, current_context_db, historic_context_db, geo_store, rider_model, driver_model, base_price, price_per_km):
        self.base_price = base_price
        self.price_per_km = price_per_km
        self.current_context_db = current_context_db
        self.historic_context_db = historic_context_db
        self.geo_store = geo_store          # GeoStore interface (ISP / DIP)
        self.rider_model = rider_model
        self.driver_model = driver_model

    async def _calculate_distance(self, pickup: Location, drop: Location):
        url = f"http://router.project-osrm.org/route/v1/driving/{pickup.long},{pickup.lat};{drop.long},{drop.lat}"
        print(f"  [OSRM] Requesting route: ({pickup.lat},{pickup.long}) → ({drop.lat},{drop.long})")
        t0 = time.time()
        response = await asyncio.to_thread(requests.get, url)
        elapsed = (time.time() - t0) * 1000
        data = response.json()
        if data.get("routes"):
            dist = data["routes"][0]["distance"] / 1000.0
            dur  = data["routes"][0]["duration"] / 60.0
            print(f"  [OSRM] ✓ Route found in {elapsed:.0f}ms → distance={dist:.2f} km, duration={dur:.2f} mins")
        else:
            print(f"  [OSRM] ✗ No route found ({elapsed:.0f}ms), using fallback values")
        return data

    async def _get_current_context(self, pickup: Location):
        r7_hex = h3.latlng_to_cell(float(pickup.lat), float(pickup.long), 7)
        r6_hex = h3.cell_to_parent(r7_hex, 6)
        print(f"  [REDIS] Fetching current context → H3 R7={r7_hex}, R6={r6_hex}")
        
        commands = [
            ('HGETALL', f"surge:h3_r6:{r6_hex}"),
            ('PFCOUNT', f"zone_density:{r7_hex}"),
            ('HGETALL', f"zone:{r6_hex}:driver_profile")
        ]
        t0 = time.time()
        results = await asyncio.to_thread(self.current_context_db.pipeline_execute, commands)
        elapsed = (time.time() - t0) * 1000

        surge_data   = results[0] or {}
        driver_count = results[1]
        driver_profile = results[2] or {}

        print(f"  [REDIS] ✓ Pipeline executed in {elapsed:.0f}ms")
        print(f"  [REDIS]   surge_data     = {surge_data if surge_data else '(empty — no live surge)'}")
        print(f"  [REDIS]   driver_count   = {driver_count} drivers in zone")
        print(f"  [REDIS]   driver_profile = {driver_profile if driver_profile else '(empty — using defaults)'}")

        return {
            "surge": surge_data,
            "driver_count": driver_count,
            "driver_profile": driver_profile
        }

    async def _get_historic_context(self, rider_id: str):
        print(f"  [POSTGRES] Fetching historic context for rider_id={rider_id}")
        query = "SELECT * FROM riders WHERE rider_id = %s"
        t0 = time.time()
        result = await asyncio.to_thread(self.historic_context_db.read, query, (rider_id,))
        elapsed = (time.time() - t0) * 1000
        
        if result:
            ctx = result[0]
            print(f"  [POSTGRES] ✓ Rider found in {elapsed:.0f}ms")
            print(f"  [POSTGRES]   name={ctx.get('name')}, price_sensitivity={ctx.get('price_sensitivity_score')}, "
                  f"avg_accepted_price={ctx.get('avg_accepted_price')}, max_surge_accepted={ctx.get('max_surge_accepted')}, "
                  f"cancellation_rate={ctx.get('cancellation_rate')}")
            return ctx
        else:
            print(f"  [POSTGRES] ✗ Rider not found ({elapsed:.0f}ms), using defaults")
            return {}

    async def _find_nearby_virtual_stop(self, location: Location, radius_m: int = 400):
        lat = float(location.lat)
        lng = float(location.long)
        r7_hex = h3.latlng_to_cell(lat, lng, 7)
        key = f"virtual_stops:{r7_hex}"
        print(f"  [REDIS/GEO] Searching virtual stops near ({lat},{lng}), key={key}, radius={radius_m}m")

        def _redis_geosearch():
            try:
                results = self.geo_store.geosearch(
                    key,
                    longitude=lng,
                    latitude=lat,
                    radius=radius_m,
                    unit="m",
                    sort="ASC",
                    count=1,
                    with_coord=True,
                    with_dist=True
                )
                return results
            except Exception as e:
                print(f"  [REDIS/GEO] ✗ geosearch exception: {e}")
                return []

        t0 = time.time()
        results = await asyncio.to_thread(_redis_geosearch)
        elapsed = (time.time() - t0) * 1000

        if not results:
            print(f"  [REDIS/GEO] ✗ No virtual stop found within {radius_m}m ({elapsed:.0f}ms) → shared ride not available for this end")
            return None

        stop_id, distance_m, (stop_lng, stop_lat) = results[0]
        print(f"  [REDIS/GEO] ✓ Virtual stop found in {elapsed:.0f}ms → stop_id={stop_id}, distance={distance_m:.1f}m")
        return {
            "stop_id":    stop_id,
            "lat":        round(stop_lat, 6),
            "lng":        round(stop_lng, 6),
            "distance_m": round(distance_m, 1)
        }


    async def estimate_price(self, pickup: Location, drop: Location, rider_id: str):
        t_total = time.time()
        print(f"\n{'='*60}")
        print(f"[PRICING] New estimate request")
        print(f"[PRICING]   rider_id = {rider_id}")
        print(f"[PRICING]   pickup   = ({pickup.lat}, {pickup.long})")
        print(f"[PRICING]   drop     = ({drop.lat}, {drop.long})")
        print(f"[PRICING] Launching parallel data fetches...")
       
        route_task     = asyncio.create_task(self._calculate_distance(pickup, drop))
        redis_task     = asyncio.create_task(self._get_current_context(pickup))
        postgres_task  = asyncio.create_task(self._get_historic_context(rider_id))
        vs_pickup_task = asyncio.create_task(self._find_nearby_virtual_stop(pickup))
        vs_drop_task   = asyncio.create_task(self._find_nearby_virtual_stop(drop))
        
        route_data, current_context, historic_context, vs_pickup, vs_drop = await asyncio.gather(
            route_task, redis_task, postgres_task, vs_pickup_task, vs_drop_task
        )

        # ── Distance & Duration ───────────────────────────────────────────────
        try:
            distance_km   = route_data['routes'][0]['distance'] / 1000.0
            duration_mins = route_data['routes'][0]['duration'] / 60.0
        except (KeyError, IndexError):
            print(f"  [PRICING] ⚠ OSRM fallback: using distance=5.0km, duration=15.0mins")
            distance_km   = 5.0
            duration_mins = 15.0

        # ── Base Fare ─────────────────────────────────────────────────────────
        base_fare = self.base_price + (distance_km * self.price_per_km) + (duration_mins * 2.0)
        print(f"\n[PRICING] Base Fare Calculation")
        print(f"[PRICING]   base_price({self.base_price}) + dist({distance_km:.2f}km × ₹{self.price_per_km}/km)"
              f" + duration({duration_mins:.2f}min × ₹2.0) = ₹{base_fare:.2f}")

        # ── Surge Sweep ───────────────────────────────────────────────────────
        surge_data = current_context.get("surge") or {}
        base_surge = float(surge_data.get("multiplier", 1.0))
        print(f"\n[PRICING] Surge: live_multiplier={base_surge}")

        SWEEP_POINTS = [1.0, 1.2, 1.5, 1.8, 2.0, 2.5]
        multipliers = [s for s in SWEEP_POINTS if s <= max(base_surge, 1.0)]
        if max(base_surge, 1.0) not in multipliers:
            multipliers.append(max(base_surge, 1.0))
            multipliers.sort()
        print(f"[PRICING] Surge sweep points: {multipliers}")

        # ── Build ML Scenarios ────────────────────────────────────────────────
        print(f"\n[PRICING] Building {len(multipliers)} ML scenarios for each model...")
        rider_scenarios  = []
        driver_scenarios = []
        driver_profile   = current_context.get("driver_profile") or {}

        for m in multipliers:
            final_price   = base_fare * m
            driver_payout = final_price * 0.75
            
            r_scenario = {
                "final_price_offered":    final_price,
                "surge_multiplier":       m,
                "base_fare":              base_fare,
                "price_sensitivity_score": float(historic_context.get("price_sensitivity_score", 0.5)),
                "avg_accepted_price":     float(historic_context.get("avg_accepted_price", base_fare)),
                "max_surge_accepted":     float(historic_context.get("max_surge_accepted", 1.0)),
                "cancellation_rate":      float(historic_context.get("cancellation_rate", 0.0))
            }
            rider_scenarios.append(r_scenario)

            d_scenario = {
                "fare_offered":           driver_payout,
                "surge_multiplier":       m,
                "base_fare":              base_fare,
                "estimated_trip_distance": distance_km,
                "estimated_trip_duration": duration_mins,
                "min_accepted_fare":      float(driver_profile.get("avg_min_accepted_fare", 50.0)),
                "min_surge_to_move":      float(driver_profile.get("avg_min_surge_to_move", 1.2)),
                "acceptance_rate":        float(driver_profile.get("avg_acceptance_rate", 0.8))
            }
            driver_scenarios.append(d_scenario)

        # ── ML Inference ──────────────────────────────────────────────────────
        print(f"\n[ML] Running Rider model...")
        t0 = time.time()
        rider_probs = self.rider_model.batch_predict(rider_scenarios)
        print(f"[ML] ✓ Rider model done in {(time.time()-t0)*1000:.1f}ms → P_rider per surge: "
              + ", ".join([f"{m}x→{p:.3f}" for m, p in zip(multipliers, rider_probs)]))

        print(f"[ML] Running Driver model...")
        t0 = time.time()
        driver_probs = self.driver_model.batch_predict(driver_scenarios)
        print(f"[ML] ✓ Driver model done in {(time.time()-t0)*1000:.1f}ms → P_driver per surge: "
              + ", ".join([f"{m}x→{p:.3f}" for m, p in zip(multipliers, driver_probs)]))

        # ── Expected Revenue & Best Surge Selection ───────────────────────────
        expected_revenues = [
            rider_scenarios[i]["final_price_offered"] * rider_probs[i] * driver_probs[i]
            for i in range(len(multipliers))
        ]
        print(f"\n[PRICING] Expected Revenue per surge point:")
        for i, (m, er) in enumerate(zip(multipliers, expected_revenues)):
            print(f"[PRICING]   surge={m}x → price=₹{rider_scenarios[i]['final_price_offered']:.2f}, "
                  f"P_rider={rider_probs[i]:.3f}, P_driver={driver_probs[i]:.3f}, ER=₹{er:.3f}")

        best_idx = expected_revenues.index(max(expected_revenues))

        # Tie-breaking: prefer lower surge if ER within 5%
        for i, er in enumerate(expected_revenues):
            if multipliers[i] < multipliers[best_idx]:
                if abs(er - expected_revenues[best_idx]) / expected_revenues[best_idx] < 0.05:
                    print(f"[PRICING] Tie-break: preferring lower surge {multipliers[i]}x over {multipliers[best_idx]}x (ER within 5%)")
                    best_idx = i

        print(f"[PRICING] ★ Best surge selected: {multipliers[best_idx]}x → price=₹{rider_scenarios[best_idx]['final_price_offered']:.2f}")

        # ── Direct Ride Option ────────────────────────────────────────────────
        SHARED_DISCOUNT   = 0.70  # 30% off
        ETA_PENALTY_MINS  = 4     # shared adds ~4 min

        direct_option = {
            "price":            round(rider_scenarios[best_idx]["final_price_offered"], 2),
            "eta_mins":         round(duration_mins, 1),
            "surge":            multipliers[best_idx],
            "driver_payout":    round(driver_scenarios[best_idx]["fare_offered"], 2),
            "P_rider":          round(rider_probs[best_idx], 3),
            "P_driver":         round(driver_probs[best_idx], 3),
            "expected_revenue": round(expected_revenues[best_idx], 2),
        }
        print(f"\n[PRICING] Direct Option → price=₹{direct_option['price']}, "
              f"driver_payout=₹{direct_option['driver_payout']}, eta={direct_option['eta_mins']}min")

        # ── Shared Ride Option ────────────────────────────────────────────────
        shared_option = None
        if vs_pickup is not None and vs_drop is not None:
            shared_price  = round(direct_option["price"] * SHARED_DISCOUNT, 2)
            shared_option = {
                "price":               shared_price,
                "eta_mins":            round(duration_mins + ETA_PENALTY_MINS, 1),
                "discount_pct":        30,
                "pickup_virtual_stop": vs_pickup,
                "drop_virtual_stop":   vs_drop,
            }
            print(f"[PRICING] Shared Option → price=₹{shared_price} (30% off), "
                  f"pickup_stop={vs_pickup['stop_id']} ({vs_pickup['distance_m']}m walk), "
                  f"drop_stop={vs_drop['stop_id']} ({vs_drop['distance_m']}m walk)")
        else:
            missing = []
            if vs_pickup is None: missing.append("pickup")
            if vs_drop is None:   missing.append("drop")
            print(f"[PRICING] Shared Option → NOT AVAILABLE (no virtual stop found near: {', '.join(missing)})")

        elapsed_total = (time.time() - t_total) * 1000
        print(f"\n[PRICING] ✓ Estimate complete in {elapsed_total:.0f}ms total")
        print(f"{'='*60}\n")

        return {
            "base_fare":     round(base_fare, 2),
            "distance_km":   round(distance_km, 2),
            "duration_mins": round(duration_mins, 2),
            "direct":        direct_option,
            "shared":        shared_option,
        }
