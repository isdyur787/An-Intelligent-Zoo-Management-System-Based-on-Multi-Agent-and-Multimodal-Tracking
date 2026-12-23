import json
import os
import sqlite3
from contextlib import closing
from datetime import datetime, timedelta
from pathlib import Path
from uuid import uuid4
from zoneinfo import ZoneInfo

from . import weather
from .models import AnimalPatch, ObservationCreate, TaskCreate, TaskPatch, VideoEvidence, VideoReviewCreate


BACKEND_DIR = Path(__file__).resolve().parents[1]
ZOO_TIMEZONE = ZoneInfo("Asia/Shanghai")

_SCHEMA = """
CREATE TABLE IF NOT EXISTS enclosures (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    zone TEXT NOT NULL,
    temperature REAL,
    humidity REAL CHECK (humidity BETWEEN 0 AND 100),
    measured_at TEXT,
    measurement_source TEXT CHECK (measurement_source IN ('simulated', 'manual', 'sensor')),
    measurement_point TEXT
);

CREATE TABLE IF NOT EXISTS enclosure_measurements (
    id INTEGER PRIMARY KEY,
    enclosure_id TEXT NOT NULL REFERENCES enclosures(id) ON DELETE CASCADE,
    measured_at TEXT NOT NULL,
    measured_instant REAL GENERATED ALWAYS AS (
        CASE WHEN upper(substr(measured_at, -1)) = 'Z' OR substr(measured_at, 11) GLOB '*[+-]*'
             THEN julianday(measured_at)
             ELSE julianday(measured_at, '-8 hours') END
    ) STORED NOT NULL,
    temperature REAL,
    humidity REAL CHECK (humidity BETWEEN 0 AND 100),
    measurement_point TEXT NOT NULL DEFAULT '',
    measurement_source TEXT CHECK (measurement_source IN ('simulated', 'manual', 'sensor')),
    CHECK (temperature IS NOT NULL OR humidity IS NOT NULL),
    UNIQUE (enclosure_id, measured_instant, measurement_point)
);

CREATE TABLE IF NOT EXISTS animals (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    species TEXT NOT NULL,
    enclosure_id TEXT NOT NULL REFERENCES enclosures(id),
    status TEXT NOT NULL CHECK (status IN ('normal', 'attention', 'observation')),
    sex TEXT CHECK (sex IN ('female', 'male')),
    notes TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS observations (
    id TEXT PRIMARY KEY,
    animal_id TEXT NOT NULL REFERENCES animals(id),
    kind TEXT NOT NULL,
    note TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('normal', 'attention', 'observation')),
    observed_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS observations_animal_time
ON observations(animal_id, observed_at DESC);

CREATE TABLE IF NOT EXISTS tasks (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('feeding', 'inspection')),
    enclosure_id TEXT NOT NULL REFERENCES enclosures(id),
    animal_id TEXT REFERENCES animals(id),
    due_at TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('pending', 'completed')),
    assignee TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    completion_note TEXT,
    completed_at TEXT
);

CREATE TABLE IF NOT EXISTS chat_turns (
    id INTEGER PRIMARY KEY,
    session_id TEXT NOT NULL,
    question TEXT NOT NULL,
    result_json TEXT NOT NULL,
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS chat_turns_session_order
ON chat_turns(session_id, id);

CREATE TABLE IF NOT EXISTS alerts (
    id TEXT PRIMARY KEY,
    type TEXT NOT NULL CHECK (type IN ('temperature', 'overdue_task')),
    source_id TEXT NOT NULL,
    severity TEXT NOT NULL CHECK (severity IN ('critical', 'warning')),
    title TEXT NOT NULL,
    detail TEXT NOT NULL,
    enclosure_id TEXT NOT NULL,
    enclosure_name TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('open', 'acknowledged', 'resolved')),
    triggered_at TEXT NOT NULL,
    acknowledged_at TEXT,
    acknowledgement_note TEXT,
    resolved_at TEXT,
    CHECK ((status = 'resolved') = (resolved_at IS NOT NULL)),
    CHECK (status != 'acknowledged' OR acknowledged_at IS NOT NULL)
);

CREATE UNIQUE INDEX IF NOT EXISTS alerts_active_source
ON alerts(type, source_id) WHERE resolved_at IS NULL;

CREATE TABLE IF NOT EXISTS alert_inspection_tasks (
    alert_id TEXT PRIMARY KEY REFERENCES alerts(id),
    task_id TEXT NOT NULL UNIQUE REFERENCES tasks(id)
);

CREATE TABLE IF NOT EXISTS video_reviews (
    id TEXT PRIMARY KEY,
    job_id TEXT NOT NULL,
    evidence_json TEXT NOT NULL CHECK (json_valid(evidence_json)),
    animal_id TEXT REFERENCES animals(id),
    enclosure_id TEXT NOT NULL REFERENCES enclosures(id),
    reviewer TEXT NOT NULL,
    note TEXT NOT NULL,
    created_at TEXT NOT NULL,
    observation_id TEXT UNIQUE REFERENCES observations(id),
    inspection_task_id TEXT UNIQUE REFERENCES tasks(id)
);

CREATE INDEX IF NOT EXISTS video_reviews_job_time ON video_reviews(job_id, created_at DESC);
CREATE INDEX IF NOT EXISTS video_reviews_enclosure_time ON video_reviews(enclosure_id, created_at DESC);
CREATE INDEX IF NOT EXISTS video_reviews_animal_time ON video_reviews(animal_id, created_at DESC);

"""

