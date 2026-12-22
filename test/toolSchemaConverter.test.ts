import { describe, expect, it } from 'vitest';
import {
	convertToolsToVertexDeclarations,
	jsonSchemaToVertexSchema,
} from '../nodes/LmChatGoogleVertexAutoCache/schemas/toolSchemaConverter';

describe('Tool schema converter', () => {
	it('omits parameters completely for 0-argument tools', () => {
		const result = convertToolsToVertexDeclarations([
			{
				name: 'get_current_time',
				description: 'Returns server time',
				schema: {
					type: 'object',
					properties: {},
					additionalProperties: false,
					$schema: 'http://json-schema.org/draft-07/schema#',
				},
			},
		]);

		const decl = result.tools?.[0].functionDeclarations[0];
		expect(decl).toEqual({
			name: 'get_current_time',
			description: 'Returns server time',
		});
		expect('parameters' in decl!).toBe(false);
	});

	it('sanitizes invalid tool names and preserves bidirectional mapping', () => {
		const result = convertToolsToVertexDeclarations([
			{ name: 'My Weather Tool!', description: 'Weather', schema: { type: 'object', properties: {} } },
			{ name: '123-start', description: 'Numeric prefix', schema: { type: 'object', properties: {} } },
		]);

		const names = result.tools?.[0].functionDeclarations.map((d) => d.name);
		expect(names).toEqual(['My_Weather_Tool_', '_123-start']);
		expect(result.sanitizedToOriginal.get('My_Weather_Tool_')).toBe('My Weather Tool!');
		expect(result.sanitizedToOriginal.get('_123-start')).toBe('123-start');
		expect(result.originalToSanitized.get('My Weather Tool!')).toBe('My_Weather_Tool_');
	});

	it('converts nested objects, arrays, enums, and strips unsupported JSON schema keys', () => {
		const converted = jsonSchemaToVertexSchema({
			$schema: 'http://json-schema.org/draft-07/schema#',
			type: 'object',
			additionalProperties: false,
			properties: {
				priority: { type: 'string', enum: ['low', 'high'], default: 'low' },
				tags: { type: 'array', items: { type: 'string' } },
				meta: {
					type: 'object',
					additionalProperties: false,
					properties: {
						retries: { type: 'integer' },
					},
					required: ['retries'],
				},
			},
			required: ['priority', 'meta'],
		});

		expect(converted).toEqual({
			type: 'OBJECT',
			properties: {
				priority: { type: 'STRING', enum: ['low', 'high'] },
				tags: { type: 'ARRAY', items: { type: 'STRING' } },
				meta: {
					type: 'OBJECT',
					properties: {
						retries: { type: 'INTEGER' },
					},
					required: ['retries'],
				},
			},
			required: ['priority', 'meta'],
		});
	});
});