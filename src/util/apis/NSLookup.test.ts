// DNS SRV answers are not authenticated: a spoofed answer must not send the extension to another domain
import * as dns from "dns";
import { UntrustedSrvRecordError, getAllowedSrvDomain, getServerEndpoints, getServerURL, getSrvLookupHost } from "./NSLookup";

jest.mock("dns", () => ({ resolveSrv: jest.fn() }));

const resolveSrv = dns.resolveSrv as unknown as jest.Mock;

// The DNS answer for the next lookups: server names (on port 11207, unless given as name:port), or a DNS error code
const answer = (servers: string[] | string) => {
    resolveSrv.mockImplementation((_name: string, callback: (err: Error | null, records?: dns.SrvRecord[]) => void) => {
        if (typeof servers === "string") {
            callback(Object.assign(new Error(servers), { code: servers }));
        } else {
            callback(null, servers.map((server) => {
                const [name, port] = server.split(":");
                return { name, port: port ? Number(port) : 11207, priority: 0, weight: 0 };
            }));
        }
    });
};

beforeEach(() => resolveSrv.mockReset());

describe("getAllowedSrvDomain", () => {
    it("allows anywhere under cloud.couchbase.com for Capella", () => {
        expect(getAllowedSrvDomain("cb.abcd1234.cloud.couchbase.com")).toBe("cloud.couchbase.com");
        expect(getAllowedSrvDomain("CB.ABCD1234.Cloud.Couchbase.Com.")).toBe("cloud.couchbase.com");
    });

    it("allows the parent domain of other hosts, or the host itself when it has two labels", () => {
        expect(getAllowedSrvDomain("cluster.example.com")).toBe("example.com");
        expect(getAllowedSrvDomain("db.eu.example.com")).toBe("eu.example.com");
        expect(getAllowedSrvDomain("example.com")).toBe("example.com");
        expect(getAllowedSrvDomain("cluster.example.co.uk")).toBe("example.co.uk");
    });

    it("never allows a public suffix that anyone can register under", () => {
        // The parent would be co.uk or github.io: attacker.co.uk and attacker.github.io must not pass
        expect(getAllowedSrvDomain("example.co.uk")).toBe("example.co.uk");
        expect(getAllowedSrvDomain("myname.github.io")).toBe("myname.github.io");
        expect(getAllowedSrvDomain("localhost")).toBe("localhost");
    });
});

describe("getServerURL", () => {
    it("returns the servers of a Capella SRV answer", async () => {
        answer(["svc-dqis-node-001.abcd1234.cloud.couchbase.com.", "svc-dqis-node-002.abcd1234.cloud.couchbase.com."]);
        await expect(getServerURL("couchbases://cb.abcd1234.cloud.couchbase.com")).resolves.toEqual([
            "svc-dqis-node-001.abcd1234.cloud.couchbase.com",
            "svc-dqis-node-002.abcd1234.cloud.couchbase.com",
        ]);
        expect(resolveSrv).toHaveBeenCalledWith("_couchbases._tcp.cb.abcd1234.cloud.couchbase.com", expect.any(Function));
    });

    it("refuses a Capella SRV answer that names another domain, which the attacker can have a valid certificate for", async () => {
        answer(["attacker.example.net."]);
        const lookup = getServerURL("couchbases://cb.abcd1234.cloud.couchbase.com");
        await expect(lookup).rejects.toBeInstanceOf(UntrustedSrvRecordError);
        await expect(lookup).rejects.toThrow(/outside cloud\.couchbase\.com .*attacker\.example\.net.*did not connect or send your credentials/);
    });

    it("refuses look-alike names that only resemble the allowed domain", async () => {
        for (const server of ["cloud.couchbase.com.attacker.net", "attacker-cloud.couchbase.com", "evilcloud.couchbase.com"]) {
            answer([server]);
            await expect(getServerURL("couchbases://cb.abcd1234.cloud.couchbase.com")).rejects.toBeInstanceOf(UntrustedSrvRecordError);
        }
    });

    it("refuses the whole answer when any server is outside the domain", async () => {
        answer(["svc-dqis-node-001.abcd1234.cloud.couchbase.com.", "attacker.example.net."]);
        await expect(getServerURL("couchbases://cb.abcd1234.cloud.couchbase.com")).rejects.toThrow(/attacker\.example\.net/);
    });

    it("accepts servers in the parent domain of a self-managed cluster, and refuses others", async () => {
        answer(["node1.example.com.", "node2.dc2.example.com."]);
        await expect(getServerURL("couchbases://cluster.example.com")).resolves.toEqual(["node1.example.com", "node2.dc2.example.com"]);

        answer(["node1.example.net."]);
        await expect(getServerURL("couchbases://cluster.example.com")).rejects.toBeInstanceOf(UntrustedSrvRecordError);
    });

    it("refuses servers under the public suffix of a host that is itself a registered domain", async () => {
        answer(["attacker.co.uk."]);
        await expect(getServerURL("couchbases://example.co.uk")).rejects.toBeInstanceOf(UntrustedSrvRecordError);
        answer(["attacker.github.io."]);
        await expect(getServerURL("couchbases://myname.github.io")).rejects.toBeInstanceOf(UntrustedSrvRecordError);

        answer(["node1.example.co.uk."]);
        await expect(getServerURL("couchbases://example.co.uk")).resolves.toEqual(["node1.example.co.uk"]);
    });

    it("uses the host itself when it has no SRV records", async () => {
        answer("ENOTFOUND");
        await expect(getServerURL("couchbases://cluster.example.com")).resolves.toEqual(["cluster.example.com"]);
    });

    it("checks the SRV answer when the connection string has a port or options, which the SDK looks up too", async () => {
        for (const url of ["couchbases://cb.abcd1234.cloud.couchbase.com?network=external", "couchbases://cb.abcd1234.cloud.couchbase.com:11207"]) {
            resolveSrv.mockClear();
            answer(["attacker.example.net."]);
            await expect(getServerURL(url)).rejects.toBeInstanceOf(UntrustedSrvRecordError);
            expect(resolveSrv).toHaveBeenCalledWith("_couchbases._tcp.cb.abcd1234.cloud.couchbase.com", expect.any(Function));
        }
    });

    it("keeps the connection string's host, port and options when there are no SRV records", async () => {
        answer("ENOTFOUND");
        await expect(getServerURL("couchbases://cluster.example.com:11207?network=external")).resolves.toEqual(["cluster.example.com:11207?network=external"]);
    });

    it("does not look up SRV records for an IP address", async () => {
        await expect(getServerURL("couchbases://127.0.0.1")).resolves.toEqual(["127.0.0.1"]);
        expect(resolveSrv).not.toHaveBeenCalled();
    });
});

