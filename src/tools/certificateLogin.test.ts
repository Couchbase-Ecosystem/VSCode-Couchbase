// How each Couchbase command-line tool is started for certificate and password connections
import * as vscode from "vscode";
import { IConnection } from "../types/IConnection";
import { getActiveConnection } from "../util/connections";
import { CBImport, ICBImportData } from "./CBImport";
import { CBExport } from "./CBExport";
import { MDBToCB } from "./MDBMigrate";
import { DynamoDBToCb } from "./DynamoDBMigrate";

const mockSentText: string[] = [];
const mockEnv = { replace: jest.fn() };
jest.mock("vscode", () => ({
    window: {
        createOutputChannel: () => ({ appendLine: jest.fn(), show: jest.fn() }),
        createTerminal: jest.fn(() => ({ sendText: (text: string) => mockSentText.push(text), show: jest.fn() })),
        showErrorMessage: jest.fn(),
        showInformationMessage: jest.fn(),
    },
}));
jest.mock("../util/connections", () => ({
    getActiveConnection: jest.fn(),
    getConnectionId: jest.fn(() => "Administrator@couchbase://localhost"),
}));
jest.mock("../util/secretService", () => ({
    SecretService: { getInstance: () => ({ get: async () => "s3cret" }) },
}));
// The TLS check against the cluster is tested in clusterCertificate.test.ts
const mockCertificateProblem = jest.fn<Promise<string | undefined>, unknown[]>(async () => undefined);
jest.mock("../util/clusterCertificate", () => ({
    getCertificateProblem: (...args: unknown[]) => mockCertificateProblem(...args),
}));
jest.mock("../util/DependencyDownloaderUtils/CBTool", () => ({
    CBTools: { getTool: () => ({ path: "/tools/bin" }) },
    Type: {},
}));
// The checked servers each tool gets, in that tool's form; the forms are tested in NSLookup.test.ts
const mockCheckedConnectionString = jest.fn(async (url: string, client: string) => `${url}/checked-for-${client}`);
jest.mock("../util/apis/NSLookup", () => ({
    getCheckedConnectionString: (url: string, client: string) => mockCheckedConnectionString(url, client),
}));

const certificateConnection: IConnection = {
    url: "couchbases://localhost",
    username: "vscode-cert-user",
    connectionIdentifier: "local-cert",
    isSecure: true,
    authType: "certificate",
    certificatePath: "/Users/me/Application Support/certs/client.pem",
    keyPath: "/Users/me/Application Support/certs/client.key",
    caPath: "/Users/me/certs/ca.pem",
};
const passwordConnection: IConnection = {
    url: "couchbase://localhost",
    username: "Administrator",
    connectionIdentifier: "local",
    isSecure: false,
};
const securePasswordConnection: IConnection = {
    ...passwordConnection,
    url: "couchbases://localhost",
    isSecure: true,
    caPath: "/Users/me/certs/cluster ca.pem",
};
const UNTRUSTED = "The cluster's TLS certificate is not trusted (SELF_SIGNED_CERT_IN_CHAIN). ... add the cluster's CA certificate to this connection.";
const context = { environmentVariableCollection: mockEnv } as unknown as vscode.ExtensionContext;

const certificateArgs = (certFlag: string, keyFlag: string) =>
    `${certFlag} "/Users/me/Application Support/certs/client.pem" ${keyFlag} "/Users/me/Application Support/certs/client.key"`;

const useConnection = (connection: IConnection) => (getActiveConnection as jest.Mock).mockReturnValue(connection);

beforeEach(() => {
    jest.useFakeTimers();
    mockSentText.length = 0;
    jest.clearAllMocks();
});
afterEach(() => jest.useRealTimers());

// The tools wait 5 seconds before clearing the password from the environment
const run = async (promise: Promise<void>) => {
    await jest.advanceTimersByTimeAsync(6000);
    await promise;
};

const importData: ICBImportData = {
    bucket: "test", dataset: "/data/in.json", fileFormat: "json", scopeCollectionExpression: "demo_shop.orders",
    generateKeyExpression: "#UUID#", skipDocsOrRows: undefined, limitDocsOrRows: undefined, ignoreFields: undefined,
    threads: 2, verbose: false, format: "lines",
};

