import json
import math
import os
import logging
from datetime import datetime, timezone, timedelta
from typing import Iterable

import redis

from pyflink.common.typeinfo import Types
from pyflink.common import Row, Time
from pyflink.datastream import StreamExecutionEnvironment, RuntimeContext
from pyflink.datastream.connectors.kafka import FlinkKafkaConsumer
from pyflink.datastream.formats.json import JsonRowDeserializationSchema
from pyflink.datastream.window import TumblingEventTimeWindows
from pyflink.datastream.functions import ProcessWindowFunction, MapFunction
from pyflink.common.watermark_strategy import WatermarkStrategy, TimestampAssigner
from pyflink.common import Duration

# =============================================================================
# LOGGING SETUP
# =============================================================================
logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s - %(message)s",
    datefmt="%Y-%m-%d %H:%M:%S",
)
logger = logging.getLogger("demand_bin_job")

# =============================================================================
# CONFIGURATION
# =============================================================================

KAFKA_BROKERS       = "kafka:29092"
TOPIC_RIDE_REQUESTS = "ride-requests"
TOPIC_ZONE_STATS    = "zone_stats"
REDIS_HOST          = os.getenv("REDIS_HOST",    "redis")
REDIS_PORT          = int(os.getenv("REDIS_PORT", "6379"))

NUM_BINS            = 12
BIN_WINDOW_SECONDS  = 60
REDIS_TTL_SECS      = 90 * 60
REDIS_KEY_PREFIX    = "Demand:zones:"
IST                 = timezone(timedelta(hours=5, minutes=30))
RUSH_HOURS          = {7, 8, 9, 17, 18, 19}

# =============================================================================
# ROW TYPE DEFINITIONS
# =============================================================================

# ride-requests topic schema — matches RiderSimulator._request_to_dict()
RIDE_ROW_TYPE = Types.ROW_NAMED(
    ["event_type", "request_id", "rider_id", "rider_segment",
     "pickup_zone_id", "dest_zone_id", "distance_km",
     "ride_type", "status", "timestamp"],
    [Types.STRING(), Types.STRING(), Types.STRING(), Types.STRING(),
     Types.STRING(), Types.STRING(), Types.FLOAT(),
     Types.STRING(), Types.STRING(), Types.DOUBLE()]
)

# zone-stats topic schema — matches ZoneStatsSummary.generate()
STATS_ROW_TYPE = Types.ROW_NAMED(
    ["zone_id", "name", "traffic", "surge", "event", "timestamp"],
    [Types.STRING(), Types.STRING(), Types.FLOAT(),
     Types.FLOAT(), Types.BOOLEAN(), Types.DOUBLE()]
)

# =============================================================================
# TIMESTAMP ASSIGNERS
# =============================================================================

class RideRequestTimestampAssigner(TimestampAssigner):
    def extract_timestamp(self, value, record_timestamp: int) -> int:
        try:
            return int(float(value["timestamp"]) * 1000)
        except Exception as e:
            logging.getLogger("RideRequestTimestampAssigner").warning(
                f"Failed to extract timestamp: {e} | value={value}"
            )
            return record_timestamp if record_timestamp else 0


class ZoneStatsTimestampAssigner(TimestampAssigner):
    def extract_timestamp(self, value, record_timestamp: int) -> int:
        try:
            return int(float(value["timestamp"]) * 1000)
        except Exception as e:
            logging.getLogger("ZoneStatsTimestampAssigner").warning(
                f"Failed to extract timestamp: {e} | value={value}"
            )
            return record_timestamp if record_timestamp else 0


# =============================================================================
# ZONE STATS WRITER — MapFunction
# =============================================================================
# Caches latest zone stats per zone in Redis under key ZoneStats:<zone_id>
# so DemandBinProcessor can look them up when a window fires.
# =============================================================================

class ZoneStatsWriter(MapFunction):

    def open(self, context: RuntimeContext):
        self._log   = logging.getLogger("ZoneStatsWriter")
        self._redis = redis.Redis(
            host=REDIS_HOST, port=REDIS_PORT,
            decode_responses=True,
            socket_connect_timeout=5,
            socket_timeout=5,
        )
        self._redis.ping()
        self._log.info(f"ZoneStatsWriter Redis connected - {REDIS_HOST}:{REDIS_PORT}")

    def map(self, value):
        try:
            zone_id = value["zone_id"]
            payload = {
                "traffic": float(value["traffic"]),
                "surge":   float(value["surge"]),
                "event":   bool(value["event"]),
            }
            self._redis.setex(f"ZoneStats:{zone_id}", REDIS_TTL_SECS, json.dumps(payload))
            self._log.info(
                f"[zone-stats-cache] zone={zone_id} "
                f"traffic={payload['traffic']} surge={payload['surge']} event={payload['event']}"
            )
        except Exception as e:
            self._log.warning(f"ZoneStatsWriter error: {e} | value={value}")
        return value


