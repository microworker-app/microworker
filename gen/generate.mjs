#!/usr/bin/env node
/**
 * THE CLIENT LIBRARIES' OPERATIONS AND TYPES, GENERATED FROM THE API'S OWN DOCUMENT (2026-11-30, session microworker-b7 ·
 * helper A). The API audit found the SDKs two months behind: 22 of 60 operations, 5 of 7 statuses, no `fund`. From now on
 * every operation of https://microworker.app/api/v1/openapi.json is a method of both libraries, written by this script:
 *
 *   node gen/generate.mjs <openapi.json>     (from sdk/; the API's spec, e.g. curl -s https://microworker.app/api/v1/openapi.json)
 *
 * writes js/src/generated.ts (every schema as a TypeScript type + one method per operation) and
 * python/src/microworker/_generated.py (one method per operation, snake_case). The hand-written parts — the transport,
 * retries, errors, webhook signatures and a few helpers (pauseTask, iterateTasks, uploadTaskMedia …) — stay in
 * js/src/client.ts and python/src/microworker/_client.py. Re-run it when the API adds an operation; the tests compare
 * the generated method list with the spec.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const specPath = process.argv[2];
if (!specPath) { console.error('usage: node gen/generate.mjs <openapi.json>'); process.exit(2); }
const spec = JSON.parse(fs.readFileSync(specPath, 'utf8'));
const schemas = spec.components?.schemas || {};

// ── shared ─────────────────────────────────────────────────────────────────────────────────────────────────────────
const refName = (ref) => ref.split('/').pop();
const operations = [];
for (const [p, byMethod] of Object.entries(spec.paths)) {
  for (const [method, op] of Object.entries(byMethod)) {
    const params = op.parameters || [];
    const pathParams = [...p.matchAll(/\{(\w+)\}/g)].map((m) => {
      const decl = params.find((x) => x.in === 'path' && x.name === m[1]);
      // `{id}` reads as what it is: /tasks/{id} → task_id, /submissions/{id} → submission_id.
      const before = p.slice(0, m.index).split('/').filter(Boolean).pop() || '';
      const label = m[1] === 'id' && before ? `${before.replace(/ies$/, 'y').replace(/s$/, '')}_id` : m[1];
      return { name: m[1], label, integer: decl?.schema?.type === 'integer', description: decl?.description || '' };
    });
    const query = params.filter((x) => x.in === 'query');
    const content = op.requestBody?.content || {};
    const body = content['application/json'] ? { kind: 'json', schema: content['application/json'].schema, required: !!op.requestBody.required }
      : content['multipart/form-data'] ? { kind: 'form', required: true } : null;
    const okCode = Object.keys(op.responses || {}).find((c) => /^2/.test(c));
    const okContent = okCode ? op.responses[okCode].content || {} : {};
    const raw = !okContent['application/json'] && Object.keys(okContent).length > 0;
    operations.push({
      id: op.operationId, method: method.toUpperCase(), path: p, pathParams, query, body, raw,
      response: okContent['application/json']?.schema || null, summary: op.summary || '', description: op.description || '',
      scope: op['x-scope'] || 'read', tag: (op.tags || [])[0] || '', public: Array.isArray(op.security) && op.security.length === 0
    });
  }
}
operations.sort((a, b) => a.id.localeCompare(b.id));
const oneLine = (s, max = 320) => {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1).replace(/\s+\S*$/, '')} …` : t;
};
const docsUrl = (op) => (op.tag ? `https://microworker.app/api-docs/#tag/${op.tag.toLowerCase().replace(/\s+/g, '-')}/${op.method}${op.path}` : 'https://microworker.app/api-docs/');

// ── TypeScript ─────────────────────────────────────────────────────────────────────────────────────────────────────
const TS_KEY = /^[A-Za-z_$][\w$]*$/;
const tsDoc = (text, indent) => {
  const t = oneLine(text, 600).replace(/\*\//g, '*\\/');
  return t ? `${indent}/** ${t} */\n` : '';
};
function ts(schema, depth = 0) {
  if (!schema || typeof schema !== 'object') return 'unknown';
  if (schema.$ref) return refName(schema.$ref);
  if (Array.isArray(schema.enum)) return schema.enum.map((v) => JSON.stringify(v)).join(' | ') || 'never';
  if (schema.const !== undefined) return JSON.stringify(schema.const);
  for (const k of ['oneOf', 'anyOf']) if (Array.isArray(schema[k])) return schema[k].map((s) => ts(s, depth)).join(' | ');
  if (Array.isArray(schema.allOf)) return schema.allOf.map((s) => ts(s, depth)).join(' & ');
  if (Array.isArray(schema.type)) return [...new Set(schema.type.map((t) => ts({ ...schema, type: t }, depth)))].join(' | ');
  const pad = '  '.repeat(depth + 1);
  switch (schema.type) {
    case 'string': return 'string';
    case 'integer': case 'number': return 'number';
    case 'boolean': return 'boolean';
    case 'null': return 'null';
    case 'array': return `Array<${ts(schema.items, depth)}>`;
    default: {
      if (!schema.properties) return schema.additionalProperties && typeof schema.additionalProperties === 'object' ? `Record<string, ${ts(schema.additionalProperties, depth)}>` : 'Record<string, unknown>';
      const req = new Set(schema.required || []);
      const lines = Object.entries(schema.properties).map(([k, v]) =>
        `${tsDoc(v?.description, pad)}${pad}${TS_KEY.test(k) ? k : JSON.stringify(k)}${req.has(k) ? '' : '?'}: ${ts(v, depth + 1)};`);
      if (schema.additionalProperties) lines.push(`${pad}[key: string]: unknown;`);
      return `{\n${lines.join('\n')}\n${'  '.repeat(depth)}}`;
    }
  }
}
const camel = (s) => s.replace(/[_-](\w)/g, (_, c) => c.toUpperCase());
function tsMethod(op) {
  const args = op.pathParams.map((p) => `${camel(p.label)}: ${p.integer ? 'number' : 'string'}`);
  if (op.body?.kind === 'json') args.push(`body${op.body.required ? '' : '?'}: ${ts(op.body.schema, 1)}`);
  if (op.body?.kind === 'form') args.push('form: FormData');
  if (op.query.length) {
    const fields = op.query.map((q) => `${TS_KEY.test(q.name) ? q.name : JSON.stringify(q.name)}?: ${ts(q.schema, 2)}`).join('; ');
    args.push(`query?: { ${fields} }`);
  }
  const ret = op.raw ? 'RawResponse' : op.response ? ts(op.response, 1) : 'Record<string, unknown>';
  const pathExpr = '`' + op.path.replace(/\{(\w+)\}/g, (_, n) => `\${seg(${camel(op.pathParams.find((p) => p.name === n).label)})}`) + '`';
  const opts = [op.query.length ? 'query' : '', op.body?.kind === 'json' ? 'json: body' : '', op.body?.kind === 'form' ? 'form' : '', op.raw ? 'raw: true' : '', op.public ? 'noKey: true' : '']
    .filter(Boolean).map((x) => (x === 'query' ? 'query: query as Query | undefined' : x));
  const doc = [
    `  /**`,
    `   * ${oneLine(op.summary, 200).replace(/\*\//g, '*\\/')} — \`${op.method} ${op.path}\`${op.public ? ' (no key needed)' : `, scope \`${op.scope}\``}.`,
    ...(op.description ? [`   *`, ...wrap(oneLine(op.description, 900), 110).map((l) => `   * ${l.replace(/\*\//g, '*\\/')}`)] : []),
    `   * @see ${docsUrl(op)}`,
    `   */`
  ].join('\n');
  return `${doc}\n  ${op.id}(${args.join(', ')}): Promise<${ret}> {\n    return this.request('${op.method}', ${pathExpr}${opts.length ? `, { ${opts.join(', ')} }` : ''});\n  }`;
}
function wrap(text, width) {
  const out = [];
  let line = '';
  for (const word of text.split(' ')) {
    if ((line + ' ' + word).trim().length > width) { out.push(line.trim()); line = word; } else line += ' ' + word;
  }
  if (line.trim()) out.push(line.trim());
  return out;
}

const tsOut = [
  '// GENERATED by sdk/gen/generate.mjs from the API\'s OpenAPI document — do not edit by hand; run the generator again.',
  `// ${spec.info?.title || 'Microworker API'} ${spec.info?.version || ''}: ${operations.length} operations, ${Object.keys(schemas).length} schemas.`,
  '/* eslint-disable */',
  '',
  '/** What a call that answers a file (a proof screenshot, a CSV) returns. */',
  'export interface RawResponse { data: ArrayBuffer; contentType: string | null }',
  '',
  'export type Query = Record<string, string | number | boolean | undefined | null>;',
  'export interface CallOptions { query?: Query; json?: unknown; form?: FormData; raw?: boolean; noKey?: boolean }',
  '',
  ...Object.entries(schemas).map(([name, s]) => `${tsDoc(s.description, '')}export type ${name} = ${ts(s, 0)};\n`),
  `/** The events a webhook endpoint can receive. */\nexport type WebhookEventType = ${Object.keys(spec.webhooks || {}).map((k) => JSON.stringify(k)).join(' | ') || 'string'};`,
  `/** A proof's status (see "Proof lifecycle" in the reference). */\nexport type SubmissionStatus = ${(schemas.Submission?.properties?.status?.enum || ['string']).map((k) => JSON.stringify(k)).join(' | ')};`,
  "/** A key's scopes. */\nexport type Scope = 'read' | 'tasks' | 'fund' | 'review' | 'conversions';",
  '',
  '/** Every operation: its method, path and scope — the table the tests hold to the API\'s document. */',
  `export const OPERATIONS = ${JSON.stringify(Object.fromEntries(operations.map((o) => [o.id, { method: o.method, path: o.path, scope: o.scope }])), null, 2)} as const;`,
  '',
  'const seg = (v: string | number) => encodeURIComponent(String(v));',
  '',
  '/** One method per API operation. The Microworker class (client.ts) adds the transport and the helpers. */',
  'export abstract class MicroworkerApi {',
  '  /** Send one request to any v1 path: every generated method goes through it. */',
  '  abstract request<T>(method: string, path: string, opts?: CallOptions): Promise<T>;',
  '',
  operations.map(tsMethod).join('\n\n'),
  '}',
  ''
].join('\n');
fs.writeFileSync(path.join(here, '..', 'js', 'src', 'generated.ts'), tsOut);

