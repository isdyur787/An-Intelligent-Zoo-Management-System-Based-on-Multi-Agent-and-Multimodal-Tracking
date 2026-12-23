import {
  AlertOutlined, BankOutlined, CloudOutlined, FileTextOutlined,
  FieldTimeOutlined, RightOutlined,
} from '@ant-design/icons'
import { Link } from 'react-router-dom'
import type { Overview } from '../api'
import { animalLabels, formatTime, shanghaiDate } from '../format'
import { splitWeatherAttributions, WeatherAttributions, WeatherSource } from './WeatherAttributions'

export default function OverviewPage({ data }: { data: Overview }) {
  const { stats, tasks, weather, observations, animals } = data
  const { sourceUrl, remaining } = splitWeatherAttributions(weather)
  const todayTasks = tasks.filter((task) => shanghaiDate(task.due_at) === data.date)
    .sort((left, right) => Date.parse(left.due_at) - Date.parse(right.due_at)).slice(0, 5)
  const latest = [...observations].sort((left, right) => Date.parse(right.observed_at) - Date.parse(left.observed_at)).slice(0, 4)
  const metrics = [
    { label: '在园动物', value: stats.animals, icon: FileTextOutlined, path: '/animals' },
    { label: '重点关注', value: stats.attention, icon: AlertOutlined, path: '/animals?status=attention', accent: 'amber' },
    { label: '馆舍数量', value: stats.enclosures, icon: BankOutlined, path: '/environment' },
    { label: '待办任务', value: stats.tasks_pending, icon: FieldTimeOutlined, path: '/tasks?status=pending', accent: 'amber' },
  ]

  return (
    <div className="overview-page">
      <div className="page-heading">
        <div><h1>监管总览</h1><p>掌握园区动物状态、气象与当日任务。</p></div>
      </div>
      <section className="park-banner" aria-label="园区运行概况">
        <h2>园区运行概况</h2>
        <p>动物观察、园区环境与饲养巡检集中查看。</p>
      </section>

      <section className="metric-grid" aria-label="园区指标">
        {metrics.map(({ label, value, icon: Icon, path, accent }) => (
          <Link to={path} key={label} className="metric panel">
            <span className={`metric-icon${accent ? ` metric-${accent}` : ''}`}><Icon /></span>
            <span><strong>{value}</strong><span className="metric-label">{label}</span></span>
          </Link>
        ))}
      </section>

      <div className="overview-grid">
        <section className="panel overview-panel">
          <div className="panel-heading">
            <h2>今日巡检与饲养</h2>
            <Link className="pill-link pill-primary" to="/tasks">查看任务 <RightOutlined /></Link>
          </div>
          <div className="table-scroll">
            <table className="report-table" aria-label="今日巡检与饲养">
              <thead><tr><th>任务</th><th>馆舍</th><th>计划时间</th><th>状态</th><th>执行人</th></tr></thead>
              <tbody>
                {todayTasks.map((task) => (
                  <tr key={task.id}><td>{task.title}</td><td>{task.enclosure_name}</td><td>{formatTime(task.due_at)}</td>
                    <td><span className={`state-tag state-${task.status}`}>{task.status === 'completed' ? '已完成' : '待执行'}</span></td>
                    <td>{task.assignee}</td></tr>
                ))}
                {todayTasks.length === 0 && <tr><td colSpan={5} className="empty-cell">今天暂无计划任务。</td></tr>}
              </tbody>
            </table>
          </div>
        </section>

        <section className="panel overview-panel weather-panel">
          <div className="panel-heading"><h2>园区气象</h2><Link className="quiet-link" to="/environment">详情 <RightOutlined /></Link></div>
          {weather ? <>
            <div className="weather-now">
              <CloudOutlined className="weather-symbol" />
              <div><strong>{weather.temperature}°C</strong><span>{weather.condition}</span></div>
            </div>
            <dl className="weather-details">
              <div><dt>相对湿度</dt><dd>{weather.humidity}%</dd></div>
              <div><dt>风况</dt><dd>{weather.wind}</dd></div>
              <div><dt>当日范围</dt><dd>{weather.low}–{weather.high}°C</dd></div>
              {weather.source && <div><dt>数据来源</dt><dd><WeatherSource name={weather.source} href={sourceUrl} /></dd></div>}
            </dl>
            <WeatherAttributions values={remaining} />
          </> : <p className="weather-empty">{data.weather_configured ? '天气数据暂时获取失败' : '天气服务未接入'}</p>}
        </section>
      </div>

      <section className="panel overview-panel observations-panel">
        <div className="panel-heading"><h2>最新动物观察</h2><Link className="pill-link" to="/animals">查看档案 <RightOutlined /></Link></div>
        <div className="table-scroll">
          <table className="report-table" aria-label="最新动物观察">
            <thead><tr><th>时间</th><th>动物 / 个体</th><th>馆舍</th><th>观察记录</th><th>状态</th></tr></thead>
            <tbody>
              {latest.map((item) => {
                const animal = animals.find((entry) => entry.id === item.animal_id)
                return (
                  <tr key={item.id}>
                    <td>{formatTime(item.observed_at, true)}</td>
                    <td><Link className="record-link" to={`/animals?animal=${encodeURIComponent(item.animal_id)}`}>{item.animal_name}</Link></td>
                    <td>{animal?.enclosure_name ?? '—'}</td><td className="observation-note">{item.note}</td>
                    <td><span className={`state-tag state-${item.status}`}>{animalLabels[item.status]}</span></td>
                  </tr>
                )
              })}
              {latest.length === 0 && <tr><td colSpan={5} className="empty-cell">暂无观察记录。</td></tr>}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  )
}
