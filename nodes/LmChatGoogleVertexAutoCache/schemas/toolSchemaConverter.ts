export type VertexSchemaType = 'STRING' | 'NUMBER' | 'INTEGER' | 'BOOLEAN' | 'ARRAY' | 'OBJECT';

export interface VertexOpenApiSchema {
	type?: VertexSchemaType;
	description?: string;
	enum?: string[];
	nullable?: boolean;
	format?: string;
	properties?: Record<string, VertexOpenApiSchema>;
	required?: string[];
	items?: VertexOpenApiSchema;
	minItems?: number;
	maxItems?: number;
	minimum?: number;
	maximum?: number;
}

export interface VertexFunctionDeclaration {
	name: string;
	description: string;
	parameters?: VertexOpenApiSchema;
}

export interface VertexTool {
	functionDeclarations: VertexFunctionDeclaration[];
}

export interface VertexFunctionCallingConfig {
	mode?: 'AUTO' | 'ANY' | 'NONE';
	allowedFunctionNames?: string[];
}

export interface VertexToolConfig {
	functionCallingConfig?: VertexFunctionCallingConfig;
}

export interface ToolConversionResult {
	tools: VertexTool[] | undefined;
	sanitizedToOriginal: Map<string, string>;
	originalToSanitized: Map<string, string>;
}

export interface GenericToolLike {
	name?: string;
	description?: string;
	schema?: unknown;
	parameters?: unknown;
	function?: {
		name?: string;
		description?: string;
		parameters?: unknown;
	};
}

const VALID_TOOL_NAME_REGEX = /^[a-zA-Z_][a-zA-Z0-9_.-]{0,63}$/;
const MAX_TOOL_NAME_LENGTH = 64;

export function sanitizeToolName(rawName: string, usedNames?: Set<string>): string {
	let sanitized = rawName.trim().replace(/[^a-zA-Z0-9_.-]/g, '_');
	if (!sanitized || !/^[a-zA-Z_]/.test(sanitized)) {
		sanitized = `_${sanitized}`;
	}
	if (sanitized.length > MAX_TOOL_NAME_LENGTH) {
		sanitized = sanitized.slice(0, MAX_TOOL_NAME_LENGTH);
	}
	if (!VALID_TOOL_NAME_REGEX.test(sanitized)) {
		sanitized = '_tool';
	}

	if (!usedNames) {
		return sanitized;
	}

	if (!usedNames.has(sanitized)) {
		usedNames.add(sanitized);
		return sanitized;
	}

	let counter = 2;
	while (counter < 10000) {
		const suffix = `_${counter}`;
		const base = sanitized.slice(0, MAX_TOOL_NAME_LENGTH - suffix.length);
		const candidate = `${base}${suffix}`;
		if (!usedNames.has(candidate)) {
			usedNames.add(candidate);
			return candidate;
		}
		counter += 1;
	}

	throw new Error(`Unable to generate unique sanitized tool name for "${rawName}".`);
}

function isZodSchema(schema: unknown): schema is { _def?: Record<string, unknown>; _zod?: { def?: Record<string, unknown> } } {
	if (!schema || typeof schema !== 'object') return false;
	const rec = schema as Record<string, unknown>;
	return typeof rec._def === 'object' || typeof rec._zod === 'object';
}

function getZodDef(schema: unknown): Record<string, unknown> | null {
	if (!schema || typeof schema !== 'object') return null;
	const rec = schema as Record<string, unknown>;
	if (rec._zod && typeof rec._zod === 'object') {
		const zodObj = rec._zod as Record<string, unknown>;
		if (zodObj.def && typeof zodObj.def === 'object') {
			return zodObj.def as Record<string, unknown>;
		}
	}
	if (rec._def && typeof rec._def === 'object') {
		return rec._def as Record<string, unknown>;
	}
	return null;
}

