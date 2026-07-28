/**
 * Spice Language Extension for VSCode
 *
 * This extension provides language support for Spice (.spc files) by:
 * - Starting and connecting to the Spice LSP server
 * - Providing compile and run commands
 * - Syntax highlighting and snippets (via package.json contributions)
 */

import * as vscode from 'vscode';
import * as path from 'path';
import { exec } from 'child_process';
import { promisify } from 'util';
import {
    LanguageClient,
    LanguageClientOptions,
    ServerOptions,
    TransportKind
} from 'vscode-languageclient/node';

const execAsync = promisify(exec);

let client: LanguageClient | undefined;
let output: vscode.OutputChannel;

function getConfig(): vscode.WorkspaceConfiguration {
    return vscode.workspace.getConfiguration('spice');
}

function getLspServerPath(): string {
    return getConfig().get<string>('lspServerPath', 'spice-lsp');
}

function getCompilerPath(): string {
    return getConfig().get<string>('compilerPath', 'spicy');
}

/**
 * Extra directories the server should resolve module names against.
 *
 * A project that keeps its sources under `src/` has no other way to say so -
 * the server would otherwise only know the workspace root and the interpreter's
 * own paths, and every dotted import would come back unresolved.
 *
 * `${workspaceFolder}` is expanded here because the server is handed plain
 * paths and has no notion of VSCode variables.
 */
function getLookupPaths(): string[] {
    const configured = getConfig().get<string[]>('lookupPaths', []);
    const folders = vscode.workspace.workspaceFolders ?? [];
    const root = folders.length > 0 ? folders[0].uri.fsPath : '';

    return configured.map((entry) =>
        entry.replace(/\$\{workspaceFolder\}/g, root)
    );
}

export function activate(context: vscode.ExtensionContext) {
    output = vscode.window.createOutputChannel('Spice');
    context.subscriptions.push(output);

    startLanguageServer();

    context.subscriptions.push(
        vscode.commands.registerCommand('spice.compile', compileSpiceFile),
        vscode.commands.registerCommand('spice.compileProject', compileProject),
        vscode.commands.registerCommand('spice.run', runSpiceFile),
        vscode.commands.registerCommand('spice.checkSyntax', checkSyntax),
        vscode.commands.registerCommand('spice.restartServer', restartLanguageServer),
        vscode.commands.registerCommand('spice.enableBuiltinOverrideCheck', enableBuiltinOverrideCheck)
    );

    // The server reads its search paths once, at initialize. Changing them has
    // to restart it, or the setting appears to do nothing until the next reload.
    context.subscriptions.push(
        vscode.workspace.onDidChangeConfiguration(async (event) => {
            if (event.affectsConfiguration('spice.lookupPaths') ||
                event.affectsConfiguration('spice.lspServerPath')) {
                output.appendLine('Spice settings changed; restarting the language server.');
                await restartLanguageServer();
            }
        })
    );
}

function startLanguageServer() {
    const serverOptions: ServerOptions = {
        command: getLspServerPath(),
        args: [],
        transport: TransportKind.stdio
    };

    const clientOptions: LanguageClientOptions = {
        documentSelector: [{ scheme: 'file', language: 'spice' }],
        synchronize: {
            // Tells the server when a .spc changes on disk. It resolves names
            // across modules now, so an edit to one file can change what is
            // reported in another.
            fileEvents: vscode.workspace.createFileSystemWatcher('**/*.spc')
        },
        initializationOptions: {
            lookupPaths: getLookupPaths()
        },
        outputChannel: output
    };

    client = new LanguageClient(
        'spice-lsp',
        'Spice Language Server',
        serverOptions,
        clientOptions
    );

    client.start().then(() => {
        output.appendLine('Spice LSP server started.');
    }).catch((error) => {
        output.appendLine(`Failed to start Spice LSP server: ${error}`);
        vscode.window.showErrorMessage(
            `Failed to start Spice Language Server. Make sure '${getLspServerPath()}' is installed and on your PATH.`
        );
    });
}

async function restartLanguageServer() {
    if (client) {
        await client.stop().catch(() => undefined);
        client = undefined;
    }
    startLanguageServer();
    vscode.window.showInformationMessage('Spice Language Server restarted.');
}

