export type AnimalStatus = 'normal' | 'attention' | 'observation'

export interface VideoEvidence {
  review_id: string
  job_id: string
  sequence_id: string
  sequence_name: string
  start_frame: number
  end_frame: number
  start_ms: number
  end_ms: number
  captured_at: string | null
  is_demo: boolean
}

export interface Animal {
  id: string
  name: string
  species: string
  enclosure_id: string
  enclosure_name: string
  status: AnimalStatus
  sex: string | null
  notes: string
  updated_at: string
}

export interface Observation {
  id: string
  animal_id: string
  animal_name: string
  kind: string
  note: string
  status: AnimalStatus
  observed_at: string
  video_evidence?: VideoEvidence | null
}

export interface TemperatureRange {
  min: number
  max: number
}

export interface Enclosure {
  id: string
  name: string
  zone: string
  temperature: number | null
  humidity: number | null
  measured_at: string | null
  temperature_range: TemperatureRange | null
  measurement_point?: string | null
  measurement_source?: 'simulated' | 'manual' | 'sensor' | null
}

export type TrendWindow = '24h' | '7d'

export interface EnclosureMeasurement {
  id: number
  measured_at: string
  temperature: number | null
  humidity: number | null
  measurement_point: string | null
}

export interface EnclosureInspection {
  id: string
  title: string
  completed_at: string
  assignee: string
  completion_note: string | null
}

export interface EnclosureTrend {
  enclosure_id: string
  enclosure_name: string
  start_at: string
  end_at: string
  temperature_range: TemperatureRange | null
  measurements: EnclosureMeasurement[]
  inspections: EnclosureInspection[]
}

export interface ForecastDay {
  date: string
  condition: string
  high: number
  low: number
}

export interface Weather {
  location: string
  condition: string
  temperature: number
  high: number
  low: number
  humidity: number
  wind: string
  updated_at: string
  source: string
  forecast: ForecastDay[]
  attributions: string[]
}

export type TaskKind = 'feeding' | 'inspection'
export type TaskStatus = 'pending' | 'completed'

export interface Task {
  id: string
  title: string
  kind: TaskKind
  enclosure_id: string
  enclosure_name: string
  animal_id?: string | null
  due_at: string
  status: TaskStatus
  assignee: string
  note: string
  source_alert_id?: string | null
  completion_note?: string | null
  completed_at?: string | null
  video_evidence?: VideoEvidence | null
}

export interface VideoReview {
  id: string
  evidence: VideoEvidence
  animal_id: string | null
  animal_name: string | null
  enclosure_id: string
  enclosure_name: string
  reviewer: string
  note: string
  created_at: string
  observation: Observation | null
  inspection_task: Task | null
}

export type ZooAlertKind = 'temperature' | 'overdue_task'
export type ZooAlertStatus = 'open' | 'acknowledged' | 'resolved'

export interface ZooAlert {
  id: string
  type: ZooAlertKind
  severity: 'critical' | 'warning'
  title: string
  detail: string
  enclosure_id: string
  enclosure_name: string
  task_id: string | null
  status: ZooAlertStatus
  triggered_at: string
  acknowledged_at: string | null
  acknowledgement_note: string | null
  resolved_at: string | null
  inspection_task: Task | null
}

export interface InspectionPlan {
  title: string
  note: string
  assignee: string
  due_at: string
  steps: AgentStep[]
  sources: Evidence[]
}

export interface Overview {
  date: string
  stats: { animals: number; attention: number; enclosures: number; tasks_pending: number }
  animals: Animal[]
  enclosures: Enclosure[]
  weather: Weather | null
  weather_configured: boolean
  tasks: Task[]
  observations: Observation[]
}

export interface AgentCard {
  id: string
  name: string
  description: string
  tools: string[]
}

export interface AgentStep {
  agent_id: string
  name: string
  stage?: 'routing' | 'query' | 'review' | 'recheck' | 'synthesis' | null
  round?: number | null
  status: 'running' | 'completed' | 'error'
  summary: string
  duration_ms?: number | null
  model_used?: boolean
}

