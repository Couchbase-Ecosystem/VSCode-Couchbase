// Adding, using and testing an OAuth 2.0 (JWT) connection
import * as vscode from "vscode";
import { connect } from "couchbase";
import { addConnection, getConnectionId, setActiveConnection } from "./connections";
import { Constants } from "./constants";
import { Global, Memory } from "./util";
import { IConnection } from "../types/IConnection";
import { getActiveJwtSession, requestAccessToken } from "./jwtCredentials";

const mockPanel: { onMessage?: (message: any) => Promise<void>; posted: any[] } = { posted: [] };
jest.mock("vscode", () => ({
    ProgressLocation: { Notification: 15 },
    ViewColumn: { One: 1 },
    Uri: { file: (p: string) => ({ fsPath: p }) },
    commands: { executeCommand: jest.fn() },
    window: {
        createOutputChannel: () => ({ appendLine: jest.fn(), show: jest.fn() }),
        createWebviewPanel: jest.fn(() => ({
            webview: {
                html: "",
                postMessage: (message: any) => { mockPanel.posted.push(message); },
                onDidReceiveMessage: (handler: any) => { mockPanel.onMessage = handler; },
            },
            dispose: jest.fn(),
        })),
        showInformationMessage: jest.fn(),
        showErrorMessage: jest.fn(),
        withProgress: (_options: any, task: any) => task({ report: jest.fn() }),
    },
}));
jest.mock("couchbase", () => ({
    connect: jest.fn(),
    AuthenticationFailureError: class AuthenticationFailureError extends Error {},
    CertificateAuthenticator: class CertificateAuthenticator {},
    JwtAuthenticator: class JwtAuthenticator {
        constructor(public token: string) {}
    },
}));
// Keep the real session; only the identity provider request is faked
jest.mock("./jwtCredentials", () => ({
    ...jest.requireActual("./jwtCredentials"),
    requestAccessToken: jest.fn(),
}));
const mockWhoAmI = jest.fn();
jest.mock("./apis/CouchbaseRestAPI", () => ({
    CouchbaseRestAPI: jest.fn().mockImplementation(() => ({ getOverview: async () => ({}), getWhoAmI: mockWhoAmI })),
}));
const mockSecrets = new Map<string, string>();
jest.mock("./secretService", () => ({
    SecretService: {
        getInstance: () => ({
            get: async (key: string) => mockSecrets.get(key),
            store: async (key: string, value: string) => { mockSecrets.set(key, value); },
            delete: async (key: string) => { mockSecrets.delete(key); },
        }),
    },
}));
jest.mock("./events/connectionEvents", () => ({ __esModule: true, default: { emitConnectionChanged: jest.fn() } }));
jest.mock("../tools/SDKDocterRunner", () => ({ SdkDoctorRunner: { run: jest.fn() } }));
// The TLS check before connecting is tested against real TLS servers in clusterCertificate.test.ts
// It gives the connection string the SDK connects with: the checked servers, without its own SRV lookup
jest.mock("./clusterCertificate", () => ({ checkClusterCertificate: jest.fn(async (connection: { url: string }) => `${connection.url}:11207?enable_dns_srv=false`) }));
jest.mock("../webViews/connectionScreen.webview", () => ({ getClusterConnectingFormView: () => "" }));
jest.mock("./OverviewClusterUtils/ClusterOverviewGeneralTab", () => ({ getServices: () => ["kv", "n1ql"] }));

const mockedConnect = connect as jest.Mock;
const mockedRequestToken = requestAccessToken as jest.Mock;
const treeProvider = { refresh: jest.fn(), cacheService: { fullCache: jest.fn() } } as any;

const jwtSubmit = {
    command: "submit",
    url: "cb.example.com",
    connectionIdentifier: "cb-jwt",
    isSecure: true,
    authType: "jwt",
    caPath: "",
    oauthTokenEndpoint: "https://idp.example.com/oauth/token",
    oauthClientId: "my-client",
    oauthClientSecret: "client-s3cret",
    oauthClientAuthMethod: "client_secret_post",
    oauthScope: "",
    oauthTargetParameter: "audience",
    oauthTargetValue: "https://couchbase.example/api",
};
const expectedId = "jwt:my-client@couchbases://cb.example.com";
const tokenFor = (name: string, secondsLeft: number) => ({ token: name, expiresAt: Date.now() + secondsLeft * 1000 });
const savedConnections = () => Global.state.get<{ [id: string]: IConnection }>(Constants.connectionKeys) ?? {};

