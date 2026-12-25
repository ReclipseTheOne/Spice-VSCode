/** Runs the Spice language server, and has the commands that compile and run .spc files */

import { execFile } from 'child_process';
import * as path from 'path';
import { promisify } from 'util';
import * as vscode from 'vscode';
import { LanguageClient, TransportKind } from 'vscode-languageclient/node';

type EmitTarget = 'py' | 'pyx' | 'exe';

// The server gets these when it starts, so it has to start again when one of them changes
const SERVER_SETTINGS = ['lookupPaths', 'strictTypes', 'emit', 'lspServerPath'];

const run = promisify(execFile);

let client: LanguageClient | undefined;
let output: vscode.OutputChannel;

export function activate(context: vscode.ExtensionContext) {
    output = vscode.window.createOutputChannel('Spice');
    context.subscriptions.push(
        output,
        vscode.commands.registerCommand('spice.compile', compileFile),
        vscode.commands.registerCommand('spice.compileProject', compileProject),
        vscode.commands.registerCommand('spice.run', runFile),
        vscode.commands.registerCommand('spice.checkSyntax', checkSyntax),
        vscode.commands.registerCommand('spice.restartServer', restartServer),
        vscode.workspace.onDidChangeConfiguration(async (event) => {
            if (SERVER_SETTINGS.some((name) => event.affectsConfiguration(`spice.${name}`))) {
                output.appendLine('Spice settings changed; restarting the language server.');
                await restartServer();
            }
        })
    );
    startServer();
}

export function deactivate(): Thenable<void> | undefined {
    return client?.stop();
}

// Settings //

function setting<T>(name: string, fallback: T): T {
    return vscode.workspace.getConfiguration('spice').get<T>(name, fallback);
}

function emitTarget(): EmitTarget {
    return setting<EmitTarget>('emit', 'py');
}

function workspaceRoot(): string | undefined {
    return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
}

// Language server //

function startServer() {
    const command = setting('lspServerPath', 'spice-lsp');
    client = new LanguageClient('spice-lsp', 'Spice Language Server', { command, args: [], transport: TransportKind.stdio }, {
        documentSelector: [{ scheme: 'file', language: 'spice' }],
        // A change to one file can change what is wrong with another, even when it isn't open
        synchronize: { fileEvents: vscode.workspace.createFileSystemWatcher('**/*.spc') },
        initializationOptions: {
            // The server doesn't know VS Code's variables
            lookupPaths: setting<string[]>('lookupPaths', []).map((entry) => entry.replace(/\$\{workspaceFolder\}/g, workspaceRoot() ?? '')),
            strictTypes: setting('strictTypes', false),
            emit: emitTarget()
        },
        outputChannel: output
    });

    client.start().then(() => {
        output.appendLine('Spice LSP server started.');
    }).catch((error) => {
        output.appendLine(`Failed to start Spice LSP server: ${error}`);
        vscode.window.showErrorMessage(`Failed to start Spice Language Server. Make sure '${command}' is installed and on your PATH.`);
    });
}

async function restartServer() {
    // It may never have started, and then stopping it fails
    await client?.stop().catch(() => undefined);
    startServer();
    vscode.window.showInformationMessage('Spice Language Server restarted.');
}

// Building //

/** Run the compiler with the user's settings, and show what it prints */
async function compile(args: string[]) {
    const options = ['--emit', emitTarget(), ...(setting('strictTypes', false) ? ['--strict-types'] : [])];
    const call = (flags: string[]) =>
        run(setting('compilerPath', 'spicy'), [...flags, ...options, ...args], { maxBuffer: 16 * 1024 * 1024 });

    const { stdout, stderr } = await call([]).catch(async (error: any) => {
        // The compiler won't overwrite generated files that were edited by hand. In a terminal it asks
        if (!error.stderr?.includes('Pass --yes')) { throw error; }
        const answer = await vscode.window.showWarningMessage(
            'Generated files were edited since the last build.', { modal: true, detail: error.stderr }, 'Overwrite');
        if (answer !== 'Overwrite') { throw error; }
        return call(['--yes']);
    });
    if (stdout) { output.appendLine(stdout); }
    if (stderr) { output.appendLine(stderr); }
}

/** Do something and tell the user if it fails. Returns whether it worked */
async function attempt(failure: string, action: () => Thenable<unknown>): Promise<boolean> {
    try {
        await action();
        return true;
    } catch (error: any) {
        output.appendLine(error.message);
        vscode.window.showErrorMessage(`${failure}: ${error.message}`);
        return false;
    }
}

/** The Spice file that is being edited, or undefined if there is none or it couldn't be saved */
async function savedDocument(): Promise<vscode.TextDocument | undefined> {
    const document = vscode.window.activeTextEditor?.document;
    if (document?.languageId !== 'spice') {
        vscode.window.showErrorMessage('No Spice file is currently open');
        return undefined;
    }
    return await document.save() ? document : undefined;
}

// Commands //

async function compileFile() {
    const document = await savedDocument();
    if (!document) { return; }

    const source = document.fileName;
    const emit = emitTarget();
    // An executable gets a folder of its own. Otherwise the files that this one imports are written beside it
    const destination = emit === 'exe' ? [] : ['-o', source.replace(/\.spc$/, `.${emit}`)];
    if (await attempt('Failed to compile', () => compile([source, ...destination]))) {
        vscode.window.showInformationMessage(`Compiled ${path.basename(source)} (${emit})`);
    }
}

/** Compile the whole workspace, or what `spice.projectEntry` names, into the output directory */
async function compileProject() {
    const root = workspaceRoot();
    if (!root) {
        vscode.window.showErrorMessage('No workspace folder is open');
        return;
    }
    if (!await vscode.workspace.saveAll(false)) { return; }

    const entry = path.join(root, setting('projectEntry', '').trim());
    const out = path.join(root, setting('outputDirectory', 'build'));
    if (await attempt('Failed to compile project', () => compile([entry, '-o', out]))) {
        vscode.window.showInformationMessage(`Compiled project to ${path.basename(out)}/ (${emitTarget()})`);
    }
}

async function runFile() {
    const emit = emitTarget();
    if (emit === 'pyx') {
        vscode.window.showErrorMessage('Cython output is extension source. Select py or exe in spice.emit to run a file.');
        return;
    }
    const document = await savedDocument();
    if (!document || !await attempt('Failed to compile', () => compile([document.fileName]))) { return; }

    const source = document.fileName;
    const folder = path.dirname(source);
    const name = path.basename(source, '.spc');
    const execution = emit === 'exe'
        // The compiler puts it in a folder of the same name, next to the Python runtime that it needs
        ? new vscode.ProcessExecution(path.join(folder, name, process.platform === 'win32' ? `${name}.exe` : name), [], { cwd: folder })
        : new vscode.ProcessExecution(setting('pythonPath', 'python'), [source.replace(/\.spc$/, '.py')], { cwd: folder });

    const scope = vscode.workspace.getWorkspaceFolder(document.uri) ?? vscode.TaskScope.Workspace;
    const task = new vscode.Task({ type: 'spice', file: source }, scope, 'Spice Run', 'Spice', execution, []);
    task.presentationOptions = { reveal: vscode.TaskRevealKind.Always, panel: vscode.TaskPanelKind.Shared };
    await attempt('Failed to run', () => vscode.tasks.executeTask(task));
}

async function checkSyntax() {
    const document = await savedDocument();
    if (document && await attempt('Syntax check failed', () => compile([document.fileName, '-c']))) {
        vscode.window.showInformationMessage('Syntax check passed!');
    }
}
