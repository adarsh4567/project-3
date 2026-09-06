"""
RideX VirtualStopsJob — PyFlink 2.1
Consumes virtual_stops Kafka topic.
Computes H3 Resolution 7 hex from lat/lng.
Stores in Redis as:
  - GEOADD virtual_stops:{h3_r7} lng lat stop_id
  - HSET    virtual_stop:{stop_id} lat, lng, h3_r7, timestamp
"""

import json
import os

from pyflink.common import WatermarkStrategy, Duration
from pyflink.common.serialization import SimpleStringSchema
from pyflink.datastream import StreamExecutionEnvironment
from pyflink.datastream.connectors.kafka import KafkaSource, KafkaOffsetsInitializer
from pyflink.datastream.functions import MapFunction
import h3

KAFKA_BROKER = os.getenv("KAFKA_BROKER", "kafka:29092")
REDIS_HOST   = os.getenv("REDIS_HOST", "redis")
REDIS_PORT   = int(os.getenv("REDIS_PORT", "6379"))
JAR_PATH     = os.getenv("KAFKA_JAR", "file:///opt/flink/lib/flink-sql-connector-kafka.jar")


class ParseVirtualStop(MapFunction):
    def map(self, raw: str):
        try:
            d = json.loads(raw)
            lat = float(d.get("lat", 0.0))
            lng = float(d.get("lng", 0.0))
            ts  = d.get("timestamp", 0)
            return (lat, lng, ts)
        except Exception:
            return (0.0, 0.0, 0)


class ComputeHexAndWriteSink(MapFunction):
    def open(self, runtime_context):
        import redis
        self._r = redis.Redis(host=REDIS_HOST, port=REDIS_PORT, decode_responses=True)

    def map(self, value):
        lat, lng, ts = value

        if lat == 0.0 and lng == 0.0:
            return value

        h3_r7 = h3.latlng_to_cell(lat, lng, 7)

        stop_id = f"{h3_r7}:{ts}"

        self._r.geoadd(f"virtual_stops:{h3_r7}", (lng, lat, stop_id))
        self._r.expire(f"virtual_stops:{h3_r7}", 86400)

        self._r.hset(f"virtual_stop:{stop_id}", mapping={
            "lat":      lat,
            "lng":      lng,
            "h3_r7":    h3_r7,
            "timestamp": ts
        })
        self._r.expire(f"virtual_stop:{stop_id}", 86400)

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
    env.set_parallelism(2)
    env.add_jars(JAR_PATH)

    watermark = (
        WatermarkStrategy
        .for_bounded_out_of_orderness(Duration.of_seconds(10))
        .with_timestamp_assigner(lambda event, _: event[2])
    )

    source = (
        env.from_source(
            make_kafka_source("virtual_stops", "flink-virtual-stops"),
            watermark,
            "Kafka:virtual_stops"
        )
        .map(ParseVirtualStop())
        .filter(lambda x: x[0] != 0.0 or x[1] != 0.0)
    )

    source.map(ComputeHexAndWriteSink())

    env.execute("RideX-VirtualStopsJob")


if __name__ == "__main__":
    main()
