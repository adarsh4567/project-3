#!/usr/bin/env python3
# =============================================================================
# supply_bin_job.py — RideX PyFlink Supply Bin Job
# =============================================================================
# Consumes:
#   - driver_gps  : GPS ping per driver per tick (DriverSimulator._build_ping)
#   - zone_stats  : traffic, surge signals (ZoneStatsSummary, every 30s)
#
# driver_gps ping schema (exact from _build_ping):
#   event_type, driver_id, lat, lng, zone_id, status,
#   speed_kmph, heading_deg, timestamp
#
# Status values (exact from driver_simulator.py):
#   "available" | "on_trip" | "offline"
#
# Redis output:
#   Key   : Supply:zones:<zone_id>
#   Value : JSON array of 12 bins [bin0(oldest)...bin11(newest)]
#
# 12 features per bin (matches supply training dataset):
#   supply, idle_drivers, ontrip_drivers, driver_utilization,
#   traffic, surge, hour_sin, hour_cos, day_sin, day_cos,
#   is_weekend, is_rush_hour
# =============================================================================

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
from pyflink.datastream.window import TumblingProcessingTimeWindows
from pyflink.datastream.functions import ProcessWindowFunction, MapFunction
from pyflink.common.watermark_strategy import WatermarkStrategy, TimestampAssigner
from pyflink.common import Duration

# =============================================================================
# LOGGING
# =============================================================================
logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s - %(message)s",
    datefmt="%Y-%m-%d %H:%M:%S",
)
logger = logging.getLogger("supply_bin_job")

# =============================================================================
# CONFIGURATION
# =============================================================================
KAFKA_BROKERS     = "kafka:29092"
TOPIC_DRIVER_GPS  = "driver_gps"      # matches KAFKA_CONFIG['topics']['driver_gps']
TOPIC_ZONE_STATS  = "zone_stats"      # matches KAFKA_CONFIG['topics']['zone_stats']
REDIS_HOST        = os.getenv("REDIS_HOST", "redis")
REDIS_PORT        = int(os.getenv("REDIS_PORT", "6379"))

NUM_BINS          = 12
BIN_WINDOW_SECONDS = 60
REDIS_TTL_SECS    = 90 * 60
REDIS_KEY_PREFIX  = "Supply:zones:"
ZONE_STATS_PREFIX = "ZoneStats:"
IST               = timezone(timedelta(hours=5, minutes=30))
RUSH_HOURS        = {7, 8, 9, 17, 18, 19}

# =============================================================================
# ROW TYPES — exact field names and types from simulator source
# =============================================================================

# DriverSimulator._build_ping() returns exactly these fields:
# {event_type, driver_id, lat, lng, zone_id, status, speed_kmph, heading_deg, timestamp}
DRIVER_GPS_ROW_TYPE = Types.ROW_NAMED(
    ["event_type", "driver_id", "lat", "lng",
     "zone_id", "status", "speed_kmph", "heading_deg", "timestamp"],
    [Types.STRING(), Types.STRING(), Types.DOUBLE(), Types.DOUBLE(),
     Types.STRING(), Types.STRING(), Types.DOUBLE(), Types.DOUBLE(), Types.DOUBLE()]
)

# ZoneStatsSummary.generate() returns exactly these fields:
# {zone_id, name, traffic, surge, event, timestamp}
STATS_ROW_TYPE = Types.ROW_NAMED(
    ["zone_id", "name", "traffic", "surge", "event", "timestamp"],
    [Types.STRING(), Types.STRING(), Types.FLOAT(),
     Types.FLOAT(), Types.BOOLEAN(), Types.DOUBLE()]
)

# =============================================================================
# ZONE STATS WRITER — caches latest stats per zone into Redis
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
        self._log.info(f"ZoneStatsWriter connected - {REDIS_HOST}:{REDIS_PORT}")

    def map(self, value):
        try:
            zone_id = value["zone_id"]
            payload = {
                "traffic": float(value["traffic"]),
                "surge":   float(value["surge"]),
                "event":   bool(value["event"]),
            }
            self._redis.setex(
                f"{ZONE_STATS_PREFIX}{zone_id}",
                REDIS_TTL_SECS,
                json.dumps(payload)
            )
            self._log.info(
                f"[zone-stats] zone={zone_id} "
                f"traffic={payload['traffic']} surge={payload['surge']}"
            )
        except Exception as e:
            self._log.warning(f"ZoneStatsWriter error: {e} | value={value}")
        return value


