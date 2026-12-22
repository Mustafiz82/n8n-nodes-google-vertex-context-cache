import { AIMessage, HumanMessage, SystemMessage, ToolMessage } from '@langchain/core/messages';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { resolveLangChainCoreAsync } from '../nodes/LmChatGoogleVertexAutoCache/langchain/langchainResolver';
import {
	mapLangChainMessagesToVertex,
	parseVertexResponseToAIMessage,
} from '../nodes/LmChatGoogleVertexAutoCache/langchain/messageMapper';
import { clearThoughtSignatureStore } from '../nodes/LmChatGoogleVertexAutoCache/langchain/thoughtSignatures';

describe('Thought signatures, parallel tool calls & message mapping', () => {
	beforeAll(async () => {
		await resolveLangChainCoreAsync();
	});

	beforeEach(() => {
		clearThoughtSignatureStore();
	});

	it('excludes thought parts and preserves parallel functionCall thoughtSignatures across round-trip', () => {
		const sanitizedToOriginal = new Map<string, string>([['My_Weather', 'My Weather']]);
		const originalToSanitized = new Map<string, string>([['My Weather', 'My_Weather']]);

		const parsed = parseVertexResponseToAIMessage(
			{
				candidates: [
					{
						finishReason: 'STOP',
						content: {
							role: 'model',
							parts: [
								{ text: 'Internal reasoning...', thought: true },
								{
									functionCall: { name: 'My_Weather', args: { city: 'Dhaka' } },
									thoughtSignature: 'sig-parallel-first',
								},
								{
									functionCall: { name: 'get_time', args: { tz: 'Asia/Dhaka' } },
								},
							],
						},
					},
				],
				usageMetadata: {
					promptTokenCount: 5000,
					cachedContentTokenCount: 4500,
					candidatesTokenCount: 40,
					totalTokenCount: 5040,
				},
			},
			sanitizedToOriginal,
		);

		// Thought text must be excluded from AIMessage.content
		expect(parsed.message.content).toBe('');
		expect(parsed.usageMetadata.cachedContentTokenCount).toBe(4500);
		expect(parsed.message.tool_calls).toHaveLength(2);
		expect(parsed.message.tool_calls?.[0].name).toBe('My Weather');
		expect(parsed.message.tool_calls?.[1].name).toBe('get_time');

		// Simulate LangChain stripping additional_kwargs on next turn (backup map must still restore!)
		const strippedAiMessage = new AIMessage({
			content: '',
			tool_calls: parsed.message.tool_calls,
			additional_kwargs: {},
		});

		const nextTurn = mapLangChainMessagesToVertex(
			[
				new SystemMessage('System prompt'),
				new HumanMessage('Check weather and time'),
				strippedAiMessage,
				new ToolMessage({
					content: '{"tempC":31}',
					name: 'My Weather',
					tool_call_id: parsed.message.tool_calls![0].id!,
				}),
				new ToolMessage({
					content: '12:00',
					name: 'get_time',
					tool_call_id: parsed.message.tool_calls![1].id!,
				}),
			],
			originalToSanitized,
		);

		expect(nextTurn.systemInstruction).toEqual({ parts: [{ text: 'System prompt' }] });
		expect(nextTurn.contents).toHaveLength(3);

		// Model turn restores exact thoughtSignature on first parallel functionCall and sanitized tool name
		const modelTurn = nextTurn.contents[1];
		expect(modelTurn.role).toBe('model');
		expect(modelTurn.parts[0]).toEqual({
			functionCall: { name: 'My_Weather', args: { city: 'Dhaka' } },
			thoughtSignature: 'sig-parallel-first',
		});
		expect(modelTurn.parts[1]).toEqual({
			functionCall: { name: 'get_time', args: { tz: 'Asia/Dhaka' } },
		});

		// Parallel ToolMessages are grouped into a single user turn in matching order
		const toolResponseTurn = nextTurn.contents[2];
		expect(toolResponseTurn.role).toBe('user');
		expect(toolResponseTurn.parts).toEqual([
			{ functionResponse: { name: 'My_Weather', response: { tempC: 31 } } },
			{ functionResponse: { name: 'get_time', response: { result: '12:00' } } },
		]);
	});

	it('maps multimodal base64 image blocks to Vertex inlineData', () => {
		const mapped = mapLangChainMessagesToVertex([
			new HumanMessage({
				content: [
					{ type: 'text', text: 'Describe this image' },
					{ type: 'image_url', image_url: { url: 'data:image/png;base64,QUJDRA==' } },
				],
			}),
		]);

		expect(mapped.contents).toEqual([
			{
				role: 'user',
				parts: [
					{ text: 'Describe this image' },
					{ inlineData: { mimeType: 'image/png', data: 'QUJDRA==' } },
				],
			},
		]);
	});
});