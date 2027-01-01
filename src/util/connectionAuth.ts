import * as fs from "fs";
import * as https from "https";
import * as tls from "tls";
import { X509Certificate } from "crypto";
import { CertificateAuthenticator, ConnectOptions, JwtAuthenticator } from "couchbase";
import { IConnection } from "../types/IConnection";

export const isCertificateAuth = (connection: Pick<IConnection, "authType">): boolean =>
    connection.authType === "certificate";

export const isJwtAuth = (connection: Pick<IConnection, "authType">): boolean =>
    connection.authType === "jwt";

/** Connections without an authType were saved before certificate login existed and use a password. */
/**
 * Whether the connection uses TLS: its isSecure flag, or a couchbases:// URL. Connections saved before isSecure
 * existed don't have the flag, and must never fall back to plain text.
 */
export const usesTls = (connection: Pick<IConnection, "isSecure" | "url">): boolean =>
    Boolean(connection.isSecure) || /^couchbases:\/\//i.test((connection.url ?? "").trim());

export const isPasswordAuth = (connection: Pick<IConnection, "authType">): boolean =>
    !isCertificateAuth(connection) && !isJwtAuth(connection);

/**
 * Couchbase Capella's root CA. The Couchbase SDKs and tools trust it by default
 * (couchbase-cxx-client core/capella_ca.hxx); Node.js does not, so the REST calls add it.
 */
export const CAPELLA_ROOT_CA = [
    "-----BEGIN CERTIFICATE-----",
    "MIIDFTCCAf2gAwIBAgIRANLVkgOvtaXiQJi0V6qeNtswDQYJKoZIhvcNAQELBQAw",
    "JDESMBAGA1UECgwJQ291Y2hiYXNlMQ4wDAYDVQQLDAVDbG91ZDAeFw0xOTEyMDYy",
    "MjEyNTlaFw0yOTEyMDYyMzEyNTlaMCQxEjAQBgNVBAoMCUNvdWNoYmFzZTEOMAwG",
    "A1UECwwFQ2xvdWQwggEiMA0GCSqGSIb3DQEBAQUAA4IBDwAwggEKAoIBAQCfvOIi",
    "enG4Dp+hJu9asdxEMRmH70hDyMXv5ZjBhbo39a42QwR59y/rC/sahLLQuNwqif85",
    "Fod1DkqgO6Ng3vecSAwyYVkj5NKdycQu5tzsZkghlpSDAyI0xlIPSQjoORA/pCOU",
    "WOpymA9dOjC1bo6rDyw0yWP2nFAI/KA4Z806XeqLREuB7292UnSsgFs4/5lqeil6",
    "rL3ooAw/i0uxr/TQSaxi1l8t4iMt4/gU+W52+8Yol0JbXBTFX6itg62ppb/Eugmn",
    "mQRMgL67ccZs7cJ9/A0wlXencX2ohZQOR3mtknfol3FH4+glQFn27Q4xBCzVkY9j",
    "KQ20T1LgmGSngBInAgMBAAGjQjBAMA8GA1UdEwEB/wQFMAMBAf8wHQYDVR0OBBYE",
    "FJQOBPvrkU2In1Sjoxt97Xy8+cKNMA4GA1UdDwEB/wQEAwIBhjANBgkqhkiG9w0B",
    "AQsFAAOCAQEARgM6XwcXPLSpFdSf0w8PtpNGehmdWijPM3wHb7WZiS47iNen3oq8",
    "m2mm6V3Z57wbboPpfI+VEzbhiDcFfVnK1CXMC0tkF3fnOG1BDDvwt4jU95vBiNjY",
    "xdzlTP/Z+qr0cnVbGBSZ+fbXstSiRaaAVcqQyv3BRvBadKBkCyPwo+7svQnScQ5P",
    "Js7HEHKVms5tZTgKIw1fbmgR2XHleah1AcANB+MAPBCcTgqurqr5G7W2aPSBLLGA",
    "fRIiVzm7VFLc7kWbp7ENH39HVG6TZzKnfl9zJYeiklo5vQQhGSMhzBsO70z4RRzi",
    "DPFAN/4qZAgD5q3AFNIq2WWADFQGSwVJhg==",
    "-----END CERTIFICATE-----",
    "",
].join("\n");

