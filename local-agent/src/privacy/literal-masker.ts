// Mask literals, not statements. Parses TypeScript with Babel (never executes it), finds
// secret string literals and comments, and verifies that a set of masking spans only
// touches literal or comment interiors and leaves the program structure unchanged.
//
// All public offsets are Unicode code points, matching Python and gate.ts. Babel offsets
// are UTF-16 code units and are converted here. Failures carry fixed messages only, never
// source text.
import { parse } from '@babel/parser';

export class UnsupportedCodeError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = 'UnsupportedCodeError';
  }
}

export type Span = [number, number];

interface AstNode {
  type: string;
  start: number;
  end: number;
  [key: string]: any; // eslint-disable-line @typescript-eslint/no-explicit-any
}
interface Comment {
  type: 'CommentLine' | 'CommentBlock';
  start: number;
  end: number;
}
interface Parsed {
  program: AstNode;
  comments: Comment[];
}

/** Same width as a real vault token, so the verified preview matches what is sent. */
const PLACEHOLDER = `[[PRIVATE_${'0'.repeat(32)}]]`;
const KEYWORD =
  'password|passwd|secret|token|api[_-]?key|access[_-]?key|authorization';
const SECRET_NAME = new RegExp(`(?:${KEYWORD})$|^pwd$`, 'i');
// Comment text is prose, so keep the original assignment heuristic, clipped per comment.
// No leading name-character run: a keyword may sit anywhere in a name, and a prefix run
// makes matching quadratic on long hyphenated text.
const ASSIGNMENT_PREFIX = new RegExp(
  `(?:${KEYWORD}|(?<![\\p{L}\\p{N}_])pwd)\\b["']?\\s*[:=]`,
  'iu',
);
const COMMENT_ASSIGNMENT = new RegExp(
  `${ASSIGNMENT_PREFIX.source}\\s*([^\\r\\n]+)`,
  'giu',
);

function parseSource(source: string): Parsed {
  try {
    const file = parse(source, {
      sourceType: 'module',
      plugins: ['typescript'],
      ranges: true,
      tokens: true,
      errorRecovery: false,
    }) as unknown as { program: AstNode; comments: Comment[] };
    return { program: file.program, comments: file.comments ?? [] };
  } catch {
    throw new UnsupportedCodeError('Unsupported or invalid TypeScript');
  }
}

/** Maps between UTF-16 unit indexes and code point indexes for one source text. */
class Offsets {
  readonly length: number;
  private readonly toPoint: Int32Array;
  private readonly toUnit: number[] = [];

  constructor(source: string) {
    this.toPoint = new Int32Array(source.length + 1).fill(-1);
    let point = 0;
    for (let unit = 0; unit < source.length; ) {
      this.toPoint[unit] = point;
      this.toUnit.push(unit);
      const code = source.charCodeAt(unit);
      const next = source.charCodeAt(unit + 1);
      const pair =
        code >= 0xd800 && code <= 0xdbff && next >= 0xdc00 && next <= 0xdfff;
      unit += pair ? 2 : 1;
      point++;
    }
    this.toPoint[source.length] = point;
    this.toUnit.push(source.length);
    this.length = point;
  }

  point(unit: number): number {
    const point = this.toPoint[unit];
    if (point === undefined || point < 0)
      throw new UnsupportedCodeError('Span cannot be placed safely');
    return point;
  }

  unit(point: number): number {
    const unit = this.toUnit[point];
    if (!Number.isInteger(point) || point < 0 || unit === undefined)
      throw new UnsupportedCodeError('Span cannot be placed safely');
    return unit;
  }
}

function children(node: AstNode): AstNode[] {
  const found: AstNode[] = [];
  for (const [key, value] of Object.entries(node)) {
    if (key === 'loc' || key === 'extra' || key === 'range') continue;
    if (key.endsWith('Comments') || key === 'comments' || key === 'tokens')
      continue;
    for (const item of Array.isArray(value) ? value : [value])
      if (item && typeof item === 'object' && typeof item.type === 'string')
        found.push(item as AstNode);
  }
  return found;
}

/** Walks every node without recursion, so hostile nesting cannot exhaust the stack. */
function walk(root: AstNode, visit: (node: AstNode) => void): void {
  const stack = [root];
  for (let node = stack.pop(); node; node = stack.pop()) {
    visit(node);
    stack.push(...children(node));
  }
}

const isQuoted = (node: AstNode) =>
  node.type === 'StringLiteral' || node.type === 'DirectiveLiteral';

function interiors(source: string, node: AstNode): Span[] {
  if (isQuoted(node)) {
    const quote = source[node.start];
    if ((quote !== '"' && quote !== "'") || source[node.end - 1] !== quote)
      throw new UnsupportedCodeError('Span cannot be placed safely');
    return node.end - node.start > 2 ? [[node.start + 1, node.end - 1]] : [];
  }
  const ranges: Span[] = [];
  const quasis: AstNode[] = node.type === 'TemplateElement' ? [node] : node.quasis;
  for (const quasi of quasis) {
    const before = source[quasi.start - 1];
    const after = source[quasi.end];
    if (
      (before !== '`' && before !== '}') ||
      (after !== '`' && after !== '$')
    )
      throw new UnsupportedCodeError('Span cannot be placed safely');
    if (quasi.end > quasi.start) ranges.push([quasi.start, quasi.end]);
  }
  return ranges;
}

