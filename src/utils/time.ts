export function nowIso(): string {
  return new Date().toISOString();
}

interface LocalDateTimeParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

function partsAsUtcTimestamp(parts: LocalDateTimeParts): number {
  const date = new Date(0);
  date.setUTCFullYear(parts.year, parts.month - 1, parts.day);
  date.setUTCHours(parts.hour, parts.minute, parts.second, 0);
  return date.getTime();
}

function isValidLocalDateTime(parts: LocalDateTimeParts): boolean {
  const date = new Date(partsAsUtcTimestamp(parts));
  return (
    date.getUTCFullYear() === parts.year &&
    date.getUTCMonth() === parts.month - 1 &&
    date.getUTCDate() === parts.day &&
    date.getUTCHours() === parts.hour &&
    date.getUTCMinutes() === parts.minute &&
    date.getUTCSeconds() === parts.second
  );
}

function zonedLocalToIso(parts: LocalDateTimeParts, timeZone: string): string | null {
  try {
    if (!isValidLocalDateTime(parts)) return null;
    const desired = partsAsUtcTimestamp(parts);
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
    const partsAt = (timestamp: number): LocalDateTimeParts | null => {
      const formatted = Object.fromEntries(
        formatter
          .formatToParts(new Date(timestamp))
          .filter(({ type }) => type !== 'literal')
          .map(({ type, value: partValue }) => [type, Number(partValue)]),
      );
      const result = {
        year: formatted.year,
        month: formatted.month,
        day: formatted.day,
        hour: formatted.hour,
        minute: formatted.minute,
        second: formatted.second,
      };
      return Object.values(result).every((value) => value !== undefined)
        ? (result as LocalDateTimeParts)
        : null;
    };
    let guess = desired;
    for (let iteration = 0; iteration < 3; iteration += 1) {
      const shownParts = partsAt(guess);
      if (!shownParts) return null;
      const shown = partsAsUtcTimestamp(shownParts);
      guess += desired - shown;
    }
    const resolved = partsAt(guess);
    if (
      !resolved ||
      Object.keys(parts).some(
        (key) =>
          resolved[key as keyof LocalDateTimeParts] !== parts[key as keyof LocalDateTimeParts],
      )
    ) {
      return null;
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
      const parts = {
        year: Number(match.groups.year),
        month: Number(match.groups.month),
        day: Number(match.groups.day),
        hour: Number(match.groups.hour),
        minute: Number(match.groups.minute),
        second: Number(match.groups.second ?? 0),
      };
      return zonedLocalToIso(parts, timeZone);
    }
  }
  const calendarPrefix =
    /^(?<year>\d{4})-(?<month>\d{2})-(?<day>\d{2})(?:[ T](?<hour>\d{2}):(?<minute>\d{2})(?::(?<second>\d{2}))?)?/.exec(
      trimmed,
    );
  if (
    calendarPrefix?.groups &&
    !isValidLocalDateTime({
      year: Number(calendarPrefix.groups.year),
      month: Number(calendarPrefix.groups.month),
      day: Number(calendarPrefix.groups.day),
      hour: Number(calendarPrefix.groups.hour ?? 0),
      minute: Number(calendarPrefix.groups.minute ?? 0),
      second: Number(calendarPrefix.groups.second ?? 0),
    })
  ) {
    return null;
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