const PEM_CERTIFICATE = /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g;

// The same for every connection and slow to build, so built once
let defaultTrustedCas: string[] | undefined;

/** Node.js's default CAs (bundled Mozilla CAs and NODE_EXTRA_CA_CERTS), the system's CAs and Capella's root CA. */
const getDefaultTrustedCas = (): string[] => {
    if (!defaultTrustedCas) {
        // tls.getCACertificates exists from Node.js 22.15 (VS Code's Electron)
        const getCACertificates = (tls as { getCACertificates?: (type: string) => string[] }).getCACertificates;
        let nodeCas: string[] = [...tls.rootCertificates];
        let systemCas: string[] = [];
        try {
            if (getCACertificates) {
                // "default" adds NODE_EXTRA_CA_CERTS to the bundled CAs; tls.rootCertificates leaves them out
                nodeCas = getCACertificates("default");
                systemCas = getCACertificates("system");
            } else if (process.env.NODE_EXTRA_CA_CERTS) {
                nodeCas.push(...(fs.readFileSync(process.env.NODE_EXTRA_CA_CERTS, "utf8").match(PEM_CERTIFICATE) ?? []));
            }
        } catch {
            // keep the CAs read so far
        }
        defaultTrustedCas = [...new Set([...nodeCas, ...systemCas, CAPELLA_ROOT_CA])];
    }
    return defaultTrustedCas;
};

/**
 * The CAs that verify the cluster's TLS certificate, the same ones the SDK uses: only the connection's
 * CA file when it has one, otherwise Node.js's default CAs (bundled Mozilla CAs and NODE_EXTRA_CA_CERTS),
 * the system's CAs (where Node.js can read them) and Capella's root CA.
 */
export const getTrustedCas = (connection: Pick<IConnection, "caPath">): (string | Buffer)[] =>
    connection.caPath ? [fs.readFileSync(connection.caPath)] : getDefaultTrustedCas();

/** The CAs of getTrustedCas as one PEM file's contents, for tools that only take a CA file. */
export const getTrustedCasPem = (connection: Pick<IConnection, "caPath">): string =>
    getTrustedCas(connection).map((ca) => ca.toString().trim()).join("\n") + "\n";

/** TLS options that verify the cluster, with the client certificate for certificate connections. */
export const getTlsOptions = (connection: IConnection): tls.ConnectionOptions => ({
    ...(isCertificateAuth(connection)
        ? { cert: fs.readFileSync(connection.certificatePath!), key: fs.readFileSync(connection.keyPath!) }
        : {}),
    ca: getTrustedCas(connection),
    rejectUnauthorized: true,
});

// OpenSSL and Node.js codes for a server certificate that failed verification
const CERTIFICATE_ERROR_CODES = new Set([
    "SELF_SIGNED_CERT_IN_CHAIN",
    "DEPTH_ZERO_SELF_SIGNED_CERT",
    "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
    "UNABLE_TO_GET_ISSUER_CERT",
    "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
    "UNABLE_TO_DECRYPT_CERT_SIGNATURE",
    "UNABLE_TO_DECODE_ISSUER_PUBLIC_KEY",
    "CERT_SIGNATURE_FAILURE",
    "CERT_UNTRUSTED",
    "CERT_REJECTED",
    "CERT_HAS_EXPIRED",
    "CERT_NOT_YET_VALID",
    "INVALID_CA",
    "ERR_TLS_CERT_ALTNAME_INVALID",
]);

/** The verification code of a TLS certificate error, looking through axios errors and causes; undefined for other errors. */
export const getCertificateErrorCode = (err: unknown): string | undefined => {
    for (let current: any = err, depth = 0; current && depth < 5; current = current.cause, depth++) {
        if (typeof current.code === "string" && CERTIFICATE_ERROR_CODES.has(current.code)) {
            return current.code;
        }
    }
    return undefined;
};