function getDescription(schema: unknown, def?: Record<string, unknown> | null): string | undefined {
	if (schema && typeof schema === 'object') {
		const rec = schema as Record<string, unknown>;
		if (typeof rec.description === 'string' && rec.description.trim()) {
			return rec.description;
		}
	}
	if (def && typeof def.description === 'string' && def.description.trim()) {
		return def.description;
	}
	return undefined;
}

function zodToVertexSchema(schema: unknown): { schema: VertexOpenApiSchema; optional: boolean } {
	const def = getZodDef(schema);
	if (!def) {
		return { schema: { type: 'STRING' }, optional: false };
	}

	const typeName = String(def.typeName || def.type || '');
	const outerDescription = getDescription(schema, def);

	// Unwrap optional / default / nullable / effects
	if (typeName === 'ZodOptional' || typeName === 'optional') {
		const inner = zodToVertexSchema(def.innerType);
		return {
			schema: outerDescription ? { description: outerDescription, ...inner.schema } : inner.schema,
			optional: true,
		};
	}

	if (typeName === 'ZodDefault' || typeName === 'default') {
		const inner = zodToVertexSchema(def.innerType);
		return {
			schema: outerDescription ? { description: outerDescription, ...inner.schema } : inner.schema,
			optional: true,
		};
	}

	if (typeName === 'ZodNullable' || typeName === 'nullable') {
		const inner = zodToVertexSchema(def.innerType);
		return {
			schema: {
				...(outerDescription ? { description: outerDescription } : {}),
				...inner.schema,
				nullable: true,
			},
			optional: inner.optional,
		};
	}

	if (typeName === 'ZodEffects' || typeName === 'transform' || typeName === 'pipe') {
		const innerSchema = def.schema ?? def.in ?? def.innerType;
		const inner = zodToVertexSchema(innerSchema);
		return {
			schema: outerDescription ? { description: outerDescription, ...inner.schema } : inner.schema,
			optional: inner.optional,
		};
	}

	const result: VertexOpenApiSchema = {};
	if (outerDescription) {
		result.description = outerDescription;
	}

	if (typeName === 'ZodString' || typeName === 'string') {
		result.type = 'STRING';
		return { schema: result, optional: false };
	}

	if (typeName === 'ZodNumber' || typeName === 'number') {
		const checks = Array.isArray(def.checks) ? (def.checks as Array<Record<string, unknown>>) : [];
		const isInt = checks.some((c) => c.kind === 'int' || c.check === 'number_format');
		result.type = isInt ? 'INTEGER' : 'NUMBER';
		return { schema: result, optional: false };
	}

	if (typeName === 'ZodBoolean' || typeName === 'boolean') {
		result.type = 'BOOLEAN';
		return { schema: result, optional: false };
	}

	if (typeName === 'ZodLiteral' || typeName === 'literal') {
		const val = def.value ?? (Array.isArray(def.values) ? def.values[0] : undefined);
		if (typeof val === 'number') {
			result.type = Number.isInteger(val) ? 'INTEGER' : 'NUMBER';
		} else if (typeof val === 'boolean') {
			result.type = 'BOOLEAN';
		} else {
			result.type = 'STRING';
			if (val !== undefined) {
				result.enum = [String(val)];
			}
		}
		return { schema: result, optional: false };
	}

	if (typeName === 'ZodEnum' || typeName === 'enum') {
		result.type = 'STRING';
		if (Array.isArray(def.values)) {
			result.enum = def.values.map(String);
		} else if (def.entries && typeof def.entries === 'object') {
			result.enum = Object.values(def.entries as Record<string, unknown>).map(String);
		}
		return { schema: result, optional: false };
	}

	if (typeName === 'ZodNativeEnum') {
		result.type = 'STRING';
		if (def.values && typeof def.values === 'object') {
			result.enum = Object.values(def.values as Record<string, unknown>)
				.filter((v) => typeof v === 'string' || typeof v === 'number')
				.map(String);
		}
		return { schema: result, optional: false };
	}

	if (typeName === 'ZodArray' || typeName === 'array') {
		result.type = 'ARRAY';
		const itemSchema = def.type && typeof def.type === 'object' ? def.type : def.element;
		result.items = itemSchema ? zodToVertexSchema(itemSchema).schema : { type: 'STRING' };
		return { schema: result, optional: false };
	}

	if (typeName === 'ZodObject' || typeName === 'object') {
		result.type = 'OBJECT';
		const rawShape =
			typeof def.shape === 'function'
				? (def.shape as () => Record<string, unknown>)()
				: (def.shape as Record<string, unknown> | undefined);

		const properties: Record<string, VertexOpenApiSchema> = {};
		const required: string[] = [];

		if (rawShape && typeof rawShape === 'object') {
			for (const [key, propSchema] of Object.entries(rawShape)) {
				const converted = zodToVertexSchema(propSchema);
				properties[key] = converted.schema;
				if (!converted.optional) {
					required.push(key);
				}
			}
		}

		result.properties = properties;
		if (required.length > 0) {
			result.required = required;
		}
		return { schema: result, optional: false };
	}

	if (typeName === 'ZodUnion' || typeName === 'ZodDiscriminatedUnion' || typeName === 'union') {
		const options = Array.isArray(def.options) ? (def.options as unknown[]) : [];
		const nonNullOptions = options.filter((opt) => {
			const optDef = getZodDef(opt);
			const optType = String(optDef?.typeName || optDef?.type || '');
			return optType !== 'ZodNull' && optType !== 'null';
		});
		const hasNull = nonNullOptions.length < options.length;
		if (nonNullOptions.length > 0) {
			const first = zodToVertexSchema(nonNullOptions[0]);
			return {
				schema: {
					...(outerDescription ? { description: outerDescription } : {}),
					...first.schema,
					...(hasNull ? { nullable: true } : {}),
				},
				optional: first.optional,
			};
		}
	}

	result.type = 'STRING';
	return { schema: result, optional: false };
}