// Type assertions do not interrupt literal adjacency or change a property name.
const TRANSPARENT = new Set([
  'TSAsExpression',
  'TSTypeAssertion',
  'TSNonNullExpression',
  'TSSatisfiesExpression',
  'TSInstantiationExpression',
]);

function unwrap(node: AstNode): AstNode {
  while (TRANSPARENT.has(node.type)) node = node.expression;
  return node;
}

function literalName(node: AstNode): string | undefined {
  node = unwrap(node);
  if (node.type === 'StringLiteral') return node.value;
  if (node.type === 'TemplateLiteral' && !node.expressions.length)
    return node.quasis[0].value.cooked ?? undefined;
  return undefined;
}

function nameOf(node: AstNode | null | undefined): string | undefined {
  if (!node) return undefined;
  node = unwrap(node);
  switch (node.type) {
    case 'Identifier':
      return node.name;
    case 'PrivateName':
      return node.id.name;
    case 'StringLiteral':
    case 'TemplateLiteral':
      return literalName(node);
    case 'MemberExpression':
    case 'OptionalMemberExpression':
      return node.computed
        ? literalName(node.property)
        : node.property.type === 'Identifier' ||
            node.property.type === 'PrivateName'
          ? nameOf(node.property)
          : undefined;
    default:
      return undefined;
  }
}

const isSecret = (name: string | undefined) =>
  name !== undefined && SECRET_NAME.test(name);

const isMember = (node: AstNode) =>
  node.type === 'MemberExpression' || node.type === 'OptionalMemberExpression';

// Only binding positions count: neither a destructuring key nor a default value
// declares a name. Assignment targets use the same patterns as declarations.
function targets(pattern: AstNode, visit: (target: AstNode) => void): void {
  const stack = [pattern];
  while (stack.length) {
    const node = unwrap(stack.pop()!);
    switch (node.type) {
      case 'ObjectPattern':
        for (const prop of node.properties)
          stack.push(prop.type === 'RestElement' ? prop.argument : prop.value);
        break;
      case 'ArrayPattern':
        stack.push(...node.elements.filter(Boolean));
        break;
      case 'AssignmentPattern': stack.push(node.left); break;
      case 'RestElement': stack.push(node.argument); break;
      case 'TSParameterProperty': stack.push(node.parameter); break;
      default: visit(node);
    }
  }
}

const FUNCTION_SCOPES = new Set([
  'FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression',
  'ObjectMethod', 'ClassMethod', 'ClassPrivateMethod',
]);
const BLOCK_SCOPES = new Set([
  'BlockStatement', 'CatchClause', 'ForStatement', 'ForInStatement',
  'ForOfStatement', 'SwitchStatement', 'ClassExpression',
]);
const VALUE_DECLARATIONS = new Set([
  'FunctionDeclaration', 'ClassDeclaration', 'TSDeclareFunction',
  'TSEnumDeclaration', 'TSModuleDeclaration', 'TSImportEqualsDeclaration',
]);
const MUTATORS = new Set(['assign', 'defineProperty', 'defineProperties', 'set', 'deleteProperty']);

/** Resolve the two built-in receivers used for exceptions. Collect bindings
 * before resolving uses, including later declarations and hoisted var.
 * A direct write to a built-in or its methods invalidates trust file-wide. */
function builtinReferences(program: AstNode): Set<AstNode> {
  interface Scope { parent?: Scope; shadowed: Set<string> }
  const root: Scope = { shadowed: new Set() };
  const scopes = [root];
  const references = new Map<AstNode, Scope>();
  const writes = new Set<AstNode>();
  const changed = new Set<string>();
  const builtin = (id: AstNode) => id.type === 'Identifier' &&
    (id.name === 'Buffer' || id.name === 'Object');
  const bind = (scope: Scope, pattern: AstNode) => targets(pattern, (id) => {
    if (builtin(id)) scope.shadowed.add(id.name);
  });
  const write = (target: AstNode) => {
    const id = isMember(target) ? unwrap(target.object) : target;
    if (builtin(id)) writes.add(id);
    // Both globalThis.Buffer and globalThis.Buffer.alloc can replace the API.
    const member = isMember(id) ? id : target;
    if (isMember(member)) {
      const base = unwrap(member.object);
      if (base.type === 'Identifier' && (base.name === 'globalThis' || base.name === 'global'))
        changed.add(nameOf(member) ?? '');
    }
  };
  const stack = [{ node: program, scope: root, vars: root }];
  for (let entry = stack.pop(); entry; entry = stack.pop()) {
    const { node } = entry;
    let { scope, vars } = entry;
    if (builtin(node)) references.set(node, scope);
    if (node.id && VALUE_DECLARATIONS.has(node.type)) bind(scope, node.id);
    const fn = FUNCTION_SCOPES.has(node.type);
    const varScope = fn || node.type === 'StaticBlock' || node.type === 'TSModuleBlock';
    if (varScope || BLOCK_SCOPES.has(node.type)) {
      scope = { parent: scope, shadowed: new Set() };
      scopes.push(scope);
      if (varScope) vars = scope;
      if (node.id) bind(scope, node.id);
      if (fn) for (const param of node.params) bind(scope, param);
      if (node.type === 'CatchClause' && node.param) bind(scope, node.param);
    }
    switch (node.type) {
      case 'VariableDeclaration':
        for (const decl of node.declarations) bind(node.kind === 'var' ? vars : scope, decl.id);
        break;
      case 'ImportDeclaration':
        if (node.importKind === 'type') break;
        for (const spec of node.specifiers) {
          if (spec.importKind === 'type') continue;
          if (spec.type === 'ImportSpecifier' && nameOf(spec.imported) === 'Buffer' &&
              spec.local.name === 'Buffer' && ['node:buffer', 'buffer'].includes(node.source.value))
            continue;
          bind(scope, spec.local);
        }
        break;
      case 'AssignmentExpression':
      case 'ForOfStatement':
      case 'ForInStatement':
        targets(node.left, write);
        break;
      case 'UpdateExpression':
        targets(node.argument, write);
        break;
      case 'UnaryExpression':
        if (node.operator === 'delete') targets(node.argument, write);
        break;
      case 'CallExpression':
      case 'OptionalCallExpression': {
        const callee = unwrap(node.callee);
        if (node.arguments.length && isMember(callee) && MUTATORS.has(nameOf(callee) ?? '') &&
            ['Object', 'Reflect'].includes(unwrap(callee.object).name))
          write(unwrap(node.arguments[0]));
        break;
      }
    }
    for (const child of children(node)) stack.push({ node: child, scope, vars });
  }
  for (const scope of scopes)
    for (const name of scope.parent?.shadowed ?? []) scope.shadowed.add(name);
  for (const id of writes)
    if (!references.get(id)?.shadowed.has(id.name)) changed.add(id.name);
  const trusted = new Set<AstNode>();
  for (const [id, scope] of references)
    if (!scope.shadowed.has(id.name) && !changed.has(id.name)) trusted.add(id);
  return trusted;
}

