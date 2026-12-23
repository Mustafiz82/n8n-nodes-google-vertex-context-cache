import { describe, expect, it } from 'vitest';
import {
	ALL_WEEKDAYS,
	isWithinScheduleWindow,
	parse12HourDateTimeInTimezone,
	parseDateTimeInTimezone,
} from '../nodes/LmChatGoogleVertexAutoCache/cache/scheduleWindow';

describe('Schedule window evaluator', () => {
	it('evaluates same-day windows accurately', () => {
		const config = {
			timezone: 'UTC',
			startTime: '09:00',
			endTime: '17:00',
			activeDays: [...ALL_WEEKDAYS],
		};

		expect(isWithinScheduleWindow(config, new Date('2026-06-15T08:59:00Z'))).toBe(false);
		expect(isWithinScheduleWindow(config, new Date('2026-06-15T09:00:00Z'))).toBe(true);
		expect(isWithinScheduleWindow(config, new Date('2026-06-15T16:59:00Z'))).toBe(true);
		expect(isWithinScheduleWindow(config, new Date('2026-06-15T17:00:00Z'))).toBe(false);
	});

	it('supports overnight wrap-around windows when start > end', () => {
		const config = {
			timezone: 'UTC',
			startTime: '22:00',	
			endTime: '06:00',
			activeDays: [...ALL_WEEKDAYS],
		};

		expect(isWithinScheduleWindow(config, new Date('2026-06-15T21:59:00Z'))).toBe(false);
		expect(isWithinScheduleWindow(config, new Date('2026-06-15T22:00:00Z'))).toBe(true);
		expect(isWithinScheduleWindow(config, new Date('2026-06-16T00:30:00Z'))).toBe(true);
		expect(isWithinScheduleWindow(config, new Date('2026-06-16T05:59:00Z'))).toBe(true);
		expect(isWithinScheduleWindow(config, new Date('2026-06-16T06:00:00Z'))).toBe(false);
	});

	it('handles non-DST (Asia/Dhaka) and DST (America/New_York) timezones', () => {
		// Asia/Dhaka is UTC+6 year-round -> 03:30Z == 09:30 Dhaka
		const dhakaConfig = {
			timezone: 'Asia/Dhaka',
			startTime: '09:00',
			endTime: '10:00',
			activeDays: [...ALL_WEEKDAYS],
		};
		expect(isWithinScheduleWindow(dhakaConfig, new Date('2026-06-15T03:30:00Z'))).toBe(true);
		expect(isWithinScheduleWindow(dhakaConfig, new Date('2026-06-15T04:30:00Z'))).toBe(false);

		// America/New_York: EDT (UTC-4) in July, EST (UTC-5) in January
		const nyConfig = {
			timezone: 'America/New_York',
			startTime: '09:00',
			endTime: '10:00',
			activeDays: [...ALL_WEEKDAYS],
		};
		// 13:30Z in July = 09:30 EDT (active); 13:30Z in Jan = 08:30 EST (inactive)
		expect(isWithinScheduleWindow(nyConfig, new Date('2026-07-15T13:30:00Z'))).toBe(true);
		expect(isWithinScheduleWindow(nyConfig, new Date('2026-01-15T13:30:00Z'))).toBe(false);
	});

	it('filters by activeDays', () => {
		// 2026-06-15 is Monday; 2026-06-14 is Sunday
		const config = {
			timezone: 'UTC',
			startTime: '09:00',
			endTime: '17:00',
			activeDays: ['Mon', 'Wed', 'Fri'] as const,
		};

		expect(
			isWithinScheduleWindow(
				{ ...config, activeDays: [...config.activeDays] },
				new Date('2026-06-15T12:00:00Z'),
			),
		).toBe(true);
		expect(
			isWithinScheduleWindow(
				{ ...config, activeDays: [...config.activeDays] },
				new Date('2026-06-14T12:00:00Z'),
			),
		).toBe(false);
	});
	it('parses wall-clock dateTime in IANA timezone and explicit ISO offsets accurately', () => {
		// 2026-12-22 17:45:00 Asia/Kolkata (UTC+5:30) == 12:15:00Z
		expect(parseDateTimeInTimezone('2026-12-22T17:45:00', 'Asia/Kolkata')).toBe(
			Date.parse('2026-12-22T12:15:00Z'),
		);
		// Explicit offset passes straight through
		expect(parseDateTimeInTimezone('2026-12-22T17:45:00+05:30', 'UTC')).toBe(
			Date.parse('2026-12-22T12:15:00Z'),
		);
		expect(() => parseDateTimeInTimezone('2026-02-30T10:00:00', 'UTC')).toThrow();
	});
	it('supports 12-hour AM/PM format for both schedule windows and activeUntil', () => {
		const amPmSchedule = {
			timezone: 'Asia/Dhaka',
			startTime: '06:30 PM',
			endTime: '07:00 PM',
			activeDays: [...ALL_WEEKDAYS],
		};

		// 12:45Z == 06:45 PM Asia/Dhaka (UTC+6)
		expect(isWithinScheduleWindow(amPmSchedule, new Date('2026-12-22T12:45:00Z'))).toBe(true);
		expect(isWithinScheduleWindow(amPmSchedule, new Date('2026-12-22T13:05:00Z'))).toBe(false);

		// Overnight 12h AM/PM (10:00 PM -> 06:00 AM)
		const overnightAmPm = {
			timezone: 'UTC',
			startTime: '10:00 PM',
			endTime: '06:00 AM',
			activeDays: [...ALL_WEEKDAYS],
		};
		expect(isWithinScheduleWindow(overnightAmPm, new Date('2026-12-22T23:30:00Z'))).toBe(true);
		expect(isWithinScheduleWindow(overnightAmPm, new Date('2026-12-23T05:30:00Z'))).toBe(true);
		expect(isWithinScheduleWindow(overnightAmPm, new Date('2026-12-23T06:30:00Z'))).toBe(false);

		// activeUntil 12h AM/PM in Asia/Dhaka (06:50 PM == 12:50:00Z)
		// 12-hour split UI fields (End Date + Hour 1-12 + Minute 0-59 + AM/PM)
		expect(parse12HourDateTimeInTimezone('2026-12-23', 3, 15, 'PM', 'Asia/Dhaka')).toBe(
			Date.parse('2026-12-23T09:15:00Z'),
		);
		expect(parse12HourDateTimeInTimezone('2026-12-23', 12, 0, 'AM', 'Asia/Dhaka')).toBe(
			Date.parse('2026-12-22T18:00:00Z'),
		);
		expect(parse12HourDateTimeInTimezone('2026-12-23', 12, 30, 'PM', 'Asia/Dhaka')).toBe(
			Date.parse('2026-12-23T06:30:00Z'),
		);
		expect(() =>
			parse12HourDateTimeInTimezone('2026-02-30', 3, 15, 'PM', 'Asia/Dhaka'),
		).toThrow();
		expect(() =>
			parse12HourDateTimeInTimezone('2026-12-23', 13, 0, 'PM', 'Asia/Dhaka'),
		).toThrow();
	});
});