beforeEach(() => {
    jest.clearAllMocks();
    mockPanel.posted = [];
    mockSecrets.clear();
    Memory.setState();
    const store = new Map<string, any>();
    Global.setState({ get: (k: string) => store.get(k), update: async (k: string, v: any) => { store.set(k, v); }, keys: () => [...store.keys()] } as any);
    addConnection(treeProvider);
});
afterEach(() => {
    setActiveConnection();
    jest.useRealTimers();
});

describe("adding an OAuth 2.0 (JWT) connection", () => {
    it("gets a token, connects over TLS with it, and saves the settings without the secret", async () => {
        mockedRequestToken.mockResolvedValue(tokenFor("access-1", 3600));
        mockedConnect.mockResolvedValue({ updateCredentials: jest.fn(), close: jest.fn() });

        await mockPanel.onMessage!(jwtSubmit);

        expect(mockedRequestToken).toHaveBeenCalledWith({
            tokenEndpoint: "https://idp.example.com/oauth/token",
            clientId: "my-client",
            clientAuthMethod: "client_secret_post",
            targetParameter: "audience",
            targetValue: "https://couchbase.example/api",
        }, "client-s3cret");
        expect(mockedConnect).toHaveBeenCalledWith("couchbases://cb.example.com:11207?enable_dns_srv=false", expect.objectContaining({
            authenticator: expect.objectContaining({ token: "access-1" }),
        }));
        expect(Object.keys(savedConnections())).toEqual([expectedId]);
        expect(savedConnections()[expectedId]).toEqual(expect.objectContaining({ authType: "jwt", isSecure: true, oauth: expect.any(Object) }));
        expect(JSON.stringify(savedConnections())).not.toContain("client-s3cret");
        expect(mockSecrets.get(`${Constants.extensionID}-${expectedId}`)).toBe("client-s3cret");
        expect(getActiveJwtSession()?.connectionId).toBe(expectedId);
    });

    it("renews the token on the live connection before it expires", async () => {
        jest.useFakeTimers();
        const cluster = { updateCredentials: jest.fn(), close: jest.fn() };
        mockedRequestToken.mockResolvedValueOnce(tokenFor("access-1", 100)).mockResolvedValueOnce(tokenFor("access-2", 100));
        mockedConnect.mockResolvedValue(cluster);

        await mockPanel.onMessage!(jwtSubmit);
        await jest.advanceTimersByTimeAsync(80_000);

        expect(cluster.updateCredentials).toHaveBeenCalledWith(expect.objectContaining({ token: "access-2" }));
        expect(getActiveJwtSession()?.current()).toBe("access-2");
        expect(mockedConnect).toHaveBeenCalledTimes(1);
    });

    it("stops renewing when another connection becomes active", async () => {
        mockedRequestToken.mockResolvedValue(tokenFor("access-1", 3600));
        mockedConnect.mockResolvedValue({ updateCredentials: jest.fn(), close: jest.fn() });
        await mockPanel.onMessage!(jwtSubmit);
        const session = getActiveJwtSession()!;
        const stop = jest.spyOn(session, "stop");

        setActiveConnection({ url: "couchbase://other", username: "Administrator", connectionIdentifier: "other", isSecure: false });

        expect(stop).toHaveBeenCalled();
        expect(getActiveJwtSession()).toBeUndefined();
    });

    it("does not keep the connection or the secret when the identity provider refuses the client", async () => {
        mockedRequestToken.mockRejectedValue(new Error("The OAuth token endpoint returned HTTP 401 (access_denied)."));

        await mockPanel.onMessage!(jwtSubmit);

        expect(mockedConnect).not.toHaveBeenCalled();
        expect(savedConnections()).toEqual({});
        expect(mockSecrets.size).toBe(0);
        expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(expect.stringContaining("HTTP 401 (access_denied)"), { modal: true }, "Troubleshoot Link");
        expect(getActiveJwtSession()).toBeUndefined();
    });

    it("closes the connection and stops renewing when the cluster can't be used", async () => {
        const cluster = { updateCredentials: jest.fn(), close: jest.fn().mockResolvedValue(undefined) };
        mockedRequestToken.mockResolvedValue(tokenFor("access-1", 3600));
        mockedConnect.mockResolvedValue(cluster);
        const { CouchbaseRestAPI } = jest.requireMock("./apis/CouchbaseRestAPI");
        CouchbaseRestAPI.mockImplementationOnce(() => ({
            getOverview: async () => { throw Object.assign(new Error("Request failed with status code 403"), { response: { status: 403, data: { permissions: ["cluster.pools!read"] } } }); },
        }));

        await mockPanel.onMessage!(jwtSubmit);

        // Reported as a permission problem, naming the missing permission
        expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(expect.stringContaining('lack of permission (403: ["cluster.pools!read"])'), { modal: true }, "Troubleshoot Link");
        expect(cluster.close).toHaveBeenCalled();
        expect(getActiveJwtSession()).toBeUndefined();
        expect(savedConnections()).toEqual({});
    });

    it("restores the saved connection and secret when the token expires while a failed Update and Connect is waiting", async () => {
        mockedRequestToken.mockResolvedValue(tokenFor("access-1", 3600));
        mockedConnect.mockResolvedValue({ updateCredentials: jest.fn(), close: jest.fn() });
        await mockPanel.onMessage!({ ...jwtSubmit, oauthClientSecret: "old-s3cret" });
        const saved = savedConnections()[expectedId];
        setActiveConnection();
        jest.clearAllMocks();

        // The new token lives 5 seconds; the cluster takes 10 to refuse the connection
        jest.useFakeTimers();
        (vscode.window.showInformationMessage as jest.Mock).mockResolvedValueOnce("Update and Connect");
        mockedRequestToken.mockResolvedValue(tokenFor("access-2", 5));
        mockedConnect.mockReturnValue(new Promise((_resolve, reject) => setTimeout(() => reject(new Error("protocol_error (1004)")), 10_000)));
        addConnection(treeProvider);

        const submitted = mockPanel.onMessage!({ ...jwtSubmit, oauthClientSecret: "new-s3cret", oauthScope: "couchbase" });
        await jest.advanceTimersByTimeAsync(10_000);
        await submitted;

        expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(expect.stringContaining("protocol_error (1004)"), { modal: true }, "Troubleshoot Link");
        expect(mockWhoAmI).not.toHaveBeenCalled();
        expect(savedConnections()[expectedId]).toEqual(saved);
        expect(mockSecrets.get(`${Constants.extensionID}-${expectedId}`)).toBe("old-s3cret");
        expect(getActiveJwtSession()).toBeUndefined();
    });

    it("rejects a plain HTTP token endpoint before sending the secret anywhere", async () => {
        await mockPanel.onMessage!({ ...jwtSubmit, oauthTokenEndpoint: "http://idp.example.com/oauth/token" });

        expect(mockedRequestToken).not.toHaveBeenCalled();
        expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(expect.stringContaining("HTTPS OAuth token endpoint"));
        expect(mockPanel.posted).toContainEqual({ command: "enableConnect" });
    });
});