_ANIMALS = """
SELECT a.id, a.name, a.species, a.enclosure_id, e.name AS enclosure_name,
       a.status, a.sex, a.notes, a.updated_at
FROM animals a JOIN enclosures e ON e.id = a.enclosure_id
"""

_OBSERVATIONS = """
SELECT o.id, o.animal_id, a.name AS animal_name, o.kind, o.note, o.status, o.observed_at,
       video.evidence_json AS video_evidence
FROM observations o JOIN animals a ON a.id = o.animal_id
LEFT JOIN video_reviews video ON video.observation_id = o.id
"""

TASKS_QUERY = """
SELECT t.id, t.title, t.kind, t.enclosure_id, e.name AS enclosure_name,
       t.animal_id, t.due_at, t.status, t.assignee, t.note,
       inspection.alert_id AS source_alert_id, t.completion_note, t.completed_at,
       video.evidence_json AS video_evidence
FROM tasks t JOIN enclosures e ON e.id = t.enclosure_id
LEFT JOIN alert_inspection_tasks inspection ON inspection.task_id = t.id
LEFT JOIN video_reviews video ON video.inspection_task_id = t.id
"""

_VIDEO_REVIEWS = """
SELECT r.id, r.job_id, r.evidence_json AS video_evidence, r.animal_id, r.enclosure_id,
       a.name AS animal_name, e.name AS enclosure_name, r.reviewer, r.note, r.created_at,
       r.observation_id, r.inspection_task_id
FROM video_reviews r JOIN enclosures e ON e.id = r.enclosure_id
LEFT JOIN animals a ON a.id = r.animal_id
"""

_ENCLOSURES = """
SELECT id, name, zone, temperature, humidity, measured_at, measurement_source, measurement_point
FROM enclosures
"""

_MEASUREMENT_INSERT = """
INSERT INTO enclosure_measurements (
    enclosure_id, measured_at, temperature, humidity, measurement_point, measurement_source
)
"""

_MEASUREMENT_UPSERT = """
ON CONFLICT (enclosure_id, measured_instant, measurement_point) DO UPDATE SET
    measured_at = excluded.measured_at,
    temperature = excluded.temperature,
    humidity = excluded.humidity,
    measurement_source = excluded.measurement_source
"""

_OBSERVATION_ORDER = "ORDER BY o.observed_at DESC, o.id"
_TASK_ORDER = "ORDER BY t.status DESC, t.due_at, t.id"


