import json
import joblib
import pandas as pd
from abc import ABC, abstractmethod

class PricingModel(ABC):
    @abstractmethod
    def load_model(self):
        pass

    @abstractmethod
    def batch_predict(self, features_list: list[dict]) -> list[float]:
        pass


class LocalRiderModel(PricingModel):
    def __init__(self, model_path: str, features_path: str):
        self.model_path = model_path
        self.features_path = features_path
        self.model = None
        self.feature_columns = None

    def load_model(self):
        self.model = joblib.load(self.model_path)
        with open(self.features_path, "r") as f:
            self.feature_columns = json.load(f)

    def _preprocess(self, features_list: list[dict]) -> pd.DataFrame:
        df = pd.DataFrame(features_list)
        
        # Add missing columns with default 0 if any
        for col in self.feature_columns:
            if col not in df.columns:
                df[col] = 0.0
                
        # Enforce exact column order required by the model
        return df[self.feature_columns]

    def batch_predict(self, features_list: list[dict]) -> list[float]:
        if not self.model or not self.feature_columns:
            raise Exception("Model not loaded. Call load_model() first.")
            
        df = self._preprocess(features_list)

        # predict_proba returns [[prob_0, prob_1], ...]
        # We want prob_1 (probability of rider accepting)
        probabilities = self.model.predict_proba(df)[:, 1] 
        return probabilities.tolist()


class LocalDriverModel(PricingModel):
    def __init__(self, model_path: str, features_path: str):
        self.model_path = model_path
        self.features_path = features_path
        self.model = None
        self.feature_columns = None

    def load_model(self):
        self.model = joblib.load(self.model_path)
        with open(self.features_path, "r") as f:
            self.feature_columns = json.load(f)

    def _preprocess(self, features_list: list[dict]) -> pd.DataFrame:
        df = pd.DataFrame(features_list)
        
        # Add missing columns with default 0 if any
        for col in self.feature_columns:
            if col not in df.columns:
                df[col] = 0.0
                
        # Enforce exact column order required by the model
        return df[self.feature_columns]

    def batch_predict(self, features_list: list[dict]) -> list[float]:
        if not self.model or not self.feature_columns:
            raise Exception("Model not loaded. Call load_model() first.")
            
        df = self._preprocess(features_list)
        
        # predict_proba returns [[prob_0, prob_1], ...]
        # We want prob_1 (probability of driver accepting)
        probabilities = self.model.predict_proba(df)[:, 1] 
        return probabilities.tolist()
