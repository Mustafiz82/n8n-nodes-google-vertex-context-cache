import { randomUUID } from 'crypto';
import type { AIMessage, BaseMessage, MessageContent } from '@langchain/core/messages';
import { resolveLangChainCore } from './langchainResolver';
import { sanitizeToolName } from '../schemas/toolSchemaConverter';
import {
	getThoughtSignature,
	saveThoughtSignatures,
	THOUGHT_SIGNATURES_KWARG,
} from './thoughtSignatures';

export interface VertexInlineData {
	mimeType: string;
	data: string;
}

export interface VertexFunctionCall {
	name: string;
	args: Record<string, unknown>;
}

export interface VertexFunctionResponse {
	name: string;
	response: Record<string, unknown>;
}

export interface VertexPart {
	text?: string;
	thought?: boolean;
	thoughtSignature?: string;
	inlineData?: VertexInlineData;
	functionCall?: VertexFunctionCall;
	functionResponse?: VertexFunctionResponse;
}

export interface VertexContent {
	role: 'user' | 'model';
	parts: VertexPart[];
}

export interface VertexSystemInstruction {
	parts: Array<{ text: string }>;
}

export interface VertexUsageMetadata {
	promptTokenCount?: number;
	cachedContentTokenCount?: number;
	candidatesTokenCount?: number;
	totalTokenCount?: number;
	thoughtsTokenCount?: number;
}

export interface VertexCandidate {
	content?: {
		role?: string;
		parts?: VertexPart[];
	};
	finishReason?: string;
	safetyRatings?: unknown[];
}

export interface VertexGenerateContentResponse {
	candidates?: VertexCandidate[];
	usageMetadata?: VertexUsageMetadata;
	modelVersion?: string;
}

export interface MappedLangChainPrompt {
	systemInstruction?: VertexSystemInstruction;
	contents: VertexContent[];
}

export interface ParsedVertexResponse {
	message: AIMessage;
	finishReason?: string;
	usageMetadata: {
		promptTokenCount: number;
		cachedContentTokenCount: number;
		candidatesTokenCount: number;
		totalTokenCount: number;
		thoughtsTokenCount?: number;
	};
}

function parseDataUrl(url: string): VertexInlineData | null {
	const match = /^data:([^;]+);base64,(.+)$/s.exec(url.trim());
	if (!match) {
		return null;
	}
	return {
		mimeType: match[1],
		data: match[2],
	};
}

function extractPlainText(content: MessageContent): string {
	if (typeof content === 'string') {
		return content;
	}
	if (!Array.isArray(content)) {
		return '';
	}

	const chunks: string[] = [];
	for (const block of content) {
		if (typeof block === 'string') {
			chunks.push(block);
		} else if (block && typeof block === 'object') {
			const rec = block as Record<string, unknown>;
			if (rec.type === 'text' && typeof rec.text === 'string') {
				chunks.push(rec.text);
			}
		}
	}
	return chunks.join('\n');
}

function mapContentBlockToVertexPart(block: unknown): VertexPart | null {
	if (typeof block === 'string') {
		return block.length > 0 ? { text: block } : null;
	}
	if (!block || typeof block !== 'object') {
		return null;
	}

	const rec = block as Record<string, unknown>;

	if (rec.type === 'text' && typeof rec.text === 'string') {
		return { text: rec.text };
	}

	// LangChain OpenAI-style image_url block
	if (rec.type === 'image_url') {
		const rawUrl =
			typeof rec.image_url === 'string'
				? rec.image_url
				: rec.image_url && typeof rec.image_url === 'object'
					? (rec.image_url as Record<string, unknown>).url
					: undefined;
		if (typeof rawUrl === 'string') {
			const inline = parseDataUrl(rawUrl);
			if (inline) {
				return { inlineData: inline };
			}
		}
	}

	// Direct inlineData block
	if (rec.inlineData && typeof rec.inlineData === 'object') {
		const inlineObj = rec.inlineData as Record<string, unknown>;
		if (typeof inlineObj.mimeType === 'string' && typeof inlineObj.data === 'string') {
			return {
				inlineData: {
					mimeType: inlineObj.mimeType,
					data: inlineObj.data,
				},
			};
		}
	}

	// Standard LangChain base64 media/image/audio blocks
	if (
		(rec.type === 'image' || rec.type === 'audio' || rec.type === 'media' || rec.type === 'file') &&
		typeof rec.data === 'string'
	) {
		const mimeType =
			typeof rec.mimeType === 'string'
				? rec.mimeType
				: typeof rec.mime_type === 'string'
					? rec.mime_type
					: rec.type === 'audio'
						? 'audio/mp3'
						: 'image/png';
		return {
			inlineData: {
				mimeType,
				data: rec.data,
			},
		};
	}

	return null;
}

