import { beforeEach, describe, expect, it, vi } from 'vitest';
import { clearExplicitCacheMemory } from '../nodes/LmChatGoogleVertexAutoCache/cache/cacheLifecycle';
import { generateContentWithAutoCache } from '../nodes/LmChatGoogleVertexAutoCache/vertex/vertexRestClient';

describe('404 expired-cache auto-heal & graceful fallback', () => {
	beforeEach(() => {
		clearExplicitCacheMemory();
	});

	it('evicts stale cache, recreates once, and retries :generateContent on 404', async () => {
		let cacheCounter = 0;
		let generateCalls = 0;

		const mockFetch = vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
			if (init?.method === 'GET' && url.includes('/cachedContents')) {
				return {
					ok: true,
					status: 200,
					statusText: 'OK',
					text: async () => JSON.stringify({ cachedContents: [] }),
				};
			}

			if (init?.method === 'POST' && url.endsWith('/cachedContents')) {
				cacheCounter += 1;
				const body = JSON.parse(init.body || '{}') as { displayName: string };
				return {
					ok: true,
					status: 200,
					statusText: 'OK',
					text: async () =>
						JSON.stringify({
							name: `projects/proj/locations/global/cachedContents/c-${cacheCounter}`,
							model: 'projects/proj/locations/global/publishers/google/models/gemini-3.5-flash-lite',
							displayName: body.displayName,
							expireTime: '2026-12-22T15:00:00.000Z',
						}),
				};
			}

			if (init?.method === 'POST' && url.endsWith(':generateContent')) {
				generateCalls += 1;
				const body = JSON.parse(init.body || '{}') as { cachedContent?: string };
				if (generateCalls === 1) {
					expect(body.cachedContent).toContain('/c-1');
					return {
						ok: false,
						status: 404,
						statusText: 'Not Found',
						text: async () => JSON.stringify({ error: { message: 'CachedContent not found' } }),
					};
				}

				expect(body.cachedContent).toContain('/c-2');
				return {
					ok: true,
					status: 200,
					statusText: 'OK',
					text: async () =>
						JSON.stringify({
							candidates: [{ content: { role: 'model', parts: [{ text: 'Healed OK' }] } }],
							usageMetadata: { promptTokenCount: 100, cachedContentTokenCount: 80, totalTokenCount: 110 },
						}),
				};
			}

			throw new Error(`Unexpected fetch: ${init?.method} ${url}`);
		});

		const result = await generateContentWithAutoCache({
			accessToken: 'tok',
			projectId: 'proj',
			region: 'global',
			modelName: 'gemini-3.5-flash-lite',
			cachingMode: 'always',
			ttlSeconds: 3600,
			minRemainingSeconds: 300,
			fallbackToUncached: true,
			systemInstruction: { parts: [{ text: 'Large prompt' }] },
			contents: [{ role: 'user', parts: [{ text: 'Hi' }] }],
			nowMs: Date.parse('2026-12-22T13:00:00.000Z'),
			fetchFn: mockFetch,
		});

		expect(generateCalls).toBe(2);
		expect(cacheCounter).toBe(2);
		expect(result.cacheStatus).toBe('healed_recreated');
		expect(result.response.candidates?.[0].content?.parts?.[0].text).toBe('Healed OK');
	});

	it('falls back to uncached when below minimum tokens and fallbackToUncached is true', async () => {
		const warnings: string[] = [];

		const mockFetch = vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
			if (init?.method === 'GET' && url.includes('/cachedContents')) {
				return {
					ok: true,
					status: 200,
					statusText: 'OK',
					text: async () => JSON.stringify({ cachedContents: [] }),
				};
			}

			if (init?.method === 'POST' && url.endsWith('/cachedContents')) {
				return {
					ok: false,
					status: 400,
					statusText: 'Bad Request',
					text: async () =>
						JSON.stringify({
							error: { message: 'CachedContent total_token_count 120 is below minimum 2048.' },
						}),
				};
			}

			if (init?.method === 'POST' && url.endsWith(':generateContent')) {
				const body = JSON.parse(init.body || '{}') as Record<string, unknown>;
				expect('cachedContent' in body).toBe(false);
				expect(body.systemInstruction).toEqual({ parts: [{ text: 'Short prompt' }] });
				return {
					ok: true,
					status: 200,
					statusText: 'OK',
					text: async () =>
						JSON.stringify({
							candidates: [{ content: { role: 'model', parts: [{ text: 'Uncached OK' }] } }],
						}),
				};
			}

			throw new Error(`Unexpected fetch: ${init?.method} ${url}`);
		});

		const result = await generateContentWithAutoCache({
			accessToken: 'tok',
			projectId: 'proj',
			region: 'global',
			modelName: 'gemini-3.5-flash-lite',
			cachingMode: 'always',
			ttlSeconds: 3600,
			minRemainingSeconds: 300,
			fallbackToUncached: true,
			systemInstruction: { parts: [{ text: 'Short prompt' }] },
			contents: [{ role: 'user', parts: [{ text: 'Hi' }] }],
			nowMs: Date.parse('2026-12-22T13:00:00.000Z'),
			fetchFn: mockFetch,
			onWarning: (msg) => warnings.push(msg),
		});

		expect(result.cacheStatus).toBe('fallback_uncached');
		expect(result.usedCachedContent).toBeUndefined();
		expect(warnings.length).toBe(1);
		expect(result.response.candidates?.[0].content?.parts?.[0].text).toBe('Uncached OK');
	});
});