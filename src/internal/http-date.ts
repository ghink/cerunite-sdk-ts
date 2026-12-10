const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const fixedDate =
  /^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), (\d{2}) ([A-Z][a-z]{2}) (\d{4}) (\d{2}:\d{2}:\d{2}) GMT$/;
const shortYearDate =
  /^(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday), (\d{2})-([A-Z][a-z]{2})-(\d{2}) (\d{2}:\d{2}:\d{2}) GMT$/;
const asciiDate =
  /^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun) ([A-Z][a-z]{2}) ( \d|\d{2}) (\d{2}:\d{2}:\d{2}) (\d{4})$/;

/** 将 HTTP 日历字段转换为 UTC 时间，使用接收方的时钟对于两位数年份进行处理 */
function timestamp(day: number, month: string, year: string, clock: string, now: number): number {
  const index = months.indexOf(month);
  const [hour = 24, minute = 60, second = 61] = clock.split(":").map(Number);
  if (index < 0 || hour > 23 || minute > 59 || second > 60) return NaN;

  const date = new Date(0);
  date.setUTCHours(hour, minute, Math.min(second, 59));
  let fullYear = Number(year);

  // 旧式 HTTP 日期只给两位年份，按距当前时间五十年的上界确定所属世纪
  if (year.length === 2) {
    const limit = new Date(now);
    limit.setUTCFullYear(limit.getUTCFullYear() + 50);
    fullYear += Math.floor(limit.getUTCFullYear() / 100) * 100;
    if (date.setUTCFullYear(fullYear, index, day) > limit.getTime()) fullYear -= 100;
  }
  date.setUTCFullYear(fullYear, index, day);
  if (date.getUTCDate() !== day) return NaN;
  return date.getTime() + (second === 60 ? 1000 : 0);
}

/** 解析三种 UTC 格式的 HTTP 日期，对于格式错误的字段返回 NaN */
export function parseHTTPDate(value: string | undefined, now: number): number {
  if (typeof value !== "string" || value.length > 128) return NaN;
  const text = value.trim();
  const match = fixedDate.exec(text) ?? shortYearDate.exec(text);
  if (match) {
    const [, day = "", month = "", year = "", clock = ""] = match;
    return timestamp(Number(day), month, year, clock, now);
  }
  const ascii = asciiDate.exec(text);
  if (!ascii) return NaN;
  const [, month = "", day = "", clock = "", year = ""] = ascii;
  return timestamp(Number(day), month, year, clock, now);
}
