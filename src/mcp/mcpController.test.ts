// The MCP server's DNS check runs while the user may switch connections or stop the server: a lookup that finishes
// after a newer change must never bring back the previous connection or a stopped server
import { IConnection } from "../types/IConnection";

jest.mock("vscode", () => ({
    McpStdioServerDefinition: class { constructor(public label: string, public command: string, public args: string[], public env: Record<string, string>) {} },
    EventEmitter: class { event = jest.fn(); fire = jest.fn(); },
    Uri: { file: (p: string) => ({ fsPath: p }), joinPath: (_u: unknown, ...parts: string[]) => ({ fsPath: parts.join("/") }) },
    window: {
        showInformationMessage: jest.fn(() => Promise.resolve(undefined)),
        showErrorMessage: jest.fn(() => Promise.resolve(undefined)),
    },
    workspace: {
        getConfiguration: () => ({ get: () => undefined, update: jest.fn() }),
        fs: { createDirectory: jest.fn() },
    },
    ConfigurationTarget: { Global: 1 },
    lm: { registerMcpServerDefinitionProvider: jest.fn(() => ({ dispose: jest.fn() })) },
}), { virtual: true });
jest.mock("../logger/logger", () => ({ logger: { info: jest.fn(), debug: jest.fn(), error: jest.fn(), warn: jest.fn() } }));
jest.mock("./mcpConnectionManager", () => ({
    MCPConnectionManager: class {
        static fromConnection(): Record<string, never> { return {}; }
        updateConnection = jest.fn(async () => undefined);
        disconnect = jest.fn(async () => undefined);
    },
}));
jest.mock("../util/secretService", () => ({ SecretService: { getInstance: () => ({ get: async (key: string) => `password-for-${key}` }) } }));
// One pending lookup per host, finished by the test
const mockLookups = new Map<string, { resolve: (value: string) => void; reject: (err: Error) => void }>();
jest.mock("../util/apis/NSLookup", () => ({
    getCheckedConnectionString: (url: string) => new Promise((resolve, reject) => { mockLookups.set(url, { resolve, reject }); }),
}));

import { MCPController } from "./mcpController";
import * as vscode from "vscode";

const connection = (host: string): IConnection => ({ url: `couchbases://${host}`, username: "Administrator", connectionIdentifier: host, isSecure: true });
const settle = () => new Promise((resolve) => setImmediate(resolve));

describe("MCPController DNS lifecycle", () => {
    let active: IConnection | undefined;
    let changed: () => Promise<void>;
    let controller: MCPController;
    const serverInfo = () => (controller as any).serverInfo as { connectionUrl: string; password: string } | undefined;

    beforeEach(async () => {
        jest.clearAllMocks();
        mockLookups.clear();
        active = connection("a.example.com");
        controller = new MCPController({
            context: { globalStorageUri: { fsPath: "/storage" }, subscriptions: [] } as any,
            onActiveConnectionChanged: (callback) => { changed = callback; },
            getActiveConnection: () => active,
        });
        await controller.activate();
        const started = controller.startServer();
        await settle();
        mockLookups.get("couchbases://a.example.com")!.resolve("couchbases://a.example.com?enable_dns_srv=false");
        await started;
        expect(serverInfo()?.connectionUrl).toBe("couchbases://a.example.com");
    });

    it("keeps the newer connection when an older lookup finishes last", async () => {
        active = connection("b.example.com");
        const toB = changed();
        await settle();
        active = connection("c.example.com");
        const toC = changed();
        await settle();
        mockLookups.get("couchbases://c.example.com")!.resolve("couchbases://c.example.com?enable_dns_srv=false");
        await toC;
        mockLookups.get("couchbases://b.example.com")!.resolve("couchbases://b.example.com?enable_dns_srv=false");
        await toB;

        expect(serverInfo()?.connectionUrl).toBe("couchbases://c.example.com");
        expect(serverInfo()?.password).toContain("c.example.com");
    });

    it("doesn't stop the newer connection's server when an older lookup fails last", async () => {
        active = connection("b.example.com");
        const toB = changed();
        await settle();
        active = connection("c.example.com");
        const toC = changed();
        await settle();
        mockLookups.get("couchbases://c.example.com")!.resolve("couchbases://c.example.com?enable_dns_srv=false");
        await toC;
        mockLookups.get("couchbases://b.example.com")!.reject(new Error("DNS returned servers outside example.com"));
        await toB;

        expect(serverInfo()?.connectionUrl).toBe("couchbases://c.example.com");
        expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
    });

    it("stays stopped when stopped during a connection change's lookup", async () => {
        active = connection("b.example.com");
        const toB = changed();
        await settle();
        await controller.stopServer();
        mockLookups.get("couchbases://b.example.com")!.resolve("couchbases://b.example.com?enable_dns_srv=false");
        await toB;

        expect(serverInfo()).toBeUndefined();
    });

    it("stays stopped when stopped during the start's lookup", async () => {
        await controller.stopServer();
        const started = controller.startServer();
        await settle();
        await controller.stopServer();
        mockLookups.get("couchbases://a.example.com")!.resolve("couchbases://a.example.com?enable_dns_srv=false");
        await started;

        expect(serverInfo()).toBeUndefined();
    });
    it("offers no server definition while a switch's DNS check is pending, then the new connection's", async () => {
        const definition = () => (controller as any).getServerConfig();
        expect(definition()).toBeDefined();
        active = connection("b.example.com");
        const toB = changed();
        await settle();
        // serverInfo still holds A: nothing must start against A under B's name
        expect(definition()).toBeUndefined();
        mockLookups.get("couchbases://b.example.com")!.resolve("couchbases://b.example.com?enable_dns_srv=false");
        await toB;
        expect(serverInfo()?.connectionUrl).toBe("couchbases://b.example.com");
        expect(definition()).toBeDefined();
    });
    it("starts nothing when VS Code resolves the definition while a switch's DNS check is pending", async () => {
        const provider = (vscode as any).lm.registerMcpServerDefinitionProvider.mock.calls[0][1];
        const oldDefinition = provider.provideMcpServerDefinitions()[0];
        active = connection("b.example.com");
        const toB = changed();
        await settle();
        const resolving = provider.resolveMcpServerDefinition(oldDefinition);
        await settle();
        mockLookups.get("couchbases://a.example.com")!.resolve("couchbases://a.example.com?enable_dns_srv=false");
        await expect(resolving).resolves.toBeUndefined();
        mockLookups.get("couchbases://b.example.com")!.resolve("couchbases://b.example.com?enable_dns_srv=false");
        await toB;
    });
});