export const CA_CERTIFICATE_HELP = "Download it from the Couchbase Web Console (Security > Certificates > Trusted Root Certificates), "
    + "or ask your cluster administrator for it.";

/** Thrown when the cluster's TLS certificate is not trusted, with a message that says how to fix it. */
export class UntrustedCertificateError extends Error {
    constructor(public readonly code: string, message: string) {
        super(message);
        this.name = "UntrustedCertificateError";
    }
}

/** A message that says why the cluster's certificate was refused and what to do about it. */
export const untrustedCertificateMessage = (connection: Pick<IConnection, "caPath">, code: string, host?: string): string => {
    if (code === "ERR_TLS_CERT_ALTNAME_INVALID") {
        return `The cluster's TLS certificate does not cover the host name ${host ? `'${host}'` : "in the connection string"}. `
            + "Connect with a host name or IP address that the certificate lists.";
    }
    if (code === "CERT_HAS_EXPIRED" || code === "CERT_NOT_YET_VALID") {
        return `The cluster's TLS certificate is not valid at this time (${code}). Renew the cluster's certificate.`;
    }
    if (connection.caPath) {
        return `The cluster's TLS certificate is not signed by the CA certificate of this connection (${connection.caPath}; ${code}). `
            + `Choose the CA certificate that signed the cluster's certificate. ${CA_CERTIFICATE_HELP}`;
    }
    return `The cluster's TLS certificate is not trusted (${code}). The cluster probably uses a self-signed certificate `
        + "(Couchbase Server's default) or one from a private CA: add the cluster's CA certificate to this connection. "
        + CA_CERTIFICATE_HELP;
};

/**
 * Options for couchbase.connect(): a client certificate for certificate connections, an access token for
 * OAuth 2.0 (JWT) connections, otherwise username and password. credential is the password or the access token.
 */
export const getConnectOptions = (connection: IConnection, credential?: string): ConnectOptions => {
    if (isJwtAuth(connection)) {
        // The SDK only sends the token to the Data service over TLS, and JwtAuthenticator has no CA option of its own
        return {
            authenticator: new JwtAuthenticator(credential!),
            ...(connection.caPath ? { security: { trustStorePath: connection.caPath } } : {}),
            configProfile: "wanDevelopment",
        };
    }
    if (isCertificateAuth(connection)) {
        return {
            authenticator: new CertificateAuthenticator(connection.certificatePath!, connection.keyPath!),
            ...(connection.caPath ? { security: { trustStorePath: connection.caPath } } : {}),
            configProfile: "wanDevelopment",
        };
    }
    return {
        username: connection.username,
        password: credential,
        ...(connection.caPath ? { security: { trustStorePath: connection.caPath } } : {}),
        configProfile: "wanDevelopment",
    };
};

// Building a TLS context with all the default CAs takes milliseconds, so REST calls share one agent per set of
// TLS files instead of building it on every call. The files' modification times are in the key, so a replaced
// CA, certificate or key file is read again.
const restAgents = new Map<string, https.Agent>();
const MAX_REST_AGENTS = 20;

const getRestAgent = (connection: IConnection): https.Agent => {
    const files = [connection.caPath, ...(isCertificateAuth(connection) ? [connection.certificatePath, connection.keyPath] : [])];
    const key = files.map((file) => (file ? `${file}@${fs.statSync(file).mtimeMs}` : "")).join("|");
    let agent = restAgents.get(key);
    if (!agent) {
        const options = getTlsOptions(connection);
        let secureContext: tls.SecureContext | undefined;
        try {
            secureContext = tls.createSecureContext(options);
        } catch {
            // TLS files Node.js can't use (such as a key that doesn't match its certificate): the request reports that, as before
        }
        agent = new https.Agent({ ...options, ...(secureContext ? { secureContext } : {}) });
        if (restAgents.size >= MAX_REST_AGENTS) {
            restAgents.clear();
        }
        restAgents.set(key, agent);
    }
    return agent;
};

