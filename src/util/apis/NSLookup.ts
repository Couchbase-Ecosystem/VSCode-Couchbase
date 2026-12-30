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

/**
 * The cluster's servers: the DNS SRV answer for the host (Capella and other clusters that publish SRV records),
 * else the host itself. Throws UntrustedSrvRecordError when the answer names a server outside the host's domain.
 */
async function getClusterServers(url: string): Promise<ClusterServer[]> {
    const host = url.replace('couchbases://', '');
    // An IP address has no SRV records, and no domain to check the answer against
    if (!net.isIP(host)) {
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
