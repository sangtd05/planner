const PI = Math.PI
const VN_TIME_ZONE = 7
const SYNODIC_MONTH = 29.530588853
const NEW_MOON_EPOCH = 2415021.076998695

function int(value: number): number {
  return Math.floor(value)
}

function jdFromDate(day: number, month: number, year: number): number {
  const a = int((14 - month) / 12)
  const y = year + 4800 - a
  const m = month + 12 * a - 3
  return day + int((153 * m + 2) / 5) + 365 * y + int(y / 4) - int(y / 100) + int(y / 400) - 32045
}

function newMoon(k: number): number {
  const T = k / 1236.85
  const T2 = T * T
  const T3 = T2 * T
  const dr = PI / 180
  const jd1 =
    NEW_MOON_EPOCH + SYNODIC_MONTH * k + 0.0001337 * T2 - 0.00000015 * T3 + 0.00000000073 * T3 * T
  const M = 2.5534 + 29.1053567 * k - 0.0000014 * T2 - 0.00000011 * T3
  const Mpr = 201.5643 + 385.81693528 * k + 0.0107582 * T2 + 0.00001238 * T3 - 0.000000058 * T3 * T
  const F = 160.7108 + 390.67050284 * k - 0.0016118 * T2 - 0.00000227 * T3 + 0.000000011 * T3 * T
  const omega = 124.7746 - 1.56375588 * k + 0.0020672 * T2 + 0.00000215 * T3
  const E = 1 - 0.002516 * T - 0.0000074 * T2
  const A1 = 299.77 + 0.107408 * k - 0.009173 * T2
  const A2 = 251.88 + 0.016321 * k
  const A3 = 251.83 + 26.651886 * k
  const A4 = 349.42 + 36.412478 * k
  const A5 = 84.66 + 18.206239 * k
  const A6 = 141.74 + 53.303771 * k
  const A7 = 207.14 + 2.453732 * k
  const A8 = 154.84 + 7.30686 * k
  const A9 = 34.52 + 27.261239 * k
  const A10 = 207.19 + 0.121824 * k
  const A11 = 291.34 + 1.844379 * k
  const A12 = 161.72 + 24.198154 * k
  const A13 = 239.56 + 25.513099 * k
  const A14 = 331.55 + 3.592518 * k
  const sin = (degrees: number) => Math.sin(degrees * dr)

  return (
    jd1 -
    0.4072 * sin(Mpr) +
    0.17241 * E * sin(M) +
    0.01608 * sin(2 * Mpr) +
    0.01039 * sin(2 * F) +
    0.00739 * E * sin(Mpr - M) -
    0.00514 * E * sin(Mpr + M) +
    0.00208 * E * E * sin(2 * M) -
    0.00111 * sin(Mpr - 2 * F) -
    0.00057 * sin(Mpr + 2 * F) +
    0.00056 * E * sin(2 * Mpr + M) -
    0.00042 * sin(3 * Mpr) +
    0.00042 * E * sin(M + 2 * F) +
    0.00038 * E * sin(M - 2 * F) -
    0.00024 * E * sin(2 * Mpr - M) -
    0.00017 * sin(omega) -
    0.00007 * sin(Mpr + 2 * M) +
    0.00004 * sin(2 * Mpr - 2 * F) +
    0.00004 * sin(3 * M) +
    0.00003 * sin(Mpr + M - 2 * F) +
    0.00003 * sin(2 * Mpr + 2 * F) -
    0.00003 * sin(Mpr + M + 2 * F) +
    0.00003 * sin(Mpr - M + 2 * F) -
    0.00002 * sin(Mpr - M - 2 * F) -
    0.00002 * sin(3 * Mpr + M) +
    0.00002 * sin(4 * Mpr) +
    0.000325 * sin(A1) +
    0.000165 * sin(A2) +
    0.000164 * sin(A3) +
    0.000126 * sin(A4) +
    0.00011 * sin(A5) +
    0.000062 * sin(A6) +
    0.00006 * sin(A7) +
    0.000056 * sin(A8) +
    0.000047 * sin(A9) +
    0.000042 * sin(A10) +
    0.00004 * sin(A11) +
    0.000037 * sin(A12) +
    0.000035 * sin(A13) +
    0.000023 * sin(A14)
  )
}

