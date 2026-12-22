export function normalizeRequiredParam(value: string, fieldName: string): string {
	const trimmed = value.trim();
	if (!trimmed) {
		throw new Error(`${fieldName} must not be empty.`);
	}
	return trimmed;
}

export function buildVertexHost(region: string): string {
	const cleanRegion = normalizeRequiredParam(region, 'region');
	if (cleanRegion === 'global') {
		return 'aiplatform.googleapis.com';
	}
	return `${cleanRegion}-aiplatform.googleapis.com`;
}

export function buildVertexBaseUrl(projectId: string, region: string): string {
	const cleanProject = normalizeRequiredParam(projectId, 'projectId');
	const cleanRegion = normalizeRequiredParam(region, 'region');
	const host = buildVertexHost(cleanRegion);
	return `https://${host}/v1/projects/${encodeURIComponent(cleanProject)}/locations/${encodeURIComponent(cleanRegion)}`;
}

export function buildVertexModelResource(
	projectId: string,
	region: string,
	modelName: string,
): string {
	const cleanProject = normalizeRequiredParam(projectId, 'projectId');
	const cleanRegion = normalizeRequiredParam(region, 'region');
	const cleanModel = normalizeRequiredParam(modelName, 'modelName');
	return `projects/${cleanProject}/locations/${cleanRegion}/publishers/google/models/${cleanModel}`;
}

export function buildGenerateContentUrl(
	projectId: string,
	region: string,
	modelName: string,
): string {
	const cleanModel = normalizeRequiredParam(modelName, 'modelName');
	const baseUrl = buildVertexBaseUrl(projectId, region);
	return `${baseUrl}/publishers/google/models/${encodeURIComponent(cleanModel)}:generateContent`;
}

export function buildCachedContentsUrl(projectId: string, region: string): string {
	return `${buildVertexBaseUrl(projectId, region)}/cachedContents`;
}

export function buildCachedContentResourceUrl(region: string, cacheName: string): string {
	const cleanName = normalizeRequiredParam(cacheName, 'cacheName').replace(/^\/+/, '');
	const host = buildVertexHost(region);
	return `https://${host}/v1/${cleanName}`;
}

export function buildPublisherModelsListUrl(projectId: string, region: string): string {
	const cleanProject = normalizeRequiredParam(projectId, 'projectId');
	const cleanRegion = normalizeRequiredParam(region, 'region');
	const host = buildVertexHost(cleanRegion);
	return `https://${host}/v1beta1/projects/${encodeURIComponent(cleanProject)}/locations/${encodeURIComponent(cleanRegion)}/publishers/google/models`;
}