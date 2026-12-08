"""Environment-driven Flask & SQLAlchemy configuration."""

from __future__ import annotations

import os
from pathlib import Path


def normalize_database_url(url: str) -> str:
    """Ensure postgresql:// URLs use the psycopg v3 SQLAlchemy dialect."""
    if url.startswith("postgres://"):
        return "postgresql+psycopg://" + url[len("postgres://") :]
    if url.startswith("postgresql://") and "+psycopg" not in url:
        return "postgresql+psycopg://" + url[len("postgresql://") :]
    return url


class Config:
    APP_ENV = os.getenv("APP_ENV", "production")
    PORT = int(os.getenv("PORT", "5000"))
    SECRET_KEY = os.getenv("SECRET_KEY", "dev-insecure-change-in-production")

    RAW_DATABASE_URL = os.getenv("DATABASE_URL", "sqlite:///support_platform.db")
    SQLALCHEMY_DATABASE_URI = normalize_database_url(RAW_DATABASE_URL)
    SQLALCHEMY_TRACK_MODIFICATIONS = False
    SQLALCHEMY_ENGINE_OPTIONS = {"pool_pre_ping": True}

    REDIS_URL = os.getenv("REDIS_URL", "").strip()
    DEMO_SIMULATION_MODE = os.getenv("DEMO_SIMULATION_MODE", "true").lower() in {"1", "true", "yes"}

    WHATSAPP_VERIFY_TOKEN = os.getenv("WHATSAPP_VERIFY_TOKEN", "edmarod-demo-verify-token")
    WHATSAPP_APP_SECRET = os.getenv("WHATSAPP_APP_SECRET", "edmarod-demo-hmac-secret")

    STATIC_DIST_DIR = Path(
        os.getenv(
            "STATIC_DIST_DIR",
            str(Path(__file__).resolve().parents[2] / "frontend" / "dist"),
        )
    )
    SOCKETIO_ASYNC_MODE = os.getenv("SOCKETIO_ASYNC_MODE", "gevent")
