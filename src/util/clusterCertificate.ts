import * as net from "net";
import * as tls from "tls";
import { IConnection } from "../types/IConnection";
import { UntrustedSrvRecordError, getServerEndpoints } from "./apis/NSLookup";
import { UntrustedCertificateError, getCertificateErrorCode, getTlsOptions, untrustedCertificateMessage } from "./connectionAuth";

export const CERTIFICATE_CHECK_TIMEOUT_MS = 10000;
// The Data service's TLS port, which the SDK needs anyway
const DEFAULT_TLS_PORT = 11207;

/**
 * The first host and port of a connection string such as couchbases://h1:11207,h2?opt=1, or [::1]:11207.
 * Without a port, the Data service's TLS port.
 */
export const getFirstEndpoint = (server: string): { host: string; port: number } => {
    const first = server.replace(/^couchbases?:\/\//, "").split(/[,;?/]/)[0].trim();
    const bracketed = /^\[([^\]]+)\](?::(\d+))?$/.exec(first);
    if (bracketed) {
        return { host: bracketed[1], port: bracketed[2] ? Number(bracketed[2]) : DEFAULT_TLS_PORT };
    }
    const parts = first.split(":");
    // More than one colon: a bare IPv6 address without a port
    if (parts.length === 2 && /^\d+$/.test(parts[1])) {
        return { host: parts[0], port: Number(parts[1]) };
    }
    return { host: first, port: DEFAULT_TLS_PORT };
};

/**
 * Checks the cluster's TLS certificate the way the REST calls and the SDK will, before any credentials are sent,
 * so an untrusted certificate gives a clear error instead of an SDK connect() that never settles.
 * Throws UntrustedCertificateError when the certificate is refused, and UntrustedSrvRecordError when DNS names
 * servers outside the cluster's domain (a possibly spoofed answer). Other failures (connection refused, timeout,
 * DNS errors) are left to the SDK to report as before. Connections without TLS are not checked.
 */
export async function checkClusterCertificate(connection: IConnection, timeoutMs = CERTIFICATE_CHECK_TIMEOUT_MS): Promise<void> {
    if (!connection.isSecure) {
        return;
    }
    // One deadline for the DNS lookup and the handshake together
    const deadline = Date.now() + timeoutMs;
    // Resolves DNS SRV records like the REST calls and the SDK do (with the SRV port the SDK connects to),
    // and refuses an answer outside the cluster's domain
    let lookupTimer: NodeJS.Timeout | undefined;
    let servers: string[] | undefined;
    try {
        servers = await Promise.race([
            getServerEndpoints(connection.url),
            new Promise<undefined>((resolve) => { lookupTimer = setTimeout(() => resolve(undefined), timeoutMs); }),
        ]);
    } finally {
        clearTimeout(lookupTimer);
    }
    const remainingMs = deadline - Date.now();
    if (!servers || remainingMs <= 0) {
        // The lookup took too long: the SDK reports that
        return;
    }
    const { host, port } = getFirstEndpoint(servers[0]);
    const options = getTlsOptions(connection);
    await new Promise<void>((resolve, reject) => {
        let settled = false;
        let timer: NodeJS.Timeout | undefined;
        const finish = (err?: Error) => {
            if (!settled) {
                settled = true;
                clearTimeout(timer);
                socket?.destroy();
                err ? reject(err) : resolve();
            }
        };
        let socket: tls.TLSSocket;
        try {
            socket = tls.connect({
                ...options,
                host,
                port,
                // SNI takes a host name, never an IP address; the certificate is still checked against the IP
                ...(net.isIP(host) ? {} : { servername: host }),
            });
        } catch {
            // Local TLS settings Node.js can't use (such as a key that doesn't match its certificate): the SDK reports those
            settled = true;
            resolve();
            return;
        }
        // A deadline for the whole check, not an idle timeout: a server that trickles bytes can't keep it waiting
        timer = setTimeout(() => finish(), remainingMs);
        socket.once("secureConnect", () => finish());
        // on, not once: an error after the first must not go unhandled
        socket.on("error", (err) => {
            const code = getCertificateErrorCode(err);
            finish(code ? new UntrustedCertificateError(code, untrustedCertificateMessage(connection, code, host)) : undefined);
        });
    });
}

/**
 * Why a tool can't verify the cluster (a message that says to add the CA, or that DNS may be spoofed), or undefined
 * when it can, or when the check could not reach the cluster (the tool then reports that itself).
 */
export async function getCertificateProblem(connection: IConnection): Promise<string | undefined> {
    try {
        await checkClusterCertificate(connection);
        return undefined;
    } catch (err) {
        if (err instanceof UntrustedCertificateError || err instanceof UntrustedSrvRecordError) {
            return err.message;
        }
        return undefined;
    }
}
