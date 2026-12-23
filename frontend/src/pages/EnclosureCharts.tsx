import { useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import type { EnclosureMeasurement, TemperatureRange } from '../api'
import { formatTime } from '../format'
import { measurementStatus, TREND_GAP_MINUTES } from './enclosureTrendAnalysis'
import './enclosure-charts.css'

interface EnclosureChartsProps {
  measurements: EnclosureMeasurement[]
  startAt: string
  endAt: string
  temperatureRange: TemperatureRange | null
  humidityRange: TemperatureRange
  inspectionAt?: string
}

type Metric = 'temperature' | 'humidity'

interface TimedMeasurement {
  measurement: EnclosureMeasurement
  time: number
}

interface PlotPoint extends TimedMeasurement {
  index: number
  value: number
  exceeded: boolean
  x: number
  y: number
}

const metrics = {
  temperature: { label: '温度', unit: '°C', color: '#24704c', band: '#edf6ed', boundary: '#89b68f' },
  humidity: { label: '湿度', unit: '%', color: '#286a91', band: '#edf6fa', boundary: '#8dbbce' },
} as const

const plotMargin = { top: 15, right: 16, bottom: 26, left: 47 }
const exceedColor = '#b94735'
const inspectionColor = '#765a9c'
const timeOnly = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'Asia/Shanghai' })
const dateOnly = new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', timeZone: 'Asia/Shanghai' })
const readingNumber = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2, useGrouping: false })

function axisBounds(values: number[], range: TemperatureRange | null, metric: Metric) {
  let min = range?.min ?? Infinity
  let max = range?.max ?? -Infinity
  for (const value of values) {
    min = Math.min(min, value)
    max = Math.max(max, value)
  }
  if (!Number.isFinite(min) || !Number.isFinite(max)) return { min: 0, max: 1, ticks: [] }

  const padding = Math.max((max - min) * 0.12, metric === 'humidity' ? 4 : 0.8)
  const roughStep = (max - min + padding * 2) / 4
  const magnitude = 10 ** Math.floor(Math.log10(roughStep))
  const step = ([1, 2, 2.5, 5, 10].find((unit) => unit * magnitude >= roughStep) ?? 10) * magnitude
  const lower = Math.floor((min - padding) / step)
  const upper = Math.ceil((max + padding) / step)
  const clamp = (value: number) => metric === 'humidity' ? Math.min(100, Math.max(0, value)) : value
  const ticks = new Set<number>()
  for (let multiple = lower; multiple <= upper; multiple += 1) ticks.add(clamp(multiple * step))
  return { min: clamp(lower * step), max: clamp(upper * step), ticks: Array.from(ticks) }
}

function drawLine(context: CanvasRenderingContext2D, x1: number, y1: number, x2: number, y2: number) {
  context.beginPath()
  context.moveTo(x1, y1)
  context.lineTo(x2, y2)
  context.stroke()
}

function drawDot(context: CanvasRenderingContext2D, x: number, y: number, radius: number) {
  context.beginPath()
  context.arc(x, y, radius, 0, 2 * Math.PI)
  context.fill()
}

function MetricChart({ metric, range, readings, from, to, inspectionAt }: {
  metric: Metric
  range: TemperatureRange | null
  readings: TimedMeasurement[]
  from: number
  to: number
  inspectionAt?: string
}) {
  const { label, unit, color, band, boundary } = metrics[metric]
  const region = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const [size, setSize] = useState({ width: 0, height: 0 })
  const [highlightedId, setHighlightedId] = useState<number | null>(null)
  const [keyboardMode, setKeyboardMode] = useState(false)
  const descriptionId = useId()

  useLayoutEffect(() => {
    const element = region.current
    if (!element) return
    const resize = () => setSize({ width: element.clientWidth, height: element.clientHeight })
    resize()
    const observer = new ResizeObserver(resize)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  const values = useMemo(() => readings.flatMap((entry, index) => {
    const value = entry.measurement[metric]
    if (value == null || !Number.isFinite(value)) return []
    const status = measurementStatus(value, range)
    return [{ ...entry, index, value, exceeded: status === 'low' || status === 'high' }]
  }), [readings, metric, range])

  const { width, height } = size
  const plot = {
    left: plotMargin.left,
    right: width - plotMargin.right,
    top: plotMargin.top,
    bottom: height - plotMargin.bottom,
  }
  const scale = useMemo(() => axisBounds(values.map((point) => point.value), range, metric), [values, range, metric])
  const duration = Math.max(1, to - from)
  const x = (time: number) => plot.left + (plot.right - plot.left) * (time - from) / duration
  const y = (value: number) => plot.bottom - (plot.bottom - plot.top) * (value - scale.min) / (scale.max - scale.min)
  const points: PlotPoint[] = values.map((point) => ({ ...point, x: x(point.time), y: y(point.value) }))
  const selectedIndex = highlightedId === null ? -1 : points.findIndex(({ measurement }) => measurement.id === highlightedId)
  const selected = points[selectedIndex]
  const inspectionTime = inspectionAt ? Date.parse(inspectionAt) : NaN
  const inspectionVisible = inspectionTime >= from && inspectionTime <= to

  useLayoutEffect(() => {
    const element = canvas.current
    if (!element || width < 65 || height < 60) return
    const pixelRatio = Math.max(1, Math.min(3, window.devicePixelRatio || 1))
    element.width = Math.round(width * pixelRatio)
    element.height = Math.round(height * pixelRatio)
    const context = element.getContext('2d')
    if (!context) return
    context.scale(pixelRatio, pixelRatio)
    context.font = '11px system-ui, sans-serif'
    context.lineWidth = 1

    if (range) {
      context.fillStyle = band
      context.fillRect(plot.left, y(range.max), plot.right - plot.left, y(range.min) - y(range.max))
    }

    context.textBaseline = 'middle'
    context.textAlign = 'right'
    context.fillStyle = '#586b63'
    context.strokeStyle = '#e4ece7'
    for (const tick of scale.ticks) {
      const vertical = y(tick)
      drawLine(context, plot.left, vertical, plot.right, vertical)
      context.fillText(readingNumber.format(tick), plot.left - 8, vertical)
    }

    context.strokeStyle = '#d6e3dc'
    drawLine(context, plot.left, plot.bottom, plot.right, plot.bottom)
    const divisions = width >= 550 ? 4 : 2
    for (let index = 0; index <= divisions; index += 1) {
      const mark = from + duration * index / divisions
      const horizontal = x(mark)
      drawLine(context, horizontal, plot.bottom, horizontal, plot.bottom + 4)
      context.textAlign = index === 0 ? 'left' : index === divisions ? 'right' : 'center'
      const clock = timeOnly.format(mark)
      const date = dateOnly.format(mark)
      const withinOneDay = duration <= 86_400_000
      const caption = withinOneDay ? index === 0 || index === divisions ? `${date} ${clock}` : clock : date
      context.fillText(caption, horizontal, plot.bottom + 15)
    }

    if (range) {
      context.strokeStyle = boundary
      context.setLineDash([4, 3])
      for (const limit of new Set([range.min, range.max])) drawLine(context, plot.left, y(limit), plot.right, y(limit))
      context.setLineDash([])
    }

    if (inspectionVisible) {
      const marker = x(inspectionTime)
      context.strokeStyle = inspectionColor
      context.setLineDash([3, 4])
      drawLine(context, marker, plot.top - 4, marker, plot.bottom)
      context.setLineDash([])
      context.fillStyle = inspectionColor
      drawDot(context, marker, plot.top - 4, 2.8)
    }

    context.strokeStyle = color
    context.lineWidth = 1.6
    context.lineJoin = 'round'
    context.beginPath()
    for (const [index, point] of points.entries()) {
      const previous = points[index - 1]
      if (previous && point.index - previous.index === 1
        && point.time - previous.time <= TREND_GAP_MINUTES * 60_000
        && point.measurement.measurement_point === previous.measurement.measurement_point) {
        context.lineTo(point.x, point.y)
      } else {
        context.moveTo(point.x, point.y)
      }
    }
    context.stroke()

    for (const point of points) {
      context.fillStyle = point.exceeded ? exceedColor : color
      const radius = point.exceeded ? 3.8 : points.length > width / 10 ? 2.1 : 3.2
      drawDot(context, point.x, point.y, radius)
    }

    if (selected) {
      context.strokeStyle = '#87978f'
      context.lineWidth = 1
      context.setLineDash([2, 4])
      drawLine(context, selected.x, plot.top, selected.x, plot.bottom)
      context.setLineDash([])
      context.fillStyle = '#fff'
      drawDot(context, selected.x, selected.y, 6.5)
      context.fillStyle = selected.exceeded ? exceedColor : color
      drawDot(context, selected.x, selected.y, 4.5)
    }
  })

  function selectNearby(event: PointerEvent<HTMLDivElement>, allowDistant = false) {
    const bounds = event.currentTarget.getBoundingClientRect()
    const localX = event.clientX - bounds.left
    const localY = event.clientY - bounds.top
    const closest = points.reduce<PlotPoint | null>((best, point) => {
      const distance = (candidate: PlotPoint) => Math.abs(candidate.x - localX) + Math.abs(candidate.y - localY) * 0.12
      return best && distance(best) <= distance(point) ? best : point
    }, null)
    setKeyboardMode(false)
    setHighlightedId(closest && (allowDistant || Math.abs(closest.x - localX) < 22) ? closest.measurement.id : null)
  }

  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    if (!points.length) return
    let index: number
    switch (event.key) {
      case 'Home': index = 0; break
      case 'End': index = points.length - 1; break
      case 'ArrowLeft': index = selectedIndex < 0 ? points.length - 1 : Math.max(0, selectedIndex - 1); break
      case 'ArrowRight': index = Math.min(points.length - 1, selectedIndex + 1); break
      case 'Escape': setHighlightedId(null); return
      default: return
    }
    event.preventDefault()
    setKeyboardMode(true)
    setHighlightedId(points[index].measurement.id)
  }

  const tooltipLeft = selected && Math.min(Math.max(selected.x, 93), width - 93)
  const tooltipBelow = selected && selected.y < 80
  const selectedValue = selected && `${readingNumber.format(selected.value)}${unit}`
  const selectedTime = selected && formatTime(selected.measurement.measured_at, true)

  return (
    <section className={`enclosure-chart enclosure-chart-${metric}`}>
      <header className="enclosure-chart-heading">
        <h3><i aria-hidden="true" />{label}<small>{unit}</small></h3>
        {range && <span className="enclosure-chart-range">参考 {range.min}–{range.max}{unit}</span>}
      </header>
      <div
        ref={region}
        className="enclosure-chart-plot"
        role="group"
        aria-label={`${label}趋势图`}
        aria-describedby={descriptionId}
        tabIndex={points.length ? 0 : undefined}
        onFocus={(event) => {
          if (event.currentTarget.matches(':focus-visible')) {
            setKeyboardMode(true)
            setHighlightedId(points.at(-1)?.measurement.id ?? null)
          }
        }}
        onBlur={() => setHighlightedId(null)}
        onPointerMove={(event) => { if (event.pointerType === 'mouse' || event.pointerType === 'pen') selectNearby(event) }}
        onPointerDown={(event) => selectNearby(event, true)}
        onPointerLeave={(event) => { if (event.pointerType !== 'touch' && !keyboardMode) setHighlightedId(null) }}
        onKeyDown={navigate}
      >
        <canvas ref={canvas} aria-hidden="true" />
        {points.length === 0 && <div className="enclosure-chart-empty">此时段暂无{label}记录</div>}
        {selected && selectedValue && selectedTime && (
          <div className={`enclosure-chart-tooltip${tooltipBelow ? ' is-below' : ''}`}
            style={{ left: tooltipLeft, top: selected.y + (tooltipBelow ? 11 : -10) }} aria-hidden="true">
            <div><time dateTime={selected.measurement.measured_at}>{selectedTime}</time><strong>{selectedValue}</strong></div>
            {(selected.measurement.measurement_point || selected.exceeded) && (
              <div><span>{selected.measurement.measurement_point}</span>{selected.exceeded && <em>超限</em>}</div>
            )}
          </div>
        )}
      </div>
      <p id={descriptionId} className="enclosure-chart-sr">{points.length ? `${points.length} 条读数。可用左右方向键查看时间和读数。` : `此时段暂无${label}记录。`}</p>
      <div className="enclosure-chart-sr" aria-live="polite" aria-atomic="true">
        {keyboardMode && selected && [selectedTime, selectedValue, selected.measurement.measurement_point, selected.exceeded ? '超限' : ''].filter(Boolean).join('，')}
      </div>
    </section>
  )
}

export default function EnclosureCharts({ measurements, startAt, endAt, temperatureRange, humidityRange, inspectionAt }: EnclosureChartsProps) {
  const from = Date.parse(startAt)
  const to = Date.parse(endAt)
  const readings = useMemo(() => measurements
    .map((measurement) => ({ measurement, time: Date.parse(measurement.measured_at) }))
    .filter(({ time }) => time >= from && time <= to)
    .sort((a, b) => a.time - b.time || a.measurement.id - b.measurement.id), [measurements, from, to])

  if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) return null

  return (
    <div className="enclosure-charts">
      <MetricChart key={`temperature-${startAt}`} metric="temperature" range={temperatureRange} readings={readings} from={from} to={to} inspectionAt={inspectionAt} />
      <MetricChart key={`humidity-${startAt}`} metric="humidity" range={humidityRange} readings={readings} from={from} to={to} inspectionAt={inspectionAt} />
      <div className="enclosure-chart-legend" aria-label="图例">
        <span><i className="enclosure-legend-band" aria-hidden="true" />参考范围</span>
        <span><i className="enclosure-legend-limit" aria-hidden="true" />超限读数</span>
        {inspectionAt && <span><i className="enclosure-legend-inspection" aria-hidden="true" />巡检完成 {formatTime(inspectionAt, true)}</span>}
      </div>
    </div>
  )
}
