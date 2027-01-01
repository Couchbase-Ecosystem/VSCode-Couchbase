import { CBTools, Type } from "../util/DependencyDownloaderUtils/CBTool";
import { getActiveConnection, getConnectionId } from "../util/connections";
import { Constants } from "../util/constants";
import * as vscode from "vscode";
import { SecretService } from "../util/secretService";
import { getCliCaArgs, getCliCertificateArgs, isCertificateAuth, passwordOnlyReason } from "../util/connectionAuth";
import { getCheckedConnectionString } from "../util/apis/NSLookup";

export class MDBToCB {
    static async export(
        mDBConnectionString: string,
        databases: string,
        collections: string[],
        indexes: string,
        cbBucket: string,
        cbScope: string,
    ): Promise<void> {
        const connection = getActiveConnection();
        if (!connection) {
            return;
        }
        const unavailable = passwordOnlyReason(connection, "MongoDB migration");
        if (unavailable) {
            vscode.window.showInformationMessage(unavailable);
            return;
        }

        // The checked servers, so cbmigrate doesn't look up DNS SRV records again
        let clusterUrl: string;
        try {
            clusterUrl = await getCheckedConnectionString(connection.url, "go");
        } catch (err) {
            vscode.window.showErrorMessage(`MongoDB migration: ${err instanceof Error ? err.message : err}`);
            return;
        }
        const useCertificate = isCertificateAuth(connection);
        let password: string | undefined;
        if (!useCertificate) {
            const secretService = SecretService.getInstance();
            password = await secretService.get(`${Constants.extensionID}-${getConnectionId(connection)}`);
            if (!password) {
                return undefined;
            }
        }
        try {
            // Traverse the collections to build seperate commands
            for (const collection of collections) {
                // Build Command
                const cmd: string[] = [];
                cmd.push(CBTools.getTool(Type.CB_MIGRATE).path);
                cmd.push("mongo ");
                cmd.push("--mongodb-uri");
                cmd.push(mDBConnectionString);
                cmd.push("--mongodb-database");
                cmd.push(databases);
                cmd.push("--mongodb-collection");
                cmd.push(collection);
                cmd.push("--cb-cluster");
                cmd.push(clusterUrl);
                if (indexes) {
                    cmd.push("--copy-indexes");
                }
                if (useCertificate) {
                    cmd.push(...getCliCertificateArgs(connection, { certificate: "--cb-client-cert", key: "--cb-client-key" }));
                } else {
                    cmd.push("--cb-username");
                    cmd.push(connection.username);
                    cmd.push("--cb-password");
                    cmd.push("'" + password + "'");
                }
                // cbmigrate verifies the cluster's certificate: against the connection's CA, else the system's CAs and Capella's
                cmd.push(...getCliCaArgs(connection, "--cb-cacert"));
                cmd.push("--cb-bucket");
                cmd.push(cbBucket);
                cmd.push("--cb-scope");
                cmd.push(cbScope);
                cmd.push("--cb-generate-key");
                cmd.push("%_id%");

                cmd.push("; \n");

                // Run Command
                const terminal: vscode.Terminal =
                    vscode.window.createTerminal("MDBToCb");
                const text = cmd.join(" ");
                terminal.sendText(text);
                terminal.show();
            }
        } catch (error) {
            console.error(
                "An error occurred while trying to migrate the databases from mongodb to couchbase"
            );
            console.error(error);
        }
    }
}
