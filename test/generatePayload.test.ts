import { describe, expect, it } from 'vitest';
import { buildGenerateContentPayload } from '../nodes/LmChatGoogleVertexAutoCache/vertex/vertexRestClient';

describe(':generateContent payload builder', () => {
	const systemInstruction = { parts: [{ text: 'Large static prompt' }] };
	const tools = [{ functionDeclarations: [{ name: 'search_docs', description: 'Search' }] }];
	const toolConfig = { functionCallingConfig: { mode: 'AUTO' as const } };
	const contents = [{ role: 'user' as const, parts: [{ text: 'Hello' }] }];

	it('omits systemInstruction, tools, toolConfig, and responseMimeType when cachedContent is active', () => {
		const payload = buildGenerateContentPayload({
			cachedContent: 'projects/p/locations/global/cachedContents/123',
			systemInstruction,
			tools,
			toolConfig,
			hasAttachedTools: true,
			contents,
			generationConfig: {
				temperature: 0.2,
				responseMimeType: 'application/json',
				responseSchema: { type: 'OBJECT' },
				thinkingConfig: { thinkingLevel: 'MINIMAL' },
			},
		});

		expect(payload.cachedContent).toBe('projects/p/locations/global/cachedContents/123');
		expect('systemInstruction' in payload).toBe(false);
		expect('tools' in payload).toBe(false);
		expect('toolConfig' in payload).toBe(false);
		expect(payload.generationConfig).toEqual({
			temperature: 0.2,
			thinkingConfig: { thinkingLevel: 'MINIMAL' },
		});
	});

	it('includes systemInstruction, tools, and toolConfig when uncached, while still stripping responseMimeType if tools exist', () => {
		const payload = buildGenerateContentPayload({
			systemInstruction,
			tools,
			toolConfig,
			contents,
			generationConfig: {
				temperature: 0.5,
				responseMimeType: 'application/json',
			},
		});

		expect('cachedContent' in payload).toBe(false);
		expect(payload.systemInstruction).toEqual(systemInstruction);
		expect(payload.tools).toEqual(tools);
		expect(payload.toolConfig).toEqual(toolConfig);
		expect(payload.generationConfig).toEqual({ temperature: 0.5 });
	});

	it('keeps responseMimeType when no tools are attached', () => {
		const payload = buildGenerateContentPayload({
			systemInstruction,
			contents,
			generationConfig: {
				responseMimeType: 'application/json',
			},
		});

		expect(payload.generationConfig).toEqual({ responseMimeType: 'application/json' });
	});
});