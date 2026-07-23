export function nowIso(): string {
  return new Date().toISOString();
}

function zonedLocalToIso(
  parts: { year: number; month: number; day: number; hour: number; minute: number; second: number },
  timeZone: string,
): string | null {
  try {
    const desired = Date.UTC(
      parts.year,
      parts.month - 1,
      parts.day,
      parts.hour,
      parts.minute,
      parts.second,
    );
    const formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
    let guess = desired;
    for (let iteration = 0; iteration < 2; iteration += 1) {
      const formatted = Object.fromEntries(
        formatter
          .formatToParts(new Date(guess))
          .filter(({ type }) => type !== 'literal')
          .map(({ type, value: partValue }) => [type, Number(partValue)]),
      );
      const shownYear = formatted.year;
      const shownMonth = formatted.month;
      const shownDay = formatted.day;
      const shownHour = formatted.hour;
      const shownMinute = formatted.minute;
      const shownSecond = formatted.second;
      if (
        shownYear === undefined ||
        shownMonth === undefined ||
        shownDay === undefined ||
        shownHour === undefined ||
        shownMinute === undefined ||
        shownSecond === undefined
      ) {
        return null;
      }
      const shown = Date.UTC(
        shownYear,
        shownMonth - 1,
        shownDay,
        shownHour,
        shownMinute,
        shownSecond,
      );
      guess += desired - shown;
    }
    return new Date(guess).toISOString();
  } catch {
    return null;
  }
}

export function parseTimestamp(value: string | null, timeZone: string): string | null {
  if (!value?.trim()) return null;
  const trimmed = value.trim();
  const explicitZone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(trimmed) || /\b(?:UTC|GMT)\b/i.test(trimmed);
  if (!explicitZone) {
    const isoLike =
      /^(?<year>\d{4})[-/](?<month>\d{1,2})[-/](?<day>\d{1,2})[ T](?<hour>\d{1,2}):(?<minute>\d{2})(?::(?<second>\d{2}))?$/.exec(
        trimmed,
      );
    const mexicanLike =
      /^(?<day>\d{1,2})\/(?<month>\d{1,2})\/(?<year>\d{4})[ ,]+(?<hour>\d{1,2}):(?<minute>\d{2})(?::(?<second>\d{2}))?$/.exec(
        trimmed,
      );
    const match = isoLike ?? mexicanLike;
    if (match?.groups) {
      return zonedLocalToIso(
        {
          year: Number(match.groups.year),
          month: Number(match.groups.month),
          day: Number(match.groups.day),
          hour: Number(match.groups.hour),
          minute: Number(match.groups.minute),
          second: Number(match.groups.second ?? 0),
        },
        timeZone,
      );
    }
  }
  const parsed = Date.parse(trimmed);
  return Number.isNaN(parsed) ? null : new Date(parsed).toISOString();
}

export function timestampForFilename(date = new Date()): string {
  return date
    .toISOString()
    .replaceAll(':', '-')
    .replace(/\.\d{3}Z$/, 'Z');
}
