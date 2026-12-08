"""Flask-SocketIO realtime event handlers."""

from __future__ import annotations

from flask_socketio import emit, join_room

from support_platform.extensions import socketio


@socketio.on("connect")
def handle_connect():
    join_room("inbox")
    emit("connected", {"room": "inbox", "status": "online"})


@socketio.on("typing")
def handle_typing(data):
    if isinstance(data, dict):
        emit("typing", data, room="inbox", include_self=False)