function newMoonDay(k: number, timeZone: number): number {
  return int(newMoon(k) + 0.5 + timeZone / 24)
}

function sunLongitude(dayNumber: number, timeZone: number): number {
  const T = (dayNumber - 0.5 - timeZone / 24 - 2451545) / 36525
  const T2 = T * T
  const dr = PI / 180
  const M = 357.5291 + 35999.0503 * T - 0.0001559 * T2 - 0.00000048 * T * T2
  const L0 = 280.46645 + 36000.76983 * T + 0.0003032 * T2
  let DL = (1.9146 - 0.004817 * T - 0.000014 * T2) * Math.sin(dr * M)
  DL += (0.019993 - 0.000101 * T) * Math.sin(dr * 2 * M)
  DL += 0.00029 * Math.sin(dr * 3 * M)
  let L = L0 + DL
  L *= dr
  L -= 2 * PI * int(L / (2 * PI))
  return L
}

function lunarMonth11(year: number, timeZone: number): number {
  const off = jdFromDate(31, 12, year) - 2415021
  const k = int(off / SYNODIC_MONTH)
  let nm = newMoonDay(k, timeZone)
  if (sunLongitude(nm, timeZone) >= 9) {
    nm = newMoonDay(k - 1, timeZone)
  }
  return nm
}

function leapMonthOffset(a11: number, timeZone: number): number {
  const k = int(0.5 + (a11 - NEW_MOON_EPOCH) / SYNODIC_MONTH)
  let last = 0
  let i = 1
  let arc = sunLongitude(newMoonDay(k + i, timeZone), timeZone)
  do {
    last = arc
    i++
    arc = sunLongitude(newMoonDay(k + i, timeZone), timeZone)
  } while (arc !== last && i < 14)
  return i - 1
}

export interface LunarDate {
  day: number
  month: number
  year: number
  leap: boolean
}

export function solarToLunar(
  day: number,
  month: number,
  year: number,
  timeZone = VN_TIME_ZONE
): LunarDate {
  const dayNumber = jdFromDate(day, month, year)
  const k = int((dayNumber - NEW_MOON_EPOCH) / SYNODIC_MONTH)
  let monthStart = newMoonDay(k + 1, timeZone)
  if (monthStart > dayNumber) monthStart = newMoonDay(k, timeZone)
  let a11 = lunarMonth11(year, timeZone)
  let b11 = a11
  let lunarYear: number
  if (a11 >= monthStart) {
    lunarYear = year
    a11 = lunarMonth11(year - 1, timeZone)
  } else {
    lunarYear = year + 1
    b11 = lunarMonth11(year + 1, timeZone)
  }
  const lunarDay = dayNumber - monthStart + 1
  const diff = int((monthStart - a11) / 29)
  let lunarLeap = false
  let lunarMonth = diff + 11
  if (b11 - a11 > 365) {
    const leapDiff = leapMonthOffset(a11, timeZone)
    if (diff >= leapDiff) {
      lunarMonth = diff + 10
      if (diff === leapDiff) lunarLeap = true
    }
  }
  if (lunarMonth > 12) lunarMonth -= 12
  if (lunarMonth >= 11 && diff < 4) lunarYear -= 1
  return { day: lunarDay, month: lunarMonth, year: lunarYear, leap: lunarLeap }
}

export function lunarDateLabel(isoDate: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(isoDate)
  if (!match) return ''
  const lunar = solarToLunar(Number(match[3]), Number(match[2]), Number(match[1]))
  return `(${lunar.day}/${lunar.month}${lunar.leap ? ' nhuận' : ''})`
}