describe("Data Import (cbimport)", () => {
    it("connects to the checked servers, in the form cbimport reads", async () => {
        useConnection(securePasswordConnection);
        await run(CBImport.import(importData, context));
        expect(mockSentText[0]).toContain("-c couchbases://localhost/checked-for-management ");
    });

    it("verifies the cluster with the connection's CA", async () => {
        useConnection(certificateConnection);
        await run(CBImport.import(importData, context));
        expect(mockSentText[0]).toContain('--cacert "/Users/me/certs/ca.pem"');
        expect(mockSentText[0]).not.toContain("--no-ssl-verify");
    });

    it("never skips verification: without a CA cbimport verifies against the system's and Capella's CAs", async () => {
        for (const connection of [{ ...certificateConnection, caPath: undefined }, passwordConnection, { ...securePasswordConnection, caPath: undefined }]) {
            mockSentText.length = 0;
            useConnection(connection);
            await run(CBImport.import(importData, context));
            expect(mockSentText[0]).not.toContain("--no-ssl-verify");
            expect(mockSentText[0]).not.toContain("--cacert");
        }
    });

    it("logs in with the client certificate and never sets a password", async () => {
        useConnection(certificateConnection);
        await run(CBImport.import(importData, context));
        expect(mockSentText[0]).toContain(certificateArgs("--client-cert", "--client-key"));
        expect(mockSentText[0]).not.toMatch(/ -u /);
        expect(mockEnv.replace).not.toHaveBeenCalled();
    });

    it("keeps using the username and password for password connections", async () => {
        useConnection(passwordConnection);
        await run(CBImport.import(importData, context));
        expect(mockSentText[0]).toContain("-u Administrator");
        expect(mockSentText[0]).not.toContain("--client-cert");
        expect(mockEnv.replace).toHaveBeenCalledWith("CB_PASSWORD", "s3cret");
    });

    it("verifies a password connection with its CA", async () => {
        useConnection(securePasswordConnection);
        await run(CBImport.import(importData, context));
        expect(mockSentText[0]).toContain("-u Administrator");
        expect(mockSentText[0]).toContain('--cacert "/Users/me/certs/cluster ca.pem"');
    });

    it("says to add the CA, and starts nothing, when the cluster's certificate isn't trusted", async () => {
        useConnection({ ...securePasswordConnection, caPath: undefined });
        mockCertificateProblem.mockResolvedValueOnce(UNTRUSTED);
        await run(CBImport.import(importData, context));
        expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(`Data Import: ${UNTRUSTED}`);
        expect(vscode.window.createTerminal).not.toHaveBeenCalled();
        expect(mockEnv.replace).not.toHaveBeenCalled();
    });
});

describe("Data Export (cbexport)", () => {
    const exportAll = () => CBExport.export("test", ["All Scopes"], [], "/out", "key", "scope", "collection", "lines", "2", false, context);

    it("connects to the checked servers, in the form cbexport reads", async () => {
        useConnection(securePasswordConnection);
        await run(exportAll());
        expect(mockSentText[0]).toContain("-c couchbases://localhost/checked-for-management ");
    });

    it("verifies the cluster with the connection's CA", async () => {
        useConnection(certificateConnection);
        await run(exportAll());
        expect(mockSentText[0]).toContain('--cacert "/Users/me/certs/ca.pem"');
        expect(mockSentText[0]).not.toContain("--no-ssl-verify");
    });

    it("never skips verification: without a CA cbexport verifies against the system's and Capella's CAs", async () => {
        for (const connection of [{ ...certificateConnection, caPath: undefined }, passwordConnection, { ...securePasswordConnection, caPath: undefined }]) {
            mockSentText.length = 0;
            useConnection(connection);
            await run(exportAll());
            expect(mockSentText[0]).not.toContain("--no-ssl-verify");
            expect(mockSentText[0]).not.toContain("--cacert");
        }
    });

    it("logs in with the client certificate and never sets a password", async () => {
        useConnection(certificateConnection);
        await run(exportAll());
        expect(mockSentText[0]).toContain(certificateArgs("--client-cert", "--client-key"));
        expect(mockSentText[0]).not.toMatch(/ -u /);
        expect(mockEnv.replace).not.toHaveBeenCalled();
    });

    it("keeps using the username and password for password connections", async () => {
        useConnection(passwordConnection);
        await run(exportAll());
        expect(mockSentText[0]).toContain("-u Administrator");
        expect(mockEnv.replace).toHaveBeenCalledWith("CB_PASSWORD", "s3cret");
    });

    it("verifies a password connection with its CA", async () => {
        useConnection(securePasswordConnection);
        await run(exportAll());
        expect(mockSentText[0]).toContain('--cacert "/Users/me/certs/cluster ca.pem"');
    });

    it("says to add the CA, and starts nothing, when the cluster's certificate isn't trusted", async () => {
        useConnection({ ...securePasswordConnection, caPath: undefined });
        mockCertificateProblem.mockResolvedValueOnce(UNTRUSTED);
        await run(exportAll());
        expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(`Data Export: ${UNTRUSTED}`);
        expect(vscode.window.createTerminal).not.toHaveBeenCalled();
    });
});

