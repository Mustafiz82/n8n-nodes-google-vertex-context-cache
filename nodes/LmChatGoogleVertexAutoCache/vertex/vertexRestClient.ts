import { type FetchLike } from '../auth/googleServiceAccountAuth';
import {
	ensureExplicitCache,
	evictCachedEntry,
	type CachingMode,
} from '../cache/cacheLifecycle';
import { type ScheduleWindowConfig } from '../cache/scheduleWindow';
import {
	type VertexContent,
	type VertexGenerateContentResponse,
	type VertexSystemInstruction,
} from '../langchain/messageMapper';
import {
	type VertexTool,
	type VertexToolConfig,
} from '../schemas/toolSchemaConverter';
import { buildGenerateContentUrl } from './endpoint';

export type ThinkingLevel = 'MINIMAL' | 'LOW' | 'MEDIUM' | 'HIGH';

export interface VertexGenerationConfig {
	temperature?: number;
	maxOutputTokens?: number;
	topP?: number;
	topK?: number;
	stopSequences?: string[];
	responseMimeType?: string;
	responseSchema?: unknown;
	thinkingConfig?: {
		thinkingLevel: ThinkingLevel;
	};
}

export interface VertexSafetySetting {
	category: string;
	threshold: string;
}

export interface BuildGeneratePayloadInput {
	cachedContent?: string;
	systemInstruction?: VertexSystemInstruction;
	tools?: VertexTool[];
	toolConfig?: VertexToolConfig;
	hasAttachedTools?: boolean;
	contents: VertexContent[];
	generationConfig?: VertexGenerationConfig;
	safetySettings?: VertexSafetySetting[];
}

export interface GenerateContentWithAutoCacheInput {
	accessToken: string;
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
	systemInstruction?: VertexSystemInstruction;
	tools?: VertexTool[];
	toolConfig?: VertexToolConfig;
	contents: VertexContent[];
	generationConfig?: VertexGenerationConfig;
	safetySettings?: VertexSafetySetting[];
	nowMs?: number;
	fetchFn?: FetchLike;
	onWarning?: (message: string) => void;
}

export interface GenerateContentResult {
	response: VertexGenerateContentResponse;
	usedCachedContent?: string;
	cacheStatus: string;
}

function tryParseJson<T>(raw: string): T | null {
	try {
		return JSON.parse(raw) as T;
	} catch {
		return null;
	}
}

function sanitizeGenerationConfig(
	config: VertexGenerationConfig | undefined,
	hasTools: boolean,
): Record<string, unknown> | undefined {
	if (!config) {
		return undefined;
	}

	const cleaned: Record<string, unknown> = {};
	if (typeof config.temperature === 'number') cleaned.temperature = config.temperature;
	if (typeof config.maxOutputTokens === 'number') cleaned.maxOutputTokens = config.maxOutputTokens;
	if (typeof config.topP === 'number') cleaned.topP = config.topP;
	if (typeof config.topK === 'number') cleaned.topK = config.topK;
	if (Array.isArray(config.stopSequences) && config.stopSequences.length > 0) {
		cleaned.stopSequences = config.stopSequences;
	}
	if (config.thinkingConfig?.thinkingLevel) {
		cleaned.thinkingConfig = { thinkingLevel: config.thinkingConfig.thinkingLevel };
	}

	// Vertex returns 400 if responseMimeType/responseSchema is combined with tools
	if (!hasTools) {
		if (config.responseMimeType) cleaned.responseMimeType = config.responseMimeType;
		if (config.responseSchema !== undefined) cleaned.responseSchema = config.responseSchema;
	}

	return Object.keys(cleaned).length > 0 ? cleaned : undefined;
}

export function buildGenerateContentPayload(
	input: BuildGeneratePayloadInput,
): Record<string, unknown> {
	const hasTools = Boolean(input.hasAttachedTools || (input.tools && input.tools.length > 0));
	const genConfig = sanitizeGenerationConfig(input.generationConfig, hasTools);

	const payload: Record<string, unknown> = {
		contents: input.contents,
	};

	if (input.cachedContent) {
		// Explicit cache already embeds systemInstruction, tools, and toolConfig;
		// duplicating them causes 400 INVALID_ARGUMENT.
		payload.cachedContent = input.cachedContent;
	} else {
		if (input.systemInstruction) {
			payload.systemInstruction = input.systemInstruction;
		}
		if (input.tools && input.tools.length > 0) {
			payload.tools = input.tools;
		}
		if (input.toolConfig) {
			payload.toolConfig = input.toolConfig;
		}
	}

	if (genConfig) {
		payload.generationConfig = genConfig;
	}
	if (input.safetySettings && input.safetySettings.length > 0) {
		payload.safetySettings = input.safetySettings;
	}

	return payload;
}

function isExpiredOrMissingCacheError(status: number, bodyText: string): boolean {
	if (status === 404) {
		return true;
	}
	const lower = bodyText.toLowerCase();
	return (
		(lower.includes('cachedcontent') || lower.includes('cached content') || lower.includes('cache')) &&
		(lower.includes('not found') || lower.includes('expired') || lower.includes('not_found'))
	);
}

