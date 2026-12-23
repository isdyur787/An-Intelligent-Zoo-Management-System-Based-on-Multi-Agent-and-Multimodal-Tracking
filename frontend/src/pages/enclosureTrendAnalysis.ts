import type { EnclosureInspection, EnclosureMeasurement, EnclosureTrend, TemperatureRange } from '../api'

export type TrendMetric = 'temperature' | 'humidity'
export type MeasurementStatus = 'low' | 'high' | 'normal' | 'missing' | 'unconfigured'

export const TREND_GAP_MINUTES = 60
const maxGap = TREND_GAP_MINUTES * 60_000
const metrics = ['temperature', 'humidity'] as const

export interface OutOfRangeRun {
  metric: TrendMetric
  direction: 'low' | 'high'
  started_at: string
  ended_at: string
  measurement_point: string | null
  extreme: number
  count: number
}

export interface InspectionReadingPair {
  before: EnclosureMeasurement | null
  after: EnclosureMeasurement | null
  delta: number | null
}

export type InspectionComparison = Record<TrendMetric, InspectionReadingPair>

interface TimedReading {
  reading: EnclosureMeasurement
  timestamp: number
}

interface TimedPair {
  before?: TimedReading
  after?: TimedReading
}

function chronological(measurements: readonly EnclosureMeasurement[]): TimedReading[] {
  return measurements
    .map((reading) => ({ reading, timestamp: Date.parse(reading.measured_at) }))
    .filter(({ timestamp }) => Number.isFinite(timestamp))
    .sort((first, second) => first.timestamp - second.timestamp || first.reading.id - second.reading.id)
}

function isReading(value: number | null): value is number {
  return value !== null && Number.isFinite(value)
}

export function measurementStatus(value: number | null, range: TemperatureRange | null): MeasurementStatus {
  if (!isReading(value)) return 'missing'
  if (!range) return 'unconfigured'
  if (value < range.min) return 'low'
  if (value > range.max) return 'high'
  return 'normal'
}

export function findOutOfRangeRuns(
  measurements: readonly EnclosureMeasurement[],
  temperatureRange: TemperatureRange | null,
  humidityRange: TemperatureRange,
): OutOfRangeRun[] {
  const ordered = chronological(measurements)
  const ranges = { temperature: temperatureRange, humidity: humidityRange }
  const runs: OutOfRangeRun[] = []

  for (const metric of metrics) {
    let run: OutOfRangeRun | undefined
    let previousTimestamp = 0
    for (const { reading, timestamp } of ordered) {
      const value = reading[metric]
      const direction = measurementStatus(value, ranges[metric])
      if (value === null || (direction !== 'low' && direction !== 'high')) {
        run = undefined
        continue
      }

      const point = reading.measurement_point
      if (run && point && run.measurement_point === point && run.direction === direction && timestamp - previousTimestamp <= maxGap) {
        run.ended_at = reading.measured_at
        run.extreme = direction === 'high' ? Math.max(run.extreme, value) : Math.min(run.extreme, value)
        run.count += 1
      } else {
        run = {
          metric,
          direction,
          started_at: reading.measured_at,
          ended_at: reading.measured_at,
          measurement_point: point,
          extreme: value,
          count: 1,
        }
        runs.push(run)
      }
      previousTimestamp = timestamp
    }
  }

  return runs.sort((first, second) => Date.parse(first.started_at) - Date.parse(second.started_at))
}

function closestReading(
  pair: TimedPair, candidate: TimedReading, side: keyof TimedPair,
): void {
  if (side === 'before' || !pair.after) pair[side] = candidate
}

function compareMetric(ordered: TimedReading[], completed: number, metric: TrendMetric): InspectionReadingPair {
  const nearest: TimedPair = {}
  const byPoint = new Map<string, TimedPair>()
  for (const item of ordered) {
    if (item.timestamp === completed || !isReading(item.reading[metric])) continue

    const side = item.timestamp < completed ? 'before' : 'after'
    closestReading(nearest, item, side)
    const point = item.reading.measurement_point
    if (!point) continue
    const pair = byPoint.get(point) ?? {}
    closestReading(pair, item, side)
    byPoint.set(point, pair)
  }

  let comparable: { before: TimedReading; after: TimedReading } | undefined
  let shortestSpan = Infinity
  for (const { before, after } of byPoint.values()) {
    if (!before || !after || after.timestamp - before.timestamp >= shortestSpan) continue
    comparable = { before, after }
    shortestSpan = after.timestamp - before.timestamp
  }

  const before = (comparable ?? nearest).before?.reading ?? null
  const after = (comparable ?? nearest).after?.reading ?? null
  const beforeValue = before?.[metric] ?? null
  const afterValue = after?.[metric] ?? null
  const delta = comparable && beforeValue !== null && afterValue !== null
    ? Number((afterValue - beforeValue).toPrecision(12))
    : null
  return { before, after, delta }
}

