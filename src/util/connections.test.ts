// Adding a certificate connection again for the same certificate and server (e.g. a renewed certificate)
import * as path from "path";
import * as vscode from "vscode";
import { connect } from "couchbase";
import { addConnection, getConnectionId, useConnection } from "./connections";
import { UntrustedCertificateError, untrustedCertificateMessage } from "./connectionAuth";
import { Constants } from "./constants";
import { Global, Memory } from "./util";
import { IConnection } from "../types/IConnection";
import { SdkDoctorRunner } from "../tools/SDKDocterRunner";
import { UntrustedSrvRecordError } from "./apis/NSLookup";

const mockPanel: { onMessage?: (message: any) => Promise<void>; disposed: number } = { disposed: 0 };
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
                postMessage: jest.fn(),
                onDidReceiveMessage: (handler: any) => { mockPanel.onMessage = handler; },
            },
            dispose: () => { mockPanel.disposed++; },
        })),
        showInformationMessage: jest.fn(),
        showErrorMessage: jest.fn(),
        showOpenDialog: jest.fn(),
        withProgress: (_options: any, task: any) => task({ report: jest.fn() }),
    },
}));
jest.mock("couchbase", () => ({
    connect: jest.fn(),
    AuthenticationFailureError: class AuthenticationFailureError extends Error {},
    CertificateAuthenticator: class CertificateAuthenticator {
        constructor(public certificatePath: string, public keyPath: string) {}
    },
}));
jest.mock("../webViews/connectionScreen.webview", () => ({ getClusterConnectingFormView: () => "" }));
jest.mock("./OverviewClusterUtils/ClusterOverviewGeneralTab", () => ({ getServices: () => ["kv", "n1ql"] }));
const mockGetOverview = jest.fn(async () => ({}));
jest.mock("./apis/CouchbaseRestAPI", () => ({
    CouchbaseRestAPI: jest.fn().mockImplementation(() => ({ getOverview: () => mockGetOverview() })),
}));
let mockSecret: string | undefined;
jest.mock("./secretService", () => ({
    SecretService: { getInstance: () => ({ get: async () => mockSecret, store: jest.fn(), delete: jest.fn() }) },
}));
// The TLS check itself runs against real TLS servers in clusterCertificate.test.ts
// The check gives the connection string the SDK connects with: the checked servers, without its own SRV lookup
const checked = (url: string) => `${url}:11207?enable_dns_srv=false`;
// SDK Doctor (the Go SDK) ignores enable_dns_srv: a port stops its lookup
const checkedForGo = (url: string) => `${url}:11207`;
const mockCheckCertificate = jest.fn(async (connection: any, _timeoutMs?: number, client?: string) => (client === "go" ? checkedForGo(connection.url) : checked(connection.url)) as string);
jest.mock("./clusterCertificate", () => ({ checkClusterCertificate: (...args: [unknown, number?, string?]) => mockCheckCertificate(...args) }));
jest.mock("./events/connectionEvents", () => ({ __esModule: true, default: { emitConnectionChanged: jest.fn() } }));
jest.mock("../tools/SDKDocterRunner", () => ({ SdkDoctorRunner: { run: jest.fn() } }));
const mockOverview = jest.fn(async (_refresh?: boolean) => ({}));
jest.mock("./OverviewClusterUtils/getOverviewClusterData", () => ({ getClusterOverviewData: (refresh?: boolean) => mockOverview(refresh) }));

const fixture = (name: string) => path.join(__dirname, "testFixtures", name);
const mockedConnect = connect as jest.Mock;
const mockedAsk = vscode.window.showInformationMessage as jest.Mock;
const treeProvider = { refresh: jest.fn(), cacheService: { fullCache: jest.fn() } } as any;

// The saved connection: same certificate (CN vscode-cert-user) and server, older files
const savedConnection: IConnection = {
    url: "couchbases://localhost",
    username: "vscode-cert-user",
    connectionIdentifier: "local-cert",
    isSecure: true,
    authType: "certificate",
    certificatePath: fixture("client-cert.pem"),
    keyPath: fixture("fake-client.key"),
};
const savedId = getConnectionId(savedConnection);