describe("getServerEndpoints", () => {
    it("keeps the SRV record's port, which the SDK connects to", async () => {
        answer(["node1.example.com.:12345", "node2.example.com."]);
        await expect(getServerEndpoints("couchbases://cluster.example.com")).resolves.toEqual(["node1.example.com:12345", "node2.example.com:11207"]);
    });

    it("refuses an SRV answer outside the domain, like getServerURL", async () => {
        answer(["attacker.example.net.:11207"]);
        await expect(getServerEndpoints("couchbases://cluster.example.com")).rejects.toBeInstanceOf(UntrustedSrvRecordError);
    });

    it("uses the host as written, with its own port, when it has no SRV records", async () => {
        answer("ENOTFOUND");
        await expect(getServerEndpoints("couchbases://cluster.example.com:21207")).resolves.toEqual(["cluster.example.com:21207"]);
    });
});

describe("getSrvLookupHost", () => {
    // Each form below was checked against the Couchbase SDK 4.8.1: the SDK looks up _couchbases._tcp.<this host>
    it("reads the host like the SDK does", () => {
        const cases: [string, string][] = [
        ["couchbases://cluster.example.com", "cluster.example.com"],
        ["couchbases://CLUSTER.Example.com", "CLUSTER.Example.com"],
        ["couchbases://cluster.example.com.", "cluster.example.com."],
        ["couchbases://cluster.example.com/", "cluster.example.com"],
        ["couchbases://cluster.example.com:11207", "cluster.example.com"],
        ["couchbases://cluster.example.com:11207=kv", "cluster.example.com"],
        ["couchbases://cluster.example.com:18091=http", "cluster.example.com"],
        ["couchbases://cluster.example.com=cccp", "cluster.example.com"],
        ["couchbases://:cluster.example.com", "cluster.example.com"],
        ["couchbases://cluster.example.com:", "cluster.example.com"],
        ["couchbases://cluster.example.com?network=external", "cluster.example.com"],
        ["couchbases://cluster.example.com/?network=external", "cluster.example.com"],
        ["couchbases://cluster.example.com:11207?network=external", "cluster.example.com"],
        ["couchbases://cluster.example.com#fragment", "cluster.example.com"],
        ["couchbases://user@cluster.example.com", "cluster.example.com"],
        ["couchbases://user:password@cluster.example.com", "cluster.example.com"],
        // The SDK's parser reads this as user u, password p and host ss@cluster.example.com, so it looks up ss
        ["couchbases://u:p@ss@cluster.example.com", "ss"],
        ["couchbases://cluster.example.com,", "cluster.example.com"],
        ["couchbases://cluster.example.com;", "cluster.example.com"],
        ["couchbases://cluster.example.com, ", "cluster.example.com"],
        [" couchbases://cluster.example.com ", "cluster.example.com"],
        ["cluster.example.com", "cluster.example.com"],
        // The SDK keeps looking up SRV records for these, so the answer must still be checked
        ["couchbases://cluster.example.com?enable_dns_srv=FALSE", "cluster.example.com"],
        ["couchbases://cluster.example.com?enable_dns_srv=0", "cluster.example.com"],
        ["couchbases://cluster.example.com?enable_dns_srv=false&enable_dns_srv=true", "cluster.example.com"],
        ["couchbases://cluster.example.com?enable_dns_srv=false&enable%5Fdns%5Fsrv=true", "cluster.example.com"],
        ["couchbases://cluster.example.com?enable_dns_srv=false#x", "cluster.example.com"],
        // The SDK reads ::1 as the host name 1
        ["couchbases://::1", "1"],
        ];
        for (const [url, host] of cases) {
            expect([url, getSrvLookupHost(url)]).toEqual([url, host]);
        }
    });

    it("gives nothing where the SDK doesn't look up SRV records, or there is no domain", () => {
        const urls = [
        "couchbases://node1.example.com,node2.example.com",
        "couchbases://node1.example.com;node2.example.com",
        "couchbases://cluster.example.com?enable_dns_srv=false",
        "couchbases://cluster.example.com?enable_dns_srv=off",
        "couchbases://cluster.example.com?enable_dns_srv=no",
        "couchbases://cluster.example.com?enable_dns_srv=true&enable_dns_srv=false",
        "couchbases://127.0.0.1:11207",
        "couchbases://[::1]:11207",
        "couchbases://cluster.example.com?enable%5Fdns%5Fsrv=false",
        "couchbase://cluster.example.com",
        ];
        for (const url of urls) {
            expect([url, getSrvLookupHost(url)]).toEqual([url, undefined]);
        }
    });
});