interface Analysis {
  structural: Set<AstNode>;
  sizes: Set<AstNode>;
}

/**
 * Literals whose value is program structure, not data: property keys, computed member
 * names and module specifiers. They are never masked as secret values, and the verifier
 * keeps their value so masking one blocks instead of changing the program.
 */
function analyze(program: AstNode, hints = false): Analysis {
  const builtins = builtinReferences(program);
  const sizes = new Set<AstNode>();
  const found = new Set<AstNode>();
  const add = (node: AstNode | null | undefined) => {
    if (node) found.add(node);
  };
  walk(program, (node) => {
    switch (node.type) {
      case 'DirectiveLiteral':
        // Only assignment text in a directive prologue is editable. In
        // particular, replacing "use strict" could change the program.
        return ASSIGNMENT_PREFIX.test(node.value) ? undefined : add(node);
      case 'ObjectProperty':
      case 'ObjectMethod':
      case 'ClassProperty':
      case 'ClassMethod':
      case 'ClassAccessorProperty':
      case 'TSPropertySignature':
      case 'TSMethodSignature':
      case 'TSDeclareMethod':
        return add(node.key);
      case 'TSEnumMember':
        return add(node.id);
      case 'ImportSpecifier':
        add(node.imported);
        return add(node.local);
      case 'ExportSpecifier':
        add(node.local);
        return add(node.exported);
      case 'TSImportType':
        return add(node.argument);
      case 'TSIndexedAccessType':
        return add(node.indexType);
      case 'BinaryExpression':
        // The left operand names a property just like the index of obj[key].
        return node.operator === 'in' ? add(node.left) : undefined;
      case 'MemberExpression':
      case 'OptionalMemberExpression':
        return node.computed ? add(node.property) : undefined;
      case 'ImportDeclaration':
      case 'ExportAllDeclaration':
      case 'ExportNamedDeclaration':
      case 'ImportExpression':
        return add(node.source);
      case 'TSExternalModuleReference':
        return add(node.expression);
      case 'TSModuleDeclaration':
        return add(node.id);
      case 'CallExpression':
      case 'OptionalCallExpression': {
        for (const size of sizesOf(node, hints, builtins)) sizes.add(size);
        const callee = unwrap(node.callee);
        if (isMember(callee) && nameOf(callee) === 'hasOwn') {
          const receiver = unwrap(callee.object);
          const [object, key] = node.arguments;
          if (receiver.name === 'Object' && builtins.has(receiver) && key &&
              object.type !== 'SpreadElement' && key.type !== 'SpreadElement')
            return add(key);
        }
        if (
          (node.callee.type === 'Identifier' && node.callee.name === 'require') ||
          node.callee.type === 'Import'
        )
          return add(node.arguments[0]);
      }
    }
  });
  // A computed key or module path depends on its whole expression, including
  // template elements and interpolations. Set iteration visits added nodes once.
  for (const node of found)
    for (const child of children(node)) found.add(child);
  return { structural: found, sizes };
}

// Names like maxToken or MAX_TOKEN hold limits, not secrets, so a number there is ordinary.
const NUMERIC_NAME_OK =
  /^(?:max|min|total|num|count|limit|size|length|ttl)(?:[_-]|[A-Z])|^(?:MAX|MIN|TOTAL|NUM|COUNT|LIMIT|SIZE|LENGTH|TTL)_/;

// Node's Buffer allocators take a byte count as argument 0 by API contract, not data.
const BUFFER_ALLOCATORS = new Set(['alloc', 'allocUnsafe', 'allocUnsafeSlow']);
const isBufferAllocator = (callee: AstNode, builtins: Set<AstNode>): boolean =>
  callee.type === 'MemberExpression' &&
  !callee.computed &&
  callee.object.type === 'Identifier' &&
  callee.object.name === 'Buffer' &&
  builtins.has(callee.object) &&
  callee.property.type === 'Identifier' &&
  BUFFER_ALLOCATORS.has(callee.property.name);

/** A plain decimal literal written directly: no sign, parentheses, cast or other wrapper. */
function directDecimal(node: AstNode | undefined): AstNode | undefined {
  return node?.type === 'NumericLiteral' &&
    !node.extra?.parenthesized &&
    /^\d+$/.test(String(node.extra?.raw ?? ''))
    ? node
    : undefined;
}