def now() -> datetime:
    return datetime.now(ZOO_TIMEZONE)


def get_db_path() -> Path:
    setting = os.environ.get("ZOO_DB_PATH", "").strip()
    path = Path(setting).expanduser() if setting else Path("data/zoo.sqlite3")
    return (BACKEND_DIR / path).resolve()


def connect() -> sqlite3.Connection:
    path = get_db_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(path, timeout=10)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA foreign_keys = ON")
    return db


def _snapshot_fields(alias: str) -> str:
    return (
        f"{alias}.id, {alias}.measured_at, {alias}.temperature, {alias}.humidity, "
        f"coalesce(trim({alias}.measurement_point), ''), {alias}.measurement_source"
    )


def _valid_snapshot(alias: str) -> str:
    return f"""
    length({alias}.measured_at) >= 16 AND julianday({alias}.measured_at) IS NOT NULL
    AND substr({alias}.measured_at, 1, 10) = date(substr({alias}.measured_at, 1, 10), '+0 days')
    AND ({alias}.temperature IS NOT NULL OR {alias}.humidity IS NOT NULL)
    AND ({alias}.temperature IS NULL OR (
        typeof({alias}.temperature) IN ('integer', 'real') AND abs({alias}.temperature) <= 1.7976931348623157e308
    ))
    AND ({alias}.humidity IS NULL OR {alias}.humidity BETWEEN 0 AND 100)
    """


def _archive_enclosure_snapshots(connection: sqlite3.Connection) -> None:
    connection.execute(f"""
        {_MEASUREMENT_INSERT}
        SELECT {_snapshot_fields('e')} FROM enclosures e WHERE {_valid_snapshot('e')}
        ON CONFLICT (enclosure_id, measured_instant, measurement_point) DO NOTHING
    """)
    for name, event in (
        ("archive_enclosure_insert", "INSERT"),
        ("archive_enclosure_update", "UPDATE OF measured_at, temperature, humidity, measurement_point, measurement_source"),
    ):
        connection.execute(f"""
            CREATE TRIGGER IF NOT EXISTS {name} AFTER {event} ON enclosures
            WHEN {_valid_snapshot('NEW')}
            BEGIN
                {_MEASUREMENT_INSERT} VALUES ({_snapshot_fields('NEW')}) {_MEASUREMENT_UPSERT};
            END
        """)


def init_db() -> None:
    with closing(connect()) as db, db:
        try:
            db.execute("PRAGMA journal_mode = WAL")
        except sqlite3.OperationalError as error:
            # A concurrent startup can already be changing the journal mode.
            if error.sqlite_errorcode not in (sqlite3.SQLITE_BUSY, sqlite3.SQLITE_LOCKED):
                raise
        db.executescript("BEGIN IMMEDIATE;\n" + _SCHEMA)
        columns = {column["name"] for column in db.execute("PRAGMA table_info(enclosures)")}
        if "measurement_source" not in columns:
            db.execute(
                """
                ALTER TABLE enclosures ADD COLUMN measurement_source TEXT
                CHECK (measurement_source IN ('simulated', 'manual', 'sensor'))
                """
            )
        if "measurement_point" not in columns:
            db.execute("ALTER TABLE enclosures ADD COLUMN measurement_point TEXT")
        task_columns = {column["name"] for column in db.execute("PRAGMA table_info(tasks)")}
        if "completion_note" not in task_columns:
            db.execute("ALTER TABLE tasks ADD COLUMN completion_note TEXT")
        if "completed_at" not in task_columns:
            db.execute("ALTER TABLE tasks ADD COLUMN completed_at TEXT")
        _archive_enclosure_snapshots(db)


def _record(row: sqlite3.Row) -> dict:
    record = dict(row)
    if isinstance(record.get("video_evidence"), str):
        record["video_evidence"] = json.loads(record["video_evidence"])
    return record


