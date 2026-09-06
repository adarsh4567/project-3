"""
train_driver_model.py
----------------------
Trains an XGBoost binary classifier to predict driver acceptance.
The feature column order saved in driver_features.json MUST match
the order in which pricing_svc.py assembles d_scenario dicts at
inference time.

Inference order in pricing_svc.py (d_scenario):
    1. fare_offered
    2. surge_multiplier
    3. base_fare
    4. estimated_trip_distance
    5. estimated_trip_duration
    6. min_accepted_fare      ← sourced from avg_min_accepted_fare in Redis
    7. min_surge_to_move      ← sourced from avg_min_surge_to_move in Redis
    8. acceptance_rate        ← sourced from avg_acceptance_rate in Redis

NOTE: The pricing_svc.py uses zone-aggregate field names from Redis
(avg_min_accepted_fare, etc.) but builds the d_scenario dict with
the raw keys (min_accepted_fare, min_surge_to_move, acceptance_rate).
Training uses the raw column names that correspond to those keys.
"""

import json
import joblib
import numpy as np
import pandas as pd
import mlflow
import mlflow.xgboost
from xgboost import XGBClassifier
from sklearn.model_selection import train_test_split
from sklearn.metrics import (
    roc_auc_score,
    f1_score,
    confusion_matrix,
    classification_report,
)

# ── 1. Load data ──────────────────────────────────────────────────────────────

df = pd.read_csv("driver_dispatch_acceptance.csv")
print(f"Loaded {len(df):,} rows, {df.columns.tolist()}")

# ── 2. Drop irrelevant columns ────────────────────────────────────────────────

DROP_COLS = [
    "dispatch_id",
    "driver_id",
    "persona",
    "driver_response_time",
    "zone_supply_demand_ratio",
    "driver_density_zone",
    "zone_avg_acceptance_rate",
    "day_of_week",
]
df.drop(columns=[c for c in DROP_COLS if c in df.columns], inplace=True)

# ── 3. Encode categorical features ───────────────────────────────────────────

# time_of_day: morning=0, afternoon=1, evening=2, night=3
time_map = {"morning": 0, "afternoon": 1, "evening": 2, "night": 3}
df["time_of_day_encoded"] = df["time_of_day"].map(time_map)
df.drop(columns=["time_of_day"], inplace=True)

# weather_condition: clear=0, rain=1, heavy_rain=2
weather_map = {"clear": 0, "rain": 1, "heavy_rain": 2}
df["weather_encoded"] = df["weather_condition"].map(weather_map)
df.drop(columns=["weather_condition"], inplace=True)

# ── 4. Transform individual driver fields to zone aggregates ─────────────────
#
# The spec says: group by persona → compute mean per persona → add ±5% noise
# Then rename to avg_min_accepted_fare, avg_min_surge_to_move, avg_acceptance_rate
# and drop the originals.
#
# However, the CSV already contains pre-computed zone aggregate columns
# (avg_min_accepted_fare, avg_min_surge_to_move, avg_acceptance_rate).
# We use those directly. If they are absent, we compute from scratch below.

AGGS = ["avg_min_accepted_fare", "avg_min_surge_to_move", "avg_acceptance_rate"]
raw  = ["min_accepted_fare", "min_surge_to_move", "acceptance_rate"]

if all(c in df.columns for c in AGGS):
    # Zone aggregates already present — just drop any raw individual columns
    df.drop(columns=[c for c in raw if c in df.columns], inplace=True)
    print("Using pre-computed zone aggregate columns.")
else:
    # Compute zone aggregates from individual driver columns
    print("Computing zone aggregates from individual driver columns...")
    rng = np.random.default_rng(42)

    for raw_col, agg_col in zip(raw, AGGS):
        if raw_col not in df.columns:
            raise ValueError(f"Expected column '{raw_col}' not found in CSV.")
        persona_means = df.groupby("persona")[raw_col].transform("mean")
        noise = rng.normal(loc=0, scale=0.05 * persona_means, size=len(df))
        df[agg_col] = persona_means + noise

    df.drop(columns=[c for c in raw if c in df.columns], inplace=True)

