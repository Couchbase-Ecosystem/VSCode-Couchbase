import * as vscode from 'vscode';
import ConnectionEvents from '../util/events/connectionEvents';
import { SecretService } from '../util/secretService';
import { Constants } from '../util/constants';
import { getConnectionId } from '../util/connections';
import { CBTools, Type } from '../util/DependencyDownloaderUtils/CBTool';
import { getShellTlsArgs, passwordOnlyReason } from "../util/connectionAuth";
import { getCheckedConnectionString } from "../util/apis/NSLookup";


export class CBShell {
    private static instance: CBShell | undefined;
    private terminal: vscode.Terminal | undefined;
    private readonly noticesShown = new Set<string>();
    private context: vscode.ExtensionContext | undefined;
    // Bumped on each connection change and on dispose: a lookup that finishes after a newer change is dropped
    private generation = 0;

    private constructor(context?: vscode.ExtensionContext) {
        // All Cbshell events are handled here
        ConnectionEvents.onConnectionChanged(async (connection) => {
            const generation = ++this.generation;
            if (this.terminal) {
                this.terminal.dispose();
                this.terminal = undefined;
            }
            if(context){
                this.context = context;
            }
            const unavailable = passwordOnlyReason(connection, "Couchbase Shell", false);
            if (unavailable) {
                // Don't leave the previous password connection's password in new terminals.
                // Couchbase Shell has no way to log in with a client certificate or an OAuth access token,
                // and an OAuth connection's stored secret is the OAuth client secret, not a database password.
                this.context?.environmentVariableCollection.replace('CB_PASSWORD', '');
                // Each reason once per session, not on every connection change
                if (!this.noticesShown.has(unavailable)) {
                    this.noticesShown.add(unavailable);
                    vscode.window.showInformationMessage(unavailable);
                }
                return undefined;
            }
            const secretService = SecretService.getInstance();
            const password = await secretService.get(`${Constants.extensionID}-${getConnectionId(connection)}`);
            if (!password || generation !== this.generation) {
                return undefined;
            }
            // The checked servers, so cbsh doesn't look up DNS SRV records again (it still does for a single server)
            let connectionString: string;
            try {
                connectionString = await getCheckedConnectionString(connection.url, "shell");
            } catch (err) {
                if (generation === this.generation) {
                    vscode.window.showErrorMessage(`Couchbase Shell: ${err instanceof Error ? err.message : err}`);
                }
                return undefined;
            }
            // Another connection was chosen, or this one removed, during the lookup: its own change opens its terminal
            if (generation !== this.generation) {
                return undefined;
            }
            this.terminal = vscode.window.createTerminal({ name: 'CBShell' });
            
            if(this.context){
                this.context.environmentVariableCollection.replace('CB_PASSWORD', password);
            }
            const cmd: string[] = [];
            cmd.push(CBTools.getTool(Type.SHELL).path);
            cmd.push("--connstr");
            cmd.push(connectionString);
            cmd.push("-u");
            cmd.push(connection.username);
            cmd.push("-p");
            cmd.push(`$CB_PASSWORD`);
            cmd.push(...getShellTlsArgs(connection));
            cmd.push("--disable-config-prompt");
            this.terminal.sendText(cmd.join(' '));
        });

        ConnectionEvents.onConnectionRemoved(() => this.dispose());
    }

    public static getInstance(context?: vscode.ExtensionContext): CBShell {
        if (!CBShell.instance) {
            CBShell.instance = new CBShell(context);
        }
        return CBShell.instance;
    }

    public dispose() {
        this.generation++;
        if (this.terminal) {
            this.terminal.dispose();
            this.terminal = undefined;
        }
    }
}