describe("a cluster that never answers (untrusted TLS certificate)", () => {
    // Without the right CA file the SDK's connect() never settles; the extension must not wait forever
    it("gives up after 20 seconds with a hint about the CA file, saves nothing, and closes a late connection", async () => {
        jest.useFakeTimers();
        let finishLate: (cluster: any) => void = () => undefined;
        const lateCluster = { close: jest.fn().mockResolvedValue(undefined) };
        mockedRequestToken.mockResolvedValue(tokenFor("access-1", 3600));
        mockedConnect.mockReturnValue(new Promise((resolve) => { finishLate = resolve; }));

        const submitted = mockPanel.onMessage!(jwtSubmit);
        await jest.advanceTimersByTimeAsync(20_000);
        await submitted;

        expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(expect.stringContaining("did not answer within 20 seconds"), { modal: true }, "Troubleshoot Link");
        expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(expect.stringContaining("set the CA certificate"), { modal: true }, "Troubleshoot Link");
        expect(savedConnections()).toEqual({});
        expect(getActiveJwtSession()).toBeUndefined();

        finishLate(lateCluster);
        await jest.advanceTimersByTimeAsync(0);
        expect(lateCluster.close).toHaveBeenCalled();
    });

    it("reports the same in Test Connection", async () => {
        jest.useFakeTimers();
        mockedRequestToken.mockResolvedValue(tokenFor("access-1", 3600));
        mockedConnect.mockReturnValue(new Promise(() => undefined));
        mockWhoAmI.mockRejectedValue(new Error("self-signed certificate in certificate chain"));

        const tested = mockPanel.onMessage!({ ...jwtSubmit, command: "testConnection", connectionUrl: "couchbases://cb.example.com", bucketName: "" });
        await jest.advanceTimersByTimeAsync(20_000);
        await tested;

        const result = mockPanel.posted.find((m) => m.command === "testConnectionResult").result as string;
        expect(result).toContain("OAuth token received");
        expect(result).toContain("did not answer within 20 seconds");
    });
});

