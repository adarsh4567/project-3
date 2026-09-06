"""
train_rider_model.py
---------------------
Trains an XGBoost binary classifier to predict rider acceptance.
The feature column order saved in rider_features.json MUST match
the order in which pricing_svc.py assembles r_scenario dicts at
inference time.

Inference order in pricing_svc.py (r_scenario):
    1. final_price_offered
    2. surge_multiplier
    3. base_fare
    4. price_sensitivity_score
    5. avg_accepted_price
    6. max_surge_accepted
    7. cancellation_rate

NOTE: weather_condition is NOT used in pricing_svc.py inference,
so it is excluded from the training feature set to avoid a train/
inference mismatch.
"""

import json
import joblib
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

df = pd.read_csv("rider_trip_acceptance.csv")
print(f"Loaded {len(df):,} rows, {df.columns.tolist()}")

# ── 2. Drop irrelevant columns ────────────────────────────────────────────────

DROP_COLS = [
    "trip_id",
    "rider_id",
    "persona",
    "rider_response_time",
    "estimated_wait_time",
    "driver_density_zone",
    "trips_last_30_days",
    "time_of_day",
    "day_of_week",
    "weather_condition",   # not used in pricing_svc.py inference
]
df.drop(columns=[c for c in DROP_COLS if c in df.columns], inplace=True)

# ── 3. Feature columns — ORDER MUST MATCH pricing_svc.py r_scenario ──────────
#
#   r_scenario keys in pricing_svc.py:
#       final_price_offered, surge_multiplier, base_fare,
#       price_sensitivity_score, avg_accepted_price,
#       max_surge_accepted, cancellation_rate

FEATURE_COLS = [
    "final_price_offered",
    "surge_multiplier",
    "base_fare",
    "price_sensitivity_score",
    "avg_accepted_price",
    "max_surge_accepted",
    "cancellation_rate",
]
LABEL_COL = "rider_accepted"

X = df[FEATURE_COLS]
y = df[LABEL_COL]

print(f"\nFeature shape: {X.shape}")
print(f"Label distribution:\n{y.value_counts()}")

# ── 4. Train / test split ─────────────────────────────────────────────────────

X_train, X_test, y_train, y_test = train_test_split(
    X, y,
    test_size=0.2,
    random_state=42,
    stratify=y,
)
print(f"\nTrain: {len(X_train):,} | Test: {len(X_test):,}")

# ── 5. Train XGBClassifier ────────────────────────────────────────────────────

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

# ── 6. Evaluate ───────────────────────────────────────────────────────────────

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

# ── 7. Log with MLflow ────────────────────────────────────────────────────────

mlflow.set_experiment("rider_acceptance_model")

with mlflow.start_run(run_name="xgb_rider_v1"):
    mlflow.log_params(params)
    mlflow.log_metrics({"auc_roc": auc, "f1_score": f1})
    mlflow.xgboost.log_model(model, artifact_path="rider_model")
    print("\nMLflow run logged successfully.")

# ── 8. Save model and feature order ──────────────────────────────────────────
#
# CRITICAL: rider_features.json defines the column order that
# pricing_svc.py must use when calling model.predict(). If this
# order drifts from the r_scenario dict order, predictions will
# be silently wrong.

joblib.dump(model, "rider_model.pkl")
print("Saved: rider_model.pkl")

with open("rider_features.json", "w") as f:
    json.dump(FEATURE_COLS, f, indent=2)
print(f"Saved: rider_features.json → {FEATURE_COLS}")
