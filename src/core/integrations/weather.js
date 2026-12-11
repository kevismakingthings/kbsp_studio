// Weather for shoots in the next 7 days (Open-Meteo, free, no key) and place search
// (OpenStreetMap Nominatim) to get coordinates for sunset times and forecasts.
import { endpoints, qs, apiError } from './context.js';

const cache = new Map();
const WMO = {
  0: ['Clear', '☀️'], 1: ['Mostly clear', '🌤'], 2: ['Partly cloudy', '⛅'], 3: ['Overcast', '☁️'], 45: ['Fog', '🌫'], 48: ['Fog', '🌫'],
  51: ['Drizzle', '🌦'], 53: ['Drizzle', '🌦'], 55: ['Drizzle', '🌦'], 61: ['Rain', '🌧'], 63: ['Rain', '🌧'], 65: ['Heavy rain', '🌧'],
  71: ['Snow', '🌨'], 73: ['Snow', '🌨'], 75: ['Snow', '🌨'], 80: ['Showers', '🌦'], 81: ['Showers', '🌦'], 82: ['Heavy showers', '⛈'],
  95: ['Thunderstorm', '⛈'], 96: ['Thunderstorm', '⛈'], 99: ['Thunderstorm', '⛈'],
};
export const describeWeather = (code) => WMO[code] || ['', ''];

export async function geocode(ctx, query) {
  const q = String(query || '').trim();
  if (!q) return [];
  const r = await ctx.host.http({ url: `${endpoints(ctx).nominatim}?${qs({ q, format: 'json', limit: 5, addressdetails: 0 })}`, headers: { 'Accept-Language': 'en' } });
  if (!r.ok) throw apiError('Place search', r);
  return (r.json() || []).map((p) => ({ name: p.display_name, lat: Number(p.lat), lng: Number(p.lon) }));
}

// -> { tempMax, tempMin, rainChance, code, label, icon, atHour: { temp, rainChance, cloud } } or null
export async function forecast(ctx, { lat, lng, date, time }) {
  if (lat == null || lng == null || !date) return null;
  const key = `${lat.toFixed(3)},${lng.toFixed(3)},${date}`;
  const hit = cache.get(key);
  let data = hit && Date.now() - hit.at < 3 * 3600000 ? hit.data : null;
  if (!data) {
    const r = await ctx.host.http({
      url: `${endpoints(ctx).openMeteo}?${qs({
        latitude: lat, longitude: lng, start_date: date, end_date: date, timezone: 'auto', temperature_unit: 'fahrenheit',
        daily: 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max',
        hourly: 'temperature_2m,precipitation_probability,cloud_cover,weather_code',
      })}`,
    });
    if (!r.ok) throw apiError('Weather', r);
    data = r.json();
    cache.set(key, { at: Date.now(), data });
  }
  const d = data.daily || {};
  if (!d.time || !d.time.length) return null;
  const code = d.weather_code[0];
  const [label, icon] = describeWeather(code);
  const out = { tempMax: Math.round(d.temperature_2m_max[0]), tempMin: Math.round(d.temperature_2m_min[0]), rainChance: d.precipitation_probability_max[0], code, label, icon };
  if (time && data.hourly && data.hourly.time) {
    const i = data.hourly.time.findIndex((t) => t.slice(11, 13) === time.slice(0, 2));
    if (i >= 0) {
      const [hl, hi] = describeWeather(data.hourly.weather_code[i]);
      out.atHour = { temp: Math.round(data.hourly.temperature_2m[i]), rainChance: data.hourly.precipitation_probability[i], cloud: data.hourly.cloud_cover[i], label: hl, icon: hi };
    }
  }
  return out;
}
