function formatMinutes(totalMinutes: number): string {
  const hours = Math.floor(totalMinutes / 60)
  const minutes = totalMinutes % 60
  const parts: string[] = []

  if (hours > 0) {
    parts.push(`${hours} hr`)
  }

  if (minutes > 0 || parts.length === 0) {
    parts.push(`${minutes} min`)
  }

  return parts.join(' ')
}

export function parseIsoDurationMinutes(value: string): number | null {
  const trimmed = value.trim()
  // Some publishers write zero parts in full, e.g. "P0Y0M0DT0H20M0S"
  const match =
    /^P(?:0+Y)?(?:0+M)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)(?:\.\d+)?S)?)?$/i.exec(trimmed)

  if (!match || match.slice(1).every((part) => part === undefined)) {
    return null
  }

  const [days, hours, minutes, seconds] = match.slice(1).map((part) => Number(part ?? 0))
  return days * 24 * 60 + hours * 60 + minutes + Math.round(seconds / 60)
}

export function formatRecipeTime(value: string): string {
  if (!value) return value

  const trimmed = value.trim()
  const isoMinutes = parseIsoDurationMinutes(trimmed)

  if (isoMinutes !== null) {
    return formatMinutes(isoMinutes)
  }

  return trimmed
    .replace(/\bhours?\b/gi, 'hr')
    .replace(/\bmins?\b/gi, 'min')
    .replace(/\bminutes?\b/gi, 'min')
    .replace(/\s+/g, ' ')
    .trim()
}