# =============================================================================
# SUPPLY BIN PROCESSOR — 1-minute window per zone
# =============================================================================

class SupplyBinProcessor(ProcessWindowFunction):

    def open(self, context: RuntimeContext):
        self._log   = logging.getLogger("SupplyBinProcessor")
        self._redis = redis.Redis(
            host=REDIS_HOST, port=REDIS_PORT,
            decode_responses=True,
            socket_connect_timeout=5,
            socket_timeout=5,
        )
        self._redis.ping()
        self._log.info(f"SupplyBinProcessor connected - {REDIS_HOST}:{REDIS_PORT}")

    def process(self, key, context, elements: Iterable) -> Iterable:
        zone_id = key
        window  = context.window()

        # Last known status per driver in this window
        # Status values from driver_simulator.py: "available" | "on_trip" | "offline"
        seen_drivers = {}
        for ping in elements:
            seen_drivers[ping["driver_id"]] = ping["status"]

        # Exclude offline drivers from supply count (matches dataset: only active drivers)
        active_drivers = {d: s for d, s in seen_drivers.items() if s != "offline"}

        supply             = len(active_drivers)
        idle_drivers       = sum(1 for s in active_drivers.values() if s == "available")
        ontrip_drivers     = sum(1 for s in active_drivers.values() if s == "on_trip")
        driver_utilization = round(ontrip_drivers / supply, 4) if supply > 0 else 0.0

        # Zone stats from Redis
        raw_stats = self._redis.get(f"{ZONE_STATS_PREFIX}{zone_id}")
        if raw_stats:
            stats   = json.loads(raw_stats)
            traffic = float(stats.get("traffic", 0.5))
            surge   = float(stats.get("surge",   1.0))
        else:
            self._log.warning(f"[{zone_id}] No zone stats yet — using defaults")
            traffic = 0.5
            surge   = 1.0

        # Time features from window start in IST
        dt           = datetime.fromtimestamp(window.start / 1000.0, tz=IST)
        hour         = dt.hour
        dow          = dt.isoweekday()   # 1=Mon, 7=Sun
        hour_sin     = round(math.sin(2 * math.pi * hour / 24), 4)
        hour_cos     = round(math.cos(2 * math.pi * hour / 24), 4)
        day_sin      = round(math.sin(2 * math.pi * dow  / 7),  4)
        day_cos      = round(math.cos(2 * math.pi * dow  / 7),  4)
        is_weekend   = 1 if dow >= 6 else 0
        is_rush_hour = 1 if hour in RUSH_HOURS else 0
        window_start = dt.strftime("%Y-%m-%dT%H:%M:%S%z")

        self._log.info(
            f"[window-closed] zone={zone_id} window={window_start} "
            f"supply={supply} idle={idle_drivers} ontrip={ontrip_drivers} "
            f"utilization={driver_utilization} traffic={traffic} surge={surge}"
        )

        # 12-feature bin
        new_bin = {
            "supply":             supply,
            "idle_drivers":       idle_drivers,
            "ontrip_drivers":     ontrip_drivers,
            "driver_utilization": driver_utilization,
            "traffic":            round(traffic, 2),
            "surge":              round(surge,   2),
            "hour_sin":           hour_sin,
            "hour_cos":           hour_cos,
            "day_sin":            day_sin,
            "day_cos":            day_cos,
            "is_weekend":         is_weekend,
            "is_rush_hour":       is_rush_hour,
            "window_start":       window_start,
        }

        # Rolling 12-bin buffer
        redis_key = REDIS_KEY_PREFIX + zone_id
        existing  = self._redis.get(redis_key)
        if existing:
            try:
                bins = json.loads(existing)
            except Exception as e:
                self._log.warning(f"[{zone_id}] Corrupt bins — resetting. {e}")
                bins = _empty_bins(NUM_BINS - 1)
        else:
            self._log.info(f"[{zone_id}] Cold start — padding {NUM_BINS - 1} empty bins")
            bins = _empty_bins(NUM_BINS - 1)

        if len(bins) >= NUM_BINS:
            bins.pop(0)
        bins.append(new_bin)
        self._redis.setex(redis_key, REDIS_TTL_SECS, json.dumps(bins))

        self._log.info(
            f"[redis-write] key={redis_key} bins={len(bins)} "
            f"supply={new_bin['supply']} window={new_bin['window_start']}"
        )

        yield Row(
            zone_id=zone_id,
            window_start=window_start,
            supply=supply,
            idle_drivers=idle_drivers,
            ontrip_drivers=ontrip_drivers,
        )


