"""Production WSGI entrypoint with gevent monkey-patching for Gunicorn WebSockets."""

from gevent import monkey

monkey.patch_all()

from support_platform.app import create_app  # noqa: E402

app = create_app()