export interface Evidence {
  type: string
  id: string
  label: string
  timestamp?: string | null
  attributions?: string[]
  video_evidence?: VideoEvidence | null
}

export interface ChatResult {
  session_id: string
  mode: 'rules' | 'llm' | 'hybrid'
  answer_mode?: 'llm' | 'rule_based' | null
  collaboration_rounds?: number
  context_turns?: number
  answer: string
  steps: AgentStep[]
  sources: Evidence[]
}

export interface ChatHistoryEntry {
  id: number
  question: string
  result: ChatResult
  created_at: string
}

export interface TrackingStatus {
  enabled: boolean
  backend: string
  dataset: string
  message: string
  capabilities: string[]
  dataset_ready?: boolean
  upload_enabled: boolean
  language_enabled: boolean
}

export interface TrackingBox {
  x: number
  y: number
  width: number
  height: number
}

export interface TrackingSequence {
  id: string
  name: string
  animal_id?: string | null
  frame_count: number
  fps: number
  width: number
  height: number
  initial_box: TrackingBox | null
  modality: 'rgbd' | 'rgb'
  source: 'rgbd1k' | 'upload'
}

export interface TrackingJob {
  id: string
  sequence_id: string
  status: 'queued' | 'running' | 'completed' | 'failed'
  model_version?: string | null
  start_frame: number
  frame_count: number
  processed_frames: number
  error?: string | null
  modality: TrackingSequence['modality']
  description?: string | null
}

export interface TrackingFrame {
  frame_index: number
  source_frame: number
  timestamp_ms: number
  box: TrackingBox | null
  lost: boolean
  confidence?: number | null
  tracking_mode?: 'rgbd' | 'rgb_fallback' | 'rgb' | 'rgbl' | null
  depth_status?: 'ok' | 'missing' | 'invalid' | 'low_validity' | 'frozen' | 'recovering' | null
  depth_valid_ratio?: number | null
}

type ChatEvent =
  | { type: 'step'; step: AgentStep }
  | { type: 'answer'; result: ChatResult }
  | { type: 'error'; message: string }

export class ApiError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message)
    this.name = 'ApiError'
  }
}

async function readFailure(response: Response): Promise<ApiError> {
  const payload = await response.json().catch(() => null)
  const detail = payload?.detail
  if (typeof detail === 'string') return new ApiError(response.status, detail)
  if (Array.isArray(detail)) return new ApiError(response.status, detail.map((item) => item.msg).join('；'))
  return new ApiError(response.status, `请求失败（${response.status}）`)
}

export async function api<T>(path: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers)
  if (options.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json')
  const response = await fetch(path, { ...options, headers })
  if (!response.ok) throw await readFailure(response)
  return response.json() as Promise<T>
}

export async function askAgents(
  message: string,
  sessionId: string | undefined,
  onStep: (step: AgentStep) => void,
  signal?: AbortSignal,
): Promise<ChatResult> {
  const response = await fetch('/api/chat/stream', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
    body: JSON.stringify({ message, session_id: sessionId }),
    signal,
  })
  if (!response.ok || !response.body) throw await readFailure(response)
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
  let buffer = ''

  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      buffer += value
      const packets = buffer.split(/\r?\n\r?\n/)
      buffer = packets.pop() ?? ''
      for (const packet of packets) {
        const raw = packet.split(/\r?\n/).filter((line) => line.startsWith('data:')).map((line) => line.slice(5).trim()).join('\n')
        if (!raw) continue
        const event: ChatEvent = JSON.parse(raw)
        if (event.type === 'step') onStep(event.step)
        if (event.type === 'answer') return event.result
        if (event.type === 'error') throw new Error(event.message)
      }
    }
    throw new Error('连接已结束，请重试问答。')
  } finally {
    await reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }
}
