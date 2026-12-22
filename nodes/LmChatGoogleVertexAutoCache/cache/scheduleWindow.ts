export type Weekday = 'Mon' | 'Tue' | 'Wed' | 'Thu' | 'Fri' | 'Sat' | 'Sun';

export const ALL_WEEKDAYS: readonly Weekday[] = [
	'Mon',
	'Tue',
	'Wed',
	'Thu',
	'Fri',
	'Sat',
	'Sun',
];

export interface ScheduleWindowConfig {
	timezone: string;
	startTime: string;
	endTime: string;
	activeDays: Weekday[];
}

export interface TimePartsInTimezone {
	weekday: Weekday;
	minutesSinceMidnight: number;
	formattedTime: string;
}

const VALID_WEEKDAYS = new Set<string>(ALL_WEEKDAYS);

export function parseTimeToMinutes(timeStr: string, fieldName = 'time'): number {
	const trimmed = timeStr.trim();
	const match = /^(\d{2}):(\d{2})$/.exec(trimmed);
	if (!match) {
		throw new Error(`Invalid ${fieldName} "${timeStr}". Expected 24-hour HH:MM format.`);
	}
	const hours = Number(match[1]);
	const minutes = Number(match[2]);
	if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) {
		throw new Error(`Invalid ${fieldName} "${timeStr}". Hours must be 00-23 and minutes 00-59.`);
	}
	return hours * 60 + minutes;
}

function tryCreateTimezoneFormatter(tz: string): Intl.DateTimeFormat | null {
	try {
		return new Intl.DateTimeFormat('en-US', {
			timeZone: tz,
			weekday: 'short',
			hour: '2-digit',
			minute: '2-digit',
			hourCycle: 'h23',
		});
	} catch {
		return null;
	}
}

function tryCreateDateTimeFormatter(tz: string): Intl.DateTimeFormat | null {
	try {
		return new Intl.DateTimeFormat('en-US', {
			timeZone: tz,
			year: 'numeric',
			month: '2-digit',
			day: '2-digit',
			hour: '2-digit',
			minute: '2-digit',
			second: '2-digit',
			hourCycle: 'h23',
		});
	} catch {
		return null;
	}
}

function getTimezoneOffsetMs(utcMs: number, tz: string, formatter: Intl.DateTimeFormat): number {
	const parts = formatter.formatToParts(new Date(utcMs));
	let year = 0;
	let month = 0;
	let day = 0;
	let hour = 0;
	let minute = 0;
	let second = 0;

	for (const part of parts) {
		if (part.type === 'year') year = Number(part.value);
		if (part.type === 'month') month = Number(part.value);
		if (part.type === 'day') day = Number(part.value);
		if (part.type === 'hour') hour = Number(part.value) % 24;
		if (part.type === 'minute') minute = Number(part.value);
		if (part.type === 'second') second = Number(part.value);
	}

	const wallAsUtc = Date.UTC(year, month - 1, day, hour, minute, second);
	if (Number.isNaN(wallAsUtc)) {
		throw new Error(`Unable to compute timezone offset for "${tz}".`);
	}
	return wallAsUtc - utcMs;
}

export function parseDateTimeInTimezone(dateTimeStr: string, timezone: string): number {
	const trimmed = dateTimeStr.trim();
	if (!trimmed) {
		throw new Error('Cache Active Until date/time must not be empty.');
	}

	// If explicit offset or Z is present, parse directly as an exact UTC instant
	if (/(?:Z|[+-]\d{2}:?\d{2})$/i.test(trimmed)) {
		const parsed = Date.parse(trimmed);
		if (Number.isNaN(parsed)) {
			throw new Error(`Invalid Cache Active Until date/time "${dateTimeStr}".`);
		}
		return parsed;
	}

	// Otherwise interpret wall-clock YYYY-MM-DD[T ]HH:MM[:SS] in the configured IANA timezone
	const match = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(trimmed);
	if (!match) {
		throw new Error(
			`Invalid Cache Active Until "${dateTimeStr}". Expected YYYY-MM-DDTHH:MM(:SS) or ISO-8601 timestamp.`,
		);
	}

	const year = Number(match[1]);
	const month = Number(match[2]);
	const day = Number(match[3]);
	const hour = Number(match[4]);
	const minute = Number(match[5]);
	const second = match[6] ? Number(match[6]) : 0;

	const naiveUtcMs = Date.UTC(year, month - 1, day, hour, minute, second);
	const check = new Date(naiveUtcMs);
	if (
		check.getUTCFullYear() !== year ||
		check.getUTCMonth() !== month - 1 ||
		check.getUTCDate() !== day ||
		check.getUTCHours() !== hour ||
		check.getUTCMinutes() !== minute ||
		check.getUTCSeconds() !== second
	) {
		throw new Error(`Invalid calendar date/time "${dateTimeStr}".`);
	}

	const tz = timezone.trim() || 'UTC';
	const formatter = tryCreateDateTimeFormatter(tz);
	if (!formatter) {
		throw new Error(`Invalid IANA timezone "${timezone}".`);
	}

	const offset1 = getTimezoneOffsetMs(naiveUtcMs, tz, formatter);
	const guessMs = naiveUtcMs - offset1;
	const offset2 = getTimezoneOffsetMs(guessMs, tz, formatter);
	return naiveUtcMs - offset2;
}

export function getTimePartsInTimezone(date: Date, timezone: string): TimePartsInTimezone {
	const tz = timezone.trim() || 'UTC';
	const formatter = tryCreateTimezoneFormatter(tz);
	if (!formatter) {
		throw new Error(`Invalid IANA timezone "${timezone}".`);
	}

	const parts = formatter.formatToParts(date);
	let weekdayRaw = '';
	let hourRaw = '';
	let minuteRaw = '';

	for (const part of parts) {
		if (part.type === 'weekday') weekdayRaw = part.value;
		if (part.type === 'hour') hourRaw = part.value;
		if (part.type === 'minute') minuteRaw = part.value;
	}

	if (!VALID_WEEKDAYS.has(weekdayRaw)) {
		throw new Error(`Unexpected weekday "${weekdayRaw}" returned for timezone "${tz}".`);
	}

	const hour = Number(hourRaw) % 24;
	const minute = Number(minuteRaw);
	const formattedHour = String(hour).padStart(2, '0');
	const formattedMinute = String(minute).padStart(2, '0');

	return {
		weekday: weekdayRaw as Weekday,
		minutesSinceMidnight: hour * 60 + minute,
		formattedTime: `${formattedHour}:${formattedMinute}`,
	};
}

export function isWithinScheduleWindow(
	config: ScheduleWindowConfig,
	now: Date = new Date(),
): boolean {
	if (!config.activeDays || config.activeDays.length === 0) {
		return false;
	}

	const startMinutes = parseTimeToMinutes(config.startTime, 'startTime');
	const endMinutes = parseTimeToMinutes(config.endTime, 'endTime');
	const { weekday, minutesSinceMidnight } = getTimePartsInTimezone(now, config.timezone);

	if (!config.activeDays.includes(weekday)) {
		return false;
	}

	// Same-day window (e.g. 09:00 -> 17:00)
	if (startMinutes < endMinutes) {
		return minutesSinceMidnight >= startMinutes && minutesSinceMidnight < endMinutes;
	}

	// Overnight wrap-around window (e.g. 22:00 -> 06:00)
	if (startMinutes > endMinutes) {
		return minutesSinceMidnight >= startMinutes || minutesSinceMidnight < endMinutes;
	}

	// start === end (e.g. 00:00 -> 00:00): active full 24h on active days
	return true;
}