/**
 * Numbers a call gives an explicit size meaning. Always: a direct decimal at argument 0 of a
 * Buffer allocator. With hints only (the finder, never the release check): the single direct
 * power-of-two argument of an unqualified load(...) call, as in load(1024).
 */
function sizesOf(node: AstNode, hints: boolean, builtins: Set<AstNode>): AstNode[] {
  if (node.type !== 'CallExpression' || node.typeArguments || node.typeParameters)
    return [];
  const args = node.arguments as AstNode[];
  if (isBufferAllocator(node.callee, builtins)) {
    const size = directDecimal(args[0]);
    return size ? [size] : [];
  }
  if (
    hints &&
    node.callee.type === 'Identifier' &&
    node.callee.name === 'load' &&
    !node.callee.extra?.parenthesized &&
    args.length === 1
  ) {
    const size = directDecimal(args[0]);
    const value = Number(size?.value);
    return size && value > 0 && Number.isSafeInteger(value) && (value & (value - 1)) === 0
      ? [size]
      : [];
  }
  return [];
}

// Escapes that are pattern syntax, not characters: classes, boundaries, controls and
// back-references. Other letter escapes, and \x, \u escapes, still spell a character.
const SYNTAX_ESCAPE = /^[dDsSwWbBfnrtv0-9]$/;
// HTTP authentication scheme names are header syntax, not data.
const AUTH_SCHEME = /(?<![\p{L}\p{M}\p{N}_])(?:bearer|basic|digest)(?![\p{L}\p{M}\p{N}_])/giu;

/** A fragment can contribute fewer than four characters. Syntax still isn't data. */
function hasLiteralText(pattern: string, fragment: boolean): boolean {
  const text = pattern.replace(
    /\\(x[0-9A-Fa-f]{2}|u\{[0-9A-Fa-f]+\}|u[0-9A-Fa-f]{4}|[\s\S])/gu,
    (_, escape: string) =>
      escape.length > 1 || (/[\p{L}\p{M}\p{N}_]/u.test(escape) && !SYNTAX_ESCAPE.test(escape))
        ? 'X'
        : ' ',
  );
  const data = text.replace(AUTH_SCHEME, ' ');
  return fragment ? /[\p{L}\p{M}\p{N}_]/u.test(data) : /[\p{L}\p{M}\p{N}_]{4,}/u.test(data);
}

type ValueKind = 'value' | 'limit' | 'fragment';
type NumericGroup = { length: number };

/**
 * Values that cannot be masked without changing the program, so a secret-named binding
 * holding one must block: numbers of four or more characters (a PIN or key), even short
 * fragments of an assembled credential, and regex data. Every node is checked, whether it
 * is an expression, a type, a template, a call argument or a function body: a conversion,
 * promise or helper call passes its argument on, so a call is never an exemption, and a
 * power of two is not a size. Non-computed property names are structure and are skipped.
 * Short standalone sentinels and explicit sizes (see sizesOf) are not credential fragments.
 * Iterative, so deep values cannot exhaust the stack.
 */
function rejectUnmaskable(
  root: AstNode,
  { structural, sizes }: Analysis,
  kind: ValueKind,
  group?: NumericGroup,
): void {
  const stack = [{ node: root, assembled: kind === 'fragment', group }];
  for (let entry = stack.pop(); entry; entry = stack.pop()) {
    const { node, assembled } = entry;
    // A key nested in the expression is not part of its output. Still check
    // independent secret values rooted inside keys and all existing long hits.
    const data = !structural.has(node) || structural.has(root);
    const fragment = assembled && data;
    if (node.type === 'NumericLiteral' || node.type === 'BigIntLiteral') {
      if (kind === 'limit' || sizes.has(node)) continue;
      const raw = String(node.extra?.raw ?? '').replace(/[_n]/g, '');
      if (data && entry.group) entry.group.length += raw.length;
      if (fragment || raw.length >= 4 || (entry.group?.length ?? 0) >= 4)
        throw new UnsupportedCodeError('Numeric secret value cannot be masked');
      continue;
    }
    if (node.type === 'RegExpLiteral') {
      if (hasLiteralText(String(node.pattern ?? ''), fragment))
        throw new UnsupportedCodeError('Regex secret value cannot be masked');
      continue;
    }
    // A helper can assemble short numeric arguments or bytes even if we don't
    // know its name. Apply the same four-character threshold to the group,
    // not to unrelated sentinels elsewhere in the enclosing function.
    let inputs = entry.group;
    if (FUNCTION_SCOPES.has(node.type)) inputs = undefined;
    if (node.type === 'ArrayExpression' || node.type === 'CallExpression' ||
        node.type === 'OptionalCallExpression' || node.type === 'NewExpression')
      inputs ??= { length: 0 };
    const composing = assembled || assemblyKind(node) !== undefined;
    for (const child of children(node)) {
      if (child === node.key && !node.computed) continue;
      stack.push({ node: child, assembled: composing, group: child === node.callee ? undefined : inputs });
    }
  }
}

/**
 * Every string or template literal inside the value (or type) of a secret-named binding,
 * however it is wrapped: concatenation, calls, new, arrays, objects, casts, literal types,
 * and function or class bodies. Structural literals are skipped. An unmaskable secret-looking
 * value anywhere in the same value throws instead of leaking.
 */
function literalsOf(
  node: AstNode | null | undefined,
  analysis: Analysis,
  kind: ValueKind = 'value',
  group?: NumericGroup,
): AstNode[] {
  if (!node) return [];
  rejectUnmaskable(node, analysis, kind, group);
  const { structural } = analysis;
  const found: AstNode[] = [];
  const stack = [node];
  for (let next = stack.pop(); next; next = stack.pop()) {
    if (
      (next.type === 'StringLiteral' || next.type === 'TemplateLiteral') &&
      // Skip keys embedded in a value. A sensitive value itself inside a key
      // is an independent finding which verification must reject.
      (!structural.has(next) || structural.has(node))
    )
      found.push(next);
    stack.push(...children(next));
  }
  return found.sort((a, b) => a.start - b.start);
}

function secretLiterals(
  node: AstNode,
  analysis: Analysis,
): AstNode[] {
  const literalsOfValue = (value: AstNode | null | undefined) =>
    literalsOf(value, analysis);
  const keyName = () =>
    node.computed ? literalName(node.key) : nameOf(node.key);
  const bound = (name: string | undefined, value: AstNode | null | undefined) =>
    isSecret(name)
      ? literalsOf(
          value, analysis,
          NUMERIC_NAME_OK.test(name as string) ? 'limit' : 'value',
        )
      : [];
  switch (node.type) {
    case 'Identifier':
      // A secret-named parameter or variable may carry a literal type: (apiKey: "abc").
      return node.typeAnnotation ? bound(node.name, node.typeAnnotation) : [];
    case 'TSTypeAliasDeclaration':
      return bound(nameOf(node.id), node.typeAnnotation);
    case 'TSPropertySignature':
      return bound(nameOf(node.key), node.typeAnnotation);
    // A secret-named function's value is what it computes and returns, so its parameters,
    // body and return type are checked like any other secret value.
    case 'FunctionDeclaration':
    case 'TSDeclareFunction':
      return bound(nameOf(node.id), node);
    case 'ObjectMethod':
    case 'ClassMethod':
    case 'ClassPrivateMethod':
    case 'TSDeclareMethod':
    case 'TSMethodSignature':
      return bound(keyName(), node);
    case 'VariableDeclarator':
      return bound(nameOf(node.id), node.init);
    case 'AssignmentExpression':
    case 'AssignmentPattern':
      return bound(nameOf(node.left), node.right);
    case 'BinaryExpression':
      if (!['==', '===', '!=', '!=='].includes(node.operator)) return [];
      return [
        ...(isSecret(nameOf(node.left)) ? literalsOfValue(node.right) : []),
        ...(isSecret(nameOf(node.right)) ? literalsOfValue(node.left) : []),
      ];
    case 'ObjectProperty':
    case 'ClassProperty':
    case 'ClassPrivateProperty':
    case 'ClassAccessorProperty':
      return [
        ...bound(keyName(), node.value),
        ...bound(keyName(), node.typeAnnotation),
      ];
    case 'TSEnumMember':
      return isSecret(nameOf(node.id)) ? literalsOfValue(node.initializer) : [];
    case 'CallExpression':
    case 'OptionalCallExpression':
    case 'NewExpression': {
      const args = node.arguments as AstNode[];
      // A call is not an exemption: inspect every argument of secret-named calls.
      if (isSecret(nameOf(node.callee))) {
        const group = { length: 0 };
        return args.flatMap((arg) => literalsOf(arg, analysis, 'value', group));
      }
      // A literal name followed by a literal value, as in setHeader("Authorization", "...").
      return args.flatMap((arg, i) =>
        isSecret(literalName(arg)) ? literalsOfValue(args[i + 1]) : [],
      );
    }
    default:
      return [];
  }
}

/** Assignment-style text in prose: comments and the bodies of string or template literals. */
function commentSpans(source: string, comment: Comment): Span[] {
  const open = comment.start + 2;
  const close = comment.type === 'CommentBlock' ? comment.end - 2 : comment.end;
  return assignmentSpans(source, open, close);
}

function assignmentSpans(source: string, open: number, close: number): Span[] {
  if (close <= open) return [];
  const spans: Span[] = [];
  for (const match of source.slice(open, close).matchAll(COMMENT_ASSIGNMENT)) {
    const value = match[1] ?? '';
    const trimmed = value.trimEnd();
    if (!trimmed) continue;
    const start = open + (match.index ?? 0) + match[0].length - value.length;
    spans.push([start, start + trimmed.length]);
  }
  return spans;
}

/** Shared by assignment tracking and the unmaskable-fragment check. */
function assemblyKind(node: AstNode) {
  if (node.type === 'BinaryExpression' && node.operator === '+') return '+';
  if (node.type === 'TemplateLiteral' || node.type === 'TSTemplateLiteralType')
    return 'template';
  if (node.type !== 'CallExpression' && node.type !== 'OptionalCallExpression')
    return undefined;
  const callee = unwrap(node.callee);
  if (isMember(callee)) {
    const method = nameOf(callee);
    if (method === 'concat' || method === 'join') return method;
    if (method === 'fromCharCode' || method === 'fromCodePoint') return 'characters';
  }
  return undefined;
}

