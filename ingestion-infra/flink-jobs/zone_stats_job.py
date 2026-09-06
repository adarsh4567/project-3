"""
RideX ZoneStatsJob — PyFlink 2.1
Reads driver_gps and ride_requests from Kafka.
Computes per-zone supply + demand over a 5-minute tumbling window.
Writes to Redis: HSET zone:stats:{zone_id} supply N demand M
"""

import json
import os

from pyflink.common import WatermarkStrategy, Duration
from pyflink.common.serialization import SimpleStringSchema
from pyflink.datastream import StreamExecutionEnvironment
from pyflink.datastream.connectors.kafka import (
    KafkaSource,
    KafkaOffsetsInitializer,
)
from pyflink.datastream.functions import MapFunction, SinkFunction
from pyflink.datastream.window import TumblingEventTimeWindows
from pyflink.common.time import Time
import h3

KAFKA_BROKER   = os.getenv("KAFKA_BROKER", "kafka:29092")
REDIS_HOST     = os.getenv("REDIS_HOST", "redis")
REDIS_PORT     = int(os.getenv("REDIS_PORT", "6379"))
WINDOW_MINUTES = int(os.getenv("WINDOW_MINUTES", "5"))
JAR_PATH       = os.getenv(
    "KAFKA_JAR",
    "file:///opt/flink/lib/flink-sql-connector-kafka.jar"
)



# ── Parsing helpers ──────────────────────────────────────────────────────────

class ParseDriverEvent(MapFunction):
    def map(self, raw: str):
        try:
            d = json.loads(raw)
            driver_id = d.get("driver_id")
            ts = d.get("timestamp", 0)
            status = d.get("status", "unknown")
            return (
                d.get("hex_id", "unknown"),
                {driver_id: (ts, status)}, # drivers dict
                {},                        # riders dict (empty)
                ts
            )
        except Exception:
            return ("unknown", {}, {}, 0)

class ParseRiderEvent(MapFunction):
    def map(self, raw: str):
        try:
            d = json.loads(raw)
            rider_id = d.get("rider_id")
            ts = d.get("timestamp", 0)
            status = d.get("status", "unknown")
            return (
                d.get("hex_id", "unknown"),
                {},                        # drivers dict (empty)
                {rider_id: (ts, status)},  # riders dict
                ts
            )
        except Exception:
            return ("unknown", {}, {}, 0)

def merge_states(a, b):
    zone_id = a[0]
    merged_drivers = dict(a[1])
    merged_riders = dict(a[2])

    for driver_id, (ts, status) in b[1].items():
        if driver_id not in merged_drivers or ts > merged_drivers[driver_id][0]:
            merged_drivers[driver_id] = (ts, status)

    for rider_id, (ts, status) in b[2].items():
        if rider_id not in merged_riders or ts > merged_riders[rider_id][0]:
            merged_riders[rider_id] = (ts, status)

    return (zone_id, merged_drivers, merged_riders, max(a[3], b[3]))

class ComputeSupplyDemand(MapFunction):
    def map(self, value):
        zone_id, drivers_dict, riders_dict, ts = value
        
        supply = sum(1 for (t, s) in drivers_dict.values() if s == "available")
        demand = sum(1 for (t, s) in riders_dict.values() if s == "searching")
        
        return (zone_id, supply, demand, ts)

class RedisSupplyDemandSink(MapFunction):
    def open(self, runtime_context):
        import redis
        self._r = redis.Redis(host=REDIS_HOST, port=REDIS_PORT, decode_responses=True)

    def map(self, value):
        zone_id, supply, demand, ts = value
        if zone_id == "unknown":
            return value
        key = f"supply_demand:h3_{zone_id}"
        self._r.hset(key, mapping={"supply": supply, "demand": demand, "timestamp": ts})
        self._r.expire(key, 600)
        return value

# ── Surge calculation (Res 6) ────────────────────────────────────────────────

