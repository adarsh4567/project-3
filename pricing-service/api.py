from contextlib import asynccontextmanager
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel
import os

from db import RedisClient, PostgresClient
from ml import LocalRiderModel, LocalDriverModel
from pricing_svc import PricingSvc, Location

# Global variable to hold our pricing service instance
pricing_service: PricingSvc = None
redis_client: RedisClient = None
postgres_client: PostgresClient = None

@asynccontextmanager
async def lifespan(app: FastAPI):
    global pricing_service, redis_client, postgres_client
    
    # 1. Initialize Databases
    redis_host = os.getenv("REDIS_HOST", "localhost")
    redis_port = int(os.getenv("REDIS_PORT", "6379"))
    
    pg_host = os.getenv("PG_HOST", "localhost")
    pg_port = int(os.getenv("PG_PORT", "5432"))
    pg_user = os.getenv("PG_USER", "myuser")
    pg_pass = os.getenv("PG_PASSWORD", "mysecurepassword")
    pg_db   = os.getenv("PG_DB", "mydatabase")

    redis_client = RedisClient(host=redis_host, port=redis_port)
    redis_client.connect()
    
    postgres_client = PostgresClient(
        host=pg_host, 
        port=pg_port, 
        user=pg_user, 
        password=pg_pass, 
        database=pg_db
    )
    postgres_client.connect()

    # 2. Initialize Models (paths relative to where uvicorn is run, assuming project root or pricing-service)
    # Defaulting to paths relative to the pricing-service folder
    rider_model = LocalRiderModel(
        model_path="../ml-training/rider_model.pkl",
        features_path="../ml-training/rider_features.json"
    )
    rider_model.load_model()

    driver_model = LocalDriverModel(
        model_path="../ml-training/driver_model.pkl",
        features_path="../ml-training/driver_features.json"
    )
    driver_model.load_model()

    # 3. Initialize Pricing Service
    base_price = 50.0     # Base fare in rupees
    price_per_km = 12.0   # Per km fare

    pricing_service = PricingSvc(
        current_context_db=redis_client,
        historic_context_db=postgres_client,
        geo_store=redis_client,
        rider_model=rider_model,
        driver_model=driver_model,
        base_price=base_price,
        price_per_km=price_per_km
    )
    
    print("Pricing API started. DBs connected and Models loaded.")
    yield
    
    # Cleanup on shutdown
    redis_client.disconnect()
    postgres_client.disconnect()
    print("Pricing API shutdown. DBs disconnected.")


app = FastAPI(lifespan=lifespan)

# ── Pydantic models for API ───────────────────────────────────────────────────

class EstimateRequest(BaseModel):
    rider_id: str
    pickup_lat: str
    pickup_lng: str
    drop_lat: str
    drop_lng: str

# ── Routes ────────────────────────────────────────────────────────────────────

@app.post("/estimate")
async def estimate_price(req: EstimateRequest):
    try:
        pickup = Location(lat=req.pickup_lat, long=req.pickup_lng)
        drop = Location(lat=req.drop_lat, long=req.drop_lng)
        
        result = await pricing_service.estimate_price(
            pickup=pickup, 
            drop=drop, 
            rider_id=req.rider_id
        )
        return result
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

@app.get("/health")
async def health_check():
    return {"status": "ok", "service": "pricing-service"}

if __name__ == "__main__":
    import uvicorn
    uvicorn.run("api:app", host="0.0.0.0", port=8001, reload=True)