// ── Python ─────────────────────────────────────────────────────────────────────────────────────────────────────────
const snake = (s) => s.replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/[-]/g, '_').toLowerCase();
const PY_RESERVED = new Set(['from', 'import', 'class', 'def', 'global', 'type', 'id', 'format', 'filter']);
const pyName = (s) => (PY_RESERVED.has(s) ? `${s}_` : s);
function pyMethod(op) {
  const args = ['self', ...op.pathParams.map((p) => `${pyName(snake(p.label))}: ${p.integer ? 'int' : 'str'}`)];
  if (op.body?.kind === 'json') args.push(op.body.required ? 'body: Mapping[str, Any]' : 'body: Optional[Mapping[str, Any]] = None');
  if (op.body?.kind === 'form') args.push('parts: Sequence[Tuple[str, Optional[str], Optional[str], bytes]]');
  for (const q of op.query) args.push(`${pyName(snake(q.name))}: Any = None`);
  const pathExpr = 'f"' + op.path.replace(/\{(\w+)\}/g, (_, n) => `{_seg(${pyName(snake(op.pathParams.find((p) => p.name === n).label))})}`) + '"';
  const kw = [];
  if (op.query.length) kw.push(`query={${op.query.map((q) => `"${q.name}": ${pyName(snake(q.name))}`).join(', ')}}`);
  if (op.body?.kind === 'json') kw.push(op.body.required ? 'json_body=body' : 'json_body=body');
  if (op.body?.kind === 'form') kw.push('multipart=list(parts)');
  if (op.raw) kw.push('raw=True');
  if (op.public) kw.push('no_key=True');
  const doc = [`${oneLine(op.summary, 200)} — ${op.method} ${op.path}${op.public ? ' (no key needed)' : `, scope "${op.scope}"`}.`];
  if (op.description) doc.push('', ...wrap(oneLine(op.description, 900).replace(/\\/g, '\\\\').replace(/"""/g, "'''"), 100));
  doc.push('', `See ${docsUrl(op)}`);
  return `    def ${snake(op.id)}(${args.join(', ')}) -> Any:\n        """${doc.join('\n        ')}\n        """\n        return self._request("${op.method}", ${pathExpr}${kw.length ? ', ' + kw.join(', ') : ''})`;
}
const pyOut = [
  '# GENERATED by sdk/gen/generate.mjs from the API\'s OpenAPI document — do not edit by hand; run the generator again.',
  `# ${spec.info?.title || 'Microworker API'} ${spec.info?.version || ''}: ${operations.length} operations.`,
  '"""One method per API operation. :class:`microworker.Microworker` adds the transport and the helpers."""',
  'from __future__ import annotations',
  '',
  'from typing import Any, Mapping, Optional, Sequence, Tuple, Union',
  'from urllib import parse',
  '',
  '',
  'def _seg(value: Union[int, str]) -> str:',
  '    return parse.quote(str(value), safe="")',
  '',
  '',
  '#: Every operation: its method, path and scope — the table the tests hold to the API\'s document.',
  `OPERATIONS = {\n${operations.map((o) => `    "${snake(o.id)}": ("${o.method}", "${o.path}", "${o.scope}"),`).join('\n')}\n}`,
  '',
  '',
  'class _Operations:',
  '    """Mixed into :class:`microworker.Microworker`."""',
  '',
  '    def _request(self, method: str, path: str, **kwargs: Any) -> Any:  # pragma: no cover - the client defines it',
  '        raise NotImplementedError',
  '',
  operations.map(pyMethod).join('\n\n'),
  ''
].join('\n');
fs.writeFileSync(path.join(here, '..', 'python', 'src', 'microworker', '_generated.py'), pyOut);
console.log(`generated ${operations.length} operations and ${Object.keys(schemas).length} schemas`);
