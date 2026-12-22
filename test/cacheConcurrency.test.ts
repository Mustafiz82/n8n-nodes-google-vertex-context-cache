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
});