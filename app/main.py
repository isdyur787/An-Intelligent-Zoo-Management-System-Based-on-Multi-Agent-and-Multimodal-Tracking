import asyncio
from contextlib import asynccontextmanager, suppress

from fastapi import FastAPI, HTTPException, status
from fastapi.responses import FileResponse, PlainTextResponse

from . import alerts, db, enclosure_trends, intelligence, tracking, video_reviews
from .models import (
    Animal,
    AnimalDetail,
    AnimalPatch,
    Enclosure,
    Observation,
    ObservationCreate,
    Overview,
    Task,
    TaskCreate,
    TaskPatch,
    Weather,
)


FRONTEND_DIST = db.BACKEND_DIR.parent / "frontend" / "dist"


@asynccontextmanager
async def lifespan(_: FastAPI):
    db.init_db()
    alert_monitor = asyncio.create_task(alerts.monitor())
    try:
        yield
    finally:
        alert_monitor.cancel()
        with suppress(asyncio.CancelledError):
            await alert_monitor


app = FastAPI(title="动物园监管系统", version="1.0.0", lifespan=lifespan)


@app.get("/api/health")
def health():
    return {"status": "ok"}


@app.get("/api/overview", response_model=Overview)
def overview():
    return db.get_overview()


@app.get("/api/animals", response_model=list[Animal])
def animals():
    return db.list_animals()


@app.get("/api/animals/{animal_id}", response_model=AnimalDetail)
def animal_detail(animal_id: str):
    record = db.get_animal_detail(animal_id)
    if record is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "动物不存在")
    return record


@app.patch("/api/animals/{animal_id}", response_model=Animal)
def patch_animal(animal_id: str, patch: AnimalPatch):
    record = db.update_animal(animal_id, patch)
    if record is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "动物不存在")
    return record


@app.get("/api/observations", response_model=list[Observation])
def observations(animal_id: str | None = None):
    return db.list_observations(animal_id)


@app.post("/api/observations", response_model=Observation, status_code=status.HTTP_201_CREATED)
def create_observation(observation: ObservationCreate):
    record = db.add_observation(observation)
    if record is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "动物不存在")
    return record


@app.get("/api/enclosures", response_model=list[Enclosure])
def enclosures():
    return db.list_enclosures()


@app.get("/api/weather", response_model=Weather | None)
def weather():
    return db.get_weather()


@app.get("/api/tasks", response_model=list[Task])
def tasks():
    return db.list_tasks()


@app.post("/api/tasks", response_model=Task, status_code=status.HTTP_201_CREATED)
def create_task(task: TaskCreate):
    try:
        return db.add_task(task)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


@app.patch("/api/tasks/{task_id}", response_model=Task)
def patch_task(task_id: str, patch: TaskPatch):
    task = db.update_task(task_id, patch)
    if task is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "任务不存在")
    return task


app.include_router(intelligence.router)
app.include_router(tracking.router)
app.include_router(alerts.router)
app.include_router(enclosure_trends.router)
app.include_router(video_reviews.router)


@app.api_route("/{path:path}", methods=["GET", "HEAD"], include_in_schema=False)
def frontend(path: str):
    if path == "api" or path.startswith("api/"):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "接口不存在")

    dist = FRONTEND_DIST.resolve()
    target = (dist / path).resolve()
    if not target.is_relative_to(dist):
        raise HTTPException(status.HTTP_404_NOT_FOUND)
    if target.is_file():
        return FileResponse(target)
    if target.suffix or path.startswith("assets/"):
        raise HTTPException(status.HTTP_404_NOT_FOUND)

    index = dist / "index.html"
    if index.is_file():
        return FileResponse(index)

    return PlainTextResponse(
        "后台服务已启动。请先构建 frontend，或访问 /docs 查看接口。",
        status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
    )
