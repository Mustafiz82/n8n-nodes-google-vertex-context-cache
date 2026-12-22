import { createHash } from 'crypto';

export interface CacheKeyInput {
	projectId: string;
	region: string;
	modelName: string;
	cacheVersionKey?: string;
	systemInstruction?: unknown;
	normalizedTools?: unknown;
	toolConfig?: unknown;
}

const MAX_DISPLAY_NAME_LENGTH = 128;

export function sortJsonDeterministically(value: unknown): unknown {
	if (value === null || typeof value !== 'object') {
		return value;   
	}

	if (Array.isArray(value)) {
		return value.map((item) => (item === undefined ? null : sortJsonDeterministically(item)));
	}

	const obj = value as Record<string, unknown>;
	const sortedKeys = Object.keys(obj).sort();
	const result: Record<string, unknown> = {};

	for (const key of sortedKeys) {
		const propVal = obj[key];
		if (propVal !== undefined) {
			result[key] = sortJsonDeterministically(propVal);
		}
	}
	return result;
}

export function canonicalizeJson(value: unknown): string {
	return JSON.stringify(sortJsonDeterministically(value));
}

export function computeCacheFingerprint(input: CacheKeyInput): string {
	const canonicalPayload = canonicalizeJson({
		projectId: input.projectId.trim(),
		region: input.region.trim(),
		modelName: input.modelName.trim(),
		cacheVersionKey: input.cacheVersionKey?.trim() || '',
		systemInstruction: input.systemInstruction ?? null,
		normalizedTools: input.normalizedTools ?? null,
		toolConfig: input.toolConfig ?? null,
	});

	return createHash('sha256').update(canonicalPayload, 'utf8').digest('hex').slice(0, 16);
}

export function buildCacheDisplayName(cacheLabel: string | undefined, fingerprint: string): string {
	const suffix = `[${fingerprint}]`;
	const cleanLabel = cacheLabel?.trim() || 'auto-cache';
	const separator = ' ';
	const maxLabelLen = MAX_DISPLAY_NAME_LENGTH - suffix.length - separator.length;

	const truncatedLabel =
		cleanLabel.length > maxLabelLen ? cleanLabel.slice(0, maxLabelLen).trimEnd() : cleanLabel;

	if (!truncatedLabel) {
		return suffix;
	}

	return `${truncatedLabel}${separator}${suffix}`;
}

export function extractFingerprintFromDisplayName(displayName: string | undefined): string | null {
	if (!displayName) {
		return null;
	}
	const match = /\[([0-9a-f]{16})\]$/i.exec(displayName.trim());
	return match ? match[1].toLowerCase() : null;
}