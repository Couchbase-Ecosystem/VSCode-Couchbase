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
 * Capella: anywhere under cloud.couchbase.com. Other hosts: the host's parent domain (cluster.example.com allows
 * node1.example.com), but never wider than the host's registered domain, so a public suffix that anyone can register
 * under is never trusted (example.co.uk allows only names under example.co.uk, not attacker.co.uk; the same for
 * myname.github.io).
 */
export const getAllowedSrvDomain = (host: string): string => {
    const name = normalizeName(host);
    if (isWithinDomain(name, CAPELLA_DOMAIN)) {
        return CAPELLA_DOMAIN;
    }
    // The registered domain from the public suffix list, private suffixes such as github.io included
    const registered = getDomain(name, { allowPrivateDomains: true });
    const parent = name.split('.').slice(1).join('.');
    return registered && parent && isWithinDomain(parent, registered) ? parent : name;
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

interface ClusterServer {
    name: string;
    // The port from the SRV record; undefined for the fallback, whose name may carry its own port
    port?: number;
}

async function lookupSrvServers(host: string): Promise<ClusterServer[]> {
    try {
        const srvRecords = await resolveSrvAsync(`_couchbases._tcp.${host}`);
        return srvRecords.map((record) => ({ name: normalizeName(record.name), port: record.port }));
    } catch (err) {
        logger.debug(`SRV lookup failed for ${host}, falling back to direct URL`);
        return [];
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

/**
 * The host name to look up SRV records for, read the way the SDK reads the connection string: its JavaScript parser
 * (couchbase/dist/connspec.js) splits the hosts and decodes the options, then its C++ parser ends a host name at a
 * bootstrap mode (=cccp) and looks up SRV records when there is exactly one host name.
 * couchbases://user@cluster.example.com:11207/?network=external gives cluster.example.com.
 * Undefined when there is nothing to look up: a list of hosts or enable_dns_srv turned off (the SDK doesn't look up
 * SRV records then either), an IP address (no SRV records, and no domain to check the answer against), or couchbase://.
 */
export const getSrvLookupHost = (url: string): string | undefined => {
    const rest = url.trim().replace(/^couchbases:\/\//i, '');
    // Without TLS, as before: no _couchbases SRV lookup
    if (/^couchbase:\/\//i.test(rest)) {
        return undefined;
    }
    const queryStart = rest.indexOf('?');
    const options = queryStart >= 0 ? rest.slice(queryStart + 1).split(/[&?]/) : [];
    const srvOption = options.map(unescapeOption).filter((option) => option.startsWith('enable_dns_srv=')).pop();
    if (srvOption && SRV_OFF_VALUES.includes(srvOption.slice('enable_dns_srv='.length))) {
        return undefined;
    }
    // The host list ends at the bucket path or the options, and follows any user info
    const hostList = rest.split(/[/?]/)[0];
    // The SDK's user info matcher, as written: user:password@ where the password has no @
    const afterUserInfo = hostList.replace(/^[^/?:]*(:[^/?:@]*)?@/, '');
    // The SDK's host matcher: [IPv6] or a run without , ; or :, then an optional port (empty entries are skipped);
    // then a host name ends at a bootstrap mode (=cccp), # or @
    const names = Array.from(afterUserInfo.matchAll(/(\[[^\]]+\]+|[^;,:]+)(:[0-9]*)?/g), (match) => match[1])
        .map((host) => host.startsWith('[') ? host : host.split(/[=#@]/)[0].trim())
        .filter(Boolean);
    if (names.length !== 1 || names[0].startsWith('[') || net.isIP(names[0])) {
        return undefined;
    }
    return names[0];
};

/**
 * The cluster's servers: the DNS SRV answer for the host (Capella and other clusters that publish SRV records),
 * else the host itself. Throws UntrustedSrvRecordError when the answer names a server outside the host's domain.
 */
async function getClusterServers(url: string): Promise<ClusterServer[]> {
    const host = getSrvLookupHost(url);
    if (host) {
        const servers = await lookupSrvServers(host);
        if (servers.length > 0) {
            const domain = getAllowedSrvDomain(host);
            const outside = servers.map((server) => server.name).filter((name) => !isWithinDomain(name, domain));
            if (outside.length > 0) {
                logger.error(`Refusing the DNS SRV answer for ${host}: ${outside.join(', ')} not under ${domain}`);
                throw new UntrustedSrvRecordError(host, outside, domain);
            }
            return servers;
        }
    }
    // Fallback to original URL if lookup fails or returns no results
    return [{ name: url.replace('couchbases://', '').replace('couchbase://', '') }];
}

/** The cluster's server names, for the REST calls, which use the services' own ports. See getClusterServers. */
export async function getServerURL(url: string): Promise<string[]> {
    return (await getClusterServers(url)).map((server) => server.name);
}

/**
 * The cluster's servers with the Data service port the SDK will use: name:port from the SRV record, else the
 * host as written in the connection string (with its port, if any). See getClusterServers.
 */
export async function getServerEndpoints(url: string): Promise<string[]> {
    return (await getClusterServers(url)).map((server) => server.port ? `${server.name}:${server.port}` : server.name);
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