# =============================================================================
# HELPERS
# =============================================================================

def _empty_bins(count: int) -> list:
    return [
        {
            "supply": 0, "idle_drivers": 0, "ontrip_drivers": 0,
            "driver_utilization": 0.0,
            "traffic": 0.0, "surge": 1.0,
            "hour_sin": 0.0, "hour_cos": 1.0,
            "day_sin":  0.0, "day_cos":  1.0,
            "is_weekend": 0, "is_rush_hour": 0,
            "window_start": "",
        }
        for _ in range(count)
    ]


# =============================================================================
# MAIN — top-level execution (same pattern as working demand_bin_job.py)
# =============================================================================

env = StreamExecutionEnvironment.get_execution_environment()
env.set_parallelism(1)
env.get_config().set_auto_watermark_interval(200)

logger.info("=" * 60)
logger.info("RideX Supply Bin Job - Starting")
logger.info(f"  Kafka          : {KAFKA_BROKERS}")
logger.info(f"  Driver topic   : {TOPIC_DRIVER_GPS}")
logger.info(f"  Stats topic    : {TOPIC_ZONE_STATS}")
logger.info(f"  Redis          : {REDIS_HOST}:{REDIS_PORT}")
logger.info(f"  Window         : {BIN_WINDOW_SECONDS}s")
logger.info("=" * 60)

env.add_jars("file:///opt/flink/lib/flink-sql-connector-kafka-3.0.2-1.18.jar")

# ── SOURCE 1: driver_gps ─────────────────────────────────────────────────────
driver_consumer = FlinkKafkaConsumer(
    topics=TOPIC_DRIVER_GPS,
    deserialization_schema=JsonRowDeserializationSchema.builder()
        .type_info(DRIVER_GPS_ROW_TYPE)
        .build(),
    properties={
        "bootstrap.servers": KAFKA_BROKERS,
        "group.id":          "flink-supply-bin-drivers",
        "auto.offset.reset": "latest",
    }
)
driver_stream = (
    env.add_source(driver_consumer)
    .assign_timestamps_and_watermarks(WatermarkStrategy.no_watermarks())
)
logger.info(f"driver_gps source built")

# ── SOURCE 2: zone_stats ──────────────────────────────────────────────────────
stats_consumer = FlinkKafkaConsumer(
    topics=TOPIC_ZONE_STATS,
    deserialization_schema=JsonRowDeserializationSchema.builder()
        .type_info(STATS_ROW_TYPE)
        .build(),
    properties={
        "bootstrap.servers": KAFKA_BROKERS,
        "group.id":          "flink-supply-bin-stats",
        "auto.offset.reset": "latest",
    }
)
stats_stream = (
    env.add_source(stats_consumer)
    .assign_timestamps_and_watermarks(WatermarkStrategy.no_watermarks())
)
logger.info(f"zone_stats source built")

# ── ZONE STATS → REDIS (must have .print() sink or branch is dropped) ─────────
stats_stream.map(ZoneStatsWriter()).name("zone-stats-writer").print()

# ── 1-MINUTE TUMBLING WINDOW PER ZONE ─────────────────────────────────────────
output_type = Types.ROW_NAMED(
    ["zone_id", "window_start", "supply", "idle_drivers", "ontrip_drivers"],
    [Types.STRING(), Types.STRING(), Types.INT(), Types.INT(), Types.INT()]
)

(
    driver_stream
    .key_by(lambda e: e["zone_id"], key_type=Types.STRING())
    .window(TumblingProcessingTimeWindows.of(Time.seconds(BIN_WINDOW_SECONDS)))
    .process(SupplyBinProcessor(), output_type=output_type)
    .name("supply-bin-processor")
    .print()
)

logger.info("Job graph built - executing...")
env.execute("RideX Supply Bin Job")