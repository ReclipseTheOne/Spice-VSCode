const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { promisify } = require('node:util');
const vm = require('node:vm');
const ts = require('typescript');

function activate(compile, configured = {}, platform = "win32") {
    const commands = new Map();
    const executed = [];
    const clients = [];
    let onConfigurationChange;
    const calls = [];
    const errors = [];
    const settings = { compilerPath: 'C:/Compiler Tools/spicy.exe', strictTypes: true, ...configured };
    const filename = 'C:/Source Files/main.spc';
    const execFile = () => assert.fail('Expected promisified execFile');
    execFile[promisify.custom] = async (executable, args) => {
        calls.push([executable, Array.from(args)]);
        return await compile() ?? { stdout: '', stderr: '' };
    };
    const vscode = {
        workspace: {
            getConfiguration: () => ({ get: (name, fallback) => settings[name] ?? fallback }),
            onDidChangeConfiguration: callback => { onConfigurationChange = callback; return {}; },
            getWorkspaceFolder: () => undefined,
            saveAll: async () => true,
            createFileSystemWatcher: () => ({}),
        },
        TaskScope: { Workspace: 2 },
        TaskRevealKind: { Always: 1 },
        TaskPanelKind: { Shared: 1 },
        ProcessExecution: class { constructor(command, args, options) { this.command = command; this.args = Array.from(args); this.options = options; } },
        Task: class { constructor(definition, scope, name, source, execution) { this.execution = execution; } },
        tasks: { executeTask: async task => { executed.push(task.execution); } },
        commands: { registerCommand: (name, fn) => { commands.set(name, fn); return {}; } },
        window: {
            activeTextEditor: { document: { languageId: 'spice', fileName: filename, save: async () => true } },
            createOutputChannel: () => ({ appendLine() {} }),
            showErrorMessage: message => errors.push(message),
            showInformationMessage() {},
        },
    };
    const source = readFileSync(path.join(__dirname, '../src/extension.ts'), 'utf8');
    const javascript = ts.transpileModule(source, {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
    }).outputText;
    const exports = {};
    vm.runInNewContext(javascript, {
        exports,
        process: { platform },
        require: name => {
            if (name === 'vscode') return vscode;
            if (name === 'child_process') return { execFile };
            if (name === 'vscode-languageclient/node') return {
                LanguageClient: class { constructor(id, name, server, options) { clients.push(options); } start() { return Promise.resolve(); } stop() { return Promise.resolve(); } },
                TransportKind: { stdio: 0 },
            };
            return require(name);
        },
    });
    exports.activate({ subscriptions: [] });
    return { run: commands.get('spice.run'), executed, calls, errors, filename, settings, commands, vscode, clients, change: () => onConfigurationChange({ affectsConfiguration: name => name === 'spice.emit' }) };
}

test('a compiler failure never runs stale Python output', async () => {
    const extension = activate(async () => { throw new Error('compile failed'); });
    await extension.run();
    assert.deepEqual(extension.executed, []);
    assert.match(extension.errors[0], /compile failed/);
});

test('running waits for compilation and passes paths as literal arguments', async () => {
    let finish;
    const compilation = new Promise(resolve => { finish = resolve; });
    const extension = activate(() => compilation);
    const running = extension.run();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(extension.executed, []);
    assert.deepEqual(extension.calls, [[
        extension.settings.compilerPath, ['--emit', 'py', '--strict-types', extension.filename],
    ]]);

    finish();
    await running;

    assert.equal(extension.executed.length, 1);
    assert.equal(extension.executed[0].command, 'python');
    assert.deepEqual(extension.executed[0].args, ['C:/Source Files/main.py']);
});

for (const emit of ['py', 'pyx', 'exe']) {
    test(`${emit} compilation leaves strict checking opt-in`, async () => {
        const extension = activate(async () => {}, { emit, strictTypes: false });
        await extension.commands.get('spice.compile')();
        const args = ['--emit', emit, extension.filename];
        if (emit !== 'exe') args.push('-o', extension.filename.replace(/\.spc$/, `.${emit}`));
        assert.deepEqual(extension.calls[0], [extension.settings.compilerPath, args]);
        assert.equal(extension.clients[0].initializationOptions.emit, emit);
        assert.equal(extension.clients[0].initializationOptions.strictTypes, false);
    });
}

