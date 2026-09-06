const { Kafka, Partitioners } = require('kafkajs');

const kafka = new Kafka({
  clientId: 'ridex-simulator',
  brokers: ['localhost:9092'],
  retry: { retries: 3, initialRetryTime: 300 }
});

const producer = kafka.producer({
  createPartitioner: Partitioners.LegacyPartitioner,
  allowAutoTopicCreation: false
});

let connected = false;

async function connect() {
  try {
    await producer.connect();
    connected = true;
    console.log('[Kafka] Producer connected ✓');
  } catch (e) {
    // Simulator still works without Kafka — graceful degradation
    console.warn('[Kafka] Running without Kafka:', e.message);
  }
}

async function publish(topic, message) {
  if (!connected) return;
  try {
    await producer.send({
      topic,
      messages: [{
        key: String(message.hex_id || message.zone_id || 'unknown'),
        value: JSON.stringify(message)
      }]
    });
  } catch (_) {}  // silent — never crash simulator
}

module.exports = { connect, publish };
