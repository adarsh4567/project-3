# RidePulse - Real-time Ride-Hailing Platform

RideX is a highly scalable, real-time ride-sharing ecosystem designed with microservice architecture to handle thousands of concurrent drivers and riders. It leverages advanced geospatial indexing (Uber's H3) and stream processing for dynamic matching, surge pricing, and anomaly detection.

## Direct Ride:

https://github.com/user-attachments/assets/b17a23e1-4630-4862-ab66-5876c83e102e

## Shared Ride

https://github.com/user-attachments/assets/5cfe0cb1-6281-43cf-928f-b1a7cda8e217

## 🚀 Architecture Highlights

- **Real-Time Bipartite Matching**: Go-based matching service executing atomic Redis locks and WebSocket fan-outs.
- **Dynamic Surge Pricing**: FastAPI Python service powered by PyTorch LSTMs and Spatial CNNs for real-time demand forecasting.
- **Geospatial Stream Processing**: PyFlink jobs computing real-time zone density and supply/demand ratios on sliding event-time windows.
- **Shared Rides (Carpooling)**: Multi-rider routing via OSRM and dynamic trip state machines.
- **Cross-Platform Mobile App**: React Native (Expo) frontend with interactive H3 grid rendering and Mapbox animations.

<img width="1229" height="713" alt="Screenshot 2026-09-06 at 12 48 37 PM" src="https://github.com/user-attachments/assets/bb1bc6b5-33a8-4e22-a723-6e49aa9ed0e2" />

## 🏗️ System Components

- `/matching_svc`: High-throughput matching engine (Go, WebSockets, Redis Pub/Sub).
- `/pricing-service`: ML model serving for ETA and Surge Pricing (Python, FastAPI, PyTorch).
- `/ingestion-infra`: Flink jobs for GPS anomaly detection and zone stats (PyFlink, Kafka, Redis).
- `/ridex-simulator`: Node.js driver simulator generating realistic traffic over road networks (OSRM).
- `/ml-training`: Data pipelines and notebooks for training Spatial-CNN and LSTM models.
- `/ridex-app`: Rider and Driver mobile application (React Native).

## 🛠️ Tech Stack

- **Backend**: Go, Python, Node.js
- **ML & Data**: PyTorch, PyFlink, Kafka, Pandas
- **Infrastructure**: Redis (GeoHash, Pub/Sub), Docker
- **Frontend**: React Native, Expo, Mapbox
- **Geospatial**: Uber H3

## 🚦 Getting Started

### 1. Prerequisites
Ensure you have Docker, Node.js, Go, and Python 3.10+ installed.

### 2. Start Infrastructure (Kafka & Redis)
```bash
cd ingestion-infra
docker-compose up -d
```

### 3. Run Microservices

**Matching Service (Go):**
```bash
cd matching_svc
go run .
```

**Pricing Service (Python):**
```bash
cd pricing-service
uv pip install -r requirements.txt
uv run api.py
```

**Simulator (Node):**
```bash
cd ridex-simulator
npm install
npm run dev
```

### 4. Run Mobile App
```bash
cd ridex-app
npm install
npx expo start
```
