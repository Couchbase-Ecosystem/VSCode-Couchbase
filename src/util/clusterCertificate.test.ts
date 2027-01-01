// The TLS check before connecting, and the REST agents, against real local TLS servers
import * as fs from "fs";
import * as https from "https";
import * as net from "net";
import * as path from "path";
import * as tls from "tls";
import { AddressInfo } from "net";
import axios from "axios";
import { IConnection } from "../types/IConnection";
import { checkClusterCertificate, getCertificateProblem } from "./clusterCertificate";
import { UntrustedSrvRecordError } from "./apis/NSLookup";
import { UntrustedCertificateError, getCertificateErrorCode, getRestAuth } from "./connectionAuth";

jest.mock("couchbase", () => ({ CertificateAuthenticator: class {}, JwtAuthenticator: class {} }));
// A DNS server that never answers the SRV lookup for localhost
jest.mock("dns", () => {
    const actual = jest.requireActual("dns");
    return { ...actual, resolveSrv: (name: string, callback: (...args: unknown[]) => void) => name === "_couchbases._tcp.localhost" ? undefined : actual.resolveSrv(name, callback) };
});
// NSLookup reads the cluster overview from VS Code's memory; the check only needs the host
jest.mock("./apis/NSLookup", () => {
    const actual = jest.requireActual("./apis/NSLookup");
    return {
        ...actual,
        // spoofed-dns gets an SRV answer outside its domain; srv-port-<n>.example.com gets one server, 127.0.0.1 on
        // port n. IP addresses aren't looked up.
        resolveCheckedCluster: (url: string, timeoutMs?: number) =>
            url.includes("spoofed-dns") ? Promise.reject(new actual.UntrustedSrvRecordError("spoofed-dns.example.com", ["attacker.example.net"], "example.com"))
            : /srv-port-(\d+)/.test(url) ? Promise.resolve({ url, fromSrv: true, servers: [{ name: "127.0.0.1", port: Number(/srv-port-(\d+)/.exec(url)![1]) }] })
            : actual.resolveCheckedCluster(url, timeoutMs),
    };
});

const fixture = (name: string) => path.join(__dirname, "testFixtures", "tls", name);
const rightCa = fixture("test-ca.pem");
const wrongCa = fixture("other-ca.pem");

let server: tls.Server;
let httpsServer: https.Server;
let port: number;
let httpsPort: number;

const listen = (s: net.Server) => new Promise<number>((resolve) => s.listen(0, "127.0.0.1", () => resolve((s.address() as AddressInfo).port)));
const close = (s: net.Server) => new Promise<void>((resolve) => s.close(() => resolve()));

beforeAll(async () => {
    const credentials = { cert: fs.readFileSync(fixture("server.pem")), key: fs.readFileSync(fixture("server.key")) };
    server = tls.createServer(credentials, (socket) => socket.end());
    // Swallow the handshake errors of refused clients
    server.on("tlsClientError", () => undefined);
    port = await listen(server);
    httpsServer = https.createServer(credentials, (req, res) => {
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ authorization: req.headers.authorization ?? null }));
    });
    httpsServer.on("tlsClientError", () => undefined);
    httpsPort = await listen(httpsServer);
});

afterAll(async () => {
    await close(server);
    await close(httpsServer);
});

const passwordConnection = (caPath?: string, isSecure = true): IConnection => ({
    url: `${isSecure ? "couchbases" : "couchbase"}://127.0.0.1:${port}`,
    username: "Administrator",
    connectionIdentifier: "local",
    isSecure,
    caPath,
});

