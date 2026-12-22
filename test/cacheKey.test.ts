import { describe, expect, it } from 'vitest';
import {
	buildCacheDisplayName,
	computeCacheFingerprint,
	extractFingerprintFromDisplayName,
} from '../nodes/LmChatGoogleVertexAutoCache/cache/cacheKey';

describe('Cache key & fingerprint generator', () => {
	const baseInput = {
		projectId: 'proj-1',
		region: 'global',
		modelName: 'gemini-3.5-flash-lite',
		cacheVersionKey: 'v1',
		systemInstruction: { parts: [{ text: 'You are a helpful agent.' }] },
		normalizedTools: [{ functionDeclarations: [{ name: 'get_weather', description: 'Weather' }] }],
		toolConfig: { functionCallingConfig: { mode: 'AUTO' } },
	};

	it('produces a stable 16-char SHA-256 hex fingerprint regardless of key order', () => {
		const fp1 = computeCacheFingerprint(baseInput);
		const fp2 = computeCacheFingerprint({
			...baseInput,
			toolConfig: { functionCallingConfig: { mode: 'AUTO' } },
			systemInstruction: { parts: [{ text: 'You are a helpful agent.' }] },
		});

		expect(fp1).toMatch(/^[0-9a-f]{16}$/);
		expect(fp1).toBe(fp2);
	});

	it('invalidates fingerprint when prompt, model, region, tools, or versionKey change', () => {
		const baseFp = computeCacheFingerprint(baseInput);

		expect(computeCacheFingerprint({ ...baseInput, modelName: 'gemini-2.5-flash' })).not.toBe(
			baseFp,
		);
		expect(computeCacheFingerprint({ ...baseInput, region: 'us-central1' })).not.toBe(baseFp);
		expect(computeCacheFingerprint({ ...baseInput, cacheVersionKey: 'v2' })).not.toBe(baseFp);
		expect(
			computeCacheFingerprint({
				...baseInput,
				systemInstruction: { parts: [{ text: 'Different prompt' }] },
			}),
		).not.toBe(baseFp);
		expect(
			computeCacheFingerprint({
				...baseInput,
				normalizedTools: [{ functionDeclarations: [{ name: 'other_tool', description: 'Other' }] }],
			}),
		).not.toBe(baseFp);
	});

	it('enforces 128-char displayName limit and extracts fingerprint cleanly', () => {
		const fp = computeCacheFingerprint(baseInput);
		const longLabel = 'a'.repeat(200);
		const displayName = buildCacheDisplayName(longLabel, fp);

		expect(displayName.length).toBeLessThanOrEqual(128);
		expect(displayName.endsWith(`[${fp}]`)).toBe(true);
		expect(extractFingerprintFromDisplayName(displayName)).toBe(fp);
	});
});