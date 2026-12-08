"""Flask application factory serving API, Socket.IO, and compiled React SPA."""

from __future__ import annotations

from pathlib import Path
from typing import Any

from flask import Flask, jsonify, send_from_directory

from support_platform.config import Config
from support_platform.extensions import db, socketio
from support_platform.routes.api import api_bp
from support_platform.seed import seed_demo_data


def create_app(test_config: dict[str, Any] | None = None) -> Flask:
    app = Flask(__name__, static_folder=None)
    app.config.from_object(Config)

    if test_config:
        app.config.update(test_config)

    db.init_app(app)

    socketio_kwargs: dict[str, Any] = {
        "cors_allowed_origins": "*",
        "async_mode": app.config.get("SOCKETIO_ASYNC_MODE", "gevent"),
    }
    redis_url = str(app.config.get("REDIS_URL", "")).strip()
    if redis_url and not app.config.get("TESTING"):
        socketio_kwargs["message_queue"] = redis_url

    socketio.init_app(app, **socketio_kwargs)

    # Import socket handlers so they register on socketio
    import support_platform.sockets  # noqa: F401

    app.register_blueprint(api_bp)

    static_dist = Path(app.config["STATIC_DIST_DIR"])

    @app.get("/")
    @app.get("/<path:path>")
    def serve_spa(path: str = ""):
        if path.startswith("api/") or path.startswith("socket.io"):
            return jsonify({"error": "Not found"}), 404
        if static_dist.exists():
            candidate = (static_dist / path).resolve()
            if path and str(candidate).startswith(str(static_dist.resolve())) and candidate.is_file():
                return send_from_directory(static_dist, path)
            index_file = static_dist / "index.html"
            if index_file.exists():
                return send_from_directory(static_dist, "index.html")
        return jsonify(
            {
                "service": "edmarod-support-platform",
                "health": "/health",
                "api_bootstrap": "/api/v1/bootstrap",
            }
        )

    with app.app_context():
        db.create_all()
        if app.config.get("DEMO_SIMULATION_MODE", True):
            seed_demo_data(force=False)

    return app
