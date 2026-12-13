export const DATE_FORMAT = "dd.MM.yyyy"
export const TIME_FORMAT = "HH:mm"
// Date-only wire format: the backend normalizes it to Moscow midnight.
export const API_DATE_FORMAT = "yyyy-MM-dd"
export const DATE_TIME_FORMAT = "dd.MM.yyyy HH:mm"
export const DATE_SHORT_FORMAT = "dd.MM HH:mm"

/** A `YYYY-MM-DD` wire value (the only date-only shape the API sends). */
export const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/

export const DATE_PARSE_FORMATS = [
  "dd.MM.yyyy HH:mm",
  "dd.MM.yyyy",
  "dd/MM/yyyy HH:mm",
  "dd/MM/yyyy",
  "yyyy-MM-dd HH:mm",
  "yyyy-MM-dd",
]
