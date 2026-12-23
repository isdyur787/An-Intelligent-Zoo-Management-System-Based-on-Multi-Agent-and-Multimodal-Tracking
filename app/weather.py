import logging
import os
import re
from datetime import date, datetime
from functools import lru_cache
from math import isfinite
from threading import Lock
from time import monotonic
from typing import Protocol

import httpx

from .models import ForecastDay, Weather


logger = logging.getLogger(__name__)
_PRIVATE_HOST = re.compile(r"(?:https://)?((?:[a-z0-9-]+\.)+qweatherapi\.com)/?", re.IGNORECASE | re.ASCII)
_REQUEST_TIMEOUT = httpx.Timeout(2.5, connect=1.5, write=1.0, pool=1.0)
_WEATHER_TTL = 300
_RETRY_TTL = 20

_WIND_DIRECTION = {
    "n": "北风",
    "nne": "东北偏北风",
    "ne": "东北风",
    "ene": "东北偏东风",
    "e": "东风",
    "ese": "东南偏东风",
    "se": "东南风",
    "sse": "东南偏南风",
    "s": "南风",
    "ssw": "西南偏南风",
    "sw": "西南风",
    "wsw": "西南偏西风",
    "w": "西风",
    "wnw": "西北偏西风",
    "nw": "西北风",
    "nnw": "西北偏北风",
    "none": "无风",
    "vrb": "风向不定",
}


class WeatherProvider(Protocol):
    def read(self, zoned_time: datetime) -> Weather | None:
        ...


class QWeatherProvider:
    def __init__(
        self,
        api_host: str,
        api_key: str,
        longitude: float,
        latitude: float,
        location_name: str,
        *,
        transport: httpx.BaseTransport | None = None,
    ) -> None:
        self._base_url = f"https://{api_host}/weather/v1"
        self._coordinates = f"{latitude:.2f}/{longitude:.2f}"
        self._location_name = location_name
        self._headers = {
            "X-QW-Api-Key": api_key,
            "Accept": "application/json",
            "Accept-Encoding": "gzip",
        }
        self._transport = transport
        self._lock = Lock()
        self._snapshot: Weather | None = None
        self._cache_date: date | None = None
        self._expires_at = 0.0

    def read(self, zoned_time: datetime) -> Weather | None:
        today = zoned_time.date()
        with self._lock:
            if self._cache_date == today and monotonic() < self._expires_at:
                return self._snapshot

            self._snapshot = self._fetch(zoned_time)
            self._cache_date = today
            self._expires_at = monotonic() + (
                _WEATHER_TTL if self._snapshot is not None else _RETRY_TTL
            )
            return self._snapshot

    def _fetch(self, zoned_time: datetime) -> Weather | None:
        try:
            # Use the transport directly to avoid logging the account-specific URL.
            with self._transport or httpx.HTTPTransport(trust_env=False) as transport:
                current = self._get(transport, "current")
                daily = self._get(transport, "daily", days=3)
            return self._parse(current, daily, zoned_time)
        except httpx.HTTPStatusError as exc:
            logger.warning("QWeather request returned HTTP %s.", exc.response.status_code)
        except httpx.HTTPError:
            logger.warning("QWeather request failed.")
        except (KeyError, TypeError, ValueError, OverflowError):
            logger.warning("QWeather returned unusable weather data.")
        return None

    def _get(self, transport: httpx.BaseTransport, endpoint: str, **params: int) -> dict:
        request = httpx.Request(
            "GET",
            f"{self._base_url}/{endpoint}/{self._coordinates}",
            headers=self._headers,
            params={"lang": "zh", "localTime": "true", **params},
            extensions={"timeout": _REQUEST_TIMEOUT.as_dict()},
        )
        response = transport.handle_request(request)
        try:
            response.request = request
            response.raise_for_status()
            response.read()
            data = response.json()
            if not isinstance(data, dict):
                raise ValueError("Weather response must be an object")
            return data
        finally:
            response.close()

    def _parse(self, current: dict, daily: dict, zoned_time: datetime) -> Weather:
        forecast = sorted(
            (
                ForecastDay(
                    date=_local_time(day["forecastStartTime"], zoned_time).date(),
                    condition=day["daytime"]["condition"]["text"],
                    high=_celsius(day["temperatureMax"]),
                    low=_celsius(day["temperatureMin"]),
                )
                for day in daily["days"]
            ),
            key=lambda day: day.date,
        )
        today = next((day for day in forecast if day.date == zoned_time.date()), None)
        if today is None:
            raise ValueError("Today's forecast is missing")

        humidity = _number(current["humidity"])
        if not 0 <= humidity <= 1:
            raise ValueError("Relative humidity must be between 0 and 1")
        wind = current["wind"]
        compass = wind["direction"]["compass"]
        if not isinstance(compass, str):
            raise ValueError("Wind direction must be text")
        direction = _WIND_DIRECTION.get(compass, compass.upper())
        force = _number(wind["scale"])
        feels_like = current.get("feelsLike")
        return Weather(
            location=self._location_name,
            condition=current["condition"]["text"],
            temperature=_celsius(current["temperature"]),
            feels_like=_celsius(feels_like) if feels_like is not None else None,
            high=today.high,
            low=today.low,
            humidity=round(humidity * 100, 1),
            wind=f"{direction} {force:g} 级",
            updated_at=_local_time(current["validTime"], zoned_time),
            source="和风天气",
            forecast=forecast,
            attributions=_attributions(current, daily),
        )