export function mapHumanContentToParts(content: MessageContent): VertexPart[] {
	if (typeof content === 'string') {
		return [{ text: content }];
	}
	if (!Array.isArray(content)) {
		return [{ text: '' }];
	}

	const parts: VertexPart[] = [];
	for (const block of content) {
		const part = mapContentBlockToVertexPart(block);
		if (part) {
			parts.push(part);
		}
	}

	return parts.length > 0 ? parts : [{ text: '' }];
}

function normalizeToolResponsePayload(content: MessageContent): Record<string, unknown> {
	if (content && typeof content === 'object' && !Array.isArray(content)) {
		return content as Record<string, unknown>;
	}

	const text = typeof content === 'string' ? content : extractPlainText(content);
	if (text.trim().startsWith('{')) {
		try {
			const parsed = JSON.parse(text) as unknown;
			if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
				return parsed as Record<string, unknown>;
			}
		} catch {
			// Fall back to wrapping non-JSON string below
		}
	}

	return { result: text };
}

function resolveFunctionName(
	rawName: string,
	originalToSanitized?: Map<string, string>,
): string {
	const mapped = originalToSanitized?.get(rawName);
	if (mapped) {
		return mapped;
	}
	return sanitizeToolName(rawName);
}

export function mapLangChainMessagesToVertex(
	messages: BaseMessage[],
	originalToSanitized?: Map<string, string>,
): MappedLangChainPrompt {
	const systemParts: Array<{ text: string }> = [];
	const contents: VertexContent[] = [];

	let index = 0;
	while (index < messages.length) {
		const msg = messages[index];
		const msgType = msg._getType();

		if (msgType === 'system') {
			const sysText = extractPlainText(msg.content).trim();
			if (sysText) {
				systemParts.push({ text: sysText });
			}
			index += 1;
			continue;
		}

		if (msgType === 'human' || msgType === 'generic') {
			contents.push({
				role: 'user',
				parts: mapHumanContentToParts(msg.content),
			});
			index += 1;
			continue;
		}

		if (msgType === 'ai') {
			const aiMsg = msg as AIMessage;
			const parts: VertexPart[] = [];
			const text = extractPlainText(aiMsg.content);
			if (text) {
				parts.push({ text });
			}

			const toolCalls = Array.isArray(aiMsg.tool_calls) ? aiMsg.tool_calls : [];
			for (const toolCall of toolCalls) {
				const mappedName = resolveFunctionName(toolCall.name, originalToSanitized);
				const signature = getThoughtSignature(
					toolCall.id,
					aiMsg.additional_kwargs as Record<string, unknown> | undefined,
				);

				const callPart: VertexPart = {
					functionCall: {
						name: mappedName,
						args: (toolCall.args ?? {}) as Record<string, unknown>,
					},
				};

				if (signature) {
					callPart.thoughtSignature = signature;
				}
				parts.push(callPart);
			}

			if (parts.length === 0) {
				parts.push({ text: '' });
			}

			contents.push({
				role: 'model',
				parts,
			});
			index += 1;
			continue;
		}

		if (msgType === 'tool') {
			// Group consecutive ToolMessages into a single 'user' turn for parallel tool calling
			const responseParts: VertexPart[] = [];
			while (index < messages.length && messages[index]._getType() === 'tool') {
				const toolMsg = messages[index] as BaseMessage & { name?: string };
				const toolName = resolveFunctionName(toolMsg.name || 'tool', originalToSanitized);
				responseParts.push({
					functionResponse: {
						name: toolName,
						response: normalizeToolResponsePayload(toolMsg.content),
					},
				});
				index += 1;
			}

			contents.push({
				role: 'user',
				parts: responseParts,
			});
			continue;
		}

		// Fallback for any custom message type
		const fallbackText = extractPlainText(msg.content);
		if (fallbackText) {
			contents.push({ role: 'user', parts: [{ text: fallbackText }] });
		}
		index += 1;
	}

	return {
		...(systemParts.length > 0 ? { systemInstruction: { parts: systemParts } } : {}),
		contents,
	};
}

