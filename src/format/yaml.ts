export interface SourceLocation {
  readonly line: number;
  readonly column: number;
}

export interface Diagnostic {
  readonly severity: 'error';
  readonly code: string;
  readonly file?: string;
  readonly line?: number;
  readonly column?: number;
  readonly path?: string;
  readonly message: string;
}

interface Failure {
  readonly ok: false;
  readonly diagnostics: readonly Diagnostic[];
}

export type Result<T> = { readonly ok: true; readonly value: T } | Failure;

export type YamlResult = {
  readonly ok: true;
  readonly value: unknown;
  readonly locations: ReadonlyMap<string, SourceLocation>;
} | Failure;

export const YAML_SOURCE_LIMIT = 256 * 1024;
const MAX_DEPTH = 16;
const KEY = /^([A-Za-z_][A-Za-z0-9_-]*):(?= |$)/;
const RESERVED_KEYS = new Set(['__proto__', 'prototype', 'constructor']);
const DECIMAL = /^-?[0-9]+(?:\.[0-9]+)?$/;
const PLAIN = /^[A-Za-z0-9_./-]+$/;
const UNSUPPORTED_PLAIN = /^(?:null|-?\.(?:inf|nan)|-?0(?:x[0-9a-f]+|o[0-7]+|b[01]+)|-?[0-9]+(?:\.[0-9]+)?e-?[0-9]+|[0-9]{4}-[0-9]{2}-[0-9]{2})$/i;

interface Line {
  readonly line: number;
  readonly indent: number;
  readonly content: string;
}

type Mapping = Record<string, unknown>;

class YamlError extends Error {
  constructor(readonly diagnostic: Diagnostic) {
    super(diagnostic.message);
  }
}

/** Counts UTF-8 bytes without requiring a host encoder. */
export function sourceByteLength(text: string): number {
  let bytes = 0;
  for (const character of text) {
    const point = character.codePointAt(0)!;
    if (point <= 0x7f) bytes += 1;
    else if (point <= 0x7ff) bytes += 2;
    else if (point <= 0xffff) bytes += 3;
    else bytes += 4;
  }
  return bytes;
}

function commentStart(line: string): number {
  let inString = false;
  for (let index = 0; index < line.length; index += 1) {
    const character = line[index];
    if (inString && character === '\\') {
      index += 1;
    } else if (character === '"') {
      inString = !inString;
    } else if (!inString && character === '#' && (index === 0 || line[index - 1] === ' ')) {
      return index;
    }
  }
  return line.length;
}

function isSequenceItem(content: string): boolean {
  return content === '-' || content.startsWith('- ');
}

// Compares authored decimals with the shortest decimal for the resulting Number.
// Normalizing the exponent also accommodates Number's scientific notation for small values.
function decimalIdentity(decimal: string): string {
  const [mantissa, exponent = '0'] = decimal.split('e');
  const negative = mantissa.startsWith('-');
  const [whole, fraction = ''] = (negative ? mantissa.slice(1) : mantissa).split('.');
  const digits = (whole + fraction).replace(/^0+/, '');
  if (digits.length === 0) return '0';
  let end = digits.length;
  while (digits[end - 1] === '0') end -= 1;
  const shift = Number(exponent) - fraction.length + digits.length - end;
  return `${negative ? '-' : ''}${digits.slice(0, end)}e${shift}`;
}

export function parseYamlDecimal(text: string): number | undefined {
  if (!DECIMAL.test(text)) return undefined;
  const value = Number(text);
  if (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value)) ||
      decimalIdentity(text) !== decimalIdentity(String(value))) return undefined;
  return value;
}

class YamlParser {
  private readonly lines: Line[] = [];
  private cursor = 0;
  private readonly locations = new Map<string, SourceLocation>();

  constructor(private readonly file?: string) {}

  parse(text: string): YamlResult {
    if (text.length > YAML_SOURCE_LIMIT || sourceByteLength(text) > YAML_SOURCE_LIMIT) {
      this.fail('YAML_SOURCE_LIMIT', `Source must fit within ${YAML_SOURCE_LIMIT} UTF-8 bytes.`, 1, 1);
    }
    this.scan(text.replace(/^\uFEFF/, ''));
    const first = this.peek();
    if (!first) this.fail('YAML_EMPTY', 'Expected a block mapping or sequence.', 1, 1);
    if (first.indent !== 0) this.indentationError(first);
    this.locations.set('', { line: first.line, column: 1 });
    const value = this.readBlock(first, '');
    return { ok: true, value, locations: this.locations };
  }

  private peek(): Line | undefined {
    return this.lines[this.cursor];
  }

  private fail(code: string, message: string, line: number, column: number, path = ''): never {
    throw new YamlError({
      severity: 'error', code, message, line, column,
      ...(this.file === undefined ? {} : { file: this.file }),
      ...(path === '' ? {} : { path }),
    });
  }

  private scan(text: string): void {
    const lines = text.split(/\r?\n/);
    for (let index = 0; index < lines.length; index += 1) {
      const raw = lines[index];
      const line = index + 1;
      const control = raw.search(/[\x00-\x1f\x7f]/);
      if (control !== -1) {
        this.fail('YAML_CONTROL_CHARACTER', 'Tabs and raw control characters are unsupported.', line, control + 1);
      }
      let end = commentStart(raw);
      while (end > 0 && raw[end - 1] === ' ') end -= 1;
      if (end === 0) continue;
      let indent = 0;
      while (raw[indent] === ' ') indent += 1;
      if (indent % 2 !== 0 || raw[indent].trim() === '') {
        this.fail('YAML_INDENTATION', 'Indent in levels of two ASCII spaces.', line, indent + 1);
      }
      this.lines.push({ line, indent, content: raw.slice(indent, end) });
    }
  }

