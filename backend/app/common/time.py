"""
Time Utilities

Backend policy:
- Store/query in database as UTC (naive) timestamps.
- Use UTC-aware datetimes at the domain/API boundary.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Optional

UTC = timezone.utc


def utc_now() -> datetime:
    """Return current UTC time (timezone-aware)."""
    return datetime.now(UTC)


def utc_now_naive() -> datetime:
    """Return current UTC time (naive) for database defaults."""
    return datetime.now(UTC).replace(tzinfo=None)


def ensure_utc(dt: Optional[datetime]) -> Optional[datetime]:
    """
    Ensure a datetime is UTC-aware.

    - If `dt` is naive, treat it as UTC.
    - If `dt` is timezone-aware, convert it to UTC.
    """
    if dt is None:
        return None
    if dt.tzinfo is None:
        return dt.replace(tzinfo=UTC)
    return dt.astimezone(UTC)


def to_utc_naive(dt: Optional[datetime]) -> Optional[datetime]:
    """
    Convert a datetime to naive UTC for database storage/query.

    Returns `None` if input is `None`.
    """
    aware = ensure_utc(dt)
    if aware is None:
        return None
    return aware.replace(tzinfo=None)


@dataclass(frozen=True)
class SpendingWindows:
    """UTC starts and exclusive ends for a single billing snapshot."""

    day: datetime
    week: datetime
    month: datetime

    @classmethod
    def current(cls) -> SpendingWindows:
        day = utc_now().replace(hour=0, minute=0, second=0, microsecond=0)
        return cls(day, day - timedelta(days=day.weekday()), day.replace(day=1))

    @property
    def next_day(self) -> datetime:
        return self.day + timedelta(days=1)

    @property
    def next_week(self) -> datetime:
        return self.week + timedelta(days=7)

    @property
    def next_month(self) -> datetime:
        return (self.month + timedelta(days=31)).replace(day=1)