/**
 * Headers and TLS agent for the cluster's REST APIs. The agent always verifies the cluster's certificate,
 * against the connection's CA when it has one (getTrustedCas). Certificate connections authenticate
 * with the client certificate during the TLS handshake, so they send no Authorization header.
 */
export const getRestAuth = (connection: IConnection, credential?: string): { headers: Record<string, string>; httpsAgent: https.Agent } => {
    const httpsAgent = getRestAgent(connection);
    if (isJwtAuth(connection)) {
        // Couchbase's HTTP services take the access token as a Bearer token
        return { headers: { Authorization: `Bearer ${credential}` }, httpsAgent };
    }
    if (isCertificateAuth(connection)) {
        return { headers: {}, httpsAgent };
    }
    return {
        headers: { Authorization: `Basic ${Buffer.from(`${connection.username}:${credential}`).toString("base64")}` },
        httpsAgent,
    };
};

/** Whether a certificate connection points at different certificate, key or CA files than a saved one. */
export const usesDifferentCertificateFiles = (saved: IConnection, incoming: IConnection): boolean =>
    saved.certificatePath !== incoming.certificatePath
    || saved.keyPath !== incoming.keyPath
    || usesDifferentCaFile(saved, incoming);

/** Whether a connection trusts a different CA file than a saved one (or one where the other has none). */
export const usesDifferentCaFile = (saved: Pick<IConnection, "caPath">, incoming: Pick<IConnection, "caPath">): boolean =>
    (saved.caPath || undefined) !== (incoming.caPath || undefined);

/**
 * A readable name for a client certificate, used to label the connection and tell connections apart:
 * its subject CN, else its first subject alternative name (Couchbase can map users from SAN email, URI or DNS),
 * else a short fingerprint. The cluster itself decides which user the certificate logs in as.
 */
export const getCertificateName = (certificatePath: string): string => {
    const certificate = new X509Certificate(fs.readFileSync(certificatePath));
    const commonName = certificate.subject.split("\n").find((part) => part.startsWith("CN="));
    if (commonName && commonName.length > "CN=".length) {
        return commonName.substring("CN=".length);
    }
    // e.g. "email:dev@example.com, URI:spiffe://example/dev" -> "dev@example.com"
    const firstAltName = certificate.subjectAltName?.split(",")[0]?.trim();
    const altNameValue = firstAltName?.substring(firstAltName.indexOf(":") + 1);
    if (altNameValue) {
        return altNameValue;
    }
    return `certificate ${certificate.fingerprint256.replace(/:/g, "").substring(0, 12).toLowerCase()}`;
};

// Characters a terminal would expand or break on inside a double-quoted argument:
// $ and ` (bash, zsh, PowerShell), ! (bash/zsh history), % (cmd.exe variables), " and line breaks
const UNSAFE_PATH_CHARACTERS = /[$`"!%\r\n]/;

/**
 * Checks the files of a certificate connection before connecting, so the user gets a clear
 * message instead of an SDK timeout. Returns an error message, or undefined when they look valid.
 */
export const validateCertificateFiles = (certificatePath?: string, keyPath?: string, caPath?: string): string | undefined => {
    if (!certificatePath || !keyPath) {
        return "Choose both a client certificate and its private key";
    }
    for (const [label, file] of [["Client certificate", certificatePath], ["Private key", keyPath], ["CA certificate", caPath]] as const) {
        if (file && UNSAFE_PATH_CHARACTERS.test(file)) {
            return `${label} path can't contain $, \`, ", !, % or line breaks; move or rename the file`;
        }
    }
    for (const [label, file] of [["Client certificate", certificatePath], ["Private key", keyPath], ["CA certificate", caPath]] as const) {
        if (file && !fs.existsSync(file)) {
            return `${label} file not found: ${file}`;
        }
    }
    try {
        getCertificateName(certificatePath);
    } catch (err) {
        return `Could not read the client certificate: ${err instanceof Error ? err.message : err}`;
    }
    let key: string;
    try {
        key = fs.readFileSync(keyPath, "utf8");
    } catch (err) {
        return `Could not read the private key: ${err instanceof Error ? err.message : err}`;
    }
    if (key.includes("ENCRYPTED")) {
        return "Encrypted private keys are not supported yet; use an unencrypted PEM key";
    }
    if (!key.includes("PRIVATE KEY")) {
        return "The private key must be a PEM file";
    }
    return undefined;
};

