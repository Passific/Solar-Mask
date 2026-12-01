"""Schedule position updates around mask visibility transitions."""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from datetime import date, datetime, timedelta, timezone
from zoneinfo import ZoneInfo

from homeassistant.core import CALLBACK_TYPE, HomeAssistant
from homeassistant.helpers.event import async_track_point_in_utc_time
from homeassistant.util import dt as dt_util

from .solar_engine import SolarMask


def _update_interval(effective_elevation: float) -> timedelta:
    """Follow Home Assistant's sun phase intervals relative to the mask."""
    if effective_elevation < -18:
        return timedelta(minutes=20)
    if effective_elevation < -12:
        return timedelta(minutes=8)
    if effective_elevation < -6 or effective_elevation >= 10:
        return timedelta(minutes=4)
    return timedelta(minutes=2)


class SolarMaskUpdateScheduler:
    """Update a live sensor by phase and at each predicted transition."""

    def __init__(
        self,
        hass: HomeAssistant,
        mask: SolarMask,
        update: Callable[[], Awaitable[None]],
    ) -> None:
        self._hass = hass
        self._mask = mask
        self._update = update
        self._day: date | None = None
        self._timezone: ZoneInfo | None = None
        self._transitions: list[datetime] = []
        self._unsubscribe: CALLBACK_TYPE | None = None
        self._stopped = False

    async def async_start(self) -> None:
        """Schedule the first update."""
        await self._async_schedule()

    def cancel(self) -> None:
        """Cancel pending updates when the entity is removed."""
        self._stopped = True
        if self._unsubscribe is not None:
            self._unsubscribe()
            self._unsubscribe = None

    async def _async_schedule(self) -> None:
        now = dt_util.utcnow()
        local_timezone = ZoneInfo(self._hass.config.time_zone)
        day = now.astimezone(local_timezone).date()
        if day != self._day or local_timezone != self._timezone:
            forecast_started = now
            forecast = await self._hass.async_add_executor_job(
                self._mask.compute_daily_windows, day, local_timezone
            )
            if self._stopped:
                return
            self._transitions = sorted(
                transition.astimezone(timezone.utc)
                for window in forecast["windows"]
                for transition in window
            )
            self._day = day
            self._timezone = local_timezone
            now = dt_util.utcnow()
            if now.astimezone(local_timezone).date() != day:
                await self._update()
                if self._stopped:
                    return
                await self._async_schedule()
                return
            if any(forecast_started < transition <= now for transition in self._transitions):
                await self._update()
                if self._stopped:
                    return
                now = dt_util.utcnow()

        effective_elevation, _, _, _ = self._mask.effective_elevation(now)
        next_update = now + _update_interval(effective_elevation)
        next_midnight = datetime.combine(
            day + timedelta(days=1), datetime.min.time(), local_timezone
        ).astimezone(timezone.utc)
        next_update = min(next_update, next_midnight)
        for transition in self._transitions:
            if now < transition < next_update:
                next_update = transition
                break

        self._unsubscribe = async_track_point_in_utc_time(
            self._hass, self._async_timer, next_update
        )

    async def _async_timer(self, _now: datetime) -> None:
        self._unsubscribe = None
        if self._stopped:
            return
        await self._update()
        if not self._stopped:
            await self._async_schedule()
