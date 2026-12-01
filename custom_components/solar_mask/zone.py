"""Shared mask and daily forecast for one zone."""

from __future__ import annotations

import asyncio
from collections.abc import Mapping
from datetime import date, tzinfo
from typing import Any

from homeassistant.core import HomeAssistant

from .const import (
    CONF_LATITUDE,
    CONF_LONGITUDE,
    CONF_MASK_DATA,
    CONF_MASK_FILE,
    CONF_NAME,
)
from .solar_engine import DailyForecast, SolarMask


class SolarMaskZone:
    """Keep the mask and cached forecast isolated to a configured zone."""

    def __init__(self, hass: HomeAssistant, mask: SolarMask) -> None:
        self._hass = hass
        self.mask = mask
        self._lock = asyncio.Lock()
        self._forecast_key: tuple[date, tzinfo] | None = None
        self._forecast: DailyForecast | None = None

    async def async_daily_forecast(
        self, day: date, local_timezone: tzinfo
    ) -> DailyForecast:
        """Return one shared forecast per local date and time zone."""
        async with self._lock:
            key = (day, local_timezone)
            if self._forecast_key != key or self._forecast is None:
                forecast = await self._hass.async_add_executor_job(
                    self.mask.compute_daily_windows, day, local_timezone
                )
                self._forecast = forecast
                self._forecast_key = key
            return self._forecast


async def async_create_zone(
    hass: HomeAssistant, config: Mapping[str, Any]
) -> SolarMaskZone:
    """Load a configured mask once for all of its entities."""
    mask = SolarMask(
        mask_file=config.get(CONF_MASK_FILE),
        latitude=config[CONF_LATITUDE],
        longitude=config[CONF_LONGITUDE],
        name=config[CONF_NAME],
        mask_data=config.get(CONF_MASK_DATA),
    )
    await hass.async_add_executor_job(mask.load)
    return SolarMaskZone(hass, mask)
