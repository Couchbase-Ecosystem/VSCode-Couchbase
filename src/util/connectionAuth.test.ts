import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as tls from "tls";
import { X509Certificate } from "crypto";
import { IConnection } from "../types/IConnection";
import {
    CAPELLA_ROOT_CA,
    getCertificateErrorCode,
    getCliCaArgs,
    getCliCertificateArgs,
    getShellTlsArgs,
    usesTls,
    getTrustedCas,
    getTrustedCasPem,
    isPasswordAuth,
    untrustedCertificateMessage,
    usesDifferentCaFile,
    getCertificateName,
    getConnectOptions,
    getRestAuth,
    isCertificateAuth,
    isJwtAuth,
    passwordOnlyReason,
    usesDifferentCertificateFiles,
    validateCaFile,
    validateCertificateFiles,
} from "./connectionAuth";

// Keep the native SDK out of unit tests; only the authenticator class is needed
jest.mock("couchbase", () => ({
    CertificateAuthenticator: class CertificateAuthenticator {
        constructor(public certificatePath: string, public keyPath: string) {}
    },
    JwtAuthenticator: class JwtAuthenticator {
        constructor(public token: string) {}
    },
}));

const fixture = (name: string) => path.join(__dirname, "testFixtures", name);
const certificatePath = fixture("client-cert.pem");
const keyPath = fixture("fake-client.key");

const passwordConnection: IConnection = {
    url: "couchbase://localhost",
    username: "Administrator",
    connectionIdentifier: "local",
    isSecure: false,
};

const certificateConnection: IConnection = {
    url: "couchbases://localhost",
    username: "vscode-cert-user",
    connectionIdentifier: "local-cert",
    isSecure: true,
    authType: "certificate",
    certificatePath,
    keyPath,
};

describe("isPasswordAuth", () => {
    it("is true for password connections, including those saved before authType existed", () => {
        expect(isPasswordAuth(passwordConnection)).toBe(true);
        expect(isPasswordAuth({ authType: "password" })).toBe(true);
        expect(isPasswordAuth(certificateConnection)).toBe(false);
        expect(isPasswordAuth({ authType: "jwt" })).toBe(false);
    });
});

describe("isCertificateAuth", () => {
    it("treats connections saved before certificate login as password connections", () => {
        expect(isCertificateAuth(passwordConnection)).toBe(false);
        expect(isCertificateAuth({ authType: "password" })).toBe(false);
        expect(isCertificateAuth(certificateConnection)).toBe(true);
    });
});

describe("getConnectOptions", () => {
    it("uses username and password for password connections, as before", () => {
        expect(getConnectOptions(passwordConnection, "secret")).toEqual({
            username: "Administrator",
            password: "secret",
            configProfile: "wanDevelopment",
        });
    });

    it("uses the client certificate for certificate connections", () => {
        const options = getConnectOptions(certificateConnection);
        expect(options.authenticator).toEqual(expect.objectContaining({ certificatePath, keyPath }));
        expect(options.username).toBeUndefined();
        expect(options.password).toBeUndefined();
        expect(options.security).toBeUndefined();
    });

    it("trusts the given CA when one is set", () => {
        const options = getConnectOptions({ ...certificateConnection, caPath: "/certs/ca.pem" });
        expect(options.security).toEqual({ trustStorePath: "/certs/ca.pem" });
    });

    it("trusts the given CA for password connections too", () => {
        expect(getConnectOptions({ ...passwordConnection, isSecure: true, caPath: "/certs/ca.pem" }, "secret")).toEqual({
            username: "Administrator",
            password: "secret",
            security: { trustStorePath: "/certs/ca.pem" },
            configProfile: "wanDevelopment",
        });
    });
});