test('native Run launches the bundled executable with literal process arguments', async () => {
    const extension = activate(async () => {}, { emit: 'exe', strictTypes: false });
    await extension.run();
    assert.deepEqual(extension.calls[0][1], ['--emit', 'exe', extension.filename]);
    assert.equal(extension.executed[0].command, path.join(path.dirname(extension.filename), 'main', 'main.exe'));
    assert.deepEqual(extension.executed[0].args, []);
});

test('non-Windows native Run launches the bundled executable, which has no suffix', async () => {
    const extension = activate(async () => {}, { emit: 'exe', strictTypes: false }, 'linux');
    await extension.run();
    assert.deepEqual(extension.calls[0][1], ['--emit', 'exe', extension.filename]);
    assert.equal(extension.executed[0].command, path.join(path.dirname(extension.filename), 'main', 'main'));
});

test('Run uses the configured Python environment', async () => {
    const extension = activate(async () => {}, { pythonPath: 'C:/Runtime Tools/python.exe' });
    await extension.run();
    assert.equal(extension.executed[0].command, 'C:/Runtime Tools/python.exe');
});

for (const answer of ['Overwrite', undefined]) {
    test(`edited output is ${answer ? 'overwritten once confirmed' : 'kept when the prompt is dismissed'}`, async () => {
        const failure = Object.assign(new Error('exit 1'), { stderr: 'main.py changed. Nothing was written. Pass --yes to overwrite them.' });
        let attempts = 0;
        const extension = activate(async () => { if (!attempts++) throw failure; }, { strictTypes: false });
        extension.vscode.window.showWarningMessage = async () => answer;
        await extension.run();
        const args = ['--emit', 'py', extension.filename];
        assert.deepEqual(extension.calls.map(call => call[1]), answer ? [args, ['--yes', ...args]] : [args]);
        assert.equal(extension.executed.length, answer ? 1 : 0);
    });
}

test('Cython source is never mistaken for a runnable file', async () => {
    const extension = activate(async () => {}, { emit: 'pyx' });
    await extension.run();
    assert.deepEqual(extension.calls, []);
    assert.deepEqual(extension.executed, []);
    assert.match(extension.errors[0], /Cython output/);
});

test('cancelling Save does not compile or run stale source', async () => {
    const extension = activate(async () => {});
    extension.vscode.window.activeTextEditor.document.save = async () => false;
    await extension.run();
    assert.deepEqual(extension.calls, []);
    assert.deepEqual(extension.executed, []);
});

test('successful compiler warnings do not prevent Run', async () => {
    const extension = activate(async () => ({ stdout: '', stderr: 'a warning' }));
    await extension.run();
    assert.equal(extension.executed.length, 1);
    assert.deepEqual(extension.errors, []);
});

test('changing the target refreshes LSP configuration', async () => {
    const extension = activate(async () => {}, { emit: 'py' });
    extension.settings.emit = 'exe';
    await extension.change();
    assert.equal(extension.clients.at(-1).initializationOptions.emit, 'exe');
});

test('project builds and syntax checks honor the selected target and typing mode', async () => {
    const extension = activate(async () => {}, { emit: 'exe', strictTypes: false, projectEntry: 'src', outputDirectory: 'build' });
    extension.vscode.workspace.workspaceFolders = [{ uri: { fsPath: 'C:/Source Files' } }];
    await extension.commands.get('spice.compileProject')();
    await extension.commands.get('spice.checkSyntax')();
    assert.deepEqual(extension.calls[0][1], ['--emit', 'exe', path.join('C:/Source Files', 'src'), '-o', path.join('C:/Source Files', 'build')]);
    assert.deepEqual(extension.calls[1][1], ['--emit', 'exe', extension.filename, '-c']);
});