export function compareInspectionReadings(
  measurements: readonly EnclosureMeasurement[], completedAt: string,
): InspectionComparison {
  const completed = Date.parse(completedAt)
  const ordered = Number.isFinite(completed) ? chronological(measurements) : []
  return {
    temperature: compareMetric(ordered, completed, 'temperature'),
    humidity: compareMetric(ordered, completed, 'humidity'),
  }
}

const metricLabels = { temperature: '温度（°C）', humidity: '湿度（%）' } satisfies Record<TrendMetric, string>
const statusLabels = {
  low: '低于参考范围', high: '高于参考范围', normal: '在参考范围内', missing: '缺少读数', unconfigured: '未设参考范围',
} satisfies Record<MeasurementStatus, string>

type CsvCell = string | number | null | undefined

function csvCell(value: CsvCell): string {
  if (value == null) return ''
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : ''
  const safe = /^[\s\u0000-\u001f\u200b]*[=+\-@\t\r\n＝＋－＠]/u.test(value) ? `'${value}` : value
  return `"${safe.replaceAll('"', '""')}"`
}

export function buildEnclosureTrendCsv(
  trend: EnclosureTrend, humidityRange: TemperatureRange, inspection?: EnclosureInspection | null,
): string {
  const { temperature_range: temperatureRange } = trend
  const rows: CsvCell[][] = [
    ['馆舍温湿度趋势'],
    ['馆舍', trend.enclosure_name],
    ['馆舍编号', trend.enclosure_id],
    ['开始时间', trend.start_at],
    ['结束时间', trend.end_at],
    ['温度参考范围（°C）', temperatureRange ? `${temperatureRange.min} 至 ${temperatureRange.max}` : '未设参考范围'],
    ['湿度参考范围（%）', `${humidityRange.min} 至 ${humidityRange.max}`],
    [],
    ['温湿度记录'],
    ['测量时间', '测点', metricLabels.temperature, '温度状态', metricLabels.humidity, '湿度状态'],
    ...chronological(trend.measurements).map(({ reading }) => [
      reading.measured_at, reading.measurement_point, reading.temperature, statusLabels[measurementStatus(reading.temperature, temperatureRange)],
      reading.humidity, statusLabels[measurementStatus(reading.humidity, humidityRange)],
    ]),
    [],
    ['超限记录区间'],
    ['同测点、同方向的相邻超限读数间隔不超过 60 分钟时归为一段，起止时间取自实际读数。'],
    ['指标', '超限方向', '测点', '首次记录时间', '末次记录时间', '极值', '读数数量'],
    ...findOutOfRangeRuns(trend.measurements, temperatureRange, humidityRange).map((run) => [
      metricLabels[run.metric], statusLabels[run.direction], run.measurement_point, run.started_at, run.ended_at, run.extreme, run.count,
    ]),
  ]

  if (inspection) {
    const comparison = compareInspectionReadings(trend.measurements, inspection.completed_at)
    rows.push(
      [],
      ['巡检处理前后对比'],
      ['巡检任务', inspection.title],
      ['巡检完成时间', inspection.completed_at],
      ['负责人', inspection.assignee],
      ['巡检处理结果', inspection.completion_note],
      ['指标', '巡检前测点', '巡检前读数时间', '巡检前读数', '巡检后测点', '巡检后读数时间', '巡检后读数', '变化量（后减前）'],
      ...metrics.map((metric) => {
        const { before, after, delta } = comparison[metric]
        return [metricLabels[metric], before?.measurement_point, before?.measured_at, before?.[metric],
          after?.measurement_point, after?.measured_at, after?.[metric], delta]
      }),
    )
  }

  return `\uFEFF${rows.map((row) => row.map(csvCell).join(',')).join('\r\n')}\r\n`
}
