import { ArrowRightOutlined, CompassOutlined, FieldTimeOutlined, LineChartOutlined, PushpinOutlined } from '@ant-design/icons'
import { Button } from 'antd'
import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import type { Enclosure, Task } from '../api'
import { formatTime } from '../format'
import { drawParkMap } from './parkMapDrawing'
import { mapStatusLabels, summarizeEnclosures, type EnclosureSummary } from './parkMapData'
import './park-map.css'

const EnclosureTrendDrawer = lazy(() => import('./EnclosureTrendDrawer'))

type Position = readonly [x: number, y: number]

// North and south sectors follow the public visitor guide. Positions are adjusted for label spacing.
const enclosurePositions: Partial<Record<Enclosure['id'], Position>> = {
  'E-001': [24, 21], // 棕熊馆
  'E-002': [40, 30], // 湿地鸟馆
  'E-003': [72, 57], // 骆驼馆
  'E-004': [27, 59], // 水豚馆
  'E-005': [85, 49], // 鹿苑
  'E-006': [54, 21], // 亚洲象馆
  'E-007': [83, 34], // 赤狐馆
  'E-008': [54, 46], // 猕猴馆
  'E-009': [37, 77], // 大熊猫馆
  'E-010': [62, 81], // 斑马馆
  'E-011': [69, 39], // 东北虎馆
  'E-012': [76, 74], // 长颈鹿馆
  'E-013': [16, 70], // 火烈鸟馆
  'E-014': [46, 65], // 小熊猫馆
  'E-015': [88, 84], // 羊驼舍
  'E-016': [38, 46], // 环尾狐猴馆
  'E-017': [87, 64], // 河马馆
}

function temperatureLabel(temperature: Enclosure['temperature']) {
  return temperature === null || !Number.isFinite(temperature) ? '暂无温度' : `${temperature.toFixed(1)}°C`
}

function MapArtwork() {
  const canvas = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    if (canvas.current) drawParkMap(canvas.current)
  }, [])

  return (
    <>
      <canvas ref={canvas} className="park-map-art" width={1500} height={1050} aria-hidden="true" />
      <div className="park-map-geography" aria-hidden="true">
        <span className="park-map-compass"><b>北</b><CompassOutlined /></span>
        <span className="park-map-landmark park-map-road" style={{ left: '42%', top: '5%' }}>迎春路</span>
        <span className="park-map-landmark park-map-gate" style={{ left: '64%', top: '9%' }}><PushpinOutlined />北门</span>
        <span className="park-map-landmark park-map-district" style={{ left: '37%', top: '13%' }}>圈养区</span>
        <span className="park-map-landmark park-map-ridge" style={{ left: '14%', top: '36%' }}>白云山</span>
        <span className="park-map-landmark park-map-district" style={{ left: '27%', top: '45%' }}>散养区</span>
        <span className="park-map-landmark park-map-gate" style={{ left: '13%', top: '86%' }}><PushpinOutlined />南门</span>
        <span className="park-map-landmark park-map-road" style={{ left: '41%', top: '89%' }}>滨海西路</span>
      </div>
    </>
  )
}

function EnclosureDetails({ summary, onViewTrend }: { summary: EnclosureSummary; onViewTrend: () => void }) {
  const { enclosure, pendingTasks, status, temperatureRange, temperatureStatus } = summary
  const orderedTasks = [...pendingTasks].sort((first, second) => Date.parse(first.due_at) - Date.parse(second.due_at))

  return (
    <aside className="panel park-map-details" aria-label="馆舍详情" aria-live="polite">
      <div className="park-detail-heading">
        <span><PushpinOutlined /> {enclosure.zone}</span>
        <h2>{enclosure.name}</h2>
        <span className={`park-map-status park-state-${status}`}><i aria-hidden="true" />{mapStatusLabels[status]}</span>
      </div>
      <dl className="park-readings">
        <div><dt>馆舍温度</dt><dd className={`park-state-${temperatureStatus}`}>{temperatureLabel(enclosure.temperature)}</dd></div>
        <div><dt>湿度</dt><dd>{enclosure.humidity == null ? '—' : `${enclosure.humidity}%`}</dd></div>
      </dl>
      <dl className="park-measurement">
        <div><dt>运营参考范围</dt><dd>{temperatureRange ? `${temperatureRange.min}–${temperatureRange.max}°C` : '暂无'}</dd></div>
        {enclosure.measurement_point && <div><dt>测点</dt><dd>{enclosure.measurement_point}</dd></div>}
        <div><dt>测量时间</dt><dd>{formatTime(enclosure.measured_at, true)}</dd></div>
      </dl>
      <Button className="park-trend-button" icon={<LineChartOutlined />} onClick={onViewTrend}>查看温湿度趋势</Button>
      <div className="park-task-heading">
        <h3>待办任务 <span>{orderedTasks.length}</span></h3>
        <Link to="/tasks">饲养巡检 <ArrowRightOutlined /></Link>
      </div>
      {orderedTasks.length > 0 ? (
        <ul className="park-task-list">
          {orderedTasks.map((task) => (
            <li key={task.id}>
              <FieldTimeOutlined />
              <div>
                <strong>{task.title}</strong>
                <span>{task.kind === 'feeding' ? '饲养' : '巡检'} · <time dateTime={task.due_at}>{formatTime(task.due_at, true)}</time> 截止</span>
              </div>
            </li>
          ))}
        </ul>
      ) : <p className="park-task-empty">当前馆舍没有待办任务。</p>}
    </aside>
  )
}

