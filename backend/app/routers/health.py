from fastapi import APIRouter

from app.core.config import get_settings
from app.core.db import database_is_up

router = APIRouter(tags=["health"])


@router.get("/health")
def health() -> dict:
    """Liveness check used by Render and monitoring. Always 200; reports DB state."""
    return {
        "status": "ok",
        "service": get_settings().app_name,
        "database": "up" if database_is_up() else "down",
    }