describe("getRestAuth", () => {
    const caPath = fixture("client-cert.pem");
    const caText = fs.readFileSync(caPath, "utf8");

    it("sends Basic auth for password connections", () => {
        const auth = getRestAuth(passwordConnection, "secret");
        expect(auth.headers.Authorization).toBe(`Basic ${Buffer.from("Administrator:secret").toString("base64")}`);
    });

    it("encodes non-ASCII passwords without throwing", () => {
        expect(() => getRestAuth(passwordConnection, "pässwörd€")).not.toThrow();
    });

    it("verifies the cluster's certificate for password connections", () => {
        const auth = getRestAuth({ ...passwordConnection, isSecure: true }, "secret");
        expect(auth.httpsAgent.options.rejectUnauthorized).toBe(true);
    });

    it("verifies a password connection against only its CA when it has one", () => {
        const auth = getRestAuth({ ...passwordConnection, isSecure: true, caPath }, "secret");
        expect(auth.httpsAgent.options.rejectUnauthorized).toBe(true);
        expect((auth.httpsAgent.options.ca as Buffer[]).map(String)).toEqual([caText]);
    });

    it("trusts the same CAs as the SDK when no CA is chosen: Node.js's, and Capella's root CA", () => {
        for (const connection of [passwordConnection, certificateConnection, jwtConnection]) {
            const ca = getRestAuth(connection, "secret").httpsAgent.options.ca as string[];
            expect(ca).toContain(CAPELLA_ROOT_CA);
            expect(ca).toEqual(expect.arrayContaining([...tls.rootCertificates]));
        }
    });

    it("verifies the cluster against the chosen CA for certificate connections", () => {
        const auth = getRestAuth({ ...certificateConnection, caPath: certificatePath });
        expect(auth.httpsAgent.options.rejectUnauthorized).toBe(true);
        expect(String(auth.httpsAgent.options.ca)).toContain("BEGIN CERTIFICATE");
    });

    it("still verifies certificate connections when no CA is chosen", () => {
        const auth = getRestAuth(certificateConnection);
        expect(auth.httpsAgent.options.rejectUnauthorized).toBe(true);
        expect(auth.httpsAgent.options.ca).toContain(CAPELLA_ROOT_CA);
    });

    it("sends the client certificate, and no Authorization header, for certificate connections", () => {
        const auth = getRestAuth(certificateConnection);
        expect(auth.headers).toEqual({});
        expect(String(auth.httpsAgent.options.cert)).toContain("BEGIN CERTIFICATE");
        expect(String(auth.httpsAgent.options.key)).toContain("PRIVATE KEY");
    });

    it("never turns off verification, for any login", () => {
        for (const connection of [passwordConnection, { ...passwordConnection, isSecure: true, caPath }, certificateConnection, jwtConnection]) {
            expect(getRestAuth(connection, "secret").httpsAgent.options.rejectUnauthorized).toBe(true);
        }
    });

    it("reuses one agent per set of TLS files, and reads a replaced file again", () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rest-agent-"));
        try {
            const ca = path.join(dir, "ca.pem");
            fs.copyFileSync(certificatePath, ca);
            const connection = { ...passwordConnection, isSecure: true, caPath: ca };
            const agent = getRestAuth(connection, "secret").httpsAgent;

            expect(getRestAuth(connection, "other").httpsAgent).toBe(agent);
            expect(getRestAuth(passwordConnection, "secret").httpsAgent).not.toBe(agent);
            const later = new Date(Date.now() + 60000);
            fs.utimesSync(ca, later, later);
            expect(getRestAuth(connection, "secret").httpsAgent).not.toBe(agent);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });
});