export default function ParkMapPage({ enclosures, tasks, onRefresh }: { enclosures: Enclosure[]; tasks: Task[]; onRefresh: () => Promise<void> }) {
  const summaries = summarizeEnclosures(enclosures, tasks)
  const [params, setParams] = useSearchParams()
  const selected = summaries.find(({ enclosure }) => enclosure.id === (params.get('enclosure') ?? 'E-009')) ?? summaries[0]
  const selectedId = selected?.enclosure.id
  const [showTrend, setShowTrend] = useState(false)
  const viewport = useRef<HTMLDivElement>(null)
  const board = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const point = selectedId && enclosurePositions[selectedId]
    if (point && viewport.current && board.current) {
      viewport.current.scrollLeft = board.current.clientWidth * point[0] / 100 - viewport.current.clientWidth / 2
    }
  }, [selectedId])

  function selectEnclosure(id: Enclosure['id']) {
    const next = new URLSearchParams(params)
    next.set('enclosure', id)
    setParams(next, { replace: true })
  }

  const unmapped = summaries.filter(({ enclosure }) => !enclosurePositions[enclosure.id])

  return (
    <>
      <div className="page-heading"><div><h1>园区地图</h1><p>大连森林动物园 · 查看馆舍温度和待办任务</p></div></div>
      <div className="park-map-layout">
        <figure className="panel park-map-panel">
          <div className="park-map-toolbar">
            <ul className="park-map-legend" aria-label="地图图例">
              {Object.entries(mapStatusLabels).map(([status, label]) => (
                <li key={status} className={`park-state-${status}`}><i aria-hidden="true" />{label}</li>
              ))}
            </ul>
            <select className="park-map-select" aria-label="定位馆舍" value={selected?.enclosure.id ?? ''}
              disabled={!selected} onChange={(event) => selectEnclosure(event.target.value)}>
              {!selected && <option value="">暂无馆舍</option>}
              {summaries.map(({ enclosure }) => <option key={enclosure.id} value={enclosure.id}>{enclosure.name}</option>)}
            </select>
          </div>
          <div className="park-map-viewport" ref={viewport} role="region" aria-label="馆舍分布地图" tabIndex={0}>
            <div className="park-map-board" ref={board}>
              <MapArtwork />
              {summaries.map(({ enclosure, pendingTasks, status, temperatureStatus }) => {
                const position = enclosurePositions[enclosure.id]
                if (!position) return null
                const temperature = temperatureLabel(enclosure.temperature)
                return <button key={enclosure.id} type="button" className={`park-map-marker park-state-${status}`}
                  style={{ left: `${position[0]}%`, top: `${position[1]}%` }}
                  aria-label={`${enclosure.name}，${temperature}，${mapStatusLabels[temperatureStatus]}，${pendingTasks.length} 项待办`}
                  aria-pressed={selectedId === enclosure.id} onClick={() => selectEnclosure(enclosure.id)}>
                  <i aria-hidden="true" />
                  <span><strong>{enclosure.name}</strong><small className={`park-state-${temperatureStatus}`}>{temperature}</small></span>
                </button>
              })}
            </div>
          </div>
          {unmapped.length > 0 && (
            <div className="park-map-unmapped">
              <span>待定位馆舍</span>
              {unmapped.map(({ enclosure, status }) => (
                <button key={enclosure.id} type="button" className={`park-state-${status}`} aria-pressed={selectedId === enclosure.id}
                  onClick={() => selectEnclosure(enclosure.id)}><i aria-hidden="true" />{enclosure.name} {temperatureLabel(enclosure.temperature)}</button>
              ))}
            </div>
          )}
          <figcaption>
            <span>{summaries.length} 处馆舍 · 馆舍点位为监管示意</span>
            <a href="https://m.dl.bendibao.com/xiuxian/55689.shtm" target="_blank" rel="noreferrer">公开导览 <ArrowRightOutlined /></a>
          </figcaption>
        </figure>
        {selected ? <EnclosureDetails summary={selected} onViewTrend={() => setShowTrend(true)} /> : <aside className="panel park-map-details">暂无馆舍记录。</aside>}
      </div>
      {showTrend && selected && (
        <Suspense fallback={null}>
          <EnclosureTrendDrawer key={selectedId} enclosure={selected.enclosure} onClose={() => setShowTrend(false)} onRecord={onRefresh} />
        </Suspense>
      )}
    </>
  )
}
