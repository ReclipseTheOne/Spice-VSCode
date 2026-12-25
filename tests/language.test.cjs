const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');

const read = name => JSON.parse(readFileSync(path.join(__dirname, '..', name), 'utf8'));
const grammar = read('syntaxes/spice.tmLanguage.json');
const repository = grammar.repository;

function flatten(patterns) {
    return patterns.flatMap(pattern => pattern.include?.startsWith('#')
        ? flatten(repository[pattern.include.slice(1)].patterns)
        : pattern.match ? [pattern] : []);
}

function first(patterns, text) {
    let selected;
    for (const pattern of patterns) {
        const match = new RegExp(pattern.match ?? pattern.begin).exec(text);
        if (match && (!selected || match.index < selected.match.index)) selected = { pattern, match };
    }
    return selected;
}

test('all numeric families and C aliases highlight as types before calls', () => {
    const rules = flatten(grammar.patterns);
    for (const name of ['int8', 'int64', 'uint16', 'uint64', 'float32', 'float64', 'complex64', 'complex128',
        'bool8', 'c_bool', 'c_float', 'c_double', 'c_longdouble', 'c_float_complex', 'c_longdouble_complex',
        'size_t', 'ssize_t', 'c_long', 'Int32', 'UInt64', 'Float32', 'Complex128', 'LongDoubleComplex']) {
        const token = first(rules, `${name}(1)`);
        assert.equal(token.pattern.name, 'support.type.numeric.spice', name);
        assert.equal(token.match[0], name);
    }
    assert.equal(first(rules, 'int64ish(1)').pattern.name, undefined);
    assert.equal(new RegExp(repository['native-types'].patterns[0].match).test('int64ish'), false);
});

test('struct is a keyword only where it declares one', () => {
    const rules = flatten(grammar.patterns);
    for (const line of ['struct Vec {', 'struct Vec:', 'struct Vec']) {
        const token = first(rules, line);
        assert.equal(token.pattern.captures?.[1].name, 'keyword.declaration.struct.spice', line);
        assert.equal(token.match[2], 'Vec');
    }
    for (const line of ['import struct', 'import struct as packed', 'struct.pack(value)', 'struct = 1']) {
        assert.equal(repository.structs.patterns.some(rule => new RegExp(rule.match).test(line)), false, line);
    }
});

test('typed arrays and lazy imports highlight only in their own places', () => {
    const rules = flatten(grammar.patterns);
    for (const source of ['array[float64](3)', 'array[Vec](3)', 'array[c_int]([1])']) {
        assert.equal(first(rules, source).pattern.name, 'support.type.array.spice', source);
    }
    assert.notEqual(first(rules, 'array[index]')?.pattern.name, 'support.type.array.spice');
    assert.equal(first(rules, 'lazy import math').match[0], 'lazy');
    assert.notEqual(first(rules, 'lazy = 1').match[0], 'lazy');
});

test('Python async, matching, scope, and generator keywords are recognized', () => {
    const rules = repository.keywords.patterns;
    for (const word of ['async', 'await', 'match', 'case', 'yield', 'global', 'nonlocal', 'del', 'assert']) {
        assert.equal(first(rules, word).match[0], word);
    }
});

test('multi-character arithmetic, bitwise, assignment, and arrow operators stay intact', () => {
    const rules = repository.operators.patterns;
    for (const operator of ['**=', '//=', '<<=', '>>=', '&=', '|=', '^=', '@=', ':=', '==', '!=', '<=', '>=',
        '->', '=>', '**', '//', '<<', '>>', '&', '|', '^', '~', '@']) {
        assert.equal(first(rules, operator).match[0], operator);
    }
    assert.equal(repository.annotations.patterns.some(rule => new RegExp(rule.match).test('left @ right')), false);
    assert.equal(repository.annotations.patterns.some(rule => new RegExp(rule.match).test('    @decorator')), true);
});

test('Python numeric literals include bases, underscores, fractions, exponents and imaginary values', () => {
    for (const number of ['0xff', '0b1010', '0o755', '1_000', '.5', '1.', '2.5e-3', '1_000e+2', '2j', '1.5j']) {
        assert.equal(first(repository.numbers.patterns, number).match[0], number);
    }
});

test('Python byte/raw/formatted and multiline string prefixes are supported', () => {
    for (const source of ['b"bytes"', 'BR"raw bytes"', 'u"unicode"', 'rf"{value}"', 'F"{value}"',
        't"{value}"', "Rt'{value}'", 'f"""{value}"""', "rf'''{value}'''", 'r"""raw"""']) {
        const selected = first(repository.strings.patterns, source);
        assert.equal(selected.match.index, 0, source);
        assert.ok(selected.pattern.name.startsWith('string.'), source);
    }
    assert.ok(repository['f-expression'].patterns.some(pattern => pattern.include === '$self'));
});

test('indentation understands async and match suites with trailing comments', () => {
    const pattern = new RegExp(read('language-configuration.json').indentationRules.increaseIndentPattern);
    for (const line of ['async def calculate():', 'async for value in values:', 'async with manager():',
        'match value: # comment', 'case [first, *rest]:', 'except* ValueError:', 'def f() { # comment', 'struct Vec:']) {
        assert.ok(pattern.test(line), line);
    }
});

test('configuration and snippets describe optional typing and all output targets', () => {
    const config = read('package.json').contributes.configuration.properties;
    assert.deepEqual(config['spice.emit'].enum, ['py', 'pyx', 'exe']);
    assert.equal(config['spice.strictTypes'].default, false);
    assert.doesNotMatch(config['spice.strictTypes'].description, /always enforce/);
    const snippets = read('snippets/spice.json');
    assert.equal(snippets['Python Function'].body[0], 'def ${1:name}(${2:args}) {');
    assert.ok(snippets['Native Numeric Function'].body.join('\n').includes('int64'));
});
