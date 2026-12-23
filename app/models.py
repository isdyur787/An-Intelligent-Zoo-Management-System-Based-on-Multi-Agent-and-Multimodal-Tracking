from datetime import date, datetime
from typing import Annotated, Literal
from uuid import UUID

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, StringConstraints, computed_field, model_validator

from .enclosure_temperature import TEMPERATURE_RANGES, TemperatureRange


AnimalStatus = Literal["normal", "attention", "observation"]
TaskStatus = Literal["pending", "completed"]
TaskKind = Literal["feeding", "inspection"]
Text = Annotated[str, StringConstraints(min_length=1, max_length=120)]
Note = Annotated[str, StringConstraints(max_length=2000)]
ObservationNote = Annotated[str, StringConstraints(min_length=1, max_length=2000)]


class InputModel(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class Animal(BaseModel):
    id: str
    name: str
    species: str
    enclosure_id: str
    enclosure_name: str
    status: AnimalStatus
    sex: Literal["male", "female"] | None
    notes: str
    updated_at: datetime


class AnimalPatch(InputModel):
    status: AnimalStatus | None = None
    notes: Note | None = None

    @model_validator(mode="after")
    def require_change(self) -> "AnimalPatch":
        if self.status is None and self.notes is None:
            raise ValueError("请提供动物状态或备注")
        return self


class VideoEvidence(BaseModel):
    review_id: UUID
    job_id: str
    sequence_id: str
    sequence_name: str
    start_frame: int
    end_frame: int
    start_ms: float
    end_ms: float
    captured_at: datetime | None = None
    is_demo: bool


class Observation(BaseModel):
    id: str
    animal_id: str
    animal_name: str
    kind: str
    note: str
    status: AnimalStatus
    observed_at: datetime
    video_evidence: VideoEvidence | None = None


class ObservationCreate(InputModel):
    animal_id: Text
    kind: Text
    note: ObservationNote
    status: AnimalStatus | None = None


class AnimalDetail(BaseModel):
    animal: Animal
    observations: list[Observation]


class Enclosure(BaseModel):
    id: str
    name: str
    zone: str
    temperature: float | None
    humidity: float | None
    measured_at: datetime | None
    measurement_source: Literal["simulated", "manual", "sensor"] | None = None
    measurement_point: str | None = None

    @computed_field
    @property
    def temperature_range(self) -> TemperatureRange | None:
        return TEMPERATURE_RANGES.get(self.id)


class ForecastDay(BaseModel):
    date: date
    condition: str
    high: float
    low: float


class Weather(BaseModel):
    location: str
    condition: str
    temperature: float
    feels_like: float | None = None
    high: float
    low: float
    humidity: float
    wind: str
    updated_at: datetime
    source: str
    forecast: list[ForecastDay]
    attributions: list[str] = Field(default_factory=list)


class Task(BaseModel):
    id: str
    title: str
    kind: TaskKind
    enclosure_id: str
    enclosure_name: str
    animal_id: str | None
    due_at: datetime
    status: TaskStatus
    assignee: str
    note: str
    source_alert_id: str | None = None
    completion_note: str | None = None
    completed_at: datetime | None = None
    video_evidence: VideoEvidence | None = None


class TaskCreate(InputModel):
    title: Text
    kind: TaskKind
    enclosure_id: Text
    animal_id: Text | None = None
    due_at: datetime
    assignee: Text
    note: Note = ""


class TaskPatch(InputModel):
    status: TaskStatus
    note: Note | None = None
    completion_note: Note | None = None

    @model_validator(mode="after")
    def require_completion_for_report(self) -> "TaskPatch":
        if self.completion_note is not None and self.status != "completed":
            raise ValueError("完成记录仅适用于已完成任务")
        return self


class VideoReviewCreate(InputModel):
    request_id: UUID
    job_id: Annotated[str, StringConstraints(pattern=r"^[0-9a-f]{32}$")]
    start_frame: int = Field(ge=1)
    end_frame: int = Field(ge=1)
    animal_id: Text | None = None
    enclosure_id: Text | None = None
    reviewer: Text
    note: ObservationNote
    captured_at: AwareDatetime | None = None

    @model_validator(mode="after")
    def validate_selection(self) -> "VideoReviewCreate":
        if (self.animal_id is None) == (self.enclosure_id is None):
            raise ValueError("请选择一只动物或一处馆舍。")
        if self.end_frame < self.start_frame:
            raise ValueError("结束帧须等于或晚于起始帧。")
        return self


class VideoReview(BaseModel):
    id: UUID
    evidence: VideoEvidence
    animal_id: str | None
    animal_name: str | None
    enclosure_id: str
    enclosure_name: str
    reviewer: str
    note: str
    created_at: datetime
    observation: Observation | None
    inspection_task: Task | None


class OverviewStats(BaseModel):
    animals: int
    attention: int
    enclosures: int
    tasks_pending: int


class Overview(BaseModel):
    date: date
    stats: OverviewStats
    animals: list[Animal]
    enclosures: list[Enclosure]
    weather: Weather | None
    weather_configured: bool = False
    tasks: list[Task]
    observations: list[Observation]
