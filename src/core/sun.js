// Sunrise, sunset and golden hour, calculated offline from the shoot location.
import { getTimes } from 'suncalc';
import { parseYmd, fmtClock } from './util.js';

export function sunTimes(date, lat, lng) {
  const d = parseYmd(date);
  if (!d || lat == null || lng == null) return null;
  d.setHours(12, 0, 0, 0);
  const t = getTimes(d, lat, lng);
  const ok = (x) => x instanceof Date && !isNaN(x);
  return {
    sunrise: ok(t.sunrise) ? t.sunrise : null,
    morningGoldenEnd: ok(t.goldenHourEnd) ? t.goldenHourEnd : null,
    eveningGoldenStart: ok(t.goldenHour) ? t.goldenHour : null,
    sunset: ok(t.sunset) ? t.sunset : null,
    dusk: ok(t.dusk) ? t.dusk : null,
  };
}

export function sunSummary(date, lat, lng) {
  const s = sunTimes(date, lat, lng);
  if (!s || !s.sunset) return null;
  return {
    ...s,
    text: `Golden hour ${fmtClock(s.eveningGoldenStart)} · sunset ${fmtClock(s.sunset)}`,
    sunsetText: fmtClock(s.sunset),
    goldenText: s.eveningGoldenStart ? fmtClock(s.eveningGoldenStart) : '',
  };
}