describe("Test Connection with OAuth 2.0 (JWT)", () => {
    const testMessage = { ...jwtSubmit, command: "testConnection", connectionUrl: "couchbases://cb.example.com", bucketName: "" };
    const result = () => mockPanel.posted.find((m) => m.command === "testConnectionResult").result as string;

    it("reports the token, the connection and the signed-in user's roles, and closes the test connection", async () => {
        const cluster = { close: jest.fn().mockResolvedValue(undefined) };
        mockedRequestToken.mockResolvedValue(tokenFor("access-1", 3600));
        mockedConnect.mockResolvedValue(cluster);
        mockWhoAmI.mockResolvedValue({ id: "my-client@clients", domain: "external", roles: [{ role: "data_reader", bucket_name: "travel-sample" }, { role: "query_select", bucket_name: "travel-sample" }] });

        await mockPanel.onMessage!(testMessage);

        expect(result()).toContain("OAuth token received");
        expect(result()).toContain("Connection was successfull!");
        expect(result()).toContain("Signed in as 'my-client@clients' (external).");
        expect(result()).toContain("Roles: data_reader[travel-sample], query_select[travel-sample]");
        expect(cluster.close).toHaveBeenCalled();
        expect(savedConnections()).toEqual({});
        expect(getActiveJwtSession()).toBeUndefined();
    });

    it("warns when the token's subject has no roles on the cluster", async () => {
        mockedRequestToken.mockResolvedValue(tokenFor("access-1", 3600));
        mockedConnect.mockResolvedValue({ close: jest.fn().mockResolvedValue(undefined) });
        mockWhoAmI.mockResolvedValue({ id: "my-client@clients", domain: "external", roles: [] });

        await mockPanel.onMessage!(testMessage);

        expect(result()).toContain("[WARN]: The token signs in as 'my-client@clients', but this user has no roles");
    });

    it("explains a failed connection when the token's subject has no roles", async () => {
        // The Data service refuses such a user with a bare protocol error (1004); /whoami still accepts the token
        mockedRequestToken.mockResolvedValue(tokenFor("access-1", 3600));
        mockedConnect.mockRejectedValue(new Error("protocol_error (1004)"));
        mockWhoAmI.mockResolvedValue({ id: "my-client@clients", domain: "external", roles: [] });

        await mockPanel.onMessage!(testMessage);

        expect(result()).toContain("[ERRO]: The token signs in as 'my-client@clients', but this user has no roles");
        expect(result()).not.toContain("Check that the cluster trusts this token issuer");
    });

    it("explains a failed Connect when the token's subject has no roles", async () => {
        mockedRequestToken.mockResolvedValue(tokenFor("access-1", 3600));
        mockedConnect.mockRejectedValue(new Error("protocol_error (1004)"));
        mockWhoAmI.mockResolvedValue({ id: "my-client@clients", domain: "external", roles: [] });

        await mockPanel.onMessage!(jwtSubmit);

        expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(expect.stringContaining("but this user has no roles"), { modal: true }, "Troubleshoot Link");
        expect(savedConnections()).toEqual({});
    });

    it("tells an identity provider failure apart from a cluster failure", async () => {
        mockedRequestToken.mockResolvedValue(tokenFor("access-1", 3600));
        mockedConnect.mockRejectedValue(new Error("authentication failure"));
        mockWhoAmI.mockRejectedValue(new Error("Request failed with status code 401"));

        await mockPanel.onMessage!(testMessage);

        expect(result()).toContain("OAuth token received");
        expect(result()).toContain("[ERRO]: OAuth token received, but the Couchbase connection failed");
    });
});

describe("getConnectionId", () => {
    it("keeps OAuth connections apart from password connections with the same name", () => {
        const base = { url: "couchbases://cb.example.com", username: "my-client" };
        expect(getConnectionId({ ...base, authType: "jwt" })).toBe("jwt:my-client@couchbases://cb.example.com");
        expect(getConnectionId(base)).toBe("my-client@couchbases://cb.example.com");
    });
});
