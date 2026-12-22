import { describe, expect, it } from 'vitest';
import {
	buildCachedContentResourceUrl,
	buildCachedContentsUrl,
	buildGenerateContentUrl,
	buildVertexBaseUrl,
	buildVertexHost,
} from '../nodes/LmChatGoogleVertexAutoCache/vertex/endpoint';

describe('Vertex endpoint builder', () => {
	it('uses aiplatform.googleapis.com without global- prefix when region is global', () => {
		expect(buildVertexHost('global')).toBe('aiplatform.googleapis.com');
		expect(buildVertexBaseUrl('my-proj-123', 'global')).toBe(
			'https://aiplatform.googleapis.com/v1/projects/my-proj-123/locations/global',
		);
		expect(buildGenerateContentUrl('my-proj-123', 'global', 'gemini-3.5-flash-lite')).toBe(
			'https://aiplatform.googleapis.com/v1/projects/my-proj-123/locations/global/publishers/google/models/gemini-3.5-flash-lite:generateContent',
		);
		expect(buildCachedContentsUrl('my-proj-123', 'global')).toBe(
			'https://aiplatform.googleapis.com/v1/projects/my-proj-123/locations/global/cachedContents',
		);
	});

	it('uses {region}-aiplatform.googleapis.com for regional locations', () => {
		expect(buildVertexHost('us-central1')).toBe('us-central1-aiplatform.googleapis.com');
		expect(buildVertexBaseUrl('my-proj-123', 'europe-west1')).toBe(
			'https://europe-west1-aiplatform.googleapis.com/v1/projects/my-proj-123/locations/europe-west1',
		);
		expect(
			buildCachedContentResourceUrl(
				'asia-southeast1',
				'projects/my-proj/locations/asia-southeast1/cachedContents/999',
			),
		).toBe(
			'https://asia-southeast1-aiplatform.googleapis.com/v1/projects/my-proj/locations/asia-southeast1/cachedContents/999',
		);
	});

	it('throws on empty required parameters', () => {
		expect(() => buildVertexBaseUrl('  ', 'global')).toThrow();
		expect(() => buildVertexBaseUrl('my-proj', '')).toThrow();
	});
});