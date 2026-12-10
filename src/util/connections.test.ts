// Adding a certificate connection again for the same certificate and server (e.g. a renewed certificate)
import * as path from "path";
import * as vscode from "vscode";
import { connect } from "couchbase";
import { addConnection, getConnectionId } from "./connections";
import { Constants } from "./constants";
import { Global, Memory } from "./util";
import { IConnection } from "../types/IConnection";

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
jest.mock("./apis/CouchbaseRestAPI", () => ({
    CouchbaseRestAPI: jest.fn().mockImplementation(() => ({ getOverview: async () => ({}) })),
}));
jest.mock("./secretService", () => ({
    SecretService: { getInstance: () => ({ get: async () => undefined, store: jest.fn(), delete: jest.fn() }) },
}));
jest.mock("./events/connectionEvents", () => ({ __esModule: true, default: { emitConnectionChanged: jest.fn() } }));
jest.mock("../tools/SDKDocterRunner", () => ({ SdkDoctorRunner: { run: jest.fn() } }));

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
