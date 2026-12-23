import asyncio
import logging
import sqlite3
from contextlib import closing
from dataclasses import dataclass
from datetime import datetime
from math import isfinite
from typing import Annotated, Literal
from uuid import uuid4

from fastapi import APIRouter, HTTPException, Response, status
from pydantic import BaseModel, StringConstraints

from . import db
from .enclosure_temperature import TEMPERATURE_RANGES
from .inspection_planning import InspectionPlan, generate_inspection_plan
from .models import InputModel, Note, Task, TaskCreate, Text

router = APIRouter(prefix="/api/alerts", tags=["alerts"])
logger = logging.getLogger(__name__)

AlertType = Literal["temperature", "overdue_task"]
AlertSeverity = Literal["critical", "warning"]
SourceKey = tuple[AlertType, str]

_INSPECTION_COLUMNS = ", ".join(f"t.{field} AS inspection_{field}" for field in Task.model_fields)
_ALERTS = f"""
WITH inspection_tasks AS ({db.TASKS_QUERY})
SELECT a.id, a.type, a.severity, a.title, a.detail, a.enclosure_id, a.enclosure_name,
       CASE WHEN a.type = 'overdue_task' THEN a.source_id END AS task_id,
       a.status, a.triggered_at, a.acknowledged_at, a.acknowledgement_note, a.resolved_at,
       {_INSPECTION_COLUMNS}
FROM alerts a LEFT JOIN inspection_tasks t ON t.source_alert_id = a.id
"""


class Alarm(BaseModel):
    id: str
    type: AlertType
    severity: AlertSeverity
    title: str
    detail: str
    enclosure_id: str
    enclosure_name: str
    task_id: str | None
    status: Literal["open", "acknowledged", "resolved"]
    triggered_at: datetime
    acknowledged_at: datetime | None
    acknowledgement_note: str | None
    resolved_at: datetime | None
    inspection_task: Task | None


class Acknowledgement(InputModel):
    note: Annotated[str, StringConstraints(max_length=500)] | None = None


class InspectionDispatch(InputModel):
    title: Text
    assignee: Text
    due_at: datetime
    note: Note = ""


@dataclass(frozen=True)
class Trigger:
    severity: AlertSeverity
    title: str
    detail: str
    enclosure_id: str
    enclosure_name: str


def _scan(connection: sqlite3.Connection, now: datetime) -> tuple[dict[SourceKey, Trigger], set[SourceKey]]:
    triggers: dict[SourceKey, Trigger] = {}
    uncertain: set[SourceKey] = set()
    for record in connection.execute("SELECT id, name, temperature FROM enclosures"):
        enclosure_id, name, temperature = record
        key: SourceKey = ("temperature", enclosure_id)
        limits = TEMPERATURE_RANGES.get(enclosure_id)
        if limits is None or not isinstance(temperature, (int, float)) or not isfinite(temperature):
            uncertain.add(key)
        elif temperature < limits.min or temperature > limits.max:
            direction = "低于" if temperature < limits.min else "高于"
            triggers[key] = Trigger(
                "critical", f"{name}温度异常",
                f"馆舍温度为 {temperature:g}°C，{direction}运营参考范围 {limits.min}–{limits.max}°C。",
                enclosure_id, name,
            )

    pending_tasks = connection.execute(
        """
        SELECT t.id, t.title, t.due_at, t.assignee, t.enclosure_id, e.name AS enclosure_name
        FROM tasks t JOIN enclosures e ON e.id = t.enclosure_id
        LEFT JOIN video_reviews v ON v.inspection_task_id = t.id
        WHERE t.status = 'pending' AND COALESCE(json_extract(v.evidence_json, '$.is_demo'), 0) = 0
        """
    )
    for record in pending_tasks:
        key = ("overdue_task", record["id"])
        try:
            due_at = datetime.fromisoformat(record["due_at"])
        except (TypeError, ValueError):
            uncertain.add(key)
            continue
        if due_at.tzinfo is None:
            due_at = due_at.replace(tzinfo=db.ZOO_TIMEZONE)
        if due_at < now:
            local_due = due_at.astimezone(db.ZOO_TIMEZONE)
            triggers[key] = Trigger(
                "warning", f"{record['title']}逾期",
                f"原截止时间为 {local_due:%Y-%m-%d %H:%M}，负责人 {record['assignee']}。",
                record["enclosure_id"], record["enclosure_name"],
            )
    return triggers, uncertain


def _reconcile(connection: sqlite3.Connection, now: datetime) -> None:
    triggers, uncertain = _scan(connection, now)
    timestamp = now.isoformat()
    active = {
        (row["type"], row["source_id"]): row
        for row in connection.execute("SELECT * FROM alerts WHERE resolved_at IS NULL")
    }
    for (kind, source_id), trigger in triggers.items():
        evidence = (trigger.title, trigger.detail, trigger.enclosure_id, trigger.enclosure_name)
        previous = active.pop((kind, source_id), None)
        if previous is None:
            connection.execute(
                """
                INSERT INTO alerts (id, type, source_id, severity, title, detail, enclosure_id,
                                    enclosure_name, status, triggered_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'open', ?)
                """,
                (f"AL-{uuid4().hex}", kind, source_id, trigger.severity, *evidence, timestamp),
            )
        elif evidence != (previous["title"], previous["detail"], previous["enclosure_id"], previous["enclosure_name"]):
            connection.execute(
                "UPDATE alerts SET title = ?, detail = ?, enclosure_id = ?, enclosure_name = ? WHERE id = ?",
                (*evidence, previous["id"]),
            )

    connection.executemany(
        "UPDATE alerts SET status = 'resolved', resolved_at = ? WHERE id = ?",
        ((timestamp, previous["id"]) for key, previous in active.items() if key not in uncertain),
    )