def _number(value: object) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not isfinite(value):
        raise ValueError("Invalid weather measurement")
    return float(value)


def _celsius(measurement: dict) -> float:
    if measurement["unit"] != "°C":
        raise ValueError("Unsupported temperature unit")
    return _number(measurement["value"])


def _local_time(value: str, zoned_time: datetime) -> datetime:
    timestamp = datetime.fromisoformat(value)
    if timestamp.utcoffset() is None:
        raise ValueError("Weather timestamp has no offset")
    return timestamp.astimezone(zoned_time.tzinfo)


def _attributions(*payloads: dict) -> list[str]:
    attributions: list[str] = []
    for payload in payloads:
        metadata = payload.get("metadata", {})
        if not isinstance(metadata, dict):
            raise ValueError("Weather metadata must be an object")
        entries = metadata.get("attributions", [])
        if not isinstance(entries, list) or not all(isinstance(entry, str) for entry in entries):
            raise ValueError("Invalid weather attribution")
        attributions.extend(entries)
    return list(dict.fromkeys(attributions))


weather_provider: WeatherProvider | None = None


@lru_cache(maxsize=1)
def _qweather_provider(
    host: str,
    key: str,
    location: str,
    name: str,
) -> QWeatherProvider | None:
    if not host or not key or not location:
        return None

    api_host = _PRIVATE_HOST.fullmatch(host)
    try:
        longitude, latitude = map(float, location.split(","))
        if api_host is None or not (abs(longitude) <= 180 and abs(latitude) <= 90):
            raise ValueError("Invalid QWeather host or coordinates")
    except ValueError:
        logger.warning("QWeather configuration has an invalid API host or location.")
        return None
    return QWeatherProvider(api_host.group(1), key, longitude, latitude, name or "园区")


def _get_provider() -> WeatherProvider | None:
    if weather_provider is not None:
        return weather_provider
    return _qweather_provider(
        os.environ.get("QWEATHER_API_HOST", "").strip(),
        os.environ.get("QWEATHER_API_KEY", "").strip(),
        os.environ.get("QWEATHER_LOCATION", "").strip(),
        os.environ.get("QWEATHER_LOCATION_NAME", "").strip(),
    )


def weather_configured() -> bool:
    return _get_provider() is not None


def read_weather(zoned_time: datetime) -> Weather | None:
    provider = _get_provider()
    return provider.read(zoned_time) if provider is not None else None