# =============================================================================
# DEMAND BIN PROCESSOR — ProcessWindowFunction
# =============================================================================
# Fires once per 1-minute window per zone.
# Counts demand from ride requests, fetches zone stats from Redis,
# computes all 11 features, writes completed bin to Redis.
# =============================================================================

class DemandBinProcessor(ProcessWindowFunction):

    def open(self, context: RuntimeContext):
        self._log   = logging.getLogger("DemandBinProcessor")
        self._redis = redis.Redis(
            host=REDIS_HOST, port=REDIS_PORT,
            decode_responses=True,
            socket_connect_timeout=5,
            socket_timeout=5,
        )
        self._redis.ping()
        self._log.info(f"DemandBinProcessor Redis connected - {REDIS_HOST}:{REDIS_PORT}")

    def process(self, key, context, elements: Iterable) -> Iterable:
        zone_id = key
        window  = context.window()

        # Count demand from all ride requests in this window
        demand = 0
        for _ in elements:
            demand += 1

        # Fetch latest zone stats cached by ZoneStatsWriter
        raw_stats = self._redis.get(f"ZoneStats:{zone_id}")
        if raw_stats:
            stats   = json.loads(raw_stats)
            traffic = float(stats.get("traffic", 0.5))
            surge   = float(stats.get("surge",   1.0))
            event   = 1 if stats.get("event", False) else 0
        else:
            self._log.warning(f"[{zone_id}] No zone stats in Redis — using defaults")
            traffic = 0.5
            surge   = 1.0
            event   = 0

        # Derive all time features from window start in IST
        dt           = datetime.fromtimestamp(window.start / 1000.0, tz=IST)
        hour         = dt.hour
        day_of_week  = dt.isoweekday()   # 1=Mon, 7=Sun

        hour_sin     = round(math.sin(2 * math.pi * hour        / 24), 4)
        hour_cos     = round(math.cos(2 * math.pi * hour        / 24), 4)
        day_sin      = round(math.sin(2 * math.pi * day_of_week / 7),  4)
        day_cos      = round(math.cos(2 * math.pi * day_of_week / 7),  4)
        is_weekend   = 1 if day_of_week >= 6 else 0
        is_rush_hour = 1 if hour in RUSH_HOURS else 0
        window_start = dt.strftime("%Y-%m-%dT%H:%M:%S%z")

        self._log.info(
            f"[window-closed] zone={zone_id} window={window_start} "
            f"demand={demand} traffic={traffic} surge={surge} "
            f"is_rush_hour={is_rush_hour} event={event}"
        )

        # Build the 11-feature bin
        new_bin = {
            "demand":       demand,
            "traffic":      round(traffic, 2),
            "surge":        round(surge,   2),
            "hour_sin":     hour_sin,
            "hour_cos":     hour_cos,
            "day_sin":      day_sin,
            "day_cos":      day_cos,
            "is_weekend":   is_weekend,
            "is_rush_hour": is_rush_hour,
            "weather":      0.0,
            "event":        event,
            "window_start": window_start,
        }

        # Rolling 12-bin buffer: GET → shift left → append → SET
        redis_key = REDIS_KEY_PREFIX + zone_id
        existing  = self._redis.get(redis_key)

        if existing:
            try:
                bins = json.loads(existing)
            except Exception as e:
                self._log.warning(f"[{zone_id}] Corrupt bin data - resetting. {e}")
                bins = _empty_bins(NUM_BINS - 1)
        else:
            self._log.info(f"[{zone_id}] Cold start - padding with {NUM_BINS - 1} empty bins")
            bins = _empty_bins(NUM_BINS - 1)

        if len(bins) >= NUM_BINS:
            bins.pop(0)         # drop bin0 (oldest)

        bins.append(new_bin)    # append at bin11 (newest)
        self._redis.setex(redis_key, REDIS_TTL_SECS, json.dumps(bins))

        self._log.info(
            f"[redis-write] key={redis_key} total_bins={len(bins)} "
            f"latest -> demand={new_bin['demand']} window={new_bin['window_start']}"
        )

        yield Row(zone_id=zone_id, window_start=window_start, demand=demand)