# Drop persona if still present
df.drop(columns=["persona"], errors="ignore", inplace=True)

# ── 5. Feature columns — ORDER MUST MATCH pricing_svc.py d_scenario ──────────
#
#   d_scenario keys in pricing_svc.py:
#       fare_offered, surge_multiplier, base_fare,
#       estimated_trip_distance, estimated_trip_duration,
#       min_accepted_fare (→ avg_min_accepted_fare from Redis),
#       min_surge_to_move (→ avg_min_surge_to_move from Redis),
#       acceptance_rate   (→ avg_acceptance_rate from Redis)
#
# The training data has the aggregate versions. We rename them to match
# the exact keys that pricing_svc.py assembles in d_scenario so the model
# trains on identically named columns.

df.rename(columns={
    "avg_min_accepted_fare": "min_accepted_fare",
    "avg_min_surge_to_move": "min_surge_to_move",
    "avg_acceptance_rate":   "acceptance_rate",
}, inplace=True)

FEATURE_COLS = [
    "fare_offered",
    "surge_multiplier",
    "base_fare",
    "estimated_trip_distance",
    "estimated_trip_duration",
    "min_accepted_fare",
    "min_surge_to_move",
    "acceptance_rate",
]
LABEL_COL = "driver_accepted"

X = df[FEATURE_COLS]
y = df[LABEL_COL]

print(f"\nFeature shape: {X.shape}")
print(f"Label distribution:\n{y.value_counts()}")

# ── 6. Train / test split ─────────────────────────────────────────────────────

X_train, X_test, y_train, y_test = train_test_split(
    X, y,
    test_size=0.2,
    random_state=42,
    stratify=y,
)
print(f"\nTrain: {len(X_train):,} | Test: {len(X_test):,}")

# ── 7. Train XGBClassifier ────────────────────────────────────────────────────

params = {
    "objective":     "binary:logistic",
    "n_estimators":  200,
    "max_depth":     6,
    "learning_rate": 0.1,
    "eval_metric":   "auc",
    "random_state":  42,
    "n_jobs":        -1,
}

model = XGBClassifier(**params)
model.fit(
    X_train, y_train,
    eval_set=[(X_test, y_test)],
    verbose=50,
)

# ── 8. Evaluate ───────────────────────────────────────────────────────────────

y_pred_proba = model.predict_proba(X_test)[:, 1]
y_pred       = model.predict(X_test)

auc = roc_auc_score(y_test, y_pred_proba)
f1  = f1_score(y_test, y_pred)
cm  = confusion_matrix(y_test, y_pred)

print(f"\n{'='*50}")
print(f"  AUC-ROC : {auc:.4f}")
print(f"  F1 Score: {f1:.4f}")
print(f"\nConfusion Matrix:\n{cm}")
print(f"\nClassification Report:\n{classification_report(y_test, y_pred)}")
print(f"{'='*50}")

# ── 9. Log with MLflow ────────────────────────────────────────────────────────

mlflow.set_experiment("driver_acceptance_model")

with mlflow.start_run(run_name="xgb_driver_v1"):
    mlflow.log_params(params)
    mlflow.log_metrics({"auc_roc": auc, "f1_score": f1})
    mlflow.xgboost.log_model(model, artifact_path="driver_model")
    print("\nMLflow run logged successfully.")

# ── 10. Save model and feature order ─────────────────────────────────────────
#
# CRITICAL: driver_features.json defines the column order that
# pricing_svc.py must use when calling model.predict(). The keys
# here must exactly match the d_scenario dict keys in pricing_svc.py.

joblib.dump(model, "driver_model.pkl")
print("Saved: driver_model.pkl")

with open("driver_features.json", "w") as f:
    json.dump(FEATURE_COLS, f, indent=2)
print(f"Saved: driver_features.json → {FEATURE_COLS}")
