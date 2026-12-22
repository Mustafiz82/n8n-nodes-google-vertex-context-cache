import { type FetchLike } from '../auth/googleServiceAccountAuth';
import { buildPublisherModelsListUrl } from './endpoint';

export interface ModelOption {
	name: string;
	value: string;
	description?: string;
}

export const DOCUMENTED_EXPLICIT_CACHE_MODELS: readonly ModelOption[] = [
	{
		name: 'Gemini 3.8 Flash',
		value: 'gemini-3.8-flash',
		description: 'Documented explicit-caching Gemini 3.8 Flash model',
	},
	{
		name: 'Gemini 3.7 Flash',
		value: 'gemini-3.7-flash',
		description: 'Documented explicit-caching Gemini 3.7 Flash model',
	},
	{
		name: 'Gemini 3.6 Flash',
		value: 'gemini-3.6-flash',
		description: 'Documented explicit-caching Gemini 3.6 Flash model',
	},
	{
		name: 'Gemini 3.5 Flash Lite',
		value: 'gemini-3.5-flash-lite',
		description: 'Default lightweight Gemini 3.5 model with explicit caching',
	},
	{
		name: 'Gemini 3.5 Flash',
		value: 'gemini-3.5-flash',
		description: 'Documented explicit-caching Gemini 3.5 Flash model',
	},
	{
		name: 'Gemini 3.1 Pro (Preview)',
		value: 'gemini-3.1-pro-preview',
		description: 'Documented explicit-caching Gemini 3.1 Pro Preview model',
	},
	{
		name: 'Gemini 3.1 Flash Lite',
		value: 'gemini-3.1-flash-lite',
		description: 'Documented explicit-caching Gemini 3.1 Flash Lite model',
	},
	{
		name: 'Gemini 3 Flash (Preview)',
		value: 'gemini-3-flash-preview',
		description: 'Documented explicit-caching Gemini 3 Flash Preview model',
	},
	{
		name: 'Gemini 2.5 Pro',
		value: 'gemini-2.5-pro',
		description: 'Documented explicit-caching Gemini 2.5 Pro model',
	},
	{
		name: 'Gemini 2.5 Flash Lite',
		value: 'gemini-2.5-flash-lite',
		description: 'Documented explicit-caching Gemini 2.5 Flash Lite model',
	},
	{
		name: 'Gemini 2.5 Flash',
		value: 'gemini-2.5-flash',
		description: 'Documented explicit-caching Gemini 2.5 Flash model',
	},
];

export const CUSTOM_MODEL_OPTION: ModelOption = {
	name: 'Custom Model ID...',
	value: '__custom__',
	description: 'Enter any custom or newly released Vertex AI Gemini model ID',
};

const EXCLUDED_MODEL_PATTERNS = [
	'embedding',
	'imagen',
	'veo',
	'tts',
	'live',
	'native-audio',
	'audio',
	'aqa',
	'robotics',
	'bisection',
];

export function isEligibleTextGeminiModel(modelId: string): boolean {
	const lower = modelId.toLowerCase();
	if (!lower.startsWith('gemini-')) {
		return false;
	}
	return !EXCLUDED_MODEL_PATTERNS.some((pattern) => lower.includes(pattern));
}

function tryParseJson<T>(raw: string): T | null {
	try {
		return JSON.parse(raw) as T;
	} catch {
		return null;
	}
}

export async function listAvailableModels(options: {
	accessToken?: string;
	projectId?: string;
	region?: string;
	cachingMode: string;
	fetchFn?: FetchLike;
}): Promise<ModelOption[]> {
	const curated = [...DOCUMENTED_EXPLICIT_CACHE_MODELS];
	const knownIds = new Set(curated.map((m) => m.value));

	if (options.accessToken && options.projectId?.trim()) {
		const fetchFn: FetchLike = options.fetchFn ?? fetch;
		const url = `${buildPublisherModelsListUrl(options.projectId, options.region || 'global')}?pageSize=100`;

		const response = await fetchFn(url, {
			method: 'GET',
			headers: {
				Authorization: `Bearer ${options.accessToken}`,
			},
		});

		if (response.ok) {
			const rawText = await response.text();
			const parsed = tryParseJson<{
				publisherModels?: Array<{ name?: string; versionId?: string }>;
			}>(rawText);

			const liveExtras: ModelOption[] = [];
			for (const item of parsed?.publisherModels ?? []) {
				const rawName = item.name || '';
				const modelId = rawName.split('/').pop()?.trim() || '';
				if (!modelId || knownIds.has(modelId) || !isEligibleTextGeminiModel(modelId)) {
					continue;
				}
				knownIds.add(modelId);
				liveExtras.push({
					name: modelId,
					value: modelId,
					description:
						options.cachingMode !== 'off'
							? 'Live Vertex publisher model (verify explicit cache support)'
							: 'Live Vertex publisher model',
				});
			}

			liveExtras.sort((a, b) => a.name.localeCompare(b.name));
			return [...curated, ...liveExtras, CUSTOM_MODEL_OPTION];
		}
	}

	return [...curated, CUSTOM_MODEL_OPTION];
}