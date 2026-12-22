import { describe, expect, it, vi } from 'vitest';
import {
	CUSTOM_MODEL_OPTION,
	DOCUMENTED_EXPLICIT_CACHE_MODELS,
	isEligibleTextGeminiModel,
	listAvailableModels,
} from '../nodes/LmChatGoogleVertexAutoCache/vertex/models';

describe('Vertex model selector', () => {
	it('filters out embedding, image, video, TTS, live, and audio models', () => {
		expect(isEligibleTextGeminiModel('gemini-3.5-flash-lite')).toBe(true);
		expect(isEligibleTextGeminiModel('gemini-2.5-pro')).toBe(true);
		expect(isEligibleTextGeminiModel('text-embedding-005')).toBe(false);
		expect(isEligibleTextGeminiModel('gemini-embedding-001')).toBe(false);
		expect(isEligibleTextGeminiModel('gemini-2.5-flash-native-audio-preview')).toBe(false);
		expect(isEligibleTextGeminiModel('gemini-live-2.5-flash')).toBe(false);
		expect(isEligibleTextGeminiModel('imagen-3.0-generate-002')).toBe(false);
	});

	it('returns curated models plus custom option when no project/token is supplied', async () => {
		const models = await listAvailableModels({ cachingMode: 'always' });
		expect(models.slice(0, DOCUMENTED_EXPLICIT_CACHE_MODELS.length)).toEqual([
			...DOCUMENTED_EXPLICIT_CACHE_MODELS,
		]);
		expect(models[models.length - 1]).toEqual(CUSTOM_MODEL_OPTION);
	});

	it('merges live v1beta1 text gemini models without duplicates', async () => {
		const mockFetch = vi.fn(async () => ({
			ok: true,
			status: 200,
			statusText: 'OK',
			text: async () =>
				JSON.stringify({
					publisherModels: [
						{ name: 'publishers/google/models/gemini-3.5-flash-lite' },
						{ name: 'publishers/google/models/gemini-4.0-flash-exp' },
						{ name: 'publishers/google/models/gemini-embedding-001' },
					],
				}),
		}));

		const models = await listAvailableModels({
			accessToken: 'tok',
			projectId: 'proj',
			region: 'global',
			cachingMode: 'always',
			fetchFn: mockFetch,
		});

		const values = models.map((m) => m.value);
		expect(values).toContain('gemini-4.0-flash-exp');
		expect(values).not.toContain('gemini-embedding-001');
		expect(values.filter((v) => v === 'gemini-3.5-flash-lite')).toHaveLength(1);
		expect(values[values.length - 1]).toBe('__custom__');
	});
});