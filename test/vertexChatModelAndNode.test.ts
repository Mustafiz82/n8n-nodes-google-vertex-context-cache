import { generateKeyPairSync } from 'crypto';
import { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { AIMessage, HumanMessage, SystemMessage } from '@langchain/core/messages';
import { NodeConnectionTypes, NodeOperationError, type ISupplyDataFunctions } from 'n8n-workflow';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GoogleVertexAutoCacheApi } from '../credentials/GoogleVertexAutoCacheApi.credentials';
import { clearAccessTokenCache } from '../nodes/LmChatGoogleVertexAutoCache/auth/googleServiceAccountAuth';
import { clearExplicitCacheMemory } from '../nodes/LmChatGoogleVertexAutoCache/cache/cacheLifecycle';
import { createVertexAutoCacheChatModel } from '../nodes/LmChatGoogleVertexAutoCache/langchain/VertexAutoCacheChatModel';
import { LmChatGoogleVertexAutoCache } from '../nodes/LmChatGoogleVertexAutoCache/LmChatGoogleVertexAutoCache.node';

describe('VertexAutoCacheChatModel & n8n sub-node', () => {
	const { privateKey } = generateKeyPairSync('rsa', {
		modulusLength: 2048,
		privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
		publicKeyEncoding: { type: 'spki', format: 'pem' },
	});

	beforeEach(() => {
		clearAccessTokenCache();
		clearExplicitCacheMemory();
	});

	it('bindTools returns a new BaseChatModel instance and _generate exposes cachedContentTokenCount', async () => {
		const mockFetch = vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
			if (url === 'https://oauth2.googleapis.com/token') {
				return {
					ok: true,
					status: 200,
					statusText: 'OK',
					text: async () => JSON.stringify({ access_token: 'oauth-tok', expires_in: 3600 }),
				};
			}
			if (init?.method === 'GET' && url.includes('/cachedContents')) {
				return {
					ok: true,
					status: 200,
					statusText: 'OK',
					text: async () => JSON.stringify({ cachedContents: [] }),
				};
			}
			if (init?.method === 'POST' && url.endsWith('/cachedContents')) {
				const body = JSON.parse(init.body || '{}') as { displayName: string };
				return {
					ok: true,
					status: 200,
					statusText: 'OK',
					text: async () =>
						JSON.stringify({
							name: 'projects/p1/locations/global/cachedContents/cache-xyz',
							model: 'projects/p1/locations/global/publishers/google/models/gemini-3.5-flash-lite',
							displayName: body.displayName,
							expireTime: '2099-01-01T00:00:00.000Z',
						}),
				};
			}
			if (init?.method === 'POST' && url.endsWith(':generateContent')) {
				const body = JSON.parse(init.body || '{}') as Record<string, unknown>;
				expect(body.cachedContent).toBe('projects/p1/locations/global/cachedContents/cache-xyz');
				expect('systemInstruction' in body).toBe(false);
				expect('tools' in body).toBe(false);

				return {
					ok: true,
					status: 200,
					statusText: 'OK',
					text: async () =>
						JSON.stringify({
							candidates: [
								{
									finishReason: 'STOP',
									content: {
										role: 'model',
										parts: [
											{
												functionCall: { name: 'lookup_order', args: { id: '42' } },
												thoughtSignature: 'sig-123',
											},
										],
									},
								},
							],
							usageMetadata: {
								promptTokenCount: 4200,
								cachedContentTokenCount: 4000,
								candidatesTokenCount: 25,
								totalTokenCount: 4225,
							},
						}),
				};
			}
			throw new Error(`Unexpected fetch: ${init?.method} ${url}`);
		});

		const baseModel = await createVertexAutoCacheChatModel({
			credentials: { email: 'bot@p1.iam.gserviceaccount.com', privateKey },
			projectId: 'p1',
			region: 'global',
			modelName: 'gemini-3.5-flash-lite',
			cachingMode: 'always',
			ttlSeconds: 3600,
			minRemainingSeconds: 300,
			fallbackToUncached: true,
			fetchFn: mockFetch,
		});

		expect(baseModel instanceof BaseChatModel).toBe(true);
		expect(baseModel._llmType()).toBe('google_vertex_auto_cache');

		const boundModel = baseModel.bindTools([
			{
				name: 'lookup_order',
				description: 'Lookup an order',
				schema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
			},
		]);

		expect(boundModel).not.toBe(baseModel);
		expect(boundModel instanceof BaseChatModel).toBe(true);

		const result = await boundModel.generate([
			[new SystemMessage('You are an order assistant.'), new HumanMessage('Check order 42')],
		]);

		const tokenUsage = result.llmOutput?.tokenUsage as Record<string, number> | undefined;
		expect(tokenUsage?.cachedContentTokenCount).toBe(4000);

		const aiMsg = (result.generations[0][0] as unknown as { message: AIMessage }).message;
		expect(aiMsg.tool_calls?.[0]).toMatchObject({
			name: 'lookup_order',
			args: { id: '42' },
		});
	});

	it('node supplyData returns a BaseChatModel and validates required inputs', async () => {
		const cred = new GoogleVertexAutoCacheApi();
		expect(cred.name).toBe('googleVertexAutoCacheApi');
		expect(cred.test?.request?.baseURL).toBe('https://www.googleapis.com');

		const node = new LmChatGoogleVertexAutoCache();
		expect(node.description.inputs).toEqual([]);
		expect(node.description.outputs).toEqual([NodeConnectionTypes.AiLanguageModel]);

		const modelProp = node.description.properties.find((p) => p.name === 'modelName');
		expect(modelProp?.type).toBe('string');
		expect(modelProp?.default).toBe('gemini-3.5-flash-lite');

		const params: Record<string, unknown> = {
			projectId: 'my-gcp-project',
			region: 'global',
			modelName: 'gemini-3.5-flash-lite',
			cachingMode: 'scheduled',
			ttlSeconds: 3600,
			minRemainingSeconds: 300,
			timezone: 'Asia/Dhaka',
			startTime: '09:00',
			endTime: '23:00',
			activeDays: ['Mon', 'Tue'],
			options: { temperature: 0.3, fallbackToUncached: true },
		};

		const mockContext = {
			getCredentials: vi.fn(async () => ({
				email: 'bot@proj.iam.gserviceaccount.com',
				privateKey,
			})),
			getNodeParameter: vi.fn((name: string, _idx: number, fallback?: unknown) =>
				name in params ? params[name] : fallback,
			),
			getNode: vi.fn(() => ({ name: 'Google Vertex Chat Model (Auto Cache)' })),
			logger: { warn: vi.fn() },
		} as unknown as ISupplyDataFunctions;

		const supplied = await node.supplyData.call(mockContext, 0);
		const model = supplied.response as BaseChatModel;
		expect(model instanceof BaseChatModel).toBe(true);
		expect(model._llmType()).toBe('google_vertex_auto_cache');

		params.cachingMode = 'until';
		params.untilDate = '2026-12-24';
		params.untilHour = 6;
		params.untilMinute = 30;
		params.untilAmPm = 'PM';
		const untilSupplied = await node.supplyData.call(mockContext, 0);
		expect((untilSupplied.response as BaseChatModel)._llmType()).toBe('google_vertex_auto_cache');

		params.cachingMode = 'scheduled';
		params.startTime = '99:99';
		await expect(node.supplyData.call(mockContext, 0)).rejects.toThrow(NodeOperationError);
	});
});