async function postGenerateContent(
	url: string,
	accessToken: string,
	payload: Record<string, unknown>,
	fetchFn: FetchLike,
): Promise<{ ok: boolean; status: number; statusText: string; rawText: string }> {
	const response = await fetchFn(url, {
		method: 'POST',
		headers: {
			Authorization: `Bearer ${accessToken}`,
			'Content-Type': 'application/json',
		},
		body: JSON.stringify(payload),
	});

	const rawText = await response.text();
	return {
		ok: response.ok,
		status: response.status,
		statusText: response.statusText,
		rawText,
	};
}

export async function generateContentWithAutoCache(
	input: GenerateContentWithAutoCacheInput,
): Promise<GenerateContentResult> {
	const fetchFn: FetchLike = input.fetchFn ?? fetch;
	const generateUrl = buildGenerateContentUrl(input.projectId, input.region, input.modelName);
	const hasAttachedTools = Boolean(input.tools && input.tools.length > 0);

	const cacheResult = await ensureExplicitCache({
		accessToken: input.accessToken,
		projectId: input.projectId,
		region: input.region,
		modelName: input.modelName,
		activeUntilMs: input.activeUntilMs,
		cachingMode: input.cachingMode,
		ttlSeconds: input.ttlSeconds,
		minRemainingSeconds: input.minRemainingSeconds,
		schedule: input.schedule,
		cacheLabel: input.cacheLabel,
		cacheVersionKey: input.cacheVersionKey,
		fallbackToUncached: input.fallbackToUncached,
		systemInstruction: input.systemInstruction,
		tools: input.tools,
		toolConfig: input.toolConfig,
		nowMs: input.nowMs,
		fetchFn,
		onWarning: input.onWarning,
	});

	const firstPayload = buildGenerateContentPayload({
		cachedContent: cacheResult.cacheName,
		systemInstruction: input.systemInstruction,
		tools: input.tools,
		toolConfig: input.toolConfig,
		hasAttachedTools,
		contents: input.contents,
		generationConfig: input.generationConfig,
		safetySettings: input.safetySettings,
	});

	const firstAttempt = await postGenerateContent(
		generateUrl,
		input.accessToken,
		firstPayload,
		fetchFn,
	);

	if (firstAttempt.ok) {
		const parsed = tryParseJson<VertexGenerateContentResponse>(firstAttempt.rawText);
		if (!parsed) {
			throw new Error(`Invalid JSON returned from Vertex :generateContent: ${firstAttempt.rawText}`);
		}
		return {
			response: parsed,
			usedCachedContent: cacheResult.cacheName,
			cacheStatus: cacheResult.status,
		};
	}

	// 404 / Expired Auto-Heal: evict stale entry, try recreating once (or fall back to uncached), retry once
	if (cacheResult.cacheName && isExpiredOrMissingCacheError(firstAttempt.status, firstAttempt.rawText)) {
		evictCachedEntry(cacheResult.fingerprint);
		input.onWarning?.(
			`Explicit cache "${cacheResult.cacheName}" returned ${firstAttempt.status}; evicting and retrying once.`,
		);

		const healedCache = await ensureExplicitCache({
			accessToken: input.accessToken,
			projectId: input.projectId,
			region: input.region,
			modelName: input.modelName,
			cachingMode: input.cachingMode,
			activeUntilMs: input.activeUntilMs,
			ttlSeconds: input.ttlSeconds,
			minRemainingSeconds: input.minRemainingSeconds,
			schedule: input.schedule,
			cacheLabel: input.cacheLabel,
			cacheVersionKey: input.cacheVersionKey,
			fallbackToUncached: input.fallbackToUncached,
			systemInstruction: input.systemInstruction,
			tools: input.tools,
			toolConfig: input.toolConfig,
			skipMemoryLookup: true,
			nowMs: input.nowMs,
			fetchFn,
			onWarning: input.onWarning,
		});

		const retryPayload = buildGenerateContentPayload({
			cachedContent: healedCache.cacheName,
			systemInstruction: input.systemInstruction,
			tools: input.tools,
			toolConfig: input.toolConfig,
			hasAttachedTools,
			contents: input.contents,
			generationConfig: input.generationConfig,
			safetySettings: input.safetySettings,
		});

		const retryAttempt = await postGenerateContent(
			generateUrl,
			input.accessToken,
			retryPayload,
			fetchFn,
		);

		if (retryAttempt.ok) {
			const parsedRetry = tryParseJson<VertexGenerateContentResponse>(retryAttempt.rawText);
			if (!parsedRetry) {
				throw new Error(
					`Invalid JSON returned from Vertex :generateContent retry: ${retryAttempt.rawText}`,
				);
			}
			return {
				response: parsedRetry,
				usedCachedContent: healedCache.cacheName,
				cacheStatus: healedCache.cacheName ? 'healed_recreated' : 'healed_uncached',
			};
		}

		throw new Error(
			`Vertex :generateContent failed after cache heal (${retryAttempt.status} ${retryAttempt.statusText}): ${retryAttempt.rawText}`,
		);
	}

	throw new Error(
		`Vertex :generateContent failed (${firstAttempt.status} ${firstAttempt.statusText}): ${firstAttempt.rawText}`,
	);
}