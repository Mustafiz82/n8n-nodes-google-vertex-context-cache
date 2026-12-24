import type {
	BaseChatModel,
	BaseChatModelCallOptions,
	BaseChatModelParams,
	BindToolsInput,
} from '@langchain/core/language_models/chat_models';
import type { BaseMessage } from '@langchain/core/messages';
import type { ChatResult } from '@langchain/core/outputs';
import {
	NodeConnectionTypes,
	NodeOperationError,
	type IDataObject,
	type ISupplyDataFunctions,
} from 'n8n-workflow';
import {
	getVertexAccessToken,
	type FetchLike,
	type GoogleServiceAccountCredentials,
} from '../auth/googleServiceAccountAuth';
import { type CachingMode } from '../cache/cacheLifecycle';
import { type ScheduleWindowConfig } from '../cache/scheduleWindow';
import {
	convertToolsToVertexDeclarations,
	type GenericToolLike,
	type VertexToolConfig,
} from '../schemas/toolSchemaConverter';
import {
	generateContentWithAutoCache,
	type ThinkingLevel,
	type VertexGenerationConfig,
	type VertexSafetySetting,
} from '../vertex/vertexRestClient';
import { resolveLangChainCoreAsync } from './langchainResolver';
import {
	mapLangChainMessagesToVertex,
	parseVertexResponseToAIMessage,
} from './messageMapper';

export interface VertexAutoCacheChatModelConfig extends BaseChatModelParams {
	credentials: GoogleServiceAccountCredentials;
	projectId: string;
	region: string;
	modelName: string;
	cachingMode: CachingMode;
	ttlSeconds: number;
	minRemainingSeconds: number;
	schedule?: ScheduleWindowConfig;
	activeUntilMs?: number;
	cacheLabel?: string;
	cacheVersionKey?: string;
	fallbackToUncached: boolean;
	temperature?: number;
	maxOutputTokens?: number;
	topP?: number;
	topK?: number;
	stopSequences?: string[];
	thinkingLevel?: ThinkingLevel;
	safetySettings?: VertexSafetySetting[];
	boundTools?: BindToolsInput[];
	toolChoice?: string;
	fetchFn?: FetchLike;
	supplyDataContext?: ISupplyDataFunctions;
	onWarning?: (message: string) => void;
}

export interface VertexAutoCacheCallOptions extends BaseChatModelCallOptions {
	tools?: BindToolsInput[];
	tool_choice?: string;
	stop?: string[];
}

export interface VertexAutoCacheChatModelInstance
	extends BaseChatModel<VertexAutoCacheCallOptions> {
	bindTools(
		tools: BindToolsInput[],
		kwargs?: Partial<VertexAutoCacheCallOptions>,
	): VertexAutoCacheChatModelInstance;
}

function buildToolConfig(
	toolChoice: string | undefined,
	originalToSanitized: Map<string, string>,
): VertexToolConfig | undefined {
	if (!toolChoice) {
		return undefined;
	}
	const upper = toolChoice.trim().toUpperCase();
	if (upper === 'AUTO') {
		return { functionCallingConfig: { mode: 'AUTO' } };
	}
	if (upper === 'ANY' || upper === 'REQUIRED') {
		return { functionCallingConfig: { mode: 'ANY' } };
	}
	if (upper === 'NONE') {
		return { functionCallingConfig: { mode: 'NONE' } };
	}
	const mappedName = originalToSanitized.get(toolChoice) ?? toolChoice;
	return {
		functionCallingConfig: {
			mode: 'ANY',
			allowedFunctionNames: [mappedName],
		},
	};
}