function mapJsonType(rawType: unknown): { type?: VertexSchemaType; nullable?: boolean } {
	if (Array.isArray(rawType)) {
		const nullable = rawType.includes('null');
		const nonNull = rawType.find((t) => t !== 'null');
		const mapped = mapJsonType(nonNull);
		return { ...mapped, ...(nullable ? { nullable: true } : {}) };
	}

	if (typeof rawType !== 'string') {
		return {};
	}

	switch (rawType.toLowerCase()) {
		case 'string':
			return { type: 'STRING' };
		case 'number':
			return { type: 'NUMBER' };
		case 'integer':
			return { type: 'INTEGER' };
		case 'boolean':
			return { type: 'BOOLEAN' };
		case 'array':
			return { type: 'ARRAY' };
		case 'object':
			return { type: 'OBJECT' };
		default:
			return { type: 'STRING' };
	}
}

export function jsonSchemaToVertexSchema(rawSchema: unknown): VertexOpenApiSchema | undefined {
	if (!rawSchema || typeof rawSchema !== 'object') {
		return undefined;
	}

	if (isZodSchema(rawSchema)) {
		return zodToVertexSchema(rawSchema).schema;
	}

	const input = rawSchema as Record<string, unknown>;
	const out: VertexOpenApiSchema = {};

	if (typeof input.description === 'string' && input.description.trim()) {
		out.description = input.description;
	}

	if (input.nullable === true) {
		out.nullable = true;
	}

	// Handle simple anyOf / oneOf (common in Pydantic / LangChain nullable schemas)
	const unionBranches = Array.isArray(input.anyOf)
		? input.anyOf
		: Array.isArray(input.oneOf)
			? input.oneOf
			: null;

	if (unionBranches && unionBranches.length > 0) {
		const nonNull = unionBranches.filter(
			(b) => b && typeof b === 'object' && (b as Record<string, unknown>).type !== 'null',
		);
		const hasNull = nonNull.length < unionBranches.length;
		if (nonNull.length > 0) {
			const primary = jsonSchemaToVertexSchema(nonNull[0]) ?? { type: 'STRING' };
			return {
				...primary,
				...(out.description && !primary.description ? { description: out.description } : {}),
				...(hasNull ? { nullable: true } : {}),
			};
		}
	}

	const mappedType = mapJsonType(input.type);
	if (mappedType.type) {
		out.type = mappedType.type;
	} else if (input.properties && typeof input.properties === 'object') {
		out.type = 'OBJECT';
	} else if (input.items && typeof input.items === 'object') {
		out.type = 'ARRAY';
	}

	if (mappedType.nullable) {
		out.nullable = true;
	}

	if (Array.isArray(input.enum) && input.enum.length > 0) {
		out.enum = input.enum.map(String);
		if (!out.type) {
			out.type = 'STRING';
		}
	}

	if (typeof input.format === 'string' && input.format.trim()) {
		out.format = input.format;
	}

	if (typeof input.minimum === 'number') out.minimum = input.minimum;
	if (typeof input.maximum === 'number') out.maximum = input.maximum;
	if (typeof input.minItems === 'number') out.minItems = input.minItems;
	if (typeof input.maxItems === 'number') out.maxItems = input.maxItems;

	if (out.type === 'ARRAY') {
		out.items = input.items ? (jsonSchemaToVertexSchema(input.items) ?? { type: 'STRING' }) : { type: 'STRING' };
	}

	if (out.type === 'OBJECT') {
		const rawProps =
			input.properties && typeof input.properties === 'object'
				? (input.properties as Record<string, unknown>)
				: {};
		const properties: Record<string, VertexOpenApiSchema> = {};
		for (const [propKey, propSchema] of Object.entries(rawProps)) {
			const convertedProp = jsonSchemaToVertexSchema(propSchema);
			if (convertedProp) {
				properties[propKey] = convertedProp;
			}
		}
		out.properties = properties;

		if (Array.isArray(input.required)) {
			const validRequired = input.required
				.filter((r): r is string => typeof r === 'string' && r in properties);
			if (validRequired.length > 0) {
				out.required = validRequired;
			}
		}
	}

	return out;
}

