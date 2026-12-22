import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
	clearExplicitCacheMemory,
	ensureExplicitCache,
} from '../nodes/LmChatGoogleVertexAutoCache/cache/cacheLifecycle';

describe('Cache lifecycle concurrency deduplication & TTL extend', () => {
	beforeEach(() => {
		clearExplicitCacheMemory();
	});

	it('deduplicates 5 parallel requests into a single POST /cachedContents', async () => {
		let listCalls = 0;
		let postCalls = 0;
		let capturedPostBody: Record<string, unknown> | null = null;

		const mockFetch = vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
			if (init?.method === 'GET' && url.includes('/cachedContents')) {
				listCalls += 1;
				return {
					ok: true,
					status: 200,
					statusText: 'OK',
					text: async () => JSON.stringify({ cachedContents: [] }),
				};
			}

			if (init?.method === 'POST' && url.endsWith('/cachedContents')) {
				postCalls += 1;
				const body = JSON.parse(init.body || '{}') as Record<string, unknown>;
				capturedPostBody = body;
				return {
					ok: true,
					status: 200,
					statusText: 'OK',
					text: async () =>
						JSON.stringify({
							name: 'projects/proj/locations/global/cachedContents/cache-001',
							model: 'projects/proj/locations/global/publishers/google/models/gemini-3.5-flash-lite',
							displayName: body.displayName,
							expireTime: '2026-12-22T14:00:00.000Z',
						}),
				};
			}

			throw new Error(`Unexpected fetch: ${init?.method} ${url}`);
		});

		const t0 = Date.parse('2026-12-22T13:00:00.000Z');
		const baseInput = {
			accessToken: 'tok-123',
			projectId: 'proj',
			region: 'global',
			modelName: 'gemini-3.5-flash-lite',
			cachingMode: 'always' as const,
			ttlSeconds: 3600,
			minRemainingSeconds: 300,
			fallbackToUncached: true,
			systemInstruction: { parts: [{ text: 'Long system prompt...' }] },
			nowMs: t0,
			fetchFn: mockFetch,
		};

		const results = await Promise.all([
			ensureExplicitCache(baseInput),
			ensureExplicitCache(baseInput),
			ensureExplicitCache(baseInput),
			ensureExplicitCache(baseInput),
			ensureExplicitCache(baseInput),
		]);

		expect(listCalls).toBe(1);
		expect(postCalls).toBe(1);
		expect(
			results.every((r) => r.cacheName === 'projects/proj/locations/global/cachedContents/cache-001'),
		).toBe(true);

		const postContents = (capturedPostBody as Record<string, unknown> | null)?.contents;
		expect(Array.isArray(postContents)).toBe(true);
		expect((postContents as unknown[]).length).toBeGreaterThan(0);

		// Subsequent call with plenty of TTL remaining uses memory with 0 HTTP calls
		const memHit = await ensureExplicitCache({
			...baseInput,
			nowMs: t0 + 60_000,
		});
		expect(memHit.status).toBe('memory_hit');
		expect(mockFetch).toHaveBeenCalledTimes(2);
	});

	it('extends TTL via PATCH ?updateMask=ttl when remaining TTL < minRemainingSeconds', async () => {
		let patchCalls = 0;
		let patchUrl = '';
		let patchBody = '';

		const mockFetch = vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
			if (init?.method === 'GET') {
				return {
					ok: true,
					status: 200,
					statusText: 'OK',
					text: async () => JSON.stringify({ cachedContents: [] }),
				};
			}
			if (init?.method === 'POST') {
				const parsedBody = JSON.parse(init.body || '{}') as { displayName: string };
				return {
					ok: true,
					status: 200,
					statusText: 'OK',
					text: async () =>
						JSON.stringify({
							name: 'projects/proj/locations/us-central1/cachedContents/c1',
							model: 'projects/proj/locations/us-central1/publishers/google/models/gemini-2.5-flash',
							displayName: parsedBody.displayName,
							expireTime: '2026-12-22T14:00:00.000Z',
						}),
				};
			}
			if (init?.method === 'PATCH') {
				patchCalls += 1;
				patchUrl = url;
				patchBody = init.body || '';
				return {
					ok: true,
					status: 200,
					statusText: 'OK',
					text: async () =>
						JSON.stringify({
							name: 'projects/proj/locations/us-central1/cachedContents/c1',
							expireTime: '2026-12-22T14:58:00.000Z',
						}),
				};
			}
			throw new Error(`Unexpected fetch: ${init?.method} ${url}`);
		});

		const t0 = Date.parse('2026-12-22T13:00:00.000Z');
		const input = {
			accessToken: 'tok',
			projectId: 'proj',
			region: 'us-central1',
			modelName: 'gemini-2.5-flash',
			cachingMode: 'always' as const,
			ttlSeconds: 3600,
			minRemainingSeconds: 300,
			fallbackToUncached: true,
			systemInstruction: { parts: [{ text: 'Prompt' }] },
			nowMs: t0,
			fetchFn: mockFetch,
		};

		await ensureExplicitCache(input);
		// Jump to 200s before 14:00:00Z (< 300s minRemainingSeconds)
		const extended = await ensureExplicitCache({
			...input,
			nowMs: Date.parse('2026-12-22T13:56:40.000Z'),
		});

		expect(extended.status).toBe('extended');
		expect(patchCalls).toBe(1);
		expect(patchUrl).toBe(
			'https://us-central1-aiplatform.googleapis.com/v1/projects/proj/locations/us-central1/cachedContents/c1?updateMask=ttl',
		);
		expect(JSON.parse(patchBody)).toEqual({ ttl: '3600s' });
	});

	it('caches until activeUntilMs with capped TTL, no PATCH refresh, and stops permanently after expiry', async () => {
		let postBody: Record<string, unknown> | null = null;
		let patchCalls = 0;

		const mockFetch = vi.fn(async (_url: string, init?: { method?: string; body?: string }) => {
			if (init?.method === 'GET') {
				return {
					ok: true,
					status: 200,
					statusText: 'OK',
					text: async () => JSON.stringify({ cachedContents: [] }),
				};
			}
			if (init?.method === 'POST') {
				const body = JSON.parse(init.body || '{}') as Record<string, unknown>;
				postBody = body;
				return {
					ok: true,
					status: 200,
					statusText: 'OK',
					text: async () =>
						JSON.stringify({
							name: 'projects/proj/locations/global/cachedContents/until-1',
							model: 'projects/proj/locations/global/publishers/google/models/gemini-3.5-flash-lite',
							displayName: body.displayName,
							expireTime: '2026-12-22T12:12:00.000Z',
						}),
				};
			}
			if (init?.method === 'PATCH') {
				patchCalls += 1;
			}
			throw new Error(`Unexpected fetch: ${init?.method}`);
		});

		const t0 = Date.parse('2026-12-22T12:10:00.000Z');
		const activeUntilMs = Date.parse('2026-12-22T12:12:00.000Z'); // 2 minutes from t0

		const baseUntilInput = {
			accessToken: 'tok',
			projectId: 'proj',
			region: 'global',
			modelName: 'gemini-3.5-flash-lite',
			cachingMode: 'until' as const,
			ttlSeconds: 3600,
			minRemainingSeconds: 300,
			activeUntilMs,
			fallbackToUncached: true,
			systemInstruction: { parts: [{ text: 'Prompt' }] },
			fetchFn: mockFetch,
		};

		// 1. At t0 -> creates cache capped to 120s (not 3600s)
		const first = await ensureExplicitCache({ ...baseUntilInput, nowMs: t0 });
		expect(first.status).toBe('created');
		expect((postBody as Record<string, unknown> | null)?.ttl).toBe('120s');

		// 2. At t0 + 90s (30s left < 300s minRemaining) -> reuses without PATCH because expireTime covers activeUntilMs
		const second = await ensureExplicitCache({ ...baseUntilInput, nowMs: t0 + 90_000 });
		expect(second.status).toBe('memory_hit');
		expect(patchCalls).toBe(0);

		// 3. At activeUntilMs -> permanently expired (never creates/uses cache again)
		const after = await ensureExplicitCache({ ...baseUntilInput, nowMs: activeUntilMs });
		expect(after.status).toBe('until_expired');
		expect(after.cacheName).toBeUndefined();
	});
});