/** Expand statically known spreads in output order, for both concat and join. */
function expandParts(
  items: (AstNode | null)[],
  marked: boolean,
  kind: 'join' | 'concat',
): (AstNode | null)[] {
  const pending = [...items].reverse();
  const parts: (AstNode | null)[] = [];
  while (pending.length) {
    const item = pending.pop() ?? null;
    if (item?.type === 'SpreadElement') {
      const spread = unwrap(item.argument);
      if (spread.type === 'ArrayExpression') {
        pending.push(...[...spread.elements].reverse());
      } else if (kind === 'concat' && (isQuoted(spread) || spread.type === 'TemplateLiteral')) {
        // Spreading a string into concat reassembles its characters in order.
        parts.push(item.argument);
      } else if (marked) {
        throw new UnsupportedCodeError('Ambiguous credential spread');
      }
      // An unknown spread may insert zero items, leaving its neighbours adjacent.
      continue;
    }
    const value = item && unwrap(item);
    const empty = value?.type === 'NullLiteral' ||
      (value?.type === 'Identifier' && value.name === 'undefined');
    // Only join treats nullish entries as empty text.
    parts.push(kind === 'join' && empty ? null : item);
  }
  return parts;
}

/** Operands in output order, including the text between substitutions. */
function joinedParts(
  node: AstNode,
  kind: ReturnType<typeof assemblyKind>,
  marked: boolean,
): (AstNode | null)[] | undefined {
  if (TRANSPARENT.has(node.type)) return [node.expression];
  switch (kind) {
    case '+':
      return [node.left, node.right];
    case 'template': {
      const parts = [node.quasis[0]];
      for (const [i, expression] of (node.expressions ?? node.types).entries())
        parts.push(expression, node.quasis[i + 1]);
      return parts;
    }
    case 'concat':
      return [unwrap(node.callee).object, ...expandParts(node.arguments, marked, kind)];
    case 'join': {
      const array = unwrap(unwrap(node.callee).object);
      if (array.type === 'ArrayExpression') return expandParts(array.elements, marked, kind);
      if (marked) throw new UnsupportedCodeError('Ambiguous credential join');
      return undefined;
    }
    default:
      return undefined;
  }
}

// Keep both source spelling and decoded text: escapes can contribute to a split key.
type Piece = { raw: string; cooked: string };
const UNKNOWN = { raw: '\0', cooked: '\0' };

function combine(pieces: Piece[]): Piece {
  return {
    raw: pieces.map((p) => p.raw).join(''),
    cooked: pieces.map((p) => p.cooked).join(''),
  };
}

function hasAssignment(pieces: Piece[], suffix = ''): boolean {
  const { raw, cooked } = combine(pieces);
  return ASSIGNMENT_PREFIX.test(raw + suffix) || ASSIGNMENT_PREFIX.test(cooked + suffix);
}

/** Follow either assignment markers or explicit rule hits through nested values,
 * never across statements. Rule hits are keyed by the literal's interior start. */
function continuations(program: AstNode, ruleHits?: Set<number>): Set<AstNode> {
  const nodes: AstNode[] = [];
  walk(program, (node) => nodes.push(node));
  const marked = new Set<AstNode>();
  const values = new Set<AstNode>();
  const fragments = new Map<AstNode, Piece[]>();
  // Repeated separators can otherwise expand a small input quadratically.
  let separatorBudget = 262144;
  // Visit children first. A complete marker selects subsequent operands, while
  // assignmentSpans handles any data in the marker's own literal.
  for (const node of nodes.reverse()) {
    // Regex interiors are not editable. Check all patterns, not just secret bindings.
    if (!ruleHits && node.type === 'RegExpLiteral' && ASSIGNMENT_PREFIX.test(node.pattern))
      throw new UnsupportedCodeError('Regex credential assignment cannot be masked');
    if (isQuoted(node) || node.type === 'TemplateElement') {
      if (ruleHits) {
        if (ruleHits.has(isQuoted(node) ? node.start + 1 : node.start)) marked.add(node);
        continue;
      }
      const raw: string = isQuoted(node)
        ? node.extra.raw.slice(1, -1)
        : node.value.raw;
      // Babel keeps the raw spelling in DirectiveLiteral.value.
      const cooked: string = isQuoted(node)
        ? node.extra.expressionValue ?? node.value
        : node.value.cooked ?? raw;
      const at = raw.search(ASSIGNMENT_PREFIX);
      const decodedAt = cooked.search(ASSIGNMENT_PREFIX);
      if (at < 0 && decodedAt >= 0)
        throw new UnsupportedCodeError('Escaped credential assignment');
      if (at >= 0) marked.add(node);
      fragments.set(node, [{
        raw: at < 0 ? raw : raw.slice(0, at) + '\0',
        cooked: decodedAt < 0 ? cooked : cooked.slice(0, decodedAt) + '\0',
      }]);
      continue;
    }
    if (children(node).some((child) => marked.has(child))) marked.add(node);
    if (ruleHits && !marked.has(node)) continue;
    const kind = assemblyKind(node);
    const parts = joinedParts(node, kind, marked.has(node));
    if (!parts) continue;
    let separator: AstNode | undefined;
    let between: Piece | undefined;
    if (kind === 'join' && parts.length > 1) {
      separator = node.arguments[0];
      if (!separator) between = { raw: ',', cooked: ',' };
      else {
        // An unknown separator may supply '=' after a key, or be empty and
        // leave adjacent fragments touching. Do not rely on it to break a key.
        if (
          literalName(separator) === undefined &&
          (marked.has(node) || parts.some((part, i) =>
            part && i < parts.length - 1 && hasAssignment(fragments.get(part) ?? [], '=')))
        )
          throw new UnsupportedCodeError('Ambiguous credential separator');
        between = combine(fragments.get(separator) ?? []);
        separatorBudget -=
          Math.max(between.raw.length, between.cooked.length) * (parts.length - 1);
        if (separatorBudget < 0) throw new UnsupportedCodeError('Join too large');
      }
    }
    // Reuse the left array for long + chains. A separator occupies one source
    // range, even when it contributes data at several output positions.
    const pieces = parts[0] ? fragments.get(parts[0]) ?? [UNKNOWN] : [];
    let active = false;
    for (const [i, part] of parts.entries()) {
      if (i && between) {
        pieces.push(between);
        if (separator) {
          if (active) values.add(separator);
          active ||= marked.has(separator);
        }
      }
      if (!part) continue;
      if (active) values.add(part);
      active ||= marked.has(part);
      if (i) pieces.push(...(fragments.get(part) ?? [UNKNOWN]));
      fragments.delete(part);
    }
    fragments.set(node, pieces);
  }
  for (const pieces of fragments.values())
    if (pieces.length > 1 && hasAssignment(pieces))
      throw new UnsupportedCodeError('Split credential assignment');
  return values;
}

function merge(spans: Span[]): Span[] {
  const merged: Span[] = [];
  for (const [start, end] of [...spans].sort((a, b) => a[0] - b[0])) {
    const last = merged.at(-1);
    if (last && start <= last[1]) last[1] = Math.max(last[1], end);
    else merged.push([start, end]);
  }
  return merged;
}

/** Secret literal and comment interiors, as code point spans. Throws on unsupported code. */
export function findLiteralSpans(source: string): Span[] {
  return guarded(() => findSpans(source));
}

/** Any stack exhaustion on hostile nesting becomes the typed, fail-closed error. */
function guarded<T>(run: () => T): T {
  try {
    return run();
  } catch (error) {
    if (error instanceof RangeError)
      throw new UnsupportedCodeError('Unsupported or invalid TypeScript');
    throw error;
  }
}

function continuationSpans(
  source: string,
  program: AstNode,
  analysis: Analysis,
  ruleHits?: Set<number>,
): Span[] {
  const units: Span[] = [];
  for (const value of continuations(program, ruleHits)) {
    const literals = value.type === 'TemplateElement'
      ? [value]
      : literalsOf(value, analysis, 'fragment');
    for (const literal of literals) units.push(...interiors(source, literal));
  }
  return units;
}

function findSpans(source: string): Span[] {
  const { program, comments } = parseSource(source);
  const offsets = new Offsets(source);
  const analysis = analyze(program, true);
  const units = continuationSpans(source, program, analysis);
  walk(program, (node) => {
    for (const literal of secretLiterals(node, analysis))
      units.push(...interiors(source, literal));
    // Text like "host=db;password=..." inside any literal, which the old rule also caught.
    if (isQuoted(node) || node.type === 'TemplateLiteral')
      for (const [open, close] of interiors(source, node))
        units.push(...assignmentSpans(source, open, close));
  });
  for (const comment of comments) units.push(...commentSpans(source, comment));
  return merge(units).map(([s, e]) => [offsets.point(s), offsets.point(e)]);
}

/** Detectors see structural literals too. Only verification excludes them from edits. */
function safeRegions(
  source: string,
  parsed: Parsed,
  structural?: Set<AstNode>,
): Span[] {
  const regions: Span[] = [];
  walk(parsed.program, (node) => {
    if (structural?.has(node)) return;
    if (isQuoted(node) || node.type === 'TemplateLiteral')
      regions.push(...interiors(source, node));
  });
  for (const { type, start, end } of parsed.comments)
    regions.push([start + 2, type === 'CommentBlock' ? end - 2 : end]);
  return regions;
}

const POSITIONS = new Set(['start', 'end', 'loc', 'range', 'extra', 'tokens']);
const VALUE_TYPES = new Set([
  'StringLiteral',
  'DirectiveLiteral',
  'TemplateElement',
]);

/** Program shape with positions, comments and literal values removed. */
function skeleton(
  parsed: Parsed,
  structural = analyze(parsed.program).structural,
): string {
  try {
    return JSON.stringify(
      parsed.program,
      function (this: AstNode, key: string, value: unknown) {
        if (POSITIONS.has(key) || key.endsWith('Comments')) return undefined;
        // Structural literals keep their value: changing one changes the program.
        if (key === 'value' && VALUE_TYPES.has(this.type))
          return structural.has(this) ? value : undefined;
        return value;
      },
    );
  } catch {
    throw new UnsupportedCodeError('Unsupported or invalid TypeScript');
  }
}

/**
 * Narrows regex rule spans (email, bearer, key, token prefixes) to the literal and comment
 * bodies they overlap. A match such as `abc";` or `' + t` also covers syntax, which is code
 * and not a credential: only the part inside a literal is kept, so ordinary code is not
 * blocked. Use for independent rule findings only, never for model findings.
 */
export function clipToLiterals(source: string, spans: Span[]): Span[] {
  return guarded(() => clipSpans(source, spans));
}