describe("MongoDB migration (cbmigrate mongo)", () => {
    const migrate = () => MDBToCB.export("mongodb://localhost", "shop", ["orders"], "", "test", "demo_shop");

    it("connects to the checked servers, in the form the Go SDK reads", async () => {
        useConnection(securePasswordConnection);
        await migrate();
        expect(mockSentText[0]).toContain("--cb-cluster couchbases://localhost/checked-for-go ");
    });

    it("starts nothing when the DNS answer is refused", async () => {
        useConnection(securePasswordConnection);
        mockCheckedConnectionString.mockRejectedValueOnce(new Error("DNS returned servers outside example.com"));
        await migrate();
        expect(vscode.window.showErrorMessage).toHaveBeenCalledWith("MongoDB migration: DNS returned servers outside example.com");
        expect(vscode.window.createTerminal).not.toHaveBeenCalled();
    });

    it("logs in with the client certificate and trusts the connection's CA", async () => {
        useConnection(certificateConnection);
        await migrate();

        expect(mockSentText[0]).toContain(certificateArgs("--cb-client-cert", "--cb-client-key"));
        expect(mockSentText[0]).toContain('--cb-cacert "/Users/me/certs/ca.pem"');
        expect(mockSentText[0]).not.toContain("--cb-username");
        expect(mockSentText[0]).not.toContain("--cb-password");
    });

    it("leaves out the CA option when the connection has no CA file", async () => {
        useConnection({ ...certificateConnection, caPath: undefined });
        await migrate();

        expect(mockSentText[0]).not.toContain("--cb-cacert");
    });

    it("keeps using the username and password for password connections", async () => {
        useConnection(passwordConnection);
        await migrate();

        expect(mockSentText[0]).toContain("--cb-username Administrator --cb-password 's3cret'");
        expect(mockSentText[0]).not.toContain("--cb-client-cert");
        expect(mockSentText[0]).not.toContain("--cb-cacert");
    });

    it("verifies a password connection with its CA", async () => {
        useConnection(securePasswordConnection);
        await migrate();
        expect(mockSentText[0]).toContain('--cb-cacert "/Users/me/certs/cluster ca.pem"');
    });
});

describe("DynamoDB migration (cbmigrate dynamodb)", () => {
    const migrate = () =>
        DynamoDBToCb.export(true, "default", "us-east-1", ["orders"], "", "", "test", "demo_shop", "", false);

    it("connects to the checked servers, in the form the Go SDK reads", async () => {
        useConnection(securePasswordConnection);
        await migrate();
        expect(mockSentText[0]).toContain("--cb-cluster couchbases://localhost/checked-for-go ");
    });

    it("logs in with the client certificate and trusts the connection's CA", async () => {
        useConnection(certificateConnection);
        await migrate();
        expect(mockSentText[0]).toContain(certificateArgs("--cb-client-cert", "--cb-client-key"));
        expect(mockSentText[0]).toContain('--cb-cacert "/Users/me/certs/ca.pem"');
        expect(mockSentText[0]).not.toContain("--cb-username");
        expect(mockSentText[0]).not.toContain("--cb-password");
    });

    it("never turns off verification of the cluster's certificate", async () => {
        for (const connection of [certificateConnection, passwordConnection, securePasswordConnection]) {
            mockSentText.length = 0;
            useConnection(connection);
            await migrate();
            expect(mockSentText[0]).not.toContain("--cb-no-ssl-verify");
        }
    });

    it("keeps using the username and password for password connections", async () => {
        useConnection(passwordConnection);
        await migrate();
        expect(mockSentText[0]).toContain("--cb-username Administrator");
        expect(mockSentText[0]).toContain("--cb-password 's3cret'");
        expect(mockSentText[0]).not.toContain("--cb-client-cert");
    });

    it("verifies a password connection with its CA", async () => {
        useConnection(securePasswordConnection);
        await migrate();
        expect(mockSentText[0]).toContain('--cb-cacert "/Users/me/certs/cluster ca.pem"');
    });
});
