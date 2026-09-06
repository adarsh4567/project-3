"""
RideX Driver Location Job — PyFlink 2.1
- Anomaly Detection (KeyedProcessFunction)
- ML Feature Extractor (Redis)
- GEO Indexer (Redis)
"""

import json
import os
import math

from pyflink.common import WatermarkStrategy, Duration, Types
from pyflink.common.serialization import SimpleStringSchema
from pyflink.datastream import StreamExecutionEnvironment
from pyflink.datastream.connectors.kafka import KafkaSource, KafkaOffsetsInitializer
from pyflink.datastream.functions import MapFunction, KeyedProcessFunction

KAFKA_BROKER = os.getenv("KAFKA_BROKER", "kafka:29092")
REDIS_HOST   = os.getenv("REDIS_HOST", "redis")
REDIS_PORT   = int(os.getenv("REDIS_PORT", "6379"))
JAR_PATH     = os.getenv("KAFKA_JAR", "file:///opt/flink/lib/flink-sql-connector-kafka.jar")

def haversine(lat1, lon1, lat2, lon2):
    R = 6371.0 # km
    dlat = math.radians(lat2 - lat1)
    dlon = math.radians(lon2 - lon1)
    a = math.sin(dlat / 2)**2 + math.cos(math.radians(lat1)) * math.cos(math.radians(lat2)) * math.sin(dlon / 2)**2
    c = 2 * math.atan2(math.sqrt(a), math.sqrt(1 - a))
    return R * c

class ParsePing(MapFunction):
    def map(self, raw: str):
        try:
            d = json.loads(raw)
            return (
                d.get("driver_id", "unknown"),
                d.get("lat", 0.0),
                d.get("lng", 0.0),
                d.get("timestamp", 0),
                d.get("status", "unknown"),
                d.get("hex_id", "unknown")
            )
        except Exception:
            return ("unknown", 0.0, 0.0, 0, "unknown", "unknown")

class AnomalyDetectionFilter(KeyedProcessFunction):
    def open(self, runtime_context):
        from pyflink.datastream.state import ValueStateDescriptor
        # State stores JSON string of {lat, lng, ts, status}
        self.driver_state = runtime_context.get_state(ValueStateDescriptor("driver_state", Types.STRING()))

    def process_element(self, value, ctx: 'KeyedProcessFunction.Context'):
        driver_id, lat, lng, ts, status, hex_id = value
        
        state_str = self.driver_state.value()
        
        if state_str is None:
            # First time seeing this driver
            self.driver_state.update(json.dumps({"lat": lat, "lng": lng, "ts": ts, "status": status}))
            yield value
            return
            
        last_state = json.loads(state_str)
        last_lat = last_state["lat"]
        last_lng = last_state["lng"]
        last_ts = last_state["ts"]
        
        delta_time_s = (ts - last_ts) / 1000.0
        if delta_time_s <= 0:
            # Out of order or duplicate, just emit to be safe but don't update state
            yield value
            return
            
        delta_dist_km = haversine(last_lat, last_lng, lat, lng)
        speed_kmph = delta_dist_km / (delta_time_s / 3600.0)
        
        anomaly = None
        
        # 1. GPS Spoofing
        if delta_dist_km > 0.5 and delta_time_s < 2.0:
            anomaly = "GPS_SPOOF"
        # 2. Speed Anomaly
        elif speed_kmph > 150:
            anomaly = "SPEED_ANOMALY"
        # 3. Frozen GPS (Only if ON_TRIP)
        elif status == "on_trip" and delta_dist_km < 0.001 and delta_time_s > 60:
            anomaly = "FROZEN_GPS"
            
        if anomaly:
            print(f"[Anomaly] {anomaly} detected for {driver_id}")
            # In a real app we'd emit to a side output or dead letter topic here
        else:
            self.driver_state.update(json.dumps({"lat": lat, "lng": lng, "ts": ts, "status": status}))
            yield value # clean ping


class MLFeatureExtractorAndGeoWriterSink(MapFunction):
    def open(self, runtime_context):
        import redis
        self._r = redis.Redis(host=REDIS_HOST, port=REDIS_PORT, decode_responses=True)

    def map(self, value):
        driver_id, lat, lng, ts, status, hex_id = value
        
        # ── Stage 2: Feature Extractor ──
        driver_feature_key = f"driver:{driver_id}:features"
        is_moving = 1 if status == "on_trip" else 0 # Approximation
        
        self._r.hset(driver_feature_key, mapping={
            "current_h3_index": hex_id,
            "is_moving": is_moving,
            "status": status,
            "ts": ts
        })
        self._r.expire(driver_feature_key, 120)
        
        zone_feature_key = f"zone:{hex_id}:features"
        # PFADD counts unique drivers in the zone (HyperLogLog)
        self._r.pfadd(f"zone_density:{hex_id}", driver_id)
        self._r.expire(f"zone_density:{hex_id}", 120)
        
        # ── Stage 3: Geo Indexing & State Machine ──
        if status == "matched" or status == "on_trip":
            # State Machine Enforcement: instantly remove from matching pool
            self._r.zrem(f"drivers:available:{hex_id}", driver_id)
        elif status == "available":
            # Add to available matching pool
            self._r.geoadd(f"drivers:available:{hex_id}", (lng, lat, driver_id))
            # Shadow TTL
            self._r.zadd("drivers:ttl", {driver_id: ts + 30000})
            
        self._r.hset(f"driver:{driver_id}:meta", mapping={"status": status, "h3_index": hex_id})
        
        return value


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
        .with_timestamp_assigner(lambda event, _: event[3]) # ts is index 3
    )

    source = env.from_source(
        make_kafka_source("driver_gps", "flink-job2"),
        watermark,
        "Kafka:driver_gps"
    ).map(ParsePing()).filter(lambda x: x[0] != "unknown")

    # Stage 1: Anomaly Detection
    clean_stream = (
        source
        .key_by(lambda x: x[0]) # Key by driver_id
        .process(AnomalyDetectionFilter())
    )

    # Stage 2 & 3: Features and Geo Sink
    clean_stream.map(MLFeatureExtractorAndGeoWriterSink())

    env.execute("RideX-DriverLocationJob")

if __name__ == "__main__":
    main()
