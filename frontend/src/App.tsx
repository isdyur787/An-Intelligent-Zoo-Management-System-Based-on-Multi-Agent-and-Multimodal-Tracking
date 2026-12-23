import {
  AlertOutlined, AppstoreOutlined, CalendarOutlined, CloudOutlined, CloseOutlined, FieldTimeOutlined,
  FileTextOutlined, GlobalOutlined, MenuOutlined, MessageOutlined, RadarChartOutlined, UserOutlined,
} from '@ant-design/icons'
import { Alert, App as AntApp, Button, Skeleton } from 'antd'
import { lazy, Suspense, useCallback, useEffect, useState } from 'react'
import { Link, NavLink, Route, Routes, useLocation, useMatch } from 'react-router-dom'
import { api, type Overview } from './api'
import { formatDate } from './format'
import OverviewPage from './pages/Overview'

const AnimalsPage = lazy(() => import('./pages/Operations').then((module) => ({ default: module.AnimalsPage })))
const EnvironmentPage = lazy(() => import('./pages/Operations').then((module) => ({ default: module.EnvironmentPage })))
const TasksPage = lazy(() => import('./pages/Operations').then((module) => ({ default: module.TasksPage })))
const ParkMapPage = lazy(() => import('./pages/ParkMap'))
const ChatPage = lazy(() => import('./pages/Chat'))
const TrackingPage = lazy(() => import('./pages/Tracking'))
const AlertsPage = lazy(() => import('./pages/Alerts'))

const navigation = [
  { path: '/', label: '监管总览', icon: AppstoreOutlined },
  { path: '/alerts', label: '异常告警中心', icon: AlertOutlined },
  { path: '/animals', label: '动物档案', icon: FileTextOutlined },
  { path: '/environment', label: '气象环境', icon: CloudOutlined },
  { path: '/tasks', label: '饲养巡检', icon: FieldTimeOutlined },
  { path: '/map', label: '园区地图', icon: GlobalOutlined },
  { path: '/chat', label: '智能问答', icon: MessageOutlined },
  { path: '/tracking', label: 'RGB-D 跟踪', icon: RadarChartOutlined },
]

function Workspace() {
  const [data, setData] = useState<Overview | null>(null)
  const [error, setError] = useState('')
  const [mobileNav, setMobileNav] = useState(false)
  const { pathname, state } = useLocation()
  const showChat = Boolean(useMatch('/chat'))
  const [chatOpened, setChatOpened] = useState(showChat)
  const current = navigation.find((item) => item.path === (pathname.replace(/\/+$/, '') || '/'))

  const refresh = useCallback(async () => {
    try {
      setData(await api<Overview>('/api/overview'))
      setError('')
    } catch (cause) {
      const detail = cause instanceof Error ? cause.message : '请稍后重试。'
      setError(detail)
      throw cause
    }
  }, [])

  useEffect(() => { void refresh().catch(() => undefined) }, [refresh])
  useEffect(() => {
    if (state?.fromAlert || state?.fromVideoReview) void refresh().catch(() => undefined)
  }, [state, refresh])
  useEffect(() => { if (showChat) setChatOpened(true) }, [showChat])
  useEffect(() => { document.title = `${current?.label ?? '页面未找到'} · 园务监管` }, [current?.label])
  useEffect(() => {
    if (!mobileNav) return
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === 'Escape') setMobileNav(false) }
    window.addEventListener('keydown', closeOnEscape)
    return () => window.removeEventListener('keydown', closeOnEscape)
  }, [mobileNav])

  const skeleton = <div className="panel page-skeleton" aria-label="正在加载"><Skeleton active paragraph={{ rows: 8 }} /></div>
  const loading = error ? (
    <Alert
      showIcon type="error" title="连接园区服务失败" description={error}
      action={<Button onClick={() => void refresh().catch(() => undefined)}>重试</Button>}
    />
  ) : skeleton

  return (
    <div className="workspace">
      <a className="skip-link" href="#main-content">跳到内容</a>
      {mobileNav && <button type="button" className="nav-scrim" aria-label="关闭导航" onClick={() => setMobileNav(false)} />}
      <aside id="workspace-sidebar" className={`sidebar${mobileNav ? ' sidebar-open' : ''}`}>
        <Link className="brand" to="/" onClick={() => setMobileNav(false)} aria-label="园务监管首页">
          <img src="/zoo-mark.png" alt="" className="brand-mark" />
          <span><strong>园务监管</strong><small>ZOO OPERATIONS</small></span>
        </Link>
        <nav aria-label="主导航" className="workspace-nav">
          {navigation.map(({ path, label, icon: Icon }) => (
            <NavLink key={path} to={path} end={path === '/'} onClick={() => setMobileNav(false)}
              className={({ isActive }) => `nav-item${isActive ? ' nav-active' : ''}`}>
              <Icon /><span>{label}</span>
            </NavLink>
          ))}
        </nav>
        <div className="sidebar-footer">
          <span className="avatar avatar-operator"><UserOutlined /></span>
          <span>园区管理员</span>
        </div>
      </aside>

      <div className="workspace-body">
        <header className="topbar">
          <div className="topbar-leading">
            <button type="button" className="mobile-menu" onClick={() => setMobileNav((open) => !open)}
              aria-label={mobileNav ? '关闭导航' : '展开导航'} aria-expanded={mobileNav} aria-controls="workspace-sidebar">
              {mobileNav ? <CloseOutlined /> : <MenuOutlined />}
            </button>
            <span className="breadcrumb-root">工作台</span><span className="breadcrumb-slash" aria-hidden="true">/</span>
            <strong>{current?.label ?? '页面未找到'}</strong>
          </div>
          <div className="topbar-trailing">
            <time className="topbar-date" dateTime={data?.date}><CalendarOutlined />{formatDate(data?.date, true)}</time>
          </div>
        </header>
        <main id="main-content" className="main-area">
          {data && error && <Alert className="stale-alert" showIcon type="warning" title="数据更新失败" description={error}
            action={<Button onClick={() => void refresh().catch(() => undefined)}>重试</Button>} />}
          <Suspense fallback={skeleton}>
            <Routes>
              <Route path="/" element={data ? <OverviewPage data={data} /> : loading} />
              <Route path="/alerts" element={<AlertsPage />} />
              <Route path="/animals" element={data ? <AnimalsPage data={data} onRefresh={refresh} /> : loading} />
              <Route path="/environment" element={data ? <EnvironmentPage data={data} onRefresh={refresh} /> : loading} />
              <Route path="/tasks" element={data ? <TasksPage data={data} onRefresh={refresh} /> : loading} />
              <Route path="/map" element={data ? <ParkMapPage enclosures={data.enclosures} tasks={data.tasks} onRefresh={refresh} /> : loading} />
              <Route path="/chat" element={null} />
              <Route path="/tracking" element={<TrackingPage />} />
              <Route path="*" element={<div className="panel page-skeleton"><h1>页面未找到</h1><Link to="/">返回监管总览</Link></div>} />
            </Routes>
          </Suspense>
          {(showChat || chatOpened) && <div hidden={!showChat}>
            <Suspense fallback={skeleton}><ChatPage active={showChat} /></Suspense>
          </div>}
        </main>
      </div>
    </div>
  )
}

export default function App() {
  return <AntApp><Workspace /></AntApp>
}