export function parseVertexResponseToAIMessage(
	response: VertexGenerateContentResponse,
	sanitizedToOriginal?: Map<string, string>,
): ParsedVertexResponse {
	const candidate = response.candidates?.[0];
	const parts = candidate?.content?.parts ?? [];

	const textChunks: string[] = [];
	const toolCalls: Array<{
		id: string;
		name: string;
		args: Record<string, unknown>;
		type: 'tool_call';
	}> = [];
	const signaturesByToolCallId: Record<string, string> = {};

	for (const part of parts) {
		// Exclude internal reasoning parts (part.thought === true) from AIMessage.content
		if (part.thought === true) {
			continue;
		}

		if (typeof part.text === 'string' && part.text.length > 0) {
			textChunks.push(part.text);
		}

		if (part.functionCall) {
			const toolCallId = `call_${randomUUID()}`;
			const restoredName =
				sanitizedToOriginal?.get(part.functionCall.name) ?? part.functionCall.name;

			toolCalls.push({
				id: toolCallId,
				name: restoredName,
				args: part.functionCall.args ?? {},
				type: 'tool_call',
			});

			if (typeof part.thoughtSignature === 'string' && part.thoughtSignature.length > 0) {
				signaturesByToolCallId[toolCallId] = part.thoughtSignature;
			}
		}
	}

	if (Object.keys(signaturesByToolCallId).length > 0) {
		saveThoughtSignatures(signaturesByToolCallId);
	}

	const usage = response.usageMetadata ?? {};
	const normalizedUsage = {
		promptTokenCount: usage.promptTokenCount ?? 0,
		cachedContentTokenCount: usage.cachedContentTokenCount ?? 0,
		candidatesTokenCount: usage.candidatesTokenCount ?? 0,
		totalTokenCount: usage.totalTokenCount ?? 0,
		...(typeof usage.thoughtsTokenCount === 'number'
			? { thoughtsTokenCount: usage.thoughtsTokenCount }
			: {}),
	};

	const additionalKwargs: Record<string, unknown> = {};
	if (Object.keys(signaturesByToolCallId).length > 0) {
		additionalKwargs[THOUGHT_SIGNATURES_KWARG] = signaturesByToolCallId;
	}

	const { AIMessage: RuntimeAIMessage } = resolveLangChainCore();
	const message = new RuntimeAIMessage({
		content: textChunks.join(''),
		tool_calls: toolCalls,
		additional_kwargs: additionalKwargs,
		response_metadata: {
			finishReason: candidate?.finishReason,
			modelVersion: response.modelVersion,
			safetyRatings: candidate?.safetyRatings,
			usageMetadata: normalizedUsage,
		},
		usage_metadata: {
			input_tokens: normalizedUsage.promptTokenCount,
			output_tokens: normalizedUsage.candidatesTokenCount,
			total_tokens: normalizedUsage.totalTokenCount,
			input_token_details: {
				cache_read: normalizedUsage.cachedContentTokenCount,
			},
		},
	});

	return {
		message,
		finishReason: candidate?.finishReason,
		usageMetadata: normalizedUsage,
	};
}