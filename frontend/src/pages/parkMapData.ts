import type { Enclosure, Task, TemperatureRange } from '../api'

export type ParkMapStatus = 'normal' | 'pending' | 'abnormal' | 'unknown'
type TemperatureStatus = Exclude<ParkMapStatus, 'pending'>

export const mapStatusLabels = {
  normal: '温度合适',
  pending: '有待办任务',
  abnormal: '温度异常',
  unknown: '待判定',
} satisfies Record<ParkMapStatus, string>

export interface EnclosureSummary {
  enclosure: Enclosure
  status: ParkMapStatus
  temperatureStatus: TemperatureStatus
  pendingTasks: Task[]
  temperatureRange: TemperatureRange | null
}

function classifyTemperature(temperature: Enclosure['temperature'], range: TemperatureRange | null): TemperatureStatus {
  if (temperature === null || !Number.isFinite(temperature) || !range) return 'unknown'
  return temperature < range.min || temperature > range.max ? 'abnormal' : 'normal'
}

export function summarizeEnclosures(enclosures: Enclosure[], tasks: Task[]): EnclosureSummary[] {
  const pendingByEnclosure = new Map<Enclosure['id'], Task[]>()
  for (const task of tasks) {
    if (task.status !== 'pending') continue
    const pending = pendingByEnclosure.get(task.enclosure_id)
    if (pending) pending.push(task)
    else pendingByEnclosure.set(task.enclosure_id, [task])
  }

  return enclosures.map((enclosure) => {
    const temperatureRange = enclosure.temperature_range ?? null
    const pendingTasks = pendingByEnclosure.get(enclosure.id) ?? []
    const temperatureStatus = classifyTemperature(enclosure.temperature, temperatureRange)
    const status = temperatureStatus !== 'abnormal' && pendingTasks.length > 0 ? 'pending' : temperatureStatus
    return {
      enclosure,
      pendingTasks,
      temperatureRange,
      temperatureStatus,
      status,
    }
  })
}