def _row(db: sqlite3.Connection, query: str, params: tuple = ()) -> dict | None:
    row = db.execute(query, params).fetchone()
    return _record(row) if row is not None else None


def _rows(db: sqlite3.Connection, query: str, params: tuple = ()) -> list[dict]:
    return [_record(row) for row in db.execute(query, params)]


def save_chat_turn(session_id: str, question: str, result_json: str) -> None:
    with closing(connect()) as db, db:
        db.execute(
            "INSERT INTO chat_turns (session_id, question, result_json, created_at) VALUES (?, ?, ?, ?)",
            (session_id, question, result_json, now().isoformat()),
        )


def list_chat_turns(session_id: str) -> list[dict]:
    with closing(connect()) as db:
        return _rows(db, "SELECT id, question, result_json, created_at FROM chat_turns WHERE session_id = ? ORDER BY id",
                     (session_id,))


def recent_chat_turns(session_id: str, limit: int) -> list[dict]:
    with closing(connect()) as db:
        rows = _rows(db, """SELECT question, result_json, created_at FROM chat_turns
                            WHERE session_id = ? ORDER BY id DESC LIMIT ?""", (session_id, limit))
    return rows[::-1]


def list_animals() -> list[dict]:
    with closing(connect()) as db:
        return _rows(db, f"{_ANIMALS} ORDER BY a.id")


def get_animal(animal_id: str) -> dict | None:
    with closing(connect()) as db:
        return _row(db, f"{_ANIMALS} WHERE a.id = ?", (animal_id,))


def get_animal_detail(animal_id: str) -> dict | None:
    with closing(connect()) as db, db:
        db.execute("BEGIN")
        animal = _row(db, f"{_ANIMALS} WHERE a.id = ?", (animal_id,))
        if animal is None:
            return None
        return {"animal": animal, "observations": _list_observations(db, animal_id)}


def update_animal(animal_id: str, patch: AnimalPatch) -> dict | None:
    with closing(connect()) as db, db:
        updated = db.execute(
            """
            UPDATE animals SET status = COALESCE(?, status), notes = COALESCE(?, notes),
                               updated_at = ?
            WHERE id = ?
            """,
            (patch.status, patch.notes, now().isoformat(), animal_id),
        )
        if updated.rowcount == 0:
            return None
        return _row(db, f"{_ANIMALS} WHERE a.id = ?", (animal_id,))


def _list_observations(
    db: sqlite3.Connection, animal_id: str | None = None
) -> list[dict]:
    if animal_id is None:
        return _rows(db, f"{_OBSERVATIONS} {_OBSERVATION_ORDER}")
    return _rows(
        db,
        f"{_OBSERVATIONS} WHERE o.animal_id = ? {_OBSERVATION_ORDER}",
        (animal_id,),
    )


def list_observations(animal_id: str | None = None) -> list[dict]:
    with closing(connect()) as db:
        return _list_observations(db, animal_id)


