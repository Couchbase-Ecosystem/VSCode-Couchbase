import * as vscode from "vscode";
import { IConnection } from "../types/IConnection";

const mockListeners: { changed?: (connection: IConnection) => Promise<void> } = {};
const mockSentText: string[] = [];
jest.mock("vscode", () => ({
    window: {
        createOutputChannel: () => ({ appendLine: jest.fn(), show: jest.fn() }),
        createTerminal: jest.fn(() => ({ sendText: (text: string) => mockSentText.push(text), dispose: jest.fn() })),
        showInformationMessage: jest.fn(),
        showErrorMessage: jest.fn(),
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
// The checked servers in cbsh's form; the forms are tested in NSLookup.test.ts
const mockCheckedConnectionString = jest.fn(async (url: string, client: string) => `${url}/checked-for-${client}`);
jest.mock("../util/apis/NSLookup", () => ({
    getCheckedConnectionString: (url: string, client: string) => mockCheckedConnectionString(url, client),
}));

const certificateConnection = { url: "couchbases://localhost", username: "vscode-cert-user", connectionIdentifier: "c", isSecure: true, authType: "certificate" } as IConnection;
const jwtConnection = { url: "couchbases://localhost", username: "my-client", connectionIdentifier: "j", isSecure: true, authType: "jwt" } as IConnection;
const passwordConnection = { url: "couchbase://localhost", username: "Administrator", connectionIdentifier: "p", isSecure: false } as IConnection;

const mockEnvironment = { replace: jest.fn() };

describe("Couchbase Shell", () => {
    beforeAll(() => {
        const { CBShell } = require("./CBShell");
        CBShell.getInstance({ environmentVariableCollection: mockEnvironment });
    });
    beforeEach(() => {
        jest.clearAllMocks();
        mockSentText.length = 0;
    });

    it("keeps TLS on for a secure password connection and verifies the cluster with its CA", async () => {
        await mockListeners.changed!({ ...passwordConnection, url: "couchbases://localhost", isSecure: true, caPath: "/certs/cluster ca.pem" });

        expect(mockSentText[0]).toContain('--tls-cert-path "/certs/cluster ca.pem"');
        // --disable-tls would connect without TLS, sending the password in the clear
        expect(mockSentText[0]).not.toContain("--disable-tls");
    });

    it("keeps TLS on for a secure password connection without a CA (cbsh then verifies against its bundled CAs)", async () => {
        await mockListeners.changed!({ ...passwordConnection, url: "couchbases://localhost", isSecure: true });

        expect(mockSentText[0]).not.toContain("--disable-tls");
        expect(mockSentText[0]).not.toContain("--tls-cert-path");
    });

    it("connects to the checked servers, in the form cbsh reads", async () => {
        await mockListeners.changed!({ ...passwordConnection, url: "couchbases://localhost", isSecure: true });

        expect(mockSentText[0]).toContain("--connstr couchbases://localhost/checked-for-shell ");
    });

    it("opens no terminal and sends no password when the DNS answer is refused", async () => {
        mockCheckedConnectionString.mockRejectedValueOnce(new Error("DNS returned servers outside example.com"));
        await mockListeners.changed!({ ...passwordConnection, url: "couchbases://localhost", isSecure: true });

        expect(vscode.window.showErrorMessage).toHaveBeenCalledWith("Couchbase Shell: DNS returned servers outside example.com");
        expect(vscode.window.createTerminal).not.toHaveBeenCalled();
        expect(mockEnvironment.replace).not.toHaveBeenCalledWith("CB_PASSWORD", "s3cret");
    });

    it("turns TLS off only for a connection without TLS", async () => {
        await mockListeners.changed!(passwordConnection);

        expect(mockSentText[0]).toContain("--disable-tls");
    });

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
    it("drops a slow DNS lookup when another connection is chosen meanwhile", async () => {
        let finishSlow: (value: string) => void = () => undefined;
        mockCheckedConnectionString.mockImplementationOnce(() => new Promise<string>((resolve) => { finishSlow = resolve; }));
        const slow = mockListeners.changed!({ ...passwordConnection, url: "couchbases://a.example.com", isSecure: true });
        await new Promise((resolve) => setImmediate(resolve));
        // B is chosen while A's lookup is still running
        await mockListeners.changed!({ ...passwordConnection, url: "couchbases://b.example.com", isSecure: true, connectionIdentifier: "b" });
        finishSlow("couchbases://a.example.com/checked-for-shell");
        await slow;

        expect(vscode.window.createTerminal).toHaveBeenCalledTimes(1);
        expect(mockSentText).toHaveLength(1);
        expect(mockSentText[0]).toContain("b.example.com");
    });

    it("opens nothing when the connection is removed during the lookup", async () => {
        let finishSlow: (value: string) => void = () => undefined;
        mockCheckedConnectionString.mockImplementationOnce(() => new Promise<string>((resolve) => { finishSlow = resolve; }));
        const slow = mockListeners.changed!({ ...passwordConnection, url: "couchbases://a.example.com", isSecure: true });
        await new Promise((resolve) => setImmediate(resolve));
        require("./CBShell").CBShell.getInstance().dispose();
        finishSlow("couchbases://a.example.com/checked-for-shell");
        await slow;

        expect(vscode.window.createTerminal).not.toHaveBeenCalled();
    });
});
