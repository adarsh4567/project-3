"""Persists virtual stops from Kafka to a Redis List."""
from kafka import KafkaConsumer
import redis, json

consumer = KafkaConsumer(
    'virtual_stops',
    bootstrap_servers='localhost:9092',
    value_deserializer=lambda m: json.loads(m.decode()),
    auto_offset_reset='earliest',
    group_id='ridex-vstop-consumer'
)

r = redis.Redis(host='localhost', port=6379, decode_responses=True)
print("Virtual stop consumer running ✓")

for msg in consumer:
    stop = msg.value
    entry = json.dumps({"lng": stop["lng"], "lat": stop["lat"]})
    r.rpush('virtual_stops', entry)
    print(f"Saved stop → {entry}")
