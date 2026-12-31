import { getActiveConnection, getConnectionId } from "../util/connections";
import * as vscode from 'vscode';
import { Constants } from "../util/constants";
import { logger } from "../logger/logger";
import { IConnection } from "../types/IConnection";
import { CBTools, Type } from "../util/DependencyDownloaderUtils/CBTool";
import { SecretService } from "../util/secretService";
import { getCertificateProblem } from "../util/clusterCertificate";
import { getCheckedConnectionString } from "../util/apis/NSLookup";
import { getCliCaArgs, getCliCertificateArgs, isCertificateAuth, passwordOnlyReason } from "../util/connectionAuth";

export interface ICBImportData {
    bucket: string;
    dataset: string;
    fileFormat: string;
    scopeCollectionExpression: string;
    generateKeyExpression: string;
    skipDocsOrRows: string | undefined;
    limitDocsOrRows: string | undefined;
    ignoreFields: string | undefined;
    threads: number;
    verbose: boolean;
    format: string;
}

export class CBImport {

    static async import(importData: ICBImportData, context: vscode.ExtensionContext): Promise<void> {
        const connection = getActiveConnection();
        if(!connection){
            return;
        }
        const unavailable = passwordOnlyReason(connection, "Data Import");
        if (unavailable) {
            vscode.window.showInformationMessage(unavailable);
            return;
        }
        // cbimport verifies the cluster's certificate; say how to fix an untrusted one instead of failing in the terminal
        const certificateProblem = await getCertificateProblem(connection);
        if (certificateProblem) {
            vscode.window.showErrorMessage(`Data Import: ${certificateProblem}`);
            return;
        }

        let cmd: string[] | Error;
        // CMD Builder
        try {
            cmd = await this.cmdBuilder(importData, connection);
            if (cmd instanceof Error) {
                throw cmd;
            }
        } catch(err) {
            logger.error("Error while building command for CB Import, please check values and try again");
            logger.debug(err);
            vscode.window.showErrorMessage("Error while building command for CB Import, please check values and try again, err: "+err);
            return;
        }

        // CMD Runner
        try {
            if (isCertificateAuth(connection)) {
                // The client certificate is passed on the command line, there is no password to hand over
                const terminal = vscode.window.createTerminal("CBImport");
                const text = cmd.join(" ");
                logger.info("CB Import Command to run: " + text);
                terminal.sendText(text);
                terminal.show();
                return;
            }
            const secretService = SecretService.getInstance();
            const password = await secretService.get(`${Constants.extensionID}-${getConnectionId(connection)}`);
            if (!password) {
                logger.error("password not found");
                return ;
            }
            const terminal = vscode.window.createTerminal("CBImport");
            // sending password to vscode environment variables. Note: Password is still accessible via terminal, till its removed
            context.environmentVariableCollection.replace('CB_PASSWORD', password);
            let text = cmd.join(" ");
            logger.info("CB Import Command to run: "+ text);

            terminal.sendText(text);
            terminal.show();

            // removing password from vscode environment variables after 5 seconds
            await new Promise((resolve)=>setTimeout(resolve, 5000));
            context.environmentVariableCollection.replace('CB_PASSWORD', '');
            
        } catch(err) {
            logger.error("Error while running command for CB Import");
            logger.debug(err);
            vscode.window.showErrorMessage("Error while running command for CB Import, err: "+err);
        }
    }

    static async cmdBuilder(importData: ICBImportData, connection: IConnection): Promise<string[] | Error> {

        const cmd: string[] = []; 
        cmd.push(CBTools.getTool(Type.CB_IMPORT).path);
        cmd.push(importData.fileFormat);

        // Cluster details
        cmd.push("-c");
        // The checked servers, so cbimport doesn't look up DNS SRV records again
        cmd.push(await getCheckedConnectionString(connection.url, "management"));
        if (isCertificateAuth(connection)) {
            cmd.push(...getCliCertificateArgs(connection, { certificate: "--client-cert", key: "--client-key" }));
        } else {
            cmd.push("-u");
            cmd.push(connection.username);
        }
        // cbimport verifies the cluster's certificate: against the connection's CA, else the system's CAs and Capella's
        cmd.push(...getCliCaArgs(connection, "--cacert"));
        cmd.push("-b");
        cmd.push(importData.bucket);

        // Dataset details
        cmd.push("--dataset");
        cmd.push(`\"file://${importData.dataset}\"`);

        if(importData.fileFormat === "json"){ // If JSON File Format, Lines or Lists needs to be specified as file type
            cmd.push("--format");
            cmd.push(importData.format);
        }
        if(importData.fileFormat === "csv"){ // Field Seperator is taken as ',' by default and only required in case of CSV File Format
            cmd.push("--field-separator");
            cmd.push(",");
            cmd.push("--infer-types"); // Adding infer types flag as well for csv
        }

        // Target Details
        cmd.push("--scope-collection-exp");
        cmd.push(importData.scopeCollectionExpression);

        // Key Details
        cmd.push("--generate-key");
        cmd.push(importData.generateKeyExpression);

        cmd.push("--generator-delimiter"); // Using default generator delimiter of '#'
        cmd.push(`"#"`);

        // Advanced Settings
        if(importData.skipDocsOrRows && importData.skipDocsOrRows.trim() !== ""){
            if(importData.fileFormat === "json") {
                cmd.push("--skip-docs");
            } else if(importData.fileFormat === "csv") {
                cmd.push("--skip-rows");
            }
            cmd.push(importData.skipDocsOrRows);
        }

        if(importData.limitDocsOrRows && importData.limitDocsOrRows.trim() !== ""){
            if(importData.fileFormat === "json") {
                cmd.push("--limit-docs");
            } else if(importData.fileFormat === "csv") {
                cmd.push("--limit-rows");
            }
            cmd.push(importData.limitDocsOrRows);
        }

        if(importData.ignoreFields && importData.ignoreFields.trim() !== ""){
            cmd.push("--ignore-fields");
            cmd.push(importData.ignoreFields);
        }

        cmd.push("--threads");
        cmd.push(importData.threads.toString());
        
        if (importData.verbose) {
            cmd.push("-v");
        }
        cmd.push("; \n");
        cmd.push("export CB_PASSWORD=''"); // To make sure that password is truly unset
        return cmd;

    }
}