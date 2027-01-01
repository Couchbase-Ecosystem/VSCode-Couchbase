import * as dns from 'dns';
import * as net from 'net';
import { getDomain } from 'tldts';
import { logger } from '../../logger/logger';
import { Memory } from '../util';
import { Constants } from '../constants';
function resolveSrvAsync(hostname: string): Promise<dns.SrvRecord[]> {
    return new Promise((resolve, reject) => {
        dns.resolveSrv(hostname, (err, addresses) => {
            if (err) {
                reject(err);
            }
            else {
                resolve(addresses);
            };
        });
    });
}

const CAPELLA_DOMAIN = 'cloud.couchbase.com';

// DNS names are case-insensitive and may end with the root dot
const normalizeName = (name: string): string => name.trim().toLowerCase().replace(/\.$/, '');

const isWithinDomain = (name: string, domain: string): boolean => name === domain || name.endsWith(`.${domain}`);

/**
 * The domain the servers of a DNS SRV answer must be in. DNS answers are not authenticated, so a spoofed answer
 * could name the attacker's own domain, whose certificate is valid for it and passes TLS verification.
 * Capella: the cluster's own domain (cb.abcd1234.cloud.couchbase.com allows *.abcd1234.cloud.couchbase.com), never
 * all of cloud.couchbase.com, where other customers' clusters are. Other hosts: the host's registered domain from the
 * public suffix list (cb.corp.example.com allows dc.example.com), so a public suffix that anyone can register under is
 * never trusted (example.co.uk allows only names under example.co.uk, not attacker.co.uk; the same for
 * myname.github.io). The host itself when there is no such domain (localhost, a single label).
 */
export const getAllowedSrvDomain = (host: string): string => {
    const name = normalizeName(host);
    if (isWithinDomain(name, CAPELLA_DOMAIN)) {
        const parent = name.split('.').slice(1).join('.');
        return parent !== CAPELLA_DOMAIN && isWithinDomain(parent, CAPELLA_DOMAIN) ? parent : name;
    }
    // Private suffixes such as github.io count as public suffixes
    return getDomain(name, { allowPrivateDomains: true }) ?? name;
};

/** Thrown when DNS names servers outside the cluster's domain: the answer may be spoofed, so nothing connects. */
export class UntrustedSrvRecordError extends Error {
    constructor(public readonly host: string, public readonly servers: string[], public readonly domain: string) {
        super(`DNS returned servers outside ${domain} for ${host} (${servers.join(', ')}). `
            + 'The answer may be spoofed, so the extension did not connect or send your credentials. '
            + "Check your DNS settings, or connect with the cluster's node addresses instead.");
        this.name = 'UntrustedSrvRecordError';
    }
}

export interface ClusterServer {
    name: string;
    // The port from the SRV record or the connection string; undefined when neither gives one
    port?: number;
}

/**
 * How long to wait for the DNS SRV answer. No answer in time is treated like no SRV records: the connection goes to the
 * host as written, with the client's own SRV lookup turned off (see formatConnectionString), so a late or spoofed answer
 * is never used, and the host's certificate is still checked. Without a limit, Node.js retries for over a minute.
 */
export const SRV_LOOKUP_TIMEOUT_MS = 3000;

async function lookupSrvServers(host: string, timeoutMs: number): Promise<ClusterServer[]> {
    let timer: NodeJS.Timeout | undefined;
    try {
        const srvRecords = await Promise.race([
            resolveSrvAsync(`_couchbases._tcp.${host}`),
            new Promise<never>((_, reject) => {
                timer = setTimeout(() => reject(Object.assign(new Error('timed out'), { code: dns.TIMEOUT })), timeoutMs);
            }),
        ]);
        // A target of "." means the service isn't offered there (RFC 2782)
        return srvRecords.map((record) => ({ name: normalizeName(record.name), port: record.port })).filter((server) => server.name);
    } catch (err) {
        // No SRV records (most self-managed clusters), or no answer in time: connect to the host as written
        logger.debug(`SRV lookup for ${host} gave no servers (${(err as NodeJS.ErrnoException)?.code ?? err}), using the host as written`);
        return [];
    } finally {
        clearTimeout(timer);
    }
}

// enable_dns_srv values that turn the SDK's SRV lookup off. The SDK reads the last enable_dns_srv option, and only
// these exact values: FALSE or 0 leave its lookup on
const SRV_OFF_VALUES = ['false', 'off', 'no'];

const unescapeOption = (text: string): string => {
    try {
        return decodeURIComponent(text);
    } catch {
        return text;
    }
};