# =============================================================================
# HELPERS
# =============================================================================

def _empty_bins(count: int) -> list:
    return [
        {
            "demand": 0, "traffic": 0.0, "surge": 1.0,
            "hour_sin": 0.0, "hour_cos": 1.0,
            "day_sin":  0.0, "day_cos":  1.0,
            "is_weekend": 0, "is_rush_hour": 0,
            "weather": 0.0, "event": 0,
            "window_start": "",
        }
        for _ in range(count)
    ]


# =============================================================================
# MAIN JOB
# =============================================================================

env = StreamExecutionEnvironment.get_execution_environment()
env.set_parallelism(1)
env.get_config().set_auto_watermark_interval(200)

logger.info("=" * 60)
logger.info("RideX Demand Bin Job - Starting")
logger.info(f"  Kafka brokers  : {KAFKA_BROKERS}")
logger.info(f"  Ride topic     : {TOPIC_RIDE_REQUESTS}")
logger.info(f"  Stats topic    : {TOPIC_ZONE_STATS}")
logger.info(f"  Redis          : {REDIS_HOST}:{REDIS_PORT}")
logger.info(f"  Bin window     : {BIN_WINDOW_SECONDS}s")
logger.info(f"  Bins per zone  : {NUM_BINS}")
logger.info("=" * 60)

# Add Kafka connector JAR — same pattern as working project
env.add_jars("file:///opt/flink/lib/flink-sql-connector-kafka-3.0.2-1.18.jar")
logger.info("Kafka JAR added")

# ── SOURCE 1: ride-requests ───────────────────────────────────────────────────
logger.info(f"Building FlinkKafkaConsumer for topic: {TOPIC_RIDE_REQUESTS}")
ride_consumer = FlinkKafkaConsumer(
    topics=TOPIC_RIDE_REQUESTS,
    deserialization_schema=JsonRowDeserializationSchema.builder()
        .type_info(RIDE_ROW_TYPE)
        .build(),
    properties={
        "bootstrap.servers": KAFKA_BROKERS,
        "group.id":          "flink-demand-bin-ride",
        "auto.offset.reset": "latest",
    }
)

ride_stream = (
    env.add_source(ride_consumer)
    .assign_timestamps_and_watermarks(
        WatermarkStrategy
        .for_bounded_out_of_orderness(Duration.of_seconds(10))
        .with_timestamp_assigner(RideRequestTimestampAssigner())
    )
)
logger.info("ride-requests source built")

# ── SOURCE 2: zone-stats ──────────────────────────────────────────────────────
logger.info(f"Building FlinkKafkaConsumer for topic: {TOPIC_ZONE_STATS}")
stats_consumer = FlinkKafkaConsumer(
    topics=TOPIC_ZONE_STATS,
    deserialization_schema=JsonRowDeserializationSchema.builder()
        .type_info(STATS_ROW_TYPE)
        .build(),
    properties={
        "bootstrap.servers": KAFKA_BROKERS,
        "group.id":          "flink-demand-bin-stats",
        "auto.offset.reset": "latest",
    }
)

stats_stream = (
    env.add_source(stats_consumer)
    .assign_timestamps_and_watermarks(
        WatermarkStrategy
        .for_bounded_out_of_orderness(Duration.of_seconds(10))
        .with_timestamp_assigner(ZoneStatsTimestampAssigner())
    )
)
logger.info("zone-stats source built")

# ── ZONE STATS → REDIS CACHE ──────────────────────────────────────────────────
stats_stream.map(ZoneStatsWriter()).name("zone-stats-writer")
logger.info("ZoneStatsWriter attached")

# ── WINDOW: 1-minute tumbling window per zone → 1 bin ────────────────────────
output_type = Types.ROW_NAMED(
    ["zone_id", "window_start", "demand"],
    [Types.STRING(), Types.STRING(), Types.INT()]
)

binned_stream = (
    ride_stream
    .key_by(lambda e: e["pickup_zone_id"], key_type=Types.STRING())
    .window(TumblingEventTimeWindows.of(Time.seconds(BIN_WINDOW_SECONDS)))
    .process(DemandBinProcessor(), output_type=output_type)
    .name("demand-bin-processor")
)

binned_stream.print()
logger.info("Job graph built - executing...")
env.execute("RideX Demand Bin Job")