import * as childProcess from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { CBTools, ToolStatus, Type } from '../util/DependencyDownloaderUtils/CBTool';
import { getTrustedCasPem } from '../util/connectionAuth';

/**
 * The --tls-ca option for SDK Doctor over TLS. Without --tls-ca, SDK Doctor skips verifying the cluster's certificate,
 * so it always gets one: the connection's CA, else a temporary file with the CAs the SDK trusts by default
 * (system, Mozilla and Capella's root CA). cleanup removes that temporary file.
 */
export const getSdkDoctorTlsArgs = (ssl: boolean, caPath?: string): { args: string[]; cleanup: () => void } => {
    if (!ssl) {
        return { args: [], cleanup: () => undefined };
    }
    if (caPath) {
        return { args: ['--tls-ca', caPath], cleanup: () => undefined };
    }
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-sdk-doctor-'));
    const bundlePath = path.join(directory, 'trusted-cas.pem');
    fs.writeFileSync(bundlePath, getTrustedCasPem({}));
    return {
        args: ['--tls-ca', bundlePath],
        cleanup: () => fs.rmSync(directory, { recursive: true, force: true }),
    };
};

export class SdkDoctorRunner {
    static async run(
        host: string,
        ssl: boolean,
        bucket: string,
        username: string,
        password: string,
        outputCallback: (line: string) => void,
        caPath?: string
    ): Promise<void> {
        let cleanup = () => { };
        try {
            const sdkDoctorTool = CBTools.getTool(Type.SDK_DOCTOR);
            if (sdkDoctorTool.status !== ToolStatus.AVAILABLE) {
                throw new Error('SDK Doctor is not available. Please ensure it is installed.');
            }

            const sdkDoctorExecutable = sdkDoctorTool.path;
            const clusterUrl = SdkDoctorRunner.adjustClusterProtocol(host, ssl);
            // A couchbases:// connection string means TLS even when the secure box is not ticked
            const tlsArgs = getSdkDoctorTlsArgs(clusterUrl.startsWith('couchbases://'), caPath);
            cleanup = tlsArgs.cleanup;
            const args = [
                'diagnose',
                SdkDoctorRunner.withBucket(clusterUrl, bucket),
                '-u', username,
                '-p', password,
                ...tlsArgs.args,
            ];

            const process = childProcess.spawn(sdkDoctorExecutable, args);

            process.stdout.on('data', (data) => {
                const lines = data.toString().split('\n');
                lines.forEach((line: string) => {
                    if (line.trim()) {
                        outputCallback(line.trim());
                    }
                });
            });

            process.stderr.on('data', (data) => {
                console.error(`SDK Doctor error: ${data}`);
            });

            await new Promise<void>((resolve, reject) => {
                process.on('close', (code) => {
                    if (code !== 0) {
                        console.warn(`SDK Doctor exited with code ${code}`);
                    }
                    resolve();
                });

                process.on('error', (err) => {
                    reject(err);
                });
            });

        } catch (error) {
            console.error('Error while running the SDK Doctor', error);
        } finally {
            cleanup();
        }
    }

    /** The bucket goes after the hosts and before any options: couchbases://h1:11207/bucket?enable_dns_srv=false */
    static withBucket(clusterUrl: string, bucket: string): string {
        const optionsStart = clusterUrl.indexOf('?');
        return optionsStart < 0 ? `${clusterUrl}/${bucket}` : `${clusterUrl.slice(0, optionsStart)}/${bucket}${clusterUrl.slice(optionsStart)}`;
    }

    private static adjustClusterProtocol(host: string, ssl: boolean): string {
        const protocol = ssl ? 'couchbases://' : 'couchbase://';
        return host.startsWith('couchbase://') || host.startsWith('couchbases://')
            ? host
            : `${protocol}${host}`;
    }
}