interface ParsedConnectionString {
    hosts: ClusterServer[];
    // The options as written (name=value), without the ?
    options: string[];
    // enable_dns_srv turned off
    srvOff: boolean;
}

/**
 * Reads a connection string the way the SDK does: its JavaScript parser (couchbase/dist/connspec.js) drops user info,
 * splits the hosts and decodes the options, then its C++ parser ends a host name at a bootstrap mode (=cccp).
 */
const parseConnectionString = (url: string): ParsedConnectionString => {
    const rest = url.trim().replace(/^couchbases?:\/\//i, '');
    const queryStart = rest.indexOf('?');
    const options = queryStart >= 0 ? rest.slice(queryStart + 1).split(/[&?]/).filter(Boolean) : [];
    const srvOption = options.map(unescapeOption).filter((option) => option.startsWith('enable_dns_srv=')).pop();
    // The host list ends at the bucket path or the options, and follows any user info
    const hostList = rest.split(/[/?]/)[0];
    // The SDK's user info matcher, as written: user:password@ where the password has no @
    const afterUserInfo = hostList.replace(/^[^/?:]*(:[^/?:@]*)?@/, '');
    // The SDK's host matcher: [IPv6] or a run without , ; or :, then an optional port (empty entries are skipped);
    // then a host name ends at a bootstrap mode (=cccp), # or @
    const hosts = Array.from(afterUserInfo.matchAll(/(\[[^\]]+\]+|[^;,:]+)(?::([0-9]*))?/g), (match) => ({
        name: match[1].startsWith('[') ? match[1] : match[1].split(/[=#@]/)[0].trim(),
        port: match[2] ? Number(match[2]) : undefined,
    })).filter((host) => host.name);
    return { hosts, options, srvOff: Boolean(srvOption && SRV_OFF_VALUES.includes(srvOption.slice('enable_dns_srv='.length))) };
};

const isTlsConnectionString = (url: string): boolean => !/^couchbase:\/\//i.test(url.trim());

/**
 * The host name to look up SRV records for, as the SDK does: the single host of the connection string, without user
 * info, port or options (couchbases://user@cluster.example.com:11207/?network=external gives cluster.example.com).
 * Undefined when there is nothing to look up: a list of hosts or enable_dns_srv turned off (the SDK doesn't look up
 * SRV records then either), an IP address (no SRV records, and no domain to check the answer against), or couchbase://.
 */
export const getSrvLookupHost = (url: string): string | undefined => {
    // Without TLS, as before: no _couchbases SRV lookup
    if (!isTlsConnectionString(url)) {
        return undefined;
    }
    const { hosts, srvOff } = parseConnectionString(url);
    if (srvOff || hosts.length !== 1 || hosts[0].name.startsWith('[') || net.isIP(hosts[0].name)) {
        return undefined;
    }
    return hosts[0].name;
};

export interface CheckedCluster {
    url: string;
    // True when the servers come from a checked DNS SRV answer, false when they are the connection string's own hosts
    fromSrv: boolean;
    servers: ClusterServer[];
}

/**
 * The cluster's servers: the DNS SRV answer for the host (Capella and other clusters that publish SRV records),
 * else the hosts of the connection string (also when DNS gives no answer within timeoutMs). Throws
 * UntrustedSrvRecordError when the answer names a server outside the host's domain.
 */
export async function resolveCheckedCluster(url: string, timeoutMs = SRV_LOOKUP_TIMEOUT_MS): Promise<CheckedCluster> {
    const host = getSrvLookupHost(url);
    if (host) {
        const servers = await lookupSrvServers(host, timeoutMs);
        if (servers.length > 0) {
            const domain = getAllowedSrvDomain(host);
            const outside = servers.map((server) => server.name).filter((name) => !isWithinDomain(name, domain));
            if (outside.length > 0) {
                logger.error(`Refusing the DNS SRV answer for ${host}: ${outside.join(', ')} not under ${domain}`);
                throw new UntrustedSrvRecordError(host, outside, domain);
            }
            return { url, fromSrv: true, servers };
        }
    }
    return { url, fromSrv: false, servers: parseConnectionString(url).hosts };
}

/** The cluster's server names, for the REST calls, which use the services' own ports. See resolveCheckedCluster. */
export async function getServerURL(url: string): Promise<string[]> {
    const cluster = await resolveCheckedCluster(url);
    // Fallback to original URL if lookup fails or returns no results
    return cluster.fromSrv ? cluster.servers.map((server) => server.name) : [url.replace('couchbases://', '').replace('couchbase://', '')];
}

const DATA_TLS_PORT = 11207;
const MANAGEMENT_TLS_PORT = 18091;

/**
 * How a client reads the connection string, which decides how to stop it looking up SRV records itself:
 * - sdk: the C++ core SDKs (Node.js here, Python in the MCP server). A port is the Data service port, and only
 *   enable_dns_srv=false turns the SRV lookup off.
 * - go: the Go SDK (SDK Doctor, cbmigrate). A port is the Data service port, and a single host with a port, or several
 *   hosts, skip SRV. No option is added: it isn't needed, and the command goes through a shell.
 * - management: cbimport and cbexport (tools-common). A port is the management port; a single host with a port, or
 *   several hosts, skip SRV.
 * - shell: cbsh. It takes no ports, and skips SRV only for several hosts or an IP address.
 * A connection string the client already skips SRV for is kept as written.
 */
export type ConnectionStringClient = 'sdk' | 'go' | 'management' | 'shell';

/**
 * A connection string with the checked servers (see resolveCheckedCluster), so the client connects to them instead of
 * looking up SRV records again, where an answer could be spoofed. A connection without TLS is returned as it is.
 * cbsh with a single host is the exception (a single SRV server, or a single host as written): it has no way to turn
 * its SRV lookup off.
 */
export function formatConnectionString(cluster: CheckedCluster, client: ConnectionStringClient): string {
    if (!isTlsConnectionString(cluster.url)) {
        return cluster.url;
    }
    const { options, hosts } = parseConnectionString(cluster.url);
    const names = cluster.servers.map((server) => server.name);
    const withOptions = (hostList: string[], extra: string[] = []) => {
        const all = [...options, ...extra];
        return `couchbases://${hostList.join(',')}${all.length > 0 ? `?${all.join('&')}` : ''}`;
    };
    // Several hosts, or a single host with a port: the Go SDK and tools-common don't look up SRV records
    const keptAsWritten = !cluster.fromSrv && (hosts.length !== 1 || hosts[0].port !== undefined);
    switch (client) {
        case 'sdk': {
            const otherOptions = options.filter((option) => !unescapeOption(option).startsWith('enable_dns_srv='));
            const srvOff = [...otherOptions, 'enable_dns_srv=false'].join('&');
            if (!cluster.fromSrv) {
                // The hosts as written (user info, bucket, bootstrap modes such as =http included), with SRV turned off
                const written = cluster.url.trim();
                const queryStart = written.indexOf('?');
                return `${queryStart >= 0 ? written.slice(0, queryStart) : written}?${srvOff}`;
            }
            const hostList = cluster.servers.map((server) => `${server.name}:${server.port ?? DATA_TLS_PORT}`);
            return `couchbases://${hostList.join(',')}?${srvOff}`;
        }
        case 'go':
            if (keptAsWritten) {
                return cluster.url;
            }
            return withOptions(cluster.servers.map((server) => `${server.name}:${server.port ?? DATA_TLS_PORT}`));
        case 'management':
            if (keptAsWritten) {
                return cluster.url;
            }
            // tools-common doesn't use the SRV record's port either: it connects to the management port
            return withOptions(names.length === 1 ? [`${names[0]}:${MANAGEMENT_TLS_PORT}`] : names);
        case 'shell':
            if (!cluster.fromSrv) {
                return cluster.url;
            }
            return names.length === 1 ? `couchbases://${names[0]}` : withOptions(names);
    }
}

/** resolveCheckedCluster then formatConnectionString. */
export async function getCheckedConnectionString(url: string, client: ConnectionStringClient): Promise<string> {
    if (!isTlsConnectionString(url)) {
        return url;
    }
    return formatConnectionString(await resolveCheckedCluster(url), client);
}

export function getFTSNodes(): string[] {
    try {
        const clusterOverviewData = Memory.state.get<any>(Constants.CLUSTER_OVERVIEW_DATA);
        if (!clusterOverviewData || !clusterOverviewData.nodes) {
            logger.warn('No cluster overview data available for FTS node lookup');
            return [];
        }

        // Filter nodes that have the FTS service and extract their hostnames
        const ftsNodes = clusterOverviewData.nodes
            .filter((node: any) => node.services && node.services.includes('fts'))
            .map((node: any) => {
                const hostname = node.hostname || '';
                const colonIndex = hostname.indexOf(':');
                return colonIndex > 0 ? hostname.substring(0, colonIndex) : hostname;
            })
            .filter((hostname: string) => hostname.length > 0);

        if (ftsNodes.length === 0) {
            logger.warn('No FTS nodes found in the cluster');
        } else {
            logger.info(`Found ${ftsNodes.length} FTS nodes: ${ftsNodes.join(', ')}`);
        }
        
        return ftsNodes;
    } catch (error) {
        logger.error('Error getting FTS nodes');
        return [];
    }
}