class MapToRes6(MapFunction):
    def map(self, value):
        res7_hex, supply, demand, ts = value
        if res7_hex == "unknown":
            return ("unknown", 0, 0, 0)
        res6_hex = h3.cell_to_parent(res7_hex, 6)
        return (res6_hex, supply, demand, ts)

class CalculateSurge(MapFunction):
    def map(self, value):
        res6_hex, total_supply, total_demand, ts = value
        
        effective_supply = total_supply if total_supply > 0 else 1
        ratio = total_demand / effective_supply
        
        if ratio < 1.0:
            multiplier = 1.0
        elif 1.0 <= ratio < 2.0:
            multiplier = 1.2
        elif 2.0 <= ratio < 3.0:
            multiplier = 1.5
        elif 3.0 <= ratio <= 5.0:
            multiplier = 2.0
        else:
            multiplier = 2.5
            
        return (res6_hex, multiplier, round(ratio, 2), ts)

class RedisSurgeSink(MapFunction):
    def open(self, runtime_context):
        import redis
        self._r = redis.Redis(host=REDIS_HOST, port=REDIS_PORT, decode_responses=True)

    def map(self, value):
        res6_hex, multiplier, ratio, ts = value
        if res6_hex == "unknown":
            return value
            
        key = f"surge:h3_r6:{res6_hex}"
        self._r.hset(key, mapping={"multiplier": multiplier, "ratio": ratio, "timestamp": ts})
        self._r.expire(key, 600)
        print(f"[Redis] {key} multiplier={multiplier} ratio={ratio}")
        return value

# ── Main ─────────────────────────────────────────────────────────────────────

def make_kafka_source(topic: str, group_id: str) -> KafkaSource:
    return (
        KafkaSource.builder()
        .set_bootstrap_servers(KAFKA_BROKER)
        .set_topics(topic)
        .set_group_id(group_id)
        .set_starting_offsets(KafkaOffsetsInitializer.latest())
        .set_value_only_deserializer(SimpleStringSchema())
        .build()
    )

def main():
    env = StreamExecutionEnvironment.get_execution_environment()
    env.set_parallelism(4)
    env.add_jars(JAR_PATH)

    watermark = (
        WatermarkStrategy
        .for_bounded_out_of_orderness(Duration.of_seconds(10))
        .with_idleness(Duration.of_seconds(10))
        .with_timestamp_assigner(lambda event, _: event[3])
    )

    driver_source = env.from_source(
        make_kafka_source("driver_gps", "flink-driver"),
        watermark,
        "Kafka:driver_gps"
    ).map(ParseDriverEvent()).filter(lambda x: x[0] != "unknown")

    rider_source = env.from_source(
        make_kafka_source("ride_requests", "flink-rider"),
        watermark,
        "Kafka:ride_requests"
    ).map(ParseRiderEvent()).filter(lambda x: x[0] != "unknown")

    # 1. Union and Window at Res7 (Tumbling Window)
    res7_stream = (
        driver_source.union(rider_source)
        .key_by(lambda x: x[0])
        .window(TumblingEventTimeWindows.of(Time.minutes(WINDOW_MINUTES)))
        .reduce(merge_states)
        .map(ComputeSupplyDemand())
    )

    # Sink Res7 metrics
    res7_stream.map(RedisSupplyDemandSink())

    # 2. Rollup to Res6 and compute Surge
    surge_stream = (
        res7_stream
        .map(MapToRes6())
        .key_by(lambda x: x[0])
        # Short tumbling window to aggregate the outputs of the Res7 window
        .window(TumblingEventTimeWindows.of(Time.seconds(5)))
        .reduce(lambda a, b: (a[0], a[1] + b[1], a[2] + b[2], max(a[3], b[3])))
        .map(CalculateSurge())
    )
    
    # Sink Res6 Surge
    surge_stream.map(RedisSurgeSink())

    env.execute("RideX-ZoneStatsJob")

if __name__ == "__main__":
    main()