// VICTORA Engine Launcher — formatters (owner: FOUNDATION). Russian conventions: "1 234,5", "3 мин 05 с", "9,1 ГБ".
// Pages get this module as ctx.fmt. Every function answers the em dash for a value that is not there (null,
// undefined, NaN, an infinity): a number that was not measured is never shown as 0.
//
//     fmt.num(1234.5, 1)          "1 234,5"          fmt.percent(86.4)            "86 %"
//     fmt.fps(21.37)              "21,4"             fmt.ms(43.2)                 "43 мс"
//     fmt.duration(185)           "3 мин 05 с"       fmt.clock(3725)              "1:02:05"
//     fmt.bytes(9771520000)       "9,1 ГБ"           fmt.mb(30720)                "30 ГБ"
//     fmt.date(1796157600)        "01.12.2026 21:40" fmt.ago(Date.now() / 1000 - 90)  "1 мин назад"
//     fmt.count(5, "файл", "файла", "файлов")        "5 файлов"
//     fmt.resolution([1920, 1080])                   "1920×1080"
//     fmt.upscaler("dlss-quality")                   "DLSS «Качество»"
//     fmt.picture("cap", "30")                       "30 кадров/с"   (a value of "@leonida picture", in words)

export const DASH = "\u2014";
const NBSP = "\u00a0";
const MINUS = "\u2212";
const MONTHS = ["января", "февраля", "марта", "апреля", "мая", "июня", "июля", "августа", "сентября", "октября",
  "ноября", "декабря"];

function known(value) {
  return typeof value === "number" && Number.isFinite(value);
}

function pad2(value) {
  return String(Math.trunc(value)).padStart(2, "0");
}

/** The value itself, or the em dash when it is null, undefined, "" or not a finite number. */
export function orDash(value) {
  if (value === null || value === undefined || value === "") {
    return DASH;
  }
  if (typeof value === "number" && !Number.isFinite(value)) {
    return DASH;
  }
  return String(value);
}

/**
 * A number the Russian way: groups of three apart, a decimal comma. digits: decimals kept (0 by default).
 * options.trim drops zeros at the end ("12,50" -> "12,5"); options.sign writes "+" before a positive number.
 */
export function num(value, digits = 0, options = {}) {
  if (!known(value)) {
    return DASH;
  }
  const places = Math.max(0, Math.min(6, Math.trunc(digits) || 0));
  let [whole, fraction = ""] = Math.abs(value).toFixed(places).split(".");
  if (options.trim && fraction) {
    fraction = fraction.replace(/0+$/, "");
  }
  const zero = Number(whole) === 0 && !/[1-9]/.test(fraction);
  whole = whole.replace(/\B(?=(\d{3})+(?!\d))/g, NBSP);
  const sign = value < 0 && !zero ? MINUS : (options.sign && value > 0 ? "+" : "");
  return sign + whole + (fraction ? "," + fraction : "");
}

/** A whole number: num(value, 0). */
export function int(value) {
  return num(value, 0);
}

/** A percentage that is already in percent: 86.4 -> "86 %". */
export function percent(value, digits = 0) {
  return known(value) ? num(value, digits) + NBSP + "%" : DASH;
}

/** A share of one as a percentage: 0.6667 -> "67 %". */
export function share(value, digits = 0) {
  return known(value) ? percent(value * 100, digits) : DASH;
}

/** Frames a second, the number only: one decimal under 100 ("21,4"), none above. */
export function fps(value) {
  return known(value) ? num(value, Math.abs(value) < 100 ? 1 : 0) : DASH;
}

/** Milliseconds: "0,4 мс", "43 мс", and from a second on "4,4 с". */
export function ms(value) {
  if (!known(value)) {
    return DASH;
  }
  const size = Math.abs(value);
  if (size >= 1000) {
    return num(value / 1000, size >= 10000 ? 0 : 1) + NBSP + "с";
  }
  return num(value, size < 10 ? 1 : 0, { trim: true }) + NBSP + "мс";
}

/** A length of time given in seconds: "45 с", "3 мин 05 с", "1 ч 02 мин", "2 дн 03 ч". */
export function duration(seconds) {
  if (!known(seconds)) {
    return DASH;
  }
  const total = Math.max(0, Math.round(seconds));
  if (total < 60) {
    return `${total}${NBSP}с`;
  }
  if (total < 3600) {
    return `${Math.floor(total / 60)}${NBSP}мин ${pad2(total % 60)}${NBSP}с`;
  }
  if (total < 86400) {
    return `${Math.floor(total / 3600)}${NBSP}ч ${pad2((total % 3600) / 60)}${NBSP}мин`;
  }
  return `${Math.floor(total / 86400)}${NBSP}дн ${pad2((total % 86400) / 3600)}${NBSP}ч`;
}

/** A length of time given in milliseconds (a run's uptime_ms): as duration(). */
export function durationMs(milliseconds) {
  return known(milliseconds) ? duration(milliseconds / 1000) : DASH;
}

/** A stopwatch: "0:45", "3:05", "1:02:05". */
export function clock(seconds) {
  if (!known(seconds)) {
    return DASH;
  }
  const total = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  return hours ? `${hours}:${pad2(minutes)}:${pad2(total % 60)}` : `${minutes}:${pad2(total % 60)}`;
}

const UNITS = ["Б", "КБ", "МБ", "ГБ", "ТБ"];

/** A size in bytes, in the unit that suits it (steps of 1024, as Windows counts): "512 Б", "1,5 МБ", "9,1 ГБ". */
export function bytes(value, digits) {
  if (!known(value)) {
    return DASH;
  }
  let size = Math.abs(value);
  let unit = 0;
  while (size >= 1024 && unit < UNITS.length - 1) {
    size /= 1024;
    unit += 1;
  }
  const places = digits !== undefined ? digits : (unit < 2 || size >= 100 ? 0 : 1);
  return num(value < 0 ? -size : size, places, { trim: digits === undefined }) + NBSP + UNITS[unit];
}

/** A size given in mebibytes (the memory numbers of a run and of the PC): "512 МБ", "9,1 ГБ". */
export function mb(value, digits) {
  return known(value) ? bytes(value * 1048576, digits) : DASH;
}

/** A size given in mebibytes, always in gigabytes: gb(27648) -> "27 ГБ", gb(9318, 1) -> "9,1 ГБ". */
export function gb(value, digits = 0) {
  return known(value) ? num(value / 1024, digits) + NBSP + "ГБ" : DASH;
}

/** Degrees Celsius: "65 °C". */
export function temperature(value) {
  return known(value) ? num(value, 0) + NBSP + "°C" : DASH;
}

/**
 * A moment as a Date; null when it is not one. Taken: a Date, Unix seconds (what the backend's time.time() gives),
 * milliseconds (numbers from 1e11 on), an ISO text, or "2026-12-01 21:40".
 */
export function toDate(value) {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value;
  }
  if (known(value)) {
    return new Date(Math.abs(value) < 1e11 ? value * 1000 : value);
  }
  if (typeof value === "string" && value.trim()) {
    const date = new Date(value.trim().replace(/^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2})/, "$1T$2"));
    return Number.isNaN(date.getTime()) ? null : date;
  }
  return null;
}

/** "01.12.2026 21:40" */
export function date(value) {
  const d = toDate(value);
  if (!d) {
    return DASH;
  }
  return `${pad2(d.getDate())}.${pad2(d.getMonth() + 1)}.${d.getFullYear()} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/** "1 декабря 2026" */
export function day(value) {
  const d = toDate(value);
  return d ? `${d.getDate()}${NBSP}${MONTHS[d.getMonth()]} ${d.getFullYear()}` : DASH;
}

/** "1 декабря 2026, 21:40" */
export function dateLong(value) {
  const d = toDate(value);
  return d ? `${day(d)}, ${pad2(d.getHours())}:${pad2(d.getMinutes())}` : DASH;
}

/** "21:40:05" (seconds: false gives "21:40") */
export function time(value, seconds = true) {
  const d = toDate(value);
  if (!d) {
    return DASH;
  }
  const text = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  return seconds ? `${text}:${pad2(d.getSeconds())}` : text;
}

/** How long ago: "только что", "5 мин назад", "2 ч назад", "вчера в 21:40", then the date. */
export function ago(value, now = Date.now()) {
  const d = toDate(value);
  if (!d) {
    return DASH;
  }
  const seconds = (now - d.getTime()) / 1000;
  if (seconds < 0) {
    return date(d);
  }
  if (seconds < 45) {
    return "только что";
  }
  if (seconds < 3600) {
    return `${Math.max(1, Math.round(seconds / 60))}${NBSP}мин назад`;
  }
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  if (d.getTime() >= today.getTime()) {
    return `${Math.round(seconds / 3600)}${NBSP}ч назад`;
  }
  if (d.getTime() >= today.getTime() - 86400000) {
    return `вчера в ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  }
  return date(d);
}

/** The form of a Russian word that goes with a number: plural(5, "файл", "файла", "файлов") -> "файлов". */
export function plural(count, one, few, many) {
  const n = Math.abs(Math.trunc(Number(count) || 0));
  const tens = n % 100;
  const units = n % 10;
  if (tens >= 11 && tens <= 14) {
    return many;
  }
  if (units === 1) {
    return one;
  }
  return units >= 2 && units <= 4 ? few : many;
}

/** The number with its word: count(5, "файл", "файла", "файлов") -> "5 файлов". */
export function count(value, one, few, many) {
  return known(value) ? `${num(value)}${NBSP}${plural(value, one, few, many)}` : DASH;
}

/** A picture size: [1920, 1080] or "1920x1080" -> "1920×1080". */
export function resolution(value) {
  let pair = value;
  if (typeof value === "string") {
    pair = value.split(/[x×*]/i).map((part) => Number(part.trim()));
  }
  if (!Array.isArray(pair) || pair.length < 2 || !known(pair[0]) || !known(pair[1])) {
    return DASH;
  }
  return `${Math.round(pair[0])}\u00d7${Math.round(pair[1])}`;
}

/** Words in a row: list(["а", "б", "в"]) -> "а, б и в". */
export function list(items) {
  const words = (items || []).filter((item) => item !== null && item !== undefined && item !== "").map(String);
  if (words.length < 2) {
    return words[0] || DASH;
  }
  return `${words.slice(0, -1).join(", ")} и ${words[words.length - 1]}`;
}

// ------------------------------------------------------------------ the words of a start's picture
// One set of words for what config.describe and the start script's "@leonida picture" line say, so that the Play,
// Graphics and Tools pages name the same thing the same way.

const UPSCALER_WORDS = {
  "dlss-quality": "DLSS «Качество»", "dlss-balanced": "DLSS «Баланс»", "dlss-performance": "DLSS «Производительность»",
  "dlss-ultra": "DLSS «Сверхпроизводительность»", stretch: "растяжение без сглаживания", title: "апскейлер игры",
};
const TITLE_SET_WORDS = {
  performance: "Производительность", lite: "Лёгкая", balanced: "Баланс", quality: "Качество",
  original: "Исходный файл игры", keep: "Файл игры как есть",
};
const CONSOLE_WORDS = { "series-s": "Series S", "series-x": "Series X" };

/** What makes the picture, in words: "dlss-quality" -> "DLSS «Качество»", "stretch" -> "растяжение без сглаживания". */
export function upscaler(id) {
  if (id === null || id === undefined || id === "") {
    return DASH;
  }
  return UPSCALER_WORDS[id] || String(id);
}

/** The title's own graphics set, by its id: "performance" -> "Производительность". */
export function titleSet(id) {
  if (id === null || id === undefined || id === "") {
    return DASH;
  }
  return TITLE_SET_WORDS[id] || String(id);
}

/** The console profile: "series-s" -> "Series S". */
export function consoleName(id) {
  if (id === null || id === undefined || id === "") {
    return DASH;
  }
  return CONSOLE_WORDS[id] || String(id);
}

/**
 * One value of the start script's "@leonida picture" line in words (its keys: console, output, render, scale,
 * upscaler, dynamic, cap, sharpen, title, anisotropy, raytracing, cushion_mb): "1920x1080" -> "1920×1080",
 * "off" -> "выкл.", "0.4" -> "0,4", "30720" (MiB) -> "30 ГБ".
 */
export function picture(key, value) {
  if (value === null || value === undefined || value === "") {
    return DASH;
  }
  const text = String(value);
  switch (key) {
    case "console":
      return consoleName(text);
    case "output":
    case "render":
      return resolution(text);
    case "upscaler":
      return upscaler(text);
    case "dynamic":
      return text === "off" ? "выкл." : `от ${text.replace(/^from-/, "").replace(".", ",")} вывода`;
    case "cap": {
      if (text === "none" || text === "0") {
        return "нет";
      }
      if (text === "title") {
        return "как в игре";
      }
      const n = Number(text);
      return Number.isFinite(n) ? `${n} ${plural(n, "кадр", "кадра", "кадров")}/с` : text;
    }
    case "title":
      return titleSet(text);
    case "anisotropy":
      return text === "title" ? "не задана (как в наборе или файле игры)" : (text === "0" ? "0" : `${text}×`);
    case "raytracing":
      return text === "on" ? "вкл." : (text === "off" ? "выкл." : text);
    case "cushion_mb":
      return Number(text) ? mb(Number(text)) : "нет";
    case "scale":
    case "sharpen":
      return text.replace(".", ",");
    default:
      return text;
  }
}

/** A long path with its middle left out, so that the drive and the last folders stay: "C:\Games\…\data\cache". */
export function path(value, max = 64) {
  const text = orDash(value);
  if (text.length <= max) {
    return text;
  }
  const keep = max - 1;
  const head = Math.ceil(keep * 0.35);
  return `${text.slice(0, head)}\u2026${text.slice(text.length - (keep - head))}`;
}

export default {
  DASH, orDash, num, int, percent, share, fps, ms, duration, durationMs, clock, bytes, mb, gb, temperature, toDate,
  date, day, dateLong, time, ago, plural, count, resolution, list, path, upscaler, titleSet, consoleName, picture,
};