describe("getTrustedCas", () => {
    it("is only the connection's CA when it has one, like the SDK's trust store", () => {
        expect(getTrustedCas({ caPath: certificatePath }).map(String)).toEqual([fs.readFileSync(certificatePath, "utf8")]);
    });

    // A fresh copy of connectionAuth, which builds its default CA list once, with tls.getCACertificates replaced
    const freshGetTrustedCas = (getCACertificates?: (type: string) => string[]): typeof getTrustedCas => {
        let fresh: typeof getTrustedCas | undefined;
        jest.isolateModules(() => {
            jest.doMock("tls", () => ({ ...jest.requireActual("tls"), getCACertificates }));
            fresh = require("./connectionAuth").getTrustedCas;
        });
        jest.dontMock("tls");
        return fresh!;
    };

    it("uses Node.js's default CAs, which include NODE_EXTRA_CA_CERTS, and the system's CAs", () => {
        const cas = freshGetTrustedCas((type) => [type === "default" ? "EXTRA-CA" : "SYSTEM-CA"])({});
        expect(cas).toEqual(expect.arrayContaining(["EXTRA-CA", "SYSTEM-CA", CAPELLA_ROOT_CA]));
    });

    it("reads NODE_EXTRA_CA_CERTS itself on Node.js versions that can't list the default CAs", () => {
        const previous = process.env.NODE_EXTRA_CA_CERTS;
        process.env.NODE_EXTRA_CA_CERTS = certificatePath;
        try {
            const cas = freshGetTrustedCas(undefined)({}).map((ca) => ca.toString().trim());
            expect(cas).toContain(fs.readFileSync(certificatePath, "utf8").trim());
            expect(cas).toEqual(expect.arrayContaining(tls.rootCertificates.map((ca) => ca.trim())));
        } finally {
            if (previous === undefined) {
                delete process.env.NODE_EXTRA_CA_CERTS;
            } else {
                process.env.NODE_EXTRA_CA_CERTS = previous;
            }
        }
    });

    it("lists each CA once", () => {
        const cas = getTrustedCas({});
        expect(new Set(cas).size).toBe(cas.length);
    });

    it("writes the default CAs as one PEM file for tools that only take a file", () => {
        const pem = getTrustedCasPem({});
        expect(pem).toContain(CAPELLA_ROOT_CA.trim());
        expect(pem.match(/BEGIN CERTIFICATE/g)!.length).toBe(getTrustedCas({}).length);
    });

    it("bundles the same Capella root CA as the Couchbase SDK", () => {
        const capella = new X509Certificate(CAPELLA_ROOT_CA);
        expect(capella.subject).toBe("O=Couchbase\nOU=Cloud");
        expect(capella.ca).toBe(true);
        // SHA-256 of the certificate in couchbase-cxx-client core/capella_ca.hxx (Couchbase Node.js SDK 4.8.1)
        expect(capella.fingerprint256).toBe("D0:93:7E:9C:93:4B:2D:AB:94:ED:7A:4B:91:C5:48:E7:9E:EC:CA:99:2B:27:AB:6D:26:20:80:7E:68:65:7C:0E");
    });
});