def _reconcile_now() -> None:
    with closing(db.connect()) as connection, connection:
        connection.execute("BEGIN IMMEDIATE")
        _reconcile(connection, db.now())


async def monitor() -> None:
    while True:
        try:
            await asyncio.to_thread(_reconcile_now)
        except Exception:
            logger.exception("Alert reconciliation failed")
        await asyncio.sleep(60)


def _alarm_record(row: sqlite3.Row) -> dict:
    record = dict(row)
    task = {field: record.pop(f"inspection_{field}") for field in Task.model_fields}
    record["inspection_task"] = task if task["id"] is not None else None
    return record


def _read_alarm(connection: sqlite3.Connection, alert_id: str) -> dict | None:
    row = connection.execute(_ALERTS + " WHERE a.id = ?", (alert_id,)).fetchone()
    return _alarm_record(row) if row is not None else None


@router.get("", response_model=list[Alarm])
def list_alerts(response: Response) -> list[dict]:
    response.headers["Cache-Control"] = "no-store"
    with closing(db.connect()) as connection, connection:
        connection.execute("BEGIN IMMEDIATE")
        _reconcile(connection, db.now())
        return [_alarm_record(row) for row in connection.execute(
            _ALERTS + """
            ORDER BY CASE a.status WHEN 'open' THEN 0 WHEN 'acknowledged' THEN 1 ELSE 2 END,
                     (a.severity = 'critical') DESC, a.triggered_at DESC, a.id
            """
        )]


@router.patch("/{alert_id}", response_model=Alarm)
def acknowledge_alert(alert_id: str, acknowledgement: Acknowledgement) -> dict:
    with closing(db.connect()) as connection, connection:
        connection.execute("BEGIN IMMEDIATE")
        current_time = db.now()
        _reconcile(connection, current_time)
        connection.execute(
            """
            UPDATE alerts SET status = 'acknowledged', acknowledged_at = ?, acknowledgement_note = ?
            WHERE id = ? AND status = 'open'
            """,
            (current_time.isoformat(), acknowledgement.note or None, alert_id),
        )
        result = _read_alarm(connection, alert_id)
    if result is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "告警不存在。")
    if result["status"] == "resolved":
        raise HTTPException(status.HTTP_409_CONFLICT, "该告警已恢复。")
    return result


def _planning_context(alert_id: str) -> tuple[dict, dict | None]:
    with closing(db.connect()) as connection, connection:
        connection.execute("BEGIN")
        alert = _read_alarm(connection, alert_id)
        if alert is None:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "告警不存在。")
        if alert["status"] == "resolved":
            raise HTTPException(status.HTTP_409_CONFLICT, "该告警已恢复。")
        if alert["inspection_task"] is not None:
            raise HTTPException(status.HTTP_409_CONFLICT, "该告警已关联巡检任务。")
        source_task = db.read_task(connection, alert["task_id"]) if alert["task_id"] else None
        return alert, source_task


@router.post("/{alert_id}/inspection-plan", response_model=InspectionPlan)
async def inspection_plan(alert_id: str, response: Response) -> InspectionPlan:
    response.headers["Cache-Control"] = "no-store"
    alert, source_task = await asyncio.to_thread(_planning_context, alert_id)
    return await generate_inspection_plan(alert, source_task=source_task)


def _related_animal(connection: sqlite3.Connection, alert: dict) -> str | None:
    if alert["task_id"] is None:
        return None
    row = connection.execute(
        """
        SELECT a.id FROM tasks t JOIN animals a ON a.id = t.animal_id
        WHERE t.id = ? AND a.enclosure_id = ?
        """,
        (alert["task_id"], alert["enclosure_id"]),
    ).fetchone()
    return row["id"] if row is not None else None


@router.post("/{alert_id}/inspection-task", response_model=Alarm)
def dispatch_inspection(alert_id: str, request: InspectionDispatch) -> dict:
    with closing(db.connect()) as connection, connection:
        connection.execute("BEGIN IMMEDIATE")
        current_time = db.now()
        _reconcile(connection, current_time)
        alert = _read_alarm(connection, alert_id)
        if alert is not None and alert["inspection_task"] is not None:
            return alert
        if alert is not None and alert["status"] != "resolved":
            due_at = request.due_at
            if due_at.tzinfo is None:
                due_at = due_at.replace(tzinfo=db.ZOO_TIMEZONE)
            if due_at <= current_time:
                raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "截止时间须晚于当前时间。")
            task = TaskCreate(
                **request.model_dump(exclude={"due_at"}),
                kind="inspection", enclosure_id=alert["enclosure_id"],
                animal_id=_related_animal(connection, alert), due_at=due_at,
            )
            try:
                task_id = db.insert_task(connection, task)
            except ValueError as error:
                raise HTTPException(status.HTTP_409_CONFLICT, str(error)) from error
            connection.execute(
                "INSERT INTO alert_inspection_tasks (alert_id, task_id) VALUES (?, ?)",
                (alert_id, task_id),
            )
            connection.execute(
                "UPDATE alerts SET status = 'acknowledged', acknowledged_at = ? WHERE id = ? AND status = 'open'",
                (current_time.isoformat(), alert_id),
            )
            return _read_alarm(connection, alert_id)
    if alert is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "告警不存在。")
    raise HTTPException(status.HTTP_409_CONFLICT, "该告警已恢复。")