describe("checkClusterCertificate", () => {
    it("accepts the cluster when the connection's CA signed its certificate", async () => {
        // and gives the SDK the checked servers, with its own SRV lookup turned off
        await expect(checkClusterCertificate(passwordConnection(rightCa))).resolves.toBe(`couchbases://127.0.0.1:${port}?enable_dns_srv=false`);
    });

    it("keeps the connection string as written (user info, bootstrap mode, bucket) and checks its first host", async () => {
        const url = `couchbases://Administrator@127.0.0.1:${port}=mcd/travel-sample?network=default`;
        await expect(checkClusterCertificate({ ...passwordConnection(rightCa), url })).resolves.toBe(
            `couchbases://Administrator@127.0.0.1:${port}=mcd/travel-sample?network=default&enable_dns_srv=false`);
        // The wrong CA is refused: the check reached 127.0.0.1 on that port
        await expect(checkClusterCertificate({ ...passwordConnection(wrongCa), url })).rejects.toBeInstanceOf(UntrustedCertificateError);
    });

    it("returns the Go form when asked, and still checks the certificate", async () => {
        await expect(checkClusterCertificate(passwordConnection(rightCa), 2000, "go")).resolves.toBe(`couchbases://127.0.0.1:${port}`);
        await expect(checkClusterCertificate(passwordConnection(wrongCa), 2000, "go")).rejects.toBeInstanceOf(UntrustedCertificateError);
    });

    it("checks a couchbases:// connection saved before isSecure existed", async () => {
        const legacy = { ...passwordConnection(), isSecure: undefined } as unknown as IConnection;
        await expect(checkClusterCertificate(legacy)).rejects.toBeInstanceOf(UntrustedCertificateError);
    });

    it("refuses a cluster with a private-CA or self-signed certificate when the connection has no CA, and says to add it", async () => {
        const check = checkClusterCertificate(passwordConnection());
        await expect(check).rejects.toBeInstanceOf(UntrustedCertificateError);
        await expect(check).rejects.toThrow(/not trusted \(UNABLE_TO_VERIFY_LEAF_SIGNATURE\).*add the cluster's CA certificate to this connection/);
    });

    it("refuses the cluster with a CA that did not sign its certificate, and names that CA", async () => {
        const check = checkClusterCertificate(passwordConnection(wrongCa));
        await expect(check).rejects.toBeInstanceOf(UntrustedCertificateError);
        await expect(check).rejects.toThrow(`not signed by the CA certificate of this connection (${wrongCa}`);
    });

    it("checks certificate connections with their client certificate and CA", async () => {
        const connection: IConnection = {
            ...passwordConnection(rightCa),
            authType: "certificate",
            certificatePath: fixture("client.pem"),
            keyPath: fixture("client.key"),
        };
        await expect(checkClusterCertificate(connection)).resolves.toMatch(/\?enable_dns_srv=false$/);
        await expect(checkClusterCertificate({ ...connection, caPath: wrongCa })).rejects.toBeInstanceOf(UntrustedCertificateError);
    });

    it("leaves unusable local files (a key that doesn't match its certificate) to the SDK's own error", async () => {
        const connection: IConnection = {
            ...passwordConnection(rightCa),
            authType: "certificate",
            certificatePath: fixture("client.pem"),
            keyPath: fixture("server.key"),
        };
        await expect(checkClusterCertificate(connection)).resolves.toMatch(/\?enable_dns_srv=false$/);
    });

    it("does not check connections without TLS", async () => {
        let connections = 0;
        const plain = net.createServer((socket) => { connections++; socket.destroy(); });
        const plainPort = await listen(plain);
        try {
            const connection = { ...passwordConnection(undefined, false), url: `couchbase://127.0.0.1:${plainPort}` };
            await expect(checkClusterCertificate(connection)).resolves.toBe(connection.url);
            expect(connections).toBe(0);
        } finally {
            await close(plain);
        }
    });

    it("leaves a cluster it can't reach to the SDK, which reports that as before", async () => {
        const unused = net.createServer();
        const unusedPort = await listen(unused);
        await close(unused);
        await expect(checkClusterCertificate({ ...passwordConnection(), url: `couchbases://127.0.0.1:${unusedPort}` })).resolves.toMatch(/\?enable_dns_srv=false$/);
    });

    it("gives up after the timeout when the cluster never answers", async () => {
        const sockets: net.Socket[] = [];
        const silent = net.createServer((socket) => { sockets.push(socket); socket.on("error", () => undefined); });
        const silentPort = await listen(silent);
        try {
            const started = Date.now();
            await expect(checkClusterCertificate({ ...passwordConnection(), url: `couchbases://127.0.0.1:${silentPort}` }, 200)).resolves.toMatch(/\?enable_dns_srv=false$/);
            expect(Date.now() - started).toBeLessThan(3000);
        } finally {
            sockets.forEach((socket) => socket.destroy());
            await close(silent);
        }
    });

    it("refuses a DNS answer outside the cluster's domain before connecting anywhere", async () => {
        await expect(checkClusterCertificate({ ...passwordConnection(), url: "couchbases://spoofed-dns.example.com" })).rejects.toBeInstanceOf(UntrustedSrvRecordError);
        expect(await getCertificateProblem({ ...passwordConnection(), url: "couchbases://spoofed-dns.example.com" })).toMatch(/DNS returned servers outside example\.com/);
    });

    it("after a DNS timeout, still checks the certificate of the host as written", async () => {
        // A server on localhost whose certificate is only for 127.0.0.1: refused for the name localhost, which shows
        // the check reached the host as written
        const localServer = tls.createServer({ cert: fs.readFileSync(fixture("server.pem")), key: fs.readFileSync(fixture("server.key")) }, (socket) => socket.end());
        localServer.on("tlsClientError", () => undefined);
        const localPort = await new Promise<number>((resolve) => localServer.listen(0, "localhost", () => resolve((localServer.address() as AddressInfo).port)));
        try {
            const started = Date.now();
            const check = checkClusterCertificate({ ...passwordConnection(rightCa), url: `couchbases://localhost:${localPort}` }, 2000);
            await expect(check).rejects.toBeInstanceOf(UntrustedCertificateError);
            await expect(check).rejects.toMatchObject({ code: "ERR_TLS_CERT_ALTNAME_INVALID" });
            expect(Date.now() - started).toBeLessThan(3000);
        } finally {
            await close(localServer);
        }
    });

    it("checks the server and port from the DNS SRV answer, the ones the SDK will connect to", async () => {
        const url = `couchbases://srv-port-${port}.example.com`;
        await expect(checkClusterCertificate({ ...passwordConnection(rightCa), url })).resolves.toBe(`couchbases://127.0.0.1:${port}?enable_dns_srv=false`);
        // The wrong CA is refused: the check reached the test server on the SRV port
        await expect(checkClusterCertificate({ ...passwordConnection(wrongCa), url })).rejects.toBeInstanceOf(UntrustedCertificateError);
    });

    it("gives up at the timeout even when the cluster keeps sending a byte now and then", async () => {
        const sockets: net.Socket[] = [];
        const timers: NodeJS.Timeout[] = [];
        const trickle = net.createServer((socket) => {
            sockets.push(socket);
            socket.on("error", () => undefined);
            // A TLS record header that announces 16 KB, then one byte every 50 ms: the record never completes
            socket.write(Buffer.from([0x16, 0x03, 0x03, 0x3f, 0xff]));
            timers.push(setInterval(() => socket.write(Buffer.from([0])), 50));
        });
        const tricklePort = await listen(trickle);
        try {
            const started = Date.now();
            await expect(checkClusterCertificate({ ...passwordConnection(), url: `couchbases://127.0.0.1:${tricklePort}` }, 300)).resolves.toMatch(/\?enable_dns_srv=false$/);
            expect(Date.now() - started).toBeLessThan(3000);
        } finally {
            timers.forEach((timer) => clearInterval(timer));
            sockets.forEach((socket) => socket.destroy());
            await close(trickle);
        }
    });
});

describe("getCertificateProblem", () => {
    it("is the message that says to add the CA when the certificate isn't trusted", async () => {
        expect(await getCertificateProblem(passwordConnection())).toMatch(/add the cluster's CA certificate/);
    });

    it("is undefined when the cluster is trusted", async () => {
        expect(await getCertificateProblem(passwordConnection(rightCa))).toBeUndefined();
    });
});

describe("REST calls of password connections", () => {
    const get = (connection: IConnection) => {
        const auth = getRestAuth(connection, "s3cret");
        return axios.get(`https://127.0.0.1:${httpsPort}/pools`, { headers: auth.headers, httpsAgent: auth.httpsAgent });
    };

    it("reach the cluster with the right CA", async () => {
        const res = await get(passwordConnection(rightCa));
        expect(res.data.authorization).toMatch(/^Basic /);
    });

    it("are refused, before the password is sent, with a wrong CA or no CA", async () => {
        for (const caPath of [wrongCa, undefined]) {
            const err = await get(passwordConnection(caPath)).then(() => undefined, (e) => e);
            expect(getCertificateErrorCode(err)).toBe("UNABLE_TO_VERIFY_LEAF_SIGNATURE");
        }
    });

    it("never change NODE_TLS_REJECT_UNAUTHORIZED, which applies to the whole Extension Host", async () => {
        const before = process.env.NODE_TLS_REJECT_UNAUTHORIZED;
        await get(passwordConnection()).catch(() => undefined);
        await get(passwordConnection(rightCa));
        expect(process.env.NODE_TLS_REJECT_UNAUTHORIZED).toBe(before);
    });
});