describe("certificate errors", () => {
    it("finds the verification code in Node.js, axios and nested errors", () => {
        expect(getCertificateErrorCode(Object.assign(new Error("x"), { code: "SELF_SIGNED_CERT_IN_CHAIN" }))).toBe("SELF_SIGNED_CERT_IN_CHAIN");
        expect(getCertificateErrorCode({ message: "axios", code: "ERR_BAD_REQUEST", cause: { code: "UNABLE_TO_VERIFY_LEAF_SIGNATURE" } })).toBe("UNABLE_TO_VERIFY_LEAF_SIGNATURE");
        expect(getCertificateErrorCode(Object.assign(new Error("x"), { code: "ERR_TLS_CERT_ALTNAME_INVALID" }))).toBe("ERR_TLS_CERT_ALTNAME_INVALID");
    });

    it("ignores errors that are not about the certificate", () => {
        expect(getCertificateErrorCode(Object.assign(new Error("x"), { code: "ECONNREFUSED" }))).toBeUndefined();
        expect(getCertificateErrorCode(new Error("Authentication failed"))).toBeUndefined();
        expect(getCertificateErrorCode(undefined)).toBeUndefined();
    });

    it("says to add the cluster's CA when the connection has none", () => {
        const message = untrustedCertificateMessage({}, "SELF_SIGNED_CERT_IN_CHAIN");
        expect(message).toMatch(/not trusted/);
        expect(message).toMatch(/add the cluster's CA certificate to this connection/);
        expect(message).toMatch(/Security > Certificates/);
    });

    it("says the connection's CA did not sign the certificate when it has one", () => {
        const message = untrustedCertificateMessage({ caPath: "/certs/wrong.pem" }, "UNABLE_TO_VERIFY_LEAF_SIGNATURE");
        expect(message).toMatch(/not signed by the CA certificate of this connection \(\/certs\/wrong\.pem/);
    });

    it("names the host the certificate does not cover", () => {
        expect(untrustedCertificateMessage({}, "ERR_TLS_CERT_ALTNAME_INVALID", "cb.local")).toMatch(/does not cover the host name 'cb\.local'/);
    });
});

describe("getCertificateName", () => {
    it("uses the certificate's CN", () => {
        expect(getCertificateName(certificatePath)).toBe("vscode-cert-user");
    });

    it("uses the first subject alternative name when there is no CN", () => {
        expect(getCertificateName(fixture("san-only-cert.pem"))).toBe("dev@example.com");
    });

    it("uses a short fingerprint when there is neither a CN nor a SAN", () => {
        expect(getCertificateName(fixture("no-name-cert.pem"))).toMatch(/^certificate [0-9a-f]{12}$/);
    });
});

describe("usesDifferentCaFile", () => {
    it("treats a missing and an empty CA as the same", () => {
        expect(usesDifferentCaFile({ caPath: "" }, {})).toBe(false);
        expect(usesDifferentCaFile({ caPath: "/a.pem" }, { caPath: "/a.pem" })).toBe(false);
    });

    it("is true when a CA was added, removed or changed", () => {
        expect(usesDifferentCaFile({}, { caPath: "/a.pem" })).toBe(true);
        expect(usesDifferentCaFile({ caPath: "/a.pem" }, {})).toBe(true);
        expect(usesDifferentCaFile({ caPath: "/a.pem" }, { caPath: "/b.pem" })).toBe(true);
    });
});

describe("usesDifferentCertificateFiles", () => {
    it("is false for the same files", () => {
        expect(usesDifferentCertificateFiles(certificateConnection, { ...certificateConnection })).toBe(false);
        expect(usesDifferentCertificateFiles({ ...certificateConnection, caPath: "" }, { ...certificateConnection, caPath: undefined })).toBe(false);
    });

    it("is true when the certificate, key or CA file changed", () => {
        expect(usesDifferentCertificateFiles(certificateConnection, { ...certificateConnection, certificatePath: "/new/client.pem" })).toBe(true);
        expect(usesDifferentCertificateFiles(certificateConnection, { ...certificateConnection, keyPath: "/new/client.key" })).toBe(true);
        expect(usesDifferentCertificateFiles(certificateConnection, { ...certificateConnection, caPath: "/new/ca.pem" })).toBe(true);
    });
});

describe("validateCertificateFiles", () => {
    it("accepts a readable certificate and an unencrypted PEM key", () => {
        expect(validateCertificateFiles(certificatePath, keyPath)).toBeUndefined();
    });

    it("accepts certificates without a CN", () => {
        expect(validateCertificateFiles(fixture("san-only-cert.pem"), keyPath)).toBeUndefined();
        expect(validateCertificateFiles(fixture("no-name-cert.pem"), keyPath)).toBeUndefined();
    });

    it("requires both the certificate and the key", () => {
        expect(validateCertificateFiles(certificatePath, "")).toMatch(/both/);
        expect(validateCertificateFiles(undefined, keyPath)).toMatch(/both/);
    });

    it("reports missing files by name", () => {
        expect(validateCertificateFiles(fixture("missing.pem"), keyPath)).toMatch(/Client certificate file not found/);
        expect(validateCertificateFiles(certificatePath, fixture("missing.key"))).toMatch(/Private key file not found/);
        expect(validateCertificateFiles(certificatePath, keyPath, fixture("missing-ca.pem"))).toMatch(/CA certificate file not found/);
    });

    it("rejects a file that is not a certificate", () => {
        expect(validateCertificateFiles(keyPath, keyPath)).toMatch(/Could not read the client certificate/);
    });

    it("rejects encrypted keys, which the SDK cannot use", () => {
        expect(validateCertificateFiles(certificatePath, fixture("fake-encrypted.key"))).toMatch(/Encrypted private keys/);
    });

    for (const character of ["$", "`", '"', "!", "%", "\n", "\r"]) {
        it(`refuses paths containing ${JSON.stringify(character)}, which a terminal would interpret`, () => {
            const unsafe = `/tmp/bad${character}name.pem`;
            expect(validateCertificateFiles(unsafe, keyPath)).toMatch(/Client certificate path can't contain/);
            expect(validateCertificateFiles(certificatePath, unsafe)).toMatch(/Private key path can't contain/);
            expect(validateCertificateFiles(certificatePath, keyPath, unsafe)).toMatch(/CA certificate path can't contain/);
        });
    }

    it("accepts ordinary paths with spaces, quotes and Windows backslashes", () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cert test 'dir' "));
        const cert = path.join(dir, "client.pem");
        const key = path.join(dir, "client.key");
        fs.copyFileSync(certificatePath, cert);
        fs.copyFileSync(keyPath, key);
        try {
            expect(validateCertificateFiles(cert, key)).toBeUndefined();
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
        expect(validateCertificateFiles("C:\\Users\\me\\client.pem", keyPath)).toMatch(/file not found/);
    });

    it("reports an unreadable private key instead of failing", () => {
        // A folder exists but can't be read as a file on every OS (file permissions don't block reads on Windows)
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cert-test-"));
        try {
            expect(validateCertificateFiles(certificatePath, dir)).toMatch(/Could not read the private key/);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    it("rejects a key that is not PEM", () => {
        expect(validateCertificateFiles(certificatePath, certificatePath)).toMatch(/must be a PEM file/);
    });
});

describe("getCliCertificateArgs", () => {
    const connection = { ...certificateConnection, certificatePath: "/a b/client.pem", keyPath: "/a b/client.key", caPath: "/a b/ca.pem" };

    it("quotes the file paths so folders with spaces work in the terminal", () => {
        expect(getCliCertificateArgs(connection, { certificate: "--client-cert", key: "--client-key" }))
            .toEqual(["--client-cert", '"/a b/client.pem"', "--client-key", '"/a b/client.key"']);
    });
});

describe("getCliCaArgs", () => {
    it("adds the tool's CA option, quoted, when the connection has a CA file", () => {
        expect(getCliCaArgs({ caPath: "/a b/ca.pem" }, "--cacert")).toEqual(["--cacert", '"/a b/ca.pem"']);
    });

    it("adds nothing without a CA file", () => {
        expect(getCliCaArgs({}, "--cacert")).toEqual([]);
        expect(getCliCaArgs({ caPath: "" }, "--cacert")).toEqual([]);
    });
});

describe("getShellTlsArgs (Couchbase Shell)", () => {
    it("keeps TLS on for secure connections; --disable-tls would send the password without TLS", () => {
        expect(getShellTlsArgs({ isSecure: true, url: "couchbases://cb.example.com" })).toEqual([]);
        expect(getShellTlsArgs({ isSecure: true, url: "couchbases://cb.example.com", caPath: "/a b/ca.pem" })).toEqual(["--tls-cert-path", '"/a b/ca.pem"']);
    });

    it("keeps TLS on for a couchbases:// connection saved before isSecure existed", () => {
        const legacy = { url: "couchbases://cb.example.com" } as Pick<IConnection, "isSecure" | "url">;
        expect(getShellTlsArgs(legacy)).toEqual([]);
    });

    it("turns TLS off only for connections without TLS", () => {
        expect(getShellTlsArgs({ isSecure: false, url: "couchbase://cb.example.com" })).toEqual(["--disable-tls"]);
    });
});

describe("usesTls", () => {
    it("is the isSecure flag, or a couchbases:// URL for connections saved without the flag", () => {
        expect(usesTls({ isSecure: true, url: "couchbases://h" })).toBe(true);
        expect(usesTls({ isSecure: false, url: "couchbase://h" })).toBe(false);
        expect(usesTls({ url: " COUCHBASES://h" } as Pick<IConnection, "isSecure" | "url">)).toBe(true);
        expect(usesTls({ url: "couchbase://h" } as Pick<IConnection, "isSecure" | "url">)).toBe(false);
    });
});

const jwtConnection: IConnection = {
    url: "couchbases://cb.example.com",
    username: "my-client",
    connectionIdentifier: "cb-jwt",
    isSecure: true,
    authType: "jwt",
    oauth: { tokenEndpoint: "https://idp.example.com/oauth/token", clientId: "my-client" },
};

describe("OAuth 2.0 (JWT) connections", () => {
    it("is neither a password nor a certificate connection", () => {
        expect(isJwtAuth(jwtConnection)).toBe(true);
        expect(isCertificateAuth(jwtConnection)).toBe(false);
        expect(isJwtAuth(passwordConnection)).toBe(false);
    });

    it("connects with the access token through the SDK's JWT authenticator", () => {
        expect(getConnectOptions(jwtConnection, "access-token")).toEqual({
            authenticator: expect.objectContaining({ token: "access-token" }),
            configProfile: "wanDevelopment",
        });
    });

    it("trusts the given CA through the connect options, since the JWT authenticator has no CA of its own", () => {
        expect(getConnectOptions({ ...jwtConnection, caPath: certificatePath }, "t").security).toEqual({ trustStorePath: certificatePath });
    });

    it("sends the access token as a Bearer token to the REST APIs and verifies the cluster's certificate", () => {
        const auth = getRestAuth({ ...jwtConnection, caPath: certificatePath }, "access-token");

        expect(auth.headers).toEqual({ Authorization: "Bearer access-token" });
        expect(auth.httpsAgent.options.rejectUnauthorized).toBe(true);
        expect(auth.httpsAgent.options.ca).toEqual([fs.readFileSync(certificatePath)]);
    });

    it("still verifies the cluster (against the system's, Node.js's and Capella's CAs) when no CA is chosen", () => {
        const auth = getRestAuth(jwtConnection, "access-token");

        expect(auth.httpsAgent.options.rejectUnauthorized).toBe(true);
        expect(auth.httpsAgent.options.ca).toContain(CAPELLA_ROOT_CA);
    });
});

describe("validateCaFile", () => {
    it("accepts no CA, or a readable PEM certificate", () => {
        expect(validateCaFile(undefined)).toBeUndefined();
        expect(validateCaFile(certificatePath)).toBeUndefined();
    });

    it("reports a missing or unreadable CA file", () => {
        expect(validateCaFile(fixture("missing-ca.pem"))).toContain("CA certificate file not found");
        expect(validateCaFile(keyPath)).toContain("Could not read the CA certificate");
    });

    it("refuses a DER certificate, which Node.js reads but the SDK and the tools don't", () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), "der-ca-"));
        try {
            const derPath = path.join(dir, "ca.der");
            fs.writeFileSync(derPath, new X509Certificate(fs.readFileSync(fixture(path.join("tls", "test-ca.pem")))).raw);
            expect(validateCaFile(derPath)).toMatch(/must be a PEM file.*openssl x509 -inform der/);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });
});

describe("passwordOnlyReason", () => {
    it("blocks password-only tools for OAuth connections", () => {
        expect(passwordOnlyReason(jwtConnection, "Data Import")).toBe(
            "Data Import is not available yet for connections that use OAuth 2.0 (JWT). Use a username and password connection for it.");
    });

    it("blocks certificate connections only for tools that can't use a certificate", () => {
        expect(passwordOnlyReason(certificateConnection, "Data Import")).toBeUndefined();
        expect(passwordOnlyReason(certificateConnection, "Couchbase Shell", false)).toContain("certificate login");
    });

    it("allows password connections and no connection", () => {
        expect(passwordOnlyReason(passwordConnection, "Couchbase Shell", false)).toBeUndefined();
        expect(passwordOnlyReason(undefined, "Data Import")).toBeUndefined();
    });
});
