import * as net from "net";
import * as tls from "tls";
import { IConnection } from "../types/IConnection";
import { ConnectionStringClient, SRV_LOOKUP_TIMEOUT_MS, UntrustedSrvRecordError, formatConnectionString, resolveCheckedCluster } from "./apis/NSLookup";
import { UntrustedCertificateError, getCertificateErrorCode, getTlsOptions, untrustedCertificateMessage, usesTls } from "./connectionAuth";

export const CERTIFICATE_CHECK_TIMEOUT_MS = 10000;
// The Data service's TLS port, which the SDK needs anyway
const DEFAULT_TLS_PORT = 11207;

/**
 * Checks the cluster's servers and TLS certificate before any credentials are sent, and gives the connection string
 * the SDK should connect with: the checked servers with enable_dns_srv=false, so the SDK doesn't look up DNS SRV
 * records again (a second answer could be spoofed). Also gives a clear error for an untrusted certificate instead of an
 * SDK connect() that never settles.
 * Throws UntrustedSrvRecordError when DNS names servers outside the cluster's domain (a possibly spoofed answer), and
 * UntrustedCertificateError when the certificate is refused. No DNS answer in time means the host as written. Other failures (connection refused, a server that doesn't answer in time) are left to the SDK to report.
 * Connections without TLS are not checked, and keep their connection string.
  * client: the form of the returned connection string (see formatConnectionString); "go" for SDK Doctor, which ignores
 * enable_dns_srv.
 */
export async function checkClusterCertificate(connection: IConnection, timeoutMs = CERTIFICATE_CHECK_TIMEOUT_MS, client: ConnectionStringClient = "sdk"): Promise<string> {
    if (!usesTls(connection)) {
        return connection.url;
    }
    // One deadline for the DNS lookup and the handshake together
    const deadline = Date.now() + timeoutMs;
    const cluster = await resolveCheckedCluster(connection.url, Math.min(SRV_LOOKUP_TIMEOUT_MS, timeoutMs / 2));
    const connectionString = formatConnectionString(cluster, client);
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0 || cluster.servers.length === 0) {
        return connectionString;
    }
    // The first server, on the port the SDK will use
    const host = cluster.servers[0].name.replace(/^\[(.*)\]$/, "$1");
    const port = cluster.servers[0].port ?? DEFAULT_TLS_PORT;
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
    return connectionString;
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