/** The active editor, if it is holding a Spice file. */
function activeSpiceDocument(): vscode.TextDocument | undefined {
    const editor = vscode.window.activeTextEditor;
    if (!editor || editor.document.languageId !== 'spice') {
        vscode.window.showErrorMessage('No Spice file is currently open');
        return undefined;
    }
    return editor.document;
}

async function compileSpiceFile() {
    const document = activeSpiceDocument();
    if (!document) {
        return;
    }
    await document.save();

    const spicePath = document.fileName;
    const pythonPath = spicePath.replace(/\.spc$/, '.py');

    try {
        // `-o` naming a file means that file. Anything this module imports is
        // written beside it.
        const { stderr } = await execAsync(`${getCompilerPath()} "${spicePath}" -o "${pythonPath}"`);
        if (stderr) {
            output.appendLine(stderr);
            vscode.window.showErrorMessage(`Compilation error: ${stderr}`);
        } else {
            vscode.window.showInformationMessage(`Compiled to ${path.basename(pythonPath)}`);
        }
    } catch (error: any) {
        output.appendLine(error.message);
        vscode.window.showErrorMessage(`Failed to compile: ${error.message}`);
    }
}

/**
 * Compile a whole source tree rather than one file.
 *
 * The compiler takes a directory containing `__main__.spc` as an entry point
 * and mirrors the package layout into the output directory, which is the only
 * way to build a project made of more than one module in one go.
 */
async function compileProject() {
    const folders = vscode.workspace.workspaceFolders;
    if (!folders || folders.length === 0) {
        vscode.window.showErrorMessage('No workspace folder is open');
        return;
    }

    const root = folders[0].uri.fsPath;
    const entry = getConfig().get<string>('projectEntry', '').trim();
    const source = entry ? path.join(root, entry) : root;
    const out = path.join(root, getConfig().get<string>('outputDirectory', 'build'));

    await vscode.workspace.saveAll(false);

    try {
        const { stderr } = await execAsync(`${getCompilerPath()} "${source}" -o "${out}"`);
        if (stderr) {
            output.appendLine(stderr);
            vscode.window.showErrorMessage(`Compilation error: ${stderr}`);
        } else {
            vscode.window.showInformationMessage(`Compiled project to ${path.basename(out)}/`);
        }
    } catch (error: any) {
        output.appendLine(error.message);
        vscode.window.showErrorMessage(`Failed to compile project: ${error.message}`);
    }
}

async function runSpiceFile() {
    const document = activeSpiceDocument();
    if (!document) {
        return;
    }
    await document.save();

    const spicePath = document.fileName;
    const pyPath = spicePath.replace(/\.spc$/, '.py');

    // Reuse existing Spice Run terminal if it exists
    let terminal = vscode.window.terminals.find(t => t.name === 'Spice Run');
    if (!terminal) {
        terminal = vscode.window.createTerminal('Spice Run');
    }
    terminal.show();
    terminal.sendText(`${getCompilerPath()} "${spicePath}"`);
    terminal.sendText(`python "${pyPath}"`);
}

async function checkSyntax() {
    const document = activeSpiceDocument();
    if (!document) {
        return;
    }
    await document.save();

    try {
        const { stderr } = await execAsync(`${getCompilerPath()} "${document.fileName}" -c`);
        if (stderr) {
            output.appendLine(stderr);
            vscode.window.showErrorMessage(`Syntax error: ${stderr}`);
        } else {
            vscode.window.showInformationMessage('Syntax check passed!');
        }
    } catch (error: any) {
        output.appendLine(error.message);
        vscode.window.showErrorMessage(`Syntax check failed: ${error.message}`);
    }
}

async function enableBuiltinOverrideCheck() {
    await getConfig().update('checkBuiltinOverrides', true, vscode.ConfigurationTarget.Global);
    vscode.window.showInformationMessage('Built-in override warnings have been re-enabled.');
}

export function deactivate(): Thenable<void> | undefined {
    if (!client) {
        return undefined;
    }
    return client.stop();
}