def add_observation(observation: ObservationCreate) -> dict | None:
    observation_id = f"O-{uuid4().hex}"
    with closing(connect()) as db, db:
        db.execute("BEGIN IMMEDIATE")
        animal = _row(
            db, "SELECT status FROM animals WHERE id = ?", (observation.animal_id,)
        )
        if animal is None:
            return None
        status = observation.status or animal["status"]
        observed_at = now().isoformat()
        db.execute(
            """
            INSERT INTO observations (id, animal_id, kind, note, status, observed_at)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            (
                observation_id,
                observation.animal_id,
                observation.kind,
                observation.note,
                status,
                observed_at,
            ),
        )
        db.execute(
            "UPDATE animals SET status = ?, updated_at = ? WHERE id = ?",
            (status, observed_at, observation.animal_id),
        )
        return _row(db, f"{_OBSERVATIONS} WHERE o.id = ?", (observation_id,))


def list_enclosures() -> list[dict]:
    with closing(connect()) as db:
        return _rows(db, f"{_ENCLOSURES} ORDER BY id")


def local_timestamp(value: str | None) -> datetime | None:
    if not value:
        return None
    try:
        timestamp = datetime.fromisoformat(value)
    except ValueError:
        return None
    if timestamp.tzinfo is None:
        return timestamp.replace(tzinfo=ZOO_TIMEZONE)
    return timestamp.astimezone(ZOO_TIMEZONE)


def _rows_in_window(rows: list[dict], key: str, start: datetime, end: datetime) -> list[dict]:
    selected = []
    for row in rows:
        timestamp = local_timestamp(row[key])
        if timestamp is not None and start <= timestamp <= end:
            row[key] = timestamp
            selected.append(row)
    return sorted(selected, key=lambda row: row[key])


def _enclosure_measurements(
    connection: sqlite3.Connection, enclosure_ids: tuple[str, ...], start: datetime, end: datetime,
) -> list[dict]:
    placeholders = ", ".join("?" for _ in enclosure_ids)
    rows = _rows(connection, f"""
        SELECT id, enclosure_id, measured_at, temperature, humidity, measurement_source,
               NULLIF(measurement_point, '') AS measurement_point
        FROM enclosure_measurements
        WHERE enclosure_id IN ({placeholders}) AND measured_instant BETWEEN julianday(?) AND julianday(?)
        ORDER BY measured_instant, id
    """, (*enclosure_ids, start.isoformat(), end.isoformat()))
    return _rows_in_window(rows, "measured_at", start, end)


def list_enclosure_measurements(enclosure_ids: tuple[str, ...], start: datetime, end: datetime) -> list[dict]:
    if not enclosure_ids:
        return []
    with closing(connect()) as db:
        return _enclosure_measurements(db, enclosure_ids, start, end)


def enclosure_trend(enclosure_id: str, start: datetime, end: datetime) -> dict | None:
    with closing(connect()) as db, db:
        db.execute("BEGIN")
        enclosure = _row(db, "SELECT name FROM enclosures WHERE id = ?", (enclosure_id,))
        if enclosure is None:
            return None
        measurements = _enclosure_measurements(db, (enclosure_id,), start, end)
        inspections = _rows(db, """
            SELECT t.id, t.title, t.assignee, t.completed_at, t.completion_note FROM tasks t
            LEFT JOIN video_reviews v ON v.inspection_task_id = t.id
            WHERE t.enclosure_id = ? AND t.kind = 'inspection' AND t.status = 'completed' AND t.completed_at IS NOT NULL
              AND COALESCE(json_extract(v.evidence_json, '$.is_demo'), 0) = 0
        """, (enclosure_id,))
    return {
        "enclosure_id": enclosure_id,
        "enclosure_name": enclosure["name"],
        "start_at": start,
        "end_at": end,
        "measurements": measurements,
        "inspections": _rows_in_window(inspections, "completed_at", start, end),
    }


def add_enclosure_measurement(
    enclosure_id: str, measured_at: datetime, temperature: float | None, humidity: float | None, point: str | None,
) -> dict | None:
    with closing(connect()) as db, db:
        db.execute("BEGIN IMMEDIATE")
        current = _row(db, f"{_ENCLOSURES} WHERE id = ?", (enclosure_id,))
        if current is None:
            return None
        measurement_point = (point if point is not None else current["measurement_point"] or "").strip()
        timestamp = measured_at.isoformat()
        db.execute(
            f"{_MEASUREMENT_INSERT} VALUES (?, ?, ?, ?, ?, 'manual') {_MEASUREMENT_UPSERT}",
            (enclosure_id, timestamp, temperature, humidity, measurement_point),
        )
        old_timestamp = local_timestamp(current["measured_at"])
        same_sample = measured_at == old_timestamp and measurement_point == (current["measurement_point"] or "").strip()
        if old_timestamp is None or measured_at > old_timestamp or same_sample:
            db.execute("""
                UPDATE enclosures SET temperature = ?, humidity = ?, measured_at = ?,
                    measurement_source = 'manual', measurement_point = ? WHERE id = ?
            """, (temperature, humidity, timestamp, measurement_point or None, enclosure_id))
            return _row(db, f"{_ENCLOSURES} WHERE id = ?", (enclosure_id,))
        return current


def get_weather(as_of: datetime | None = None) -> dict | None:
    snapshot = weather.read_weather(as_of or now())
    return snapshot.model_dump(mode="json") if snapshot is not None else None


def list_tasks() -> list[dict]:
    with closing(connect()) as db:
        return _rows(db, f"{TASKS_QUERY} {_TASK_ORDER}")


def read_task(connection: sqlite3.Connection, task_id: str) -> dict | None:
    return _row(connection, f"{TASKS_QUERY} WHERE t.id = ?", (task_id,))


def update_task(task_id: str, patch: TaskPatch) -> dict | None:
    with closing(connect()) as db, db:
        updated = db.execute(
            """
            UPDATE tasks SET
                status = :status,
                note = COALESCE(:note, note),
                completion_note = CASE WHEN :status = 'completed' THEN COALESCE(:completion_note, completion_note) END,
                completed_at = CASE WHEN :status = 'completed'
                                    THEN CASE WHEN status = 'completed' THEN completed_at ELSE :current_time END END
            WHERE id = :id
            """,
            {"status": patch.status, "note": patch.note, "completion_note": patch.completion_note,
             "current_time": now().isoformat(), "id": task_id},
        )
        if updated.rowcount == 0:
            return None
        return read_task(db, task_id)


def insert_task(connection: sqlite3.Connection, task: TaskCreate) -> str:
    task_id = f"T-{uuid4().hex}"
    due_at = task.due_at
    if due_at.tzinfo is None:
        due_at = due_at.replace(tzinfo=ZOO_TIMEZONE)
    else:
        due_at = due_at.astimezone(ZOO_TIMEZONE)

    enclosure = _row(connection, "SELECT id FROM enclosures WHERE id = ?", (task.enclosure_id,))
    if enclosure is None:
        raise ValueError("圈舍不存在")
    if task.animal_id is not None:
        animal = _row(connection, "SELECT enclosure_id FROM animals WHERE id = ?", (task.animal_id,))
        if animal is None:
            raise ValueError("动物不存在")
        if animal["enclosure_id"] != task.enclosure_id:
            raise ValueError("所选动物不属于该圈舍")

    connection.execute(
        """
        INSERT INTO tasks (id, title, kind, enclosure_id, animal_id, due_at, status, assignee, note)
        VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?)
        """,
        (task_id, task.title, task.kind, task.enclosure_id, task.animal_id, due_at.isoformat(), task.assignee, task.note),
    )
    return task_id


def add_task(task: TaskCreate) -> dict:
    with closing(connect()) as db, db:
        db.execute("BEGIN IMMEDIATE")
        return read_task(db, insert_task(db, task))


def _hydrate_review(connection: sqlite3.Connection, record: dict) -> dict:
    record["evidence"] = record.pop("video_evidence")
    observation_id = record.pop("observation_id")
    task_id = record.pop("inspection_task_id")
    record["observation"] = _row(connection, f"{_OBSERVATIONS} WHERE o.id = ?", (observation_id,)) if observation_id else None
    record["inspection_task"] = read_task(connection, task_id) if task_id else None
    return record


def read_video_review(connection: sqlite3.Connection, review_id: str) -> dict | None:
    record = _row(connection, f"{_VIDEO_REVIEWS} WHERE r.id = ?", (review_id,))
    return _hydrate_review(connection, record) if record else None


def get_video_review(review_id: str) -> dict | None:
    with closing(connect()) as connection, connection:
        connection.execute("BEGIN")
        return read_video_review(connection, review_id)


def list_video_reviews(job_id: str) -> list[dict]:
    with closing(connect()) as connection, connection:
        connection.execute("BEGIN")
        rows = _rows(connection, f"{_VIDEO_REVIEWS} WHERE r.job_id = ? ORDER BY r.created_at DESC, r.id", (job_id,))
        return [_hydrate_review(connection, row) for row in rows]


def find_video_reviews(animal_ids: tuple[str, ...], enclosure_ids: tuple[str, ...],
                       start: str | None = None, end: str | None = None, *, limit: int = 6) -> list[dict]:
    checks: list[str] = []
    params = []
    for column, ids in (("animal_id", animal_ids), ("enclosure_id", enclosure_ids)):
        if ids:
            checks.append(f"r.{column} IN ({','.join('?' for _ in ids)})")
            params.extend(ids)
    where = [f"({' OR '.join(checks)})"] if checks else []
    if start and end:
        where.append("substr(r.created_at, 1, 10) BETWEEN ? AND ?")
        params.extend((start, end))
    condition = f"WHERE {' AND '.join(where)}" if where else ""
    with closing(connect()) as connection, connection:
        connection.execute("BEGIN")
        rows = _rows(connection, f"{_VIDEO_REVIEWS} {condition} ORDER BY r.created_at DESC, r.id LIMIT ?", (*params, limit))
        return [_hydrate_review(connection, row) for row in rows]


def add_video_review(request: VideoReviewCreate, evidence: VideoEvidence) -> dict:
    review_id = str(request.request_id)
    with closing(connect()) as connection, connection:
        connection.execute("BEGIN IMMEDIATE")
        existing = read_video_review(connection, review_id)
        if existing is not None:
            return existing
        created_at = now()
        observation_id = None
        enclosure_id = request.enclosure_id
        if request.animal_id:
            animal = _row(connection, "SELECT enclosure_id, status FROM animals WHERE id = ?", (request.animal_id,))
            if animal is None:
                raise LookupError("未找到所选动物。")
            enclosure_id = animal["enclosure_id"]
            observation_id = f"O-{uuid4().hex}"
            observed_at = created_at
            if evidence.captured_at and not evidence.is_demo:
                observed_at = evidence.captured_at.astimezone(ZOO_TIMEZONE) + timedelta(milliseconds=evidence.start_ms)
            kind = "演示视频复核" if evidence.is_demo else "视频复核"
            connection.execute("""
                INSERT INTO observations (id, animal_id, kind, note, status, observed_at)
                VALUES (?, ?, ?, ?, ?, ?)
            """, (observation_id, request.animal_id, kind, request.note, animal["status"], observed_at.isoformat()))
        elif _row(connection, "SELECT id FROM enclosures WHERE id = ?", (enclosure_id,)) is None:
            raise LookupError("未找到所选馆舍。")
        connection.execute("""
            INSERT INTO video_reviews (id, job_id, evidence_json, animal_id, enclosure_id, reviewer, note, created_at, observation_id)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        """, (review_id, evidence.job_id, evidence.model_dump_json(), request.animal_id, enclosure_id, request.reviewer,
              request.note, created_at.isoformat(), observation_id))
        return read_video_review(connection, review_id)


def get_overview() -> dict:
    with closing(connect()) as db, db:
        db.execute("BEGIN")
        animals = _rows(db, f"{_ANIMALS} ORDER BY a.id")
        enclosures = _rows(db, f"{_ENCLOSURES} ORDER BY id")
        tasks = _rows(db, f"{TASKS_QUERY} {_TASK_ORDER}")
        observations = _list_observations(db)

    current_time = now()
    return {
        "date": current_time.date().isoformat(),
        "stats": {
            "animals": len(animals),
            "attention": sum(animal["status"] == "attention" for animal in animals),
            "enclosures": len(enclosures),
            "tasks_pending": sum(task["status"] == "pending" and not (task["video_evidence"] or {}).get("is_demo") for task in tasks),
        },
        "animals": animals,
        "enclosures": enclosures,
        "weather": get_weather(current_time),
        "weather_configured": weather.weather_configured(),
        "tasks": tasks,
        "observations": observations,
    }