// Paths are checked by validateCertificateFiles before a connection is used, so they contain no $, `, ", !, % or line breaks
const quoteArgument = (value: string): string => `"${value}"`;

/**
 * Options that make a Couchbase command-line tool (cbimport, cbexport, cbmigrate) log in with the
 * connection's client certificate, used instead of the username and password options.
 * The flag names differ per tool. The CA is added separately, with getCliCaArgs.
 */
export const getCliCertificateArgs = (
    connection: IConnection,
    flags: { certificate: string; key: string }
): string[] => [flags.certificate, quoteArgument(connection.certificatePath!), flags.key, quoteArgument(connection.keyPath!)];

/**
 * The option that makes a command-line tool verify the cluster against the connection's CA, for any login.
 * Empty without a CA: the tools then verify against the system's CAs and Capella's root CA.
 */
export const getCliCaArgs = (connection: Pick<IConnection, "caPath">, flag: string): string[] =>
    connection.caPath ? [flag, quoteArgument(connection.caPath)] : [];

/**
 * TLS options for Couchbase Shell. --disable-tls makes it connect without TLS at all (plain ports), so it is only for
 * connections without TLS. Over TLS cbsh verifies the cluster: against the connection's CA, else its bundled CAs and Capella's.
 */
export const getShellTlsArgs = (connection: Pick<IConnection, "isSecure" | "url" | "caPath">): string[] =>
    usesTls(connection) ? getCliCaArgs(connection, "--tls-cert-path") : ["--disable-tls"];

/** Checks the optional CA file of a connection. Returns an error message, or undefined when it looks valid. */
export const validateCaFile = (caPath?: string): string | undefined => {
    if (!caPath) {
        return undefined;
    }
    if (UNSAFE_PATH_CHARACTERS.test(caPath)) {
        return "CA certificate path can't contain $, `, \", !, % or line breaks; move or rename the file";
    }
    if (!fs.existsSync(caPath)) {
        return `CA certificate file not found: ${caPath}`;
    }
    let content: Buffer;
    try {
        content = fs.readFileSync(caPath);
        new X509Certificate(content);
    } catch (err) {
        return `Could not read the CA certificate (PEM): ${err instanceof Error ? err.message : err}`;
    }
    // Node.js reads DER too, but the SDK and the tools take PEM only: the connection would fail later
    if (!content.toString("latin1").includes("-----BEGIN CERTIFICATE-----")) {
        return "CA certificate must be a PEM file (text starting with -----BEGIN CERTIFICATE-----). "
            + "To convert a DER file: openssl x509 -inform der -in ca.der -out ca.pem";
    }
    return undefined;
};

/**
 * Why a feature that needs a username and password (or a client certificate) can't run on this connection,
 * or undefined when it can. The command-line tools, Couchbase Shell and the MCP server can't use an OAuth access token yet.
 */
export const passwordOnlyReason = (connection: Pick<IConnection, "authType"> | undefined, feature: string, allowsCertificate = true): string | undefined => {
    if (connection && isJwtAuth(connection)) {
        return `${feature} is not available yet for connections that use OAuth 2.0 (JWT). Use a username and password connection for it.`;
    }
    if (connection && !allowsCertificate && isCertificateAuth(connection)) {
        return `${feature} is not available yet for connections that use certificate login.`;
    }
    return undefined;
};
