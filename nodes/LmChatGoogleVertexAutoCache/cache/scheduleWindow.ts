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