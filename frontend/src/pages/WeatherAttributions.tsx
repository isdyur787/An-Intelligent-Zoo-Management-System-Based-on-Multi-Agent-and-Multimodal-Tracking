import type { Weather } from '../api'

const qweatherAttributionUrl = 'https://developer.qweather.com/attribution.html'

export function splitWeatherAttributions(weather: Weather | null) {
  const values = weather?.attributions ?? []
  const source = weather?.source.trim().toLowerCase()
  const sourceUrl = (source === '和风天气' || source === 'qweather') && values.includes(qweatherAttributionUrl)
    ? qweatherAttributionUrl
    : undefined

  return { sourceUrl, remaining: sourceUrl ? values.filter((value) => value !== sourceUrl) : values }
}

export function WeatherSource({ name, href }: { name: string; href?: string }) {
  return href ? <a className="weather-source-link" href={href} target="_blank" rel="noreferrer">{name}</a> : name
}

export function WeatherAttributions({ values = [] }: { values?: string[] }) {
  if (values.length === 0) return null
  return <ul className="weather-attributions" aria-label="气象数据归属">
    {values.map((value) => <li key={value}>{/^https?:\/\//i.test(value)
      ? <a href={value} target="_blank" rel="noreferrer">{value}</a>
      : value}</li>)}
  </ul>
}
