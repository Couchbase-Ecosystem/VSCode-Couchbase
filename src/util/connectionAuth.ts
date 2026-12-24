import * as fs from "fs";
import * as https from "https";
import { X509Certificate } from "crypto";
import { CertificateAuthenticator, ConnectOptions, JwtAuthenticator } from "couchbase";
import { IConnection } from "../types/IConnection";

export const isCertificateAuth = (connection: Pick<IConnection, "authType">): boolean =>
    connection.authType === "certificate";

export const isJwtAuth = (connection: Pick<IConnection, "authType">): boolean =>
    connection.authType === "jwt";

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
    return { username: connection.username, password: credential, configProfile: "wanDevelopment" };
};

/**
 * Headers and TLS agent for the cluster's REST APIs. Certificate connections authenticate
 * with the client certificate during the TLS handshake, so they send no Authorization header.
 */
export const getRestAuth = (connection: IConnection, credential?: string): { headers: Record<string, string>; httpsAgent: https.Agent } => {
    if (isJwtAuth(connection)) {
        // Couchbase's HTTP services take the access token as a Bearer token. Verify the cluster's certificate,
        // as for certificate login, so the token is only sent to the cluster.
        return {
            headers: { Authorization: `Bearer ${credential}` },
            httpsAgent: new https.Agent({
                ...(connection.caPath ? { ca: fs.readFileSync(connection.caPath) } : {}),
                rejectUnauthorized: true,
            }),
        };
    }
    if (isCertificateAuth(connection)) {
        return {
            headers: {},
            httpsAgent: new https.Agent({
                cert: fs.readFileSync(connection.certificatePath!),
                key: fs.readFileSync(connection.keyPath!),
                // Verify the cluster against the chosen CA, or the system's trusted CAs when none is chosen.
                // Set explicitly because CouchbaseRestAPI turns NODE_TLS_REJECT_UNAUTHORIZED off around its requests.
                ...(connection.caPath ? { ca: fs.readFileSync(connection.caPath) } : {}),
                rejectUnauthorized: true,
            }),
        };
    }
    return {
        headers: { Authorization: `Basic ${Buffer.from(`${connection.username}:${credential}`).toString("base64")}` },
        httpsAgent: new https.Agent({ rejectUnauthorized: false }),
    };
};

/** Whether a certificate connection points at different certificate, key or CA files than a saved one. */
export const usesDifferentCertificateFiles = (saved: IConnection, incoming: IConnection): boolean =>
    saved.certificatePath !== incoming.certificatePath
    || saved.keyPath !== incoming.keyPath
    || (saved.caPath || undefined) !== (incoming.caPath || undefined);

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
 * The flag names differ per tool; the CA option is only added when a flag name and a CA file are given.
 */
export const getCliCertificateArgs = (
    connection: IConnection,
    flags: { certificate: string; key: string; ca?: string }
): string[] => {
    const args = [flags.certificate, quoteArgument(connection.certificatePath!), flags.key, quoteArgument(connection.keyPath!)];
    if (flags.ca && connection.caPath) {
        args.push(flags.ca, quoteArgument(connection.caPath));
    }
    return args;
};

/** Checks the optional CA file of an OAuth 2.0 (JWT) connection. Returns an error message, or undefined when it looks valid. */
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
    try {
        new X509Certificate(fs.readFileSync(caPath));
    } catch (err) {
        return `Could not read the CA certificate (PEM): ${err instanceof Error ? err.message : err}`;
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