export async function createVertexAutoCacheChatModel(
	config: VertexAutoCacheChatModelConfig,
): Promise<VertexAutoCacheChatModelInstance> {
	const { BaseChatModel: RuntimeBaseChatModel } = await resolveLangChainCoreAsync();

	class VertexAutoCacheChatModel extends RuntimeBaseChatModel<VertexAutoCacheCallOptions> {
		private readonly modelConfig: VertexAutoCacheChatModelConfig;
		private readonly boundTools: BindToolsInput[];
		private readonly defaultToolChoice?: string;

		constructor(cfg: VertexAutoCacheChatModelConfig) {
			super(cfg);
			this.modelConfig = cfg;
			this.boundTools = cfg.boundTools ? [...cfg.boundTools] : [];
			this.defaultToolChoice = cfg.toolChoice;
		}

		_llmType(): string {
			return 'google_vertex_auto_cache';
		}

		_combineLLMOutput(
			...llmOutputs: Array<Record<string, unknown> | undefined>
		): Record<string, unknown> {
			const combined = {
				promptTokens: 0,
				completionTokens: 0,
				totalTokens: 0,
				promptTokenCount: 0,
				cachedContentTokenCount: 0,
				candidatesTokenCount: 0,
				totalTokenCount: 0,
			};
			let cachedContent: unknown;
			let cacheStatus: unknown;

			for (const output of llmOutputs) {
				if (!output) continue;
				if (output.cachedContent) cachedContent = output.cachedContent;
				if (output.cacheStatus) cacheStatus = output.cacheStatus;
				const usage = output.tokenUsage as Record<string, unknown> | undefined;
				if (!usage) continue;
				if (typeof usage.promptTokens === 'number') combined.promptTokens += usage.promptTokens;
				if (typeof usage.completionTokens === 'number') {
					combined.completionTokens += usage.completionTokens;
				}
				if (typeof usage.totalTokens === 'number') combined.totalTokens += usage.totalTokens;
				if (typeof usage.promptTokenCount === 'number') {
					combined.promptTokenCount += usage.promptTokenCount;
				}
				if (typeof usage.cachedContentTokenCount === 'number') {
					combined.cachedContentTokenCount += usage.cachedContentTokenCount;
				}
				if (typeof usage.candidatesTokenCount === 'number') {
					combined.candidatesTokenCount += usage.candidatesTokenCount;
				}
				if (typeof usage.totalTokenCount === 'number') {
					combined.totalTokenCount += usage.totalTokenCount;
				}
			}

			return {
				tokenUsage: combined,
				...(cachedContent ? { cachedContent } : {}),
				...(cacheStatus ? { cacheStatus } : {}),
			};
		}

		bindTools(
			tools: BindToolsInput[],
			kwargs?: Partial<VertexAutoCacheCallOptions>,
		): VertexAutoCacheChatModelInstance {
			return new VertexAutoCacheChatModel({
				...this.modelConfig,
				boundTools: tools,
				toolChoice: kwargs?.tool_choice ?? this.defaultToolChoice,
			}) as unknown as VertexAutoCacheChatModelInstance;
		}

		async _generate(
			messages: BaseMessage[],
			options: this['ParsedCallOptions'],
		): Promise<ChatResult> {
			const ctx = this.modelConfig.supplyDataContext;
			const runIndex =
				ctx && typeof ctx.addInputData === 'function'
					? ctx.addInputData(NodeConnectionTypes.AiLanguageModel, [
							[
								{
									json: {
										messages: messages.map((m) => ({
											type: m._getType(),
											content: m.content,
										})),
										model: this.modelConfig.modelName,
										cachingMode: this.modelConfig.cachingMode,
									},
								},
							],
						]).index
					: undefined;

			let chatResult: ChatResult | undefined;
			let caughtError: unknown;
			let logPayload: Record<string, unknown> | undefined;

			try {
				const effectiveTools =
					options?.tools && options.tools.length > 0 ? options.tools : this.boundTools;

				const convertedTools =
					effectiveTools.length > 0
						? convertToolsToVertexDeclarations(effectiveTools as GenericToolLike[])
						: {
								tools: undefined,
								sanitizedToOriginal: new Map<string, string>(),
								originalToSanitized: new Map<string, string>(),
							};

				const toolConfig =
					convertedTools.tools && convertedTools.tools.length > 0
						? buildToolConfig(
								options?.tool_choice ?? this.defaultToolChoice,
								convertedTools.originalToSanitized,
							)
						: undefined;

				const mappedPrompt = mapLangChainMessagesToVertex(
					messages,
					convertedTools.originalToSanitized,
				);

				const generationConfig: VertexGenerationConfig = {
					...(typeof this.modelConfig.temperature === 'number'
						? { temperature: this.modelConfig.temperature }
						: {}),
					...(typeof this.modelConfig.maxOutputTokens === 'number'
						? { maxOutputTokens: this.modelConfig.maxOutputTokens }
						: {}),
					...(typeof this.modelConfig.topP === 'number' ? { topP: this.modelConfig.topP } : {}),
					...(typeof this.modelConfig.topK === 'number' ? { topK: this.modelConfig.topK } : {}),
					...(options?.stop && options.stop.length > 0
						? { stopSequences: options.stop }
						: this.modelConfig.stopSequences && this.modelConfig.stopSequences.length > 0
							? { stopSequences: this.modelConfig.stopSequences }
							: {}),
					...(this.modelConfig.thinkingLevel
						? { thinkingConfig: { thinkingLevel: this.modelConfig.thinkingLevel } }
						: {}),
				};

				const accessToken = await getVertexAccessToken(this.modelConfig.credentials, {
					fetchFn: this.modelConfig.fetchFn,
				});

				const vertexResult = await generateContentWithAutoCache({
					accessToken,
					projectId: this.modelConfig.projectId,
					region: this.modelConfig.region,
					modelName: this.modelConfig.modelName,
					cachingMode: this.modelConfig.cachingMode,
					ttlSeconds: this.modelConfig.ttlSeconds,
					minRemainingSeconds: this.modelConfig.minRemainingSeconds,
					schedule: this.modelConfig.schedule,
					activeUntilMs: this.modelConfig.activeUntilMs,
					cacheLabel: this.modelConfig.cacheLabel,
					cacheVersionKey: this.modelConfig.cacheVersionKey,
					fallbackToUncached: this.modelConfig.fallbackToUncached,
					systemInstruction: mappedPrompt.systemInstruction,
					tools: convertedTools.tools,
					toolConfig,
					contents: mappedPrompt.contents,
					generationConfig,
					safetySettings: this.modelConfig.safetySettings,
					fetchFn: this.modelConfig.fetchFn,
					onWarning: this.modelConfig.onWarning,
				});

				const parsed = parseVertexResponseToAIMessage(
					vertexResult.response,
					convertedTools.sanitizedToOriginal,
				);

				const textContent = typeof parsed.message.content === 'string' ? parsed.message.content : '';

				chatResult = {
					generations: [
						{
							text: textContent,
							message: parsed.message,
							generationInfo: {
								finishReason: parsed.finishReason,
								cachedContent: vertexResult.usedCachedContent,
								cacheStatus: vertexResult.cacheStatus,
							},
						},
					],
					llmOutput: {
						tokenUsage: {
							promptTokens: parsed.usageMetadata.promptTokenCount,
							completionTokens: parsed.usageMetadata.candidatesTokenCount,
							totalTokens: parsed.usageMetadata.totalTokenCount,
							promptTokenCount: parsed.usageMetadata.promptTokenCount,
							cachedContentTokenCount: parsed.usageMetadata.cachedContentTokenCount,
							candidatesTokenCount: parsed.usageMetadata.candidatesTokenCount,
							totalTokenCount: parsed.usageMetadata.totalTokenCount,
						},
						cachedContent: vertexResult.usedCachedContent,
						cacheStatus: vertexResult.cacheStatus,
					},
				};

				logPayload = {
					response: {
						generations: [
							[
								{
									text: textContent,
									toolCalls: parsed.message.tool_calls,
									generationInfo: {
										finishReason: parsed.finishReason,
										cachedContent: vertexResult.usedCachedContent,
										cacheStatus: vertexResult.cacheStatus,
									},
								},
							],
						],
					},
					tokenUsage: {
						completionTokens: parsed.usageMetadata.candidatesTokenCount,
						promptTokens: parsed.usageMetadata.promptTokenCount,
						totalTokens: parsed.usageMetadata.totalTokenCount,
						cachedContentTokenCount: parsed.usageMetadata.cachedContentTokenCount,
					},
				};
			} catch (err) {
				caughtError = err;
				if (ctx && typeof runIndex === 'number' && typeof ctx.addOutputData === 'function') {
					const nodeError = new NodeOperationError(ctx.getNode(), err as Error);
					ctx.addOutputData(NodeConnectionTypes.AiLanguageModel, runIndex, nodeError);
					caughtError = nodeError;
				}
			}

			if (caughtError !== undefined || !chatResult) {
				throw caughtError instanceof Error ? caughtError : new Error(String(caughtError));
			}

			if (
				ctx &&
				typeof runIndex === 'number' &&
				typeof ctx.addOutputData === 'function' &&
				logPayload
			) {
				ctx.addOutputData(NodeConnectionTypes.AiLanguageModel, runIndex, [
					[
						{
							json: logPayload as IDataObject,
						},
					],
				]);
			}

			return chatResult;
		}
	}

	return new VertexAutoCacheChatModel(config) as unknown as VertexAutoCacheChatModelInstance;
}