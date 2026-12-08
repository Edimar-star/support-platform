"""Flask-SocketIO realtime event handlers."""

from __future__ import annotations

from flask_socketio import SocketIO, emit, join_room


def register_socket_handlers(sio: SocketIO) -> None:
    """Bind Socket.IO event handlers onto the active SocketIO server instance."""

    @sio.on("connect")
    def handle_connect():
        join_room("inbox")
        emit("connected", {"room": "inbox", "status": "online"})

    @sio.on("typing")
    def handle_typing(data):
        if isinstance(data, dict):
            emit("typing", data, room="inbox", include_self=False)
