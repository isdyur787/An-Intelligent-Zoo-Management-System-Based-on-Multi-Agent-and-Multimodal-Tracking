import { ConfigProvider } from 'antd'
import zhCN from 'antd/locale/zh_CN'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import App from './App'
import './styles.css'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ConfigProvider locale={zhCN} theme={{ token: {
      colorPrimary: '#2f6a50', colorText: '#1a2a23', colorTextSecondary: '#596961',
      colorBorder: '#dce4de', colorBgLayout: '#f4f6f3', borderRadius: 8,
      fontFamily: 'Inter, "Noto Sans SC", "Microsoft YaHei UI", "PingFang SC", sans-serif',
      controlHeight: 36,
    } }}>
      <BrowserRouter><App /></BrowserRouter>
    </ConfigProvider>
  </StrictMode>,
)