// What the connect form sends for the renewed files: same certificate name, a CA added
const renewedSubmit = {
    command: "submit",
    url: "localhost",
    connectionIdentifier: "local-cert-renewed",
    isSecure: true,
    authType: "certificate",
    certificatePath: fixture("client-cert.pem"),
    keyPath: fixture("fake-client.key"),
    caPath: fixture("client-cert.pem"),
};

const savedConnections = () => Global.state.get<{ [id: string]: IConnection }>(Constants.connectionKeys)!;

describe("adding a certificate connection again with different files", () => {
    beforeEach(() => {
        jest.clearAllMocks();
        mockPanel.disposed = 0;
        Memory.setState();
        const store = new Map<string, any>([[Constants.connectionKeys, { [savedId]: { ...savedConnection } }]]);
        Global.setState({ get: (k: string) => store.get(k), update: async (k: string, v: any) => { store.set(k, v); }, keys: () => [...store.keys()] } as any);
        addConnection(treeProvider);
    });

    it("offers to update the saved connection and connects with the new files", async () => {
        mockedAsk.mockResolvedValueOnce("Update and Connect");
        mockedConnect.mockResolvedValue({});

        await mockPanel.onMessage!(renewedSubmit);

        expect(mockedAsk).toHaveBeenCalledWith(expect.stringContaining("different certificate files"), { modal: true }, "Update and Connect");
        expect(savedConnections()[savedId]).toEqual(expect.objectContaining({ caPath: fixture("client-cert.pem"), connectionIdentifier: "local-cert-renewed" }));
        expect(mockedConnect).toHaveBeenCalledTimes(1);
    });

    it("keeps the saved connection when the user does not update it", async () => {
        mockedAsk.mockResolvedValueOnce(undefined);

        await mockPanel.onMessage!(renewedSubmit);

        expect(savedConnections()[savedId]).toEqual(savedConnection);
        expect(mockedConnect).not.toHaveBeenCalled();
    });

    it("restores the saved connection if the new files fail to connect", async () => {
        mockedAsk.mockResolvedValueOnce("Update and Connect");
        mockedConnect.mockRejectedValue(new Error("unambiguous timeout"));

        await mockPanel.onMessage!(renewedSubmit);

        expect(mockedConnect).toHaveBeenCalledTimes(1);
        expect(savedConnections()[savedId]).toEqual(savedConnection);
    });

    it("keeps the usual 'Connect to Existing' prompt when the files are the same", async () => {
        mockedAsk.mockResolvedValueOnce(undefined);

        await mockPanel.onMessage!({ ...renewedSubmit, caPath: "" });

        expect(mockedAsk).toHaveBeenCalledWith(expect.stringContaining("already contains the same user and server"), { modal: true }, "Connect to Existing");
    });
});