function isEmptyObjectParameters(schema: VertexOpenApiSchema | undefined): boolean {
	if (!schema) return true;
	if (schema.type !== 'OBJECT') return false;
	const propCount = schema.properties ? Object.keys(schema.properties).length : 0;
	return propCount === 0;
}

export function convertToolsToVertexDeclarations(rawTools: GenericToolLike[]): ToolConversionResult {
	const sanitizedToOriginal = new Map<string, string>();
	const originalToSanitized = new Map<string, string>();
	const usedNames = new Set<string>();
	const declarations: VertexFunctionDeclaration[] = [];

	for (const rawTool of rawTools) {
		const originalName = rawTool.function?.name || rawTool.name || 'tool';
		const description = rawTool.function?.description || rawTool.description || '';
		const rawSchema = rawTool.function?.parameters ?? rawTool.schema ?? rawTool.parameters;

		const sanitizedName = sanitizeToolName(originalName, usedNames);
		sanitizedToOriginal.set(sanitizedName, originalName);
		if (!originalToSanitized.has(originalName)) {
			originalToSanitized.set(originalName, sanitizedName);
		}

		const convertedSchema = jsonSchemaToVertexSchema(rawSchema);
		const declaration: VertexFunctionDeclaration = {
			name: sanitizedName,
			description,
		};

		// 0-parameter tools MUST omit parameters completely
		if (convertedSchema && !isEmptyObjectParameters(convertedSchema)) {
			declaration.parameters = convertedSchema;
		}

		declarations.push(declaration);
	}

	return {
		tools: declarations.length > 0 ? [{ functionDeclarations: declarations }] : undefined,
		sanitizedToOriginal,
		originalToSanitized,
	};
}