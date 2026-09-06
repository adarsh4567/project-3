const WebSocket = require('ws');
console.log("Connecting...");
const ws = new WebSocket('ws://127.0.0.1:8080/ws?role=driver&driver_id=test_curl');
ws.on('open', () => console.log('Connected!'));
ws.on('error', (e) => console.error('Error:', e));
ws.on('close', () => console.log('Closed'));
setTimeout(() => process.exit(0), 1000);