// Password connections verify the cluster's certificate, with an optional CA (RCA-011 / DA-2644)
describe("password connections and the cluster's TLS certificate", () => {
    const caPath = fixture("client-cert.pem");
    const passwordSubmit = {
        command: "submit",
        url: "127.0.0.1",
        username: "Administrator",
        password: "s3cret",
        connectionIdentifier: "local-tls",
        isSecure: true,
        authType: "password",
        caPath,
    };
    const passwordId = "Administrator@couchbases://127.0.0.1";
    const mockedError = vscode.window.showErrorMessage as jest.Mock;
    const untrusted = () => new UntrustedCertificateError("SELF_SIGNED_CERT_IN_CHAIN", untrustedCertificateMessage({}, "SELF_SIGNED_CERT_IN_CHAIN"));
    // handleConnectionError is not awaited by useConnection
    const settle = async () => { for (let i = 0; i < 20; i++) { await new Promise((resolve) => setImmediate(resolve)); } };
    let store: Map<string, any>;

    beforeEach(() => {
        jest.clearAllMocks();
        mockCheckCertificate.mockImplementation(async (connection: any, _timeoutMs?: number, client?: string) => (client === "go" ? checkedForGo(connection.url) : checked(connection.url)));
        mockGetOverview.mockResolvedValue({});
        mockSecret = "s3cret";
        mockPanel.disposed = 0;
        Memory.setState();
        store = new Map<string, any>([[Constants.connectionKeys, {}]]);
        Global.setState({ get: (k: string) => store.get(k), update: async (k: string, v: any) => { store.set(k, v); }, keys: () => [...store.keys()] } as any);
        addConnection(treeProvider);
    });
    afterAll(() => { mockSecret = undefined; });

    it("saves the CA of a secure password connection and gives it to the SDK", async () => {
        mockedConnect.mockResolvedValue({});

        await mockPanel.onMessage!(passwordSubmit);

        expect(savedConnections()[passwordId]).toEqual(expect.objectContaining({ caPath, isSecure: true }));
        expect(savedConnections()[passwordId].authType).toBeUndefined();
        expect(mockCheckCertificate).toHaveBeenCalledWith(expect.objectContaining({ caPath }));
        expect(mockedConnect).toHaveBeenCalledWith(checked("couchbases://127.0.0.1"), expect.objectContaining({
            username: "Administrator", password: "s3cret", security: { trustStorePath: caPath },
        }));
    });

    it("checks the certificate before the SDK sends the password", async () => {
        const order: string[] = [];
        mockCheckCertificate.mockImplementation(async (connection: any) => { order.push("check"); return checked(connection.url); });
        mockedConnect.mockImplementation(async () => { order.push("connect"); return {}; });

        await mockPanel.onMessage!(passwordSubmit);

        expect(order).toEqual(["check", "connect"]);
    });

    it("does not keep a CA for a password connection without TLS", async () => {
        mockedConnect.mockResolvedValue({});

        await mockPanel.onMessage!({ ...passwordSubmit, isSecure: false });

        expect(savedConnections()["Administrator@couchbase://127.0.0.1"].caPath).toBeUndefined();
        expect(mockedConnect.mock.calls[0][1].security).toBeUndefined();
    });

    it("refuses a CA file that is not a certificate before connecting", async () => {
        await mockPanel.onMessage!({ ...passwordSubmit, caPath: fixture("fake-client.key") });

        expect(mockedError).toHaveBeenCalledWith(expect.stringMatching(/Could not read the CA certificate/));
        expect(mockedConnect).not.toHaveBeenCalled();
        expect(savedConnections()[passwordId]).toBeUndefined();
    });

    it("shows a clear error that says to add the CA, never calls the SDK, and saves nothing, when the certificate isn't trusted", async () => {
        mockCheckCertificate.mockRejectedValue(untrusted());

        await mockPanel.onMessage!({ ...passwordSubmit, caPath: "" });
        await settle();

        expect(mockedConnect).not.toHaveBeenCalled();
        expect(mockedError).toHaveBeenCalledWith(expect.stringMatching(/certificate is not trusted[\s\S]*add the cluster's CA certificate to this connection/), { modal: true });
        expect(savedConnections()[passwordId]).toBeUndefined();
    });

    it("gives the same clear error when a REST call refuses the certificate", async () => {
        mockedConnect.mockResolvedValue({});
        mockGetOverview.mockRejectedValue(Object.assign(new Error("self-signed certificate in certificate chain"), { code: "SELF_SIGNED_CERT_IN_CHAIN" }));

        await mockPanel.onMessage!({ ...passwordSubmit, caPath: "" });
        await settle();

        expect(mockedError).toHaveBeenCalledWith(expect.stringMatching(/add the cluster's CA certificate to this connection/), { modal: true });
    });

    it("lets a saved connection without a CA get one from the error, then connects with it", async () => {
        const saved: IConnection = { url: "couchbases://127.0.0.1", username: "Administrator", connectionIdentifier: "old", isSecure: true };
        store.set(Constants.connectionKeys, { [passwordId]: saved });
        mockCheckCertificate.mockRejectedValueOnce(untrusted());
        mockedError.mockResolvedValueOnce("Choose CA Certificate...");
        (vscode.window.showOpenDialog as jest.Mock).mockResolvedValueOnce([{ fsPath: caPath }]);
        mockedConnect.mockResolvedValue({});

        expect(await useConnection({ ...saved })).toBe(false);
        await settle();

        expect(mockedError).toHaveBeenCalledWith(expect.stringMatching(/not trusted/), { modal: true }, "Choose CA Certificate...");
        expect(savedConnections()[passwordId]).toEqual({ ...saved, caPath });
        expect(mockedConnect).toHaveBeenCalledTimes(1);
        expect(mockedConnect.mock.calls[0][1].security).toEqual({ trustStorePath: caPath });
        // As the Connect command does, so search doesn't use the previous cluster's nodes
        expect(mockOverview).toHaveBeenCalledWith(true);
    });

    it("refuses to connect when DNS names servers outside the cluster's domain, with its own message", async () => {
        mockCheckCertificate.mockRejectedValueOnce(new UntrustedSrvRecordError("cb.abcd.cloud.couchbase.com", ["attacker.example.net"], "cloud.couchbase.com"));

        await mockPanel.onMessage!(passwordSubmit);
        await settle();

        expect(mockedConnect).not.toHaveBeenCalled();
        expect(mockedError).toHaveBeenCalledWith(expect.stringMatching(/DNS returned servers outside cloud\.couchbase\.com/), { modal: true });
    });

    it("saves the chosen CA without the live cluster that the saved connection object can carry", async () => {
        // The tree hands useConnection the saved object itself, and useConnection attaches the cluster to it
        const live: any = { url: "couchbases://127.0.0.1", username: "Administrator", connectionIdentifier: "old", isSecure: true, cluster: { live: true }, services: ["kv"] };
        store.set(Constants.connectionKeys, { [passwordId]: live });
        mockCheckCertificate.mockRejectedValueOnce(untrusted());
        mockedError.mockResolvedValueOnce("Choose CA Certificate...");
        (vscode.window.showOpenDialog as jest.Mock).mockResolvedValueOnce([{ fsPath: caPath }]);
        mockedConnect.mockResolvedValue({});

        await useConnection(live);
        await settle();

        expect(savedConnections()[passwordId]).toEqual({ url: live.url, username: "Administrator", connectionIdentifier: "old", isSecure: true, caPath });
    });

    it("offers 'Update and Connect' to add a CA to a saved password connection, and restores it if that fails", async () => {
        const saved: IConnection = { url: "couchbases://127.0.0.1", username: "Administrator", connectionIdentifier: "old", isSecure: true };
        store.set(Constants.connectionKeys, { [passwordId]: saved });
        mockedAsk.mockResolvedValueOnce("Update and Connect");
        mockedConnect.mockResolvedValue({});

        await mockPanel.onMessage!(passwordSubmit);

        expect(mockedAsk).toHaveBeenCalledWith(expect.stringContaining("different CA certificate"), { modal: true }, "Update and Connect");
        expect(savedConnections()[passwordId]).toEqual(expect.objectContaining({ caPath }));

        mockedAsk.mockResolvedValueOnce("Update and Connect");
        mockCheckCertificate.mockRejectedValueOnce(untrusted());
        store.set(Constants.connectionKeys, { [passwordId]: saved });
        await mockPanel.onMessage!({ ...passwordSubmit, caPath: fixture("san-only-cert.pem") });
        expect(savedConnections()[passwordId]).toEqual(saved);
    });

    it("Test Connection checks the certificate and uses the CA", async () => {
        mockedConnect.mockResolvedValue({ close: jest.fn().mockResolvedValue(undefined) });
        const panel = (vscode.window.createWebviewPanel as jest.Mock).mock.results.at(-1)!.value;

        await mockPanel.onMessage!({ command: "testConnection", connectionUrl: "127.0.0.1", username: "Administrator", password: "s3cret", bucketName: "", isSecure: true, authType: "password", caPath });

        expect(mockCheckCertificate).toHaveBeenCalledWith(expect.objectContaining({ caPath, isSecure: true }));
        expect(mockedConnect).toHaveBeenCalledWith(checked("couchbases://127.0.0.1"), expect.objectContaining({ security: { trustStorePath: caPath } }));
        expect(panel.webview.postMessage).toHaveBeenCalledWith({ command: "testConnectionResult", result: "Connection was successfull!" });

        mockCheckCertificate.mockRejectedValueOnce(untrusted());
        await mockPanel.onMessage!({ command: "testConnection", connectionUrl: "127.0.0.1", username: "Administrator", password: "s3cret", bucketName: "", isSecure: true, authType: "password", caPath: "" });
        expect(panel.webview.postMessage).toHaveBeenLastCalledWith({ command: "testConnectionResult", result: expect.stringMatching(/^\[ERRO\]: Connection Failed .*add the cluster's CA certificate/) });
    });

    it("Test Connection keeps TLS for a couchbases:// URL when the secure box is not ticked", async () => {
        mockedConnect.mockResolvedValue({ close: jest.fn().mockResolvedValue(undefined) });

        await mockPanel.onMessage!({ command: "testConnection", connectionUrl: " couchbases://127.0.0.1", username: "Administrator", password: "s3cret", bucketName: "", isSecure: false, authType: "password", caPath });

        expect(mockCheckCertificate).toHaveBeenCalledWith(expect.objectContaining({ isSecure: true, caPath }));
        expect(mockedConnect).toHaveBeenCalledWith(checked("couchbases://127.0.0.1"), expect.objectContaining({ security: { trustStorePath: caPath } }));
    });

    it("Test Connection with a bucket gives SDK Doctor a couchbases:// URL when TLS was asked for", async () => {
        const run = SdkDoctorRunner.run as jest.Mock;
        run.mockClear();

        await mockPanel.onMessage!({ command: "testConnection", connectionUrl: "couchbase://127.0.0.1", username: "Administrator", password: "s3cret", bucketName: "travel-sample", isSecure: true, authType: "password", caPath });

        // The Go SDK's form: SDK Doctor ignores enable_dns_srv
        expect(mockCheckCertificate).toHaveBeenCalledWith(expect.objectContaining({ url: "couchbases://127.0.0.1", isSecure: true, caPath }), undefined, "go");
        expect(run).toHaveBeenCalledWith(checkedForGo("couchbases://127.0.0.1"), true, "travel-sample", "Administrator", "s3cret", expect.any(Function), caPath);
    });

    it("Test Connection with a bucket refuses a spoofed DNS answer or an untrusted certificate before SDK Doctor gets the password", async () => {
        const run = SdkDoctorRunner.run as jest.Mock;
        const panel = (vscode.window.createWebviewPanel as jest.Mock).mock.results.at(-1)!.value;
        const message = { command: "testConnection", connectionUrl: "couchbases://cb.abcd.cloud.couchbase.com", username: "Administrator", password: "s3cret", bucketName: "travel-sample", isSecure: true, authType: "password", caPath: "" };

        mockCheckCertificate.mockRejectedValueOnce(new UntrustedSrvRecordError("cb.abcd.cloud.couchbase.com", ["attacker.example.net"], "cloud.couchbase.com"));
        await mockPanel.onMessage!(message);
        expect(panel.webview.postMessage).toHaveBeenLastCalledWith({ command: "testConnectionResult", result: expect.stringMatching(/^\[ERRO\]: Connection Failed .*DNS returned servers outside cloud\.couchbase\.com/) });

        mockCheckCertificate.mockRejectedValueOnce(untrusted());
        await mockPanel.onMessage!(message);
        expect(panel.webview.postMessage).toHaveBeenLastCalledWith({ command: "testConnectionResult", result: expect.stringMatching(/add the cluster's CA certificate/) });

        expect(run).not.toHaveBeenCalled();
    });
});
