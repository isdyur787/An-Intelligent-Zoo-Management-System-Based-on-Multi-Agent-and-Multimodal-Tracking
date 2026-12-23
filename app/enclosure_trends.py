from datetime import datetime, timedelta
from typing import Annotated, Literal

from fastapi import APIRouter, HTTPException, Response, status
from pydantic import BaseModel, Field, FiniteFloat, field_validator, model_validator

from . import db
from .enclosure_temperature import TEMPERATURE_RANGES, TemperatureRange
from .models import Enclosure, InputModel, Text


router = APIRouter(prefix="/api/enclosures", tags=["enclosure-trends"])


class EnclosureMeasurement(BaseModel):
    id: int
    measured_at: datetime
    temperature: float | None
    humidity: float | None
    measurement_point: str | None


class CompletedInspection(BaseModel):
    id: str
    title: str
    completed_at: datetime
    assignee: str
    completion_note: str | None


class EnclosureTrend(BaseModel):
    enclosure_id: str
    enclosure_name: str
    start_at: datetime
    end_at: datetime
    temperature_range: TemperatureRange | None
    measurements: list[EnclosureMeasurement]
    inspections: list[CompletedInspection]


class MeasurementCreate(InputModel):
    measured_at: datetime | None = None
    temperature: Annotated[FiniteFloat, Field(strict=True)] | None = None
    humidity: Annotated[FiniteFloat, Field(ge=0, le=100, strict=True)] | None = None
    measurement_point: Text | None = None

    @field_validator("measured_at", mode="before")
    @classmethod
    def parse_measurement_time(cls, value: object) -> datetime | None:
        if value is None or isinstance(value, datetime):
            return value
        if isinstance(value, str) and len(value.strip()) > 10:
            try:
                return datetime.fromisoformat(value.strip())
            except ValueError:
                pass
        raise ValueError("请填写有效的测量日期和时间")

    @model_validator(mode="after")
    def require_reading(self) -> "MeasurementCreate":
        if self.temperature is None and self.humidity is None:
            raise ValueError("请至少填写一项温湿度读数")
        return self


@router.get("/{enclosure_id}/trend", response_model=EnclosureTrend)
def trend(enclosure_id: str, response: Response, window: Literal["24h", "7d"] = "7d") -> dict:
    end = db.now()
    start = end - (timedelta(hours=24) if window == "24h" else timedelta(days=7))
    record = db.enclosure_trend(enclosure_id, start, end)
    if record is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "馆舍不存在")
    response.headers["Cache-Control"] = "no-store"
    return {**record, "temperature_range": TEMPERATURE_RANGES.get(enclosure_id)}


@router.post("/{enclosure_id}/measurements", response_model=Enclosure, status_code=status.HTTP_201_CREATED)
def record_measurement(enclosure_id: str, measurement: MeasurementCreate) -> dict:
    current_time = db.now()
    measured_at = measurement.measured_at or current_time
    if measured_at.tzinfo is None:
        measured_at = measured_at.replace(tzinfo=db.ZOO_TIMEZONE)
    else:
        measured_at = measured_at.astimezone(db.ZOO_TIMEZONE)
    if measured_at > current_time:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "测量时间不能晚于当前时间")
    enclosure = db.add_enclosure_measurement(
        enclosure_id, measured_at, measurement.temperature, measurement.humidity, measurement.measurement_point,
    )
    if enclosure is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "馆舍不存在")
    return enclosure
