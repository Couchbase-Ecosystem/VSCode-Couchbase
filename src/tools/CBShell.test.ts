import * as vscode from "vscode";
import { IConnection } from "../types/IConnection";

const mockListeners: { changed?: (connection: IConnection) => Promise<void> } = {};
jest.mock("vscode", () => ({
    window: {
        createOutputChannel: () => ({ appendLine: jest.fn(), show: jest.fn() }),
        createTerminal: jest.fn(() => ({ sendText: jest.fn(), dispose: jest.fn() })),
        showInformationMessage: jest.fn(),
    },
}));
jest.mock("../util/events/connectionEvents", () => ({
    __esModule: true,
    default: {
        onConnectionChanged: (listener: any) => { mockListeners.changed = listener; },
        onConnectionRemoved: jest.fn(),
    },
}));
jest.mock("../util/connections", () => ({ getConnectionId: () => "id" }));
jest.mock("../util/secretService", () => ({ SecretService: { getInstance: () => ({ get: async () => "s3cret" }) } }));
jest.mock("../util/DependencyDownloaderUtils/CBTool", () => ({ CBTools: { getTool: () => ({ path: "/tools/cbsh" }) }, Type: {} }));

const certificateConnection = { url: "couchbases://localhost", username: "vscode-cert-user", connectionIdentifier: "c", isSecure: true, authType: "certificate" } as IConnection;
const jwtConnection = { url: "couchbases://localhost", username: "my-client", connectionIdentifier: "j", isSecure: true, authType: "jwt" } as IConnection;
const passwordConnection = { url: "couchbase://localhost", username: "Administrator", connectionIdentifier: "p", isSecure: false } as IConnection;

const mockEnvironment = { replace: jest.fn() };

describe("Couchbase Shell", () => {
    beforeAll(() => {
        const { CBShell } = require("./CBShell");
        CBShell.getInstance({ environmentVariableCollection: mockEnvironment });
    });
    beforeEach(() => jest.clearAllMocks());

    it("tells the user once that it is not available with certificate login, and opens no terminal", async () => {
        await mockListeners.changed!(certificateConnection);
        await mockListeners.changed!(certificateConnection);

        expect(vscode.window.showInformationMessage).toHaveBeenCalledTimes(1);
        expect(vscode.window.showInformationMessage).toHaveBeenCalledWith(expect.stringContaining("certificate login"));
        expect(vscode.window.createTerminal).not.toHaveBeenCalled();
    });

    it("clears the previous connection's password from terminals when switching to certificate login", async () => {
        await mockListeners.changed!(passwordConnection);
        expect(mockEnvironment.replace).toHaveBeenLastCalledWith("CB_PASSWORD", "s3cret");

        await mockListeners.changed!(certificateConnection);
        expect(mockEnvironment.replace).toHaveBeenLastCalledWith("CB_PASSWORD", "");
    });

    it("still opens for password connections", async () => {
        await mockListeners.changed!(passwordConnection);

        expect(vscode.window.createTerminal).toHaveBeenCalledWith({ name: "CBShell" });
        expect(vscode.window.showInformationMessage).not.toHaveBeenCalled();
    });

    it("never puts an OAuth connection's client secret into CB_PASSWORD, and says why it can't open", async () => {
        await mockListeners.changed!(passwordConnection);
        jest.clearAllMocks();

        // The secret store holds the OAuth client secret for this connection
        await mockListeners.changed!(jwtConnection);

        expect(mockEnvironment.replace.mock.calls).toEqual([["CB_PASSWORD", ""]]);
        expect(vscode.window.showInformationMessage).toHaveBeenCalledWith(expect.stringContaining("OAuth 2.0 (JWT)"));
        expect(vscode.window.createTerminal).not.toHaveBeenCalled();
    });
});