  private indentationError(line: Line, path = ''): never {
    this.fail('YAML_INDENTATION', 'Unexpected indentation. Indent a nested block by two spaces.',
      line.line, line.indent + 1, path);
  }

  private checkDepth(line: Line, path: string): void {
    if (line.indent / 2 > MAX_DEPTH) {
      this.fail('YAML_DEPTH_LIMIT', `Nesting must be at most ${MAX_DEPTH} levels.`, line.line, line.indent + 1, path);
    }
  }

  private readBlock(first: Line, path: string): unknown {
    this.checkDepth(first, path);
    return isSequenceItem(first.content)
      ? this.readSequence(first.indent, path)
      : this.readMapping(first.indent, path);
  }

  private readMapping(indent: number, path: string, inline?: Line): Mapping {
    const output: Mapping = Object.create(null);
    if (inline) {
      this.checkDepth(inline, path);
      this.readMappingEntry(inline, path, output);
    }
    for (let line = this.peek(); line && line.indent >= indent; line = this.peek()) {
      if (line.indent > indent) this.indentationError(line, path);
      this.cursor += 1;
      this.readMappingEntry(line, path, output);
    }
    return output;
  }

  private readMappingEntry(line: Line, path: string, output: Mapping): void {
    const match = KEY.exec(line.content);
    if (!match) {
      this.fail('YAML_MAPPING', 'Expected a mapping entry such as key: value.', line.line, line.indent + 1, path);
    }
    const key = match[1];
    const keyPath = path === '' ? key : `${path}.${key}`;
    if (RESERVED_KEYS.has(key) || key.startsWith('_')) {
      this.fail('YAML_KEY', `Invalid mapping key "${key}".`, line.line, line.indent + 1, keyPath);
    }
    if (Object.hasOwn(output, key)) {
      this.fail('YAML_DUPLICATE_KEY', `Duplicate key "${key}".`, line.line, line.indent + 1, keyPath);
    }
    output[key] = this.readValue(line, match[0].length, keyPath);
  }

  private readSequence(indent: number, path: string): unknown[] {
    const output: unknown[] = [];
    for (let line = this.peek(); line && line.indent >= indent; line = this.peek()) {
      if (line.indent > indent) this.indentationError(line, path);
      const itemPath = `${path}[${output.length}]`;
      if (!isSequenceItem(line.content)) {
        this.fail('YAML_SEQUENCE', 'Expected a sequence item beginning with a dash.', line.line, indent + 1, path);
      }
      this.cursor += 1;
      const item = line.content.slice(2).trimStart();
      if (KEY.test(item)) {
        if (item.length !== line.content.length - 2) this.indentationError(line, itemPath);
        this.locations.set(itemPath, { line: line.line, column: indent + 1 });
        output.push(this.readMapping(indent + 2, itemPath, { line: line.line, indent: indent + 2, content: item }));
      } else {
        output.push(this.readValue(line, 1, itemPath));
      }
    }
    return output;
  }

  private readValue(line: Line, prefixLength: number, path: string): unknown {
    const suffix = line.content.slice(prefixLength);
    const scalar = suffix.replace(/^ +/, '');
    const column = line.indent + prefixLength + suffix.length - scalar.length + 1;
    if (scalar !== '') {
      this.locations.set(path, { line: line.line, column });
      return this.readScalar(scalar, line.line, column, path);
    }
    this.locations.set(path, { line: line.line, column: line.indent + 1 });
    const next = this.peek();
    if (!next || next.indent <= line.indent) {
      return this.fail('YAML_MISSING_VALUE', 'Expected a scalar or an indented block.', line.line, column, path);
    }
    if (next.indent !== line.indent + 2) this.indentationError(next, path);
    return this.readBlock(next, path);
  }

  private readScalar(scalar: string, line: number, column: number, path: string): unknown {
    if (scalar.startsWith('"')) {
      try {
        return JSON.parse(scalar);
      } catch {
        this.fail('YAML_QUOTED_STRING', 'Expected a complete double-quoted JSON string.', line, column, path);
      }
    }
    if (scalar === 'true') return true;
    if (scalar === 'false') return false;
    const decimal = parseYamlDecimal(scalar);
    if (decimal !== undefined) return decimal;
    if (DECIMAL.test(scalar)) {
      this.fail('YAML_NUMBER_RANGE', 'Decimal exceeds the supported numeric range or precision.', line, column, path);
    }
    if (scalar !== '-' && PLAIN.test(scalar) && !UNSUPPORTED_PLAIN.test(scalar)) return scalar;
    return this.fail('YAML_SCALAR', 'Expected a decimal, boolean, plain token or double-quoted string.', line, column, path);
  }
}

/** Parses the bounded ChipCadence YAML profile and maps model paths to source locations. */
export function parseYaml(text: string, file?: string): YamlResult {
  try {
    return new YamlParser(file).parse(text);
  } catch (error) {
    if (error instanceof YamlError) return { ok: false, diagnostics: [error.diagnostic] };
    throw error;
  }
}