function clipSpans(source: string, spans: Span[]): Span[] {
  const parsed = parseSource(source);
  const regions = safeRegions(source, parsed);
  const bearerHits = new Set<number>();
  const offsets = new Offsets(source);
  const clipped: Span[] = [];
  for (const [start, end] of spans) {
    if (
      !Number.isInteger(start) ||
      !Number.isInteger(end) ||
      start < 0 ||
      end <= start ||
      end > offsets.length
    )
      throw new UnsupportedCodeError('Span cannot be placed safely');
    const from = offsets.unit(start);
    const to = offsets.unit(end);
    const region = regions.find(([open, close]) => open <= from && from <= close);
    if (!region)
      throw new UnsupportedCodeError('Rule finding starts outside literals');
    // The closing delimiter isn't editable. Only the bearer rule can start
    // there: follow its actual operands, even when whitespace ends the regex
    // before the data. A runtime reference alone contributes no literal data.
    const [open, close] = region;
    if (to >= close && /\bbearer\s+$/i.test(source.slice(open, from)) &&
        (source[close] === '"' || source[close] === "'" || source[close] === '`' ||
         source.startsWith('${', close))) {
      bearerHits.add(open);
    } else if (from === close) {
      throw new UnsupportedCodeError('Rule finding starts outside literals');
    }
    for (const [open, close] of regions) {
      const a = Math.max(from, open);
      const b = Math.min(to, close);
      if (a < b) clipped.push([a, b]);
    }
  }
  if (bearerHits.size)
    clipped.push(...continuationSpans(source, parsed.program, analyze(parsed.program), bearerHits));
  return merge(clipped).map(([s, e]) => [offsets.point(s), offsets.point(e)]);
}

/**
 * Applies code point spans with a placeholder and returns the preview. Throws unless every
 * secret-named value passes the release check, every span sits wholly inside one literal or
 * comment body, the result parses again, and the program shape is identical. A finding is
 * never dropped to make the preview compile. Runs the release check even with no spans.
 */
export function verifyMask(source: string, spans: Span[]): string {
  return guarded(() => verify(source, spans));
}

/**
 * Release check: every secret-named value again, without the finder's size hints. A number
 * the finder only hinted as a size, such as load(1024), is ambiguous data in an unknown call
 * and refuses the release. Only a direct Buffer allocator byte count may stay unmasked.
 */
function rejectAmbiguousValues(program: AstNode, analysis: Analysis): void {
  for (const value of continuations(program))
    rejectUnmaskable(value, analysis, 'fragment');
  walk(program, (node) => void secretLiterals(node, analysis));
}

/**
 * The source with everything outside literal and comment bodies blanked, for detectors that
 * are not code-aware. Same UTF-16 length and code point count, so offsets carry over.
 */
export function literalView(source: string): string {
  return guarded(() => {
    const regions = safeRegions(source, parseSource(source)).sort(
      (a, b) => a[0] - b[0],
    );
    const out: string[] = [];
    let at = 0;
    for (let i = 0; i < source.length; ) {
      const width = (source.codePointAt(i) ?? 0) > 0xffff ? 2 : 1;
      const char = source.slice(i, i + width);
      while (at < regions.length && regions[at][1] <= i) at++;
      const inside = at < regions.length && regions[at][0] <= i;
      out.push(inside || /\s/.test(char) ? char : width === 2 ? '\u{1D7CE}' : ' ');
      i += width;
    }
    return out.join('');
  });
}

/**
 * Argument-free calls of a plain or dotted name, such as loadKey() or this.config.get(), as
 * code point spans. Their value exists only at run time, so the call text itself holds no
 * data. The gate uses this only for a finding that covers exactly one such call and that the
 * detectors do not report again on the call text alone. Anything else in code blocks.
 */
export function dataFreeCalls(source: string): Span[] {
  return guarded(() => {
    const { program } = parseSource(source);
    const offsets = new Offsets(source);
    const found: Span[] = [];
    walk(program, (node) => {
      if (
        (node.type === 'CallExpression' ||
          node.type === 'OptionalCallExpression') &&
        node.arguments.length === 0 &&
        !node.typeParameters &&
        !node.typeArguments &&
        isPlainName(node.callee) &&
        // A dotted-name call can only contain a slash inside a comment.
        !source.slice(node.start, node.end).includes('/')
      )
        found.push([offsets.point(node.start), offsets.point(node.end)]);
    });
    return found;
  });
}

function isPlainName(node: AstNode): boolean {
  for (let next = node; ; next = next.object as AstNode) {
    if (next.extra?.parenthesized) return false;
    if (next.type === 'Identifier' || next.type === 'ThisExpression') return true;
    if (
      (next.type !== 'MemberExpression' &&
        next.type !== 'OptionalMemberExpression') ||
      next.computed ||
      next.property.type !== 'Identifier'
    )
      return false;
  }
}

function verify(source: string, spans: Span[]): string {
  const original = parseSource(source);
  const analysis = analyze(original.program);
  rejectAmbiguousValues(original.program, analysis);
  const { structural } = analysis;
  const offsets = new Offsets(source);
  const placed: Span[] = [];
  for (const [start, end] of spans) {
    if (
      !Number.isInteger(start) ||
      !Number.isInteger(end) ||
      start < 0 ||
      end <= start ||
      end > offsets.length
    )
      throw new UnsupportedCodeError('Span cannot be placed safely');
    placed.push([offsets.unit(start), offsets.unit(end)]);
  }
  const merged = merge(placed);
  if (!merged.length) return source;
  const regions = safeRegions(source, original, structural);
  for (const [start, end] of merged)
    if (!regions.some(([from, to]) => from <= start && end <= to))
      throw new UnsupportedCodeError('Span is outside literals and comments');
  const parts: string[] = [];
  let cursor = 0;
  for (const [start, end] of merged) {
    parts.push(source.slice(cursor, start), PLACEHOLDER);
    cursor = end;
  }
  parts.push(source.slice(cursor));
  const masked = parts.join('');
  if (skeleton(parseSource(masked)) !== skeleton(original, structural))
    throw new UnsupportedCodeError('Masking would change the program');
  return masked;
}
