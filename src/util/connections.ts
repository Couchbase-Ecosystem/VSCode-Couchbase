/*
 *     Copyright 2011-2020 Couchbase, Inc.
 *
 *   Licensed under the Apache License, Version 2.0 (the "License");
 *   you may not use this file except in compliance with the License.
 *   You may obtain a copy of the License at
 *
 *       http://www.apache.org/licenses/LICENSE-2.0
 *
 *   Unless required by applicable law or agreed to in writing, software
 *   distributed under the License is distributed on an "AS IS" BASIS,
 *   WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 *   See the License for the specific language governing permissions and
 *   limitations under the License.
 */
import * as vscode from "vscode";
import * as path from "path";
import { Constants } from "./constants";
import { Global, Memory } from "./util";
import { IConnection } from "../types/IConnection";
import { AuthenticationFailureError, Cluster, JwtAuthenticator, connect } from "couchbase";
import { getClusterConnectingFormView } from "../webViews/connectionScreen.webview";
import ClusterConnectionTreeProvider from "../tree/ClusterConnectionTreeProvider";
import { logger } from "../logger/logger";
import { getServices } from "./OverviewClusterUtils/ClusterOverviewGeneralTab";
import { CouchbaseRestAPI } from "./apis/CouchbaseRestAPI";
import { hasQueryService, hasSearchService } from "./common";
import { SecretService } from "./secretService";
import ConnectionEvents from "./events/connectionEvents";
import { SdkDoctorRunner } from "../tools/SDKDocterRunner";
import { UntrustedCertificateError, getCertificateErrorCode, getCertificateName, getConnectOptions, isCertificateAuth, isJwtAuth, isPasswordAuth, untrustedCertificateMessage, usesDifferentCaFile, usesDifferentCertificateFiles, usesTls, validateCaFile, validateCertificateFiles } from "./connectionAuth";
import { checkClusterCertificate } from "./clusterCertificate";
import { UntrustedSrvRecordError } from "./apis/NSLookup";
import { JwtSession, OAuthSettings, buildTokenRequest, getActiveJwtSession, requestAccessToken, setActiveJwtSession } from "./jwtCredentials";

export function getConnectionId(connection: Pick<IConnection, "url" | "username" | "authType">) {
  const { url, username } = connection;
  // Prefixed so a certificate or OAuth login never collides with a password login for the same user
  if (isCertificateAuth(connection)) {
    return `cert:${username}@${url}`;
  }
  return isJwtAuth(connection) ? `jwt:${username}@${url}` : `${username}@${url}`;
}

export function getConnections() {
  return Global.state.get<{ [key: string]: IConnection }>(Constants.connectionKeys);
}

export function getActiveConnection(): IConnection | undefined {
  return Memory.state.get<IConnection>(Constants.ACTIVE_CONNECTION);
}

export function setActiveConnection(connection?: IConnection) {
  // Stop renewing the access token of an OAuth connection that is no longer active
  const session = getActiveJwtSession();
  if (session && (!connection || session.connectionId !== getConnectionId(connection))) {
    setActiveJwtSession();
  }
  Memory.state.update(Constants.ACTIVE_CONNECTION, connection);
}

export function getPreviousConnection(): IConnection | undefined {
  return Memory.state.get<IConnection>("previousConnection");
}

export function setPreviousConnection(connection: IConnection) {
  Memory.state.update("previousConnection", connection);
}

async function saveConnection(connection: IConnection): Promise<string> {
  const { url, username, connectionIdentifier, isSecure, authType, certificatePath, keyPath, caPath, oauth } = connection;
  let connections = getConnections();
  if (!connections) {
    connections = {};
  }
  const id = getConnectionId(connection);
  connections[id] = {
    url,
    username,
    connectionIdentifier,
    isSecure,
    ...(isCertificateAuth(connection) ? { authType, certificatePath, keyPath, caPath } : {}),
    ...(isJwtAuth(connection) ? { authType, caPath, oauth } : {}),
    // A password connection only uses a CA over TLS
    ...(isPasswordAuth(connection) && usesTls(connection) && caPath ? { caPath } : {}),
  };
  const secretService = SecretService.getInstance();
  const password =
    connection.password ||
    (await secretService.get(`${Constants.extensionID}-${id}`));
  if (password) {
    secretService.store(`${Constants.extensionID}-${id}`, password);
  }
  await Global.state.update(Constants.connectionKeys, connections);
  return id;
}

export function getConnection(id: string): IConnection | undefined {
  let connections = getConnections();
  if (connections) {
    return connections[id];
  }
}

export async function addConnection(clusterConnectionTreeProvider: ClusterConnectionTreeProvider, message?: any) {
  const currentPanel = vscode.window.createWebviewPanel(
    "connectionProvider",
    "Connect to Couchbase",
    vscode.ViewColumn.One,
    {
      enableScripts: true,
      enableForms: true,
      retainContextWhenHidden: true,
    }
  );
  currentPanel.iconPath = vscode.Uri.file(path.join(__filename, "..", "..", "images", "cb-logo-icon.svg"));

  currentPanel.webview.onDidReceiveMessage(async (message: any) => {
    switch (message.command) {
      case 'submit':
        let connection: IConnection;
        if (message.authType === "jwt") {
          const settingsError = validateJwtMessage(message);
          if (settingsError) {
            vscode.window.showErrorMessage(settingsError);
            currentPanel.webview.postMessage({ command: 'enableConnect' });
            break;
          }
          // OAuth login always runs over TLS; the client secret is stored like a password
          connection = {
            url: Constants.prefixSecureURL + message.url,
            username: message.oauthClientId.trim(),
            password: message.oauthClientSecret,
            connectionIdentifier: message.connectionIdentifier,
            isSecure: true,
            authType: "jwt",
            caPath: message.caPath || undefined,
            oauth: getOAuthSettings(message),
          };
        } else if (message.authType === "certificate") {
          const certificateError = validateCertificateFiles(message.certificatePath, message.keyPath, message.caPath);
          if (certificateError) {
            vscode.window.showErrorMessage(certificateError);
            currentPanel.webview.postMessage({ command: 'enableConnect' });
            break;
          }
          // Certificate login always runs over TLS
          connection = {
            url: Constants.prefixSecureURL + message.url,
            username: getCertificateName(message.certificatePath),
            connectionIdentifier: message.connectionIdentifier,
            isSecure: true,
            authType: "certificate",
            certificatePath: message.certificatePath,
            keyPath: message.keyPath,
            caPath: message.caPath || undefined,
          };
        } else {
          const caPath = message.isSecure ? (message.caPath || undefined) : undefined;
          const caError = validateCaFile(caPath);
          if (caError) {
            vscode.window.showErrorMessage(caError);
            currentPanel.webview.postMessage({ command: 'enableConnect' });
            break;
          }
          const url = message.isSecure ? (Constants.prefixSecureURL + message.url) : (Constants.prefixURL + message.url);
          connection = { url, username: message.username, password: message.password, connectionIdentifier: message.connectionIdentifier, isSecure: message.isSecure, caPath };
        }
        const connections = getConnections();
        const connectionId = getConnectionId(connection);
        // A renewed certificate (same name and server, new files) updates the saved connection
        let replacedSecret: string | undefined;
        let replacedConnection: IConnection | undefined;
        if (connections && connections[connectionId] && isJwtAuth(connection)) {
          // Same client and server: update the saved token endpoint, options and secret
          const answer = await vscode.window.showInformationMessage(`A connection named '${connections[connectionId].connectionIdentifier}' already exists for this OAuth client and server.\n Update it with these settings?`, { modal: true }, "Update and Connect");
          if (answer !== "Update and Connect") {
            currentPanel.dispose();
            addConnection(clusterConnectionTreeProvider, message);
            break;
          }
          replacedConnection = connections[connectionId];
          replacedSecret = await SecretService.getInstance().get(`${Constants.extensionID}-${connectionId}`);
        } else if (connections && connections[connectionId] && isCertificateAuth(connection) && usesDifferentCertificateFiles(connections[connectionId], connection)) {
          const answer = await vscode.window.showInformationMessage(`A connection named '${connections[connectionId].connectionIdentifier}' already exists for this certificate and server, with different certificate files.\n Update it to use the new files?`, { modal: true }, "Update and Connect");
          if (answer !== "Update and Connect") {
            currentPanel.dispose();
            addConnection(clusterConnectionTreeProvider, message);
            break;
          }
          replacedConnection = connections[connectionId];
        } else if (connections && connections[connectionId] && isPasswordAuth(connection) && usesDifferentCaFile(connections[connectionId], connection)) {
          // How a saved password connection gets (or changes) the CA that verifies the cluster
          const answer = await vscode.window.showInformationMessage(`A connection named '${connections[connectionId].connectionIdentifier}' already exists for this user and server, with a different CA certificate.\n Update it to use this CA certificate and password?`, { modal: true }, "Update and Connect");
          if (answer !== "Update and Connect") {
            currentPanel.dispose();
            addConnection(clusterConnectionTreeProvider, message);
            break;
          }
          replacedConnection = connections[connectionId];
          replacedSecret = await SecretService.getInstance().get(`${Constants.extensionID}-${connectionId}`);
        } else if (connections && connections[connectionId]) {
          const answer = await vscode.window.showInformationMessage(`A connection named '${connections[connectionId].connectionIdentifier}' already contains the same user and server.\n To proceed, either delete the existing connection & try again or continue to the existing connection`, { modal: true }, "Connect to Existing");
          // If the user chooses the "Connect to Existing" option, use the existing connection, refresh the UI and close the current panel.
          if (answer === "Connect to Existing") {
            await useConnection(connections[connectionId]);
            clusterConnectionTreeProvider.refresh();
            currentPanel.dispose();
            break;
          } else {
            currentPanel.dispose();
            addConnection(clusterConnectionTreeProvider, message);
            break;
          }
        }

        await saveConnection({
          ...connection,
          cluster: undefined,
        });

        if (connectionId) {
          const connections = getConnections();
          if (connections) {
            // The form has the CA field, so the error doesn't offer to choose one
            const connectionStatus = await useConnection(connections[connectionId], { offerCaChoice: false });
            // If the connection fails we should delete the saved cluster (or restore the one it replaced) and show the addConnection() window again
            if (connectionStatus === false) {
              if (replacedConnection) {
                connections[connectionId] = replacedConnection;
              } else {
                delete connections[connectionId];
              }
              Global.state.update(Constants.connectionKeys, connections);
              const secretService = SecretService.getInstance();
              if (replacedSecret) {
                await secretService.store(`${Constants.extensionID}-${connectionId}`, replacedSecret);
              } else {
                await secretService.delete(`${Constants.extensionID}-${connectionId}`);
              }
              currentPanel.dispose();
              await addConnection(clusterConnectionTreeProvider, message);
              break;
            }
          }
        }
        clusterConnectionTreeProvider.refresh();
        currentPanel.dispose();
        // Do a full cache for the first time user creates connection
        clusterConnectionTreeProvider.cacheService.fullCache(true);
        logger.info(`Successfully saved a new connection with the name ${connection.connectionIdentifier}`);
        break;

      case 'cancel':
        currentPanel.dispose();
        break;

      case 'browseFile': {
        const picked = await vscode.window.showOpenDialog({
          canSelectMany: false,
          openLabel: 'Select',
          filters: { 'PEM files': ['pem', 'crt', 'cer', 'key'], 'All files': ['*'] },
        });
        if (picked && picked[0]) {
          currentPanel.webview.postMessage({ command: 'browseFileResult', field: message.field, path: picked[0].fsPath });
        }
        break;
      }

      case 'testConnection':
        const { connectionUrl, username, password, bucketName, isSecure } = message;
        if (message.authType === "jwt") {
          currentPanel.webview.postMessage({ command: 'testConnectionResult', result: await testJwtConnection(message) });
          return;
        }
        if (message.authType === "certificate") {
          const certificateError = validateCertificateFiles(message.certificatePath, message.keyPath, message.caPath);
          let result = certificateError ? '[ERRO]: ' + certificateError : '';
          if (!certificateError && bucketName !== "") {
            result = '[WARN]: SDK Doctor does not support certificate login yet; testing the connection only';
          }
          if (!certificateError) {
            try {
              const host = String(connectionUrl).trim().replace(/^couchbases?:\/\//i, '');
              const testConnection: IConnection = {
                url: Constants.prefixSecureURL + host,
                username: getCertificateName(message.certificatePath),
                connectionIdentifier: '',
                isSecure: true,
                authType: "certificate",
                certificatePath: message.certificatePath,
                keyPath: message.keyPath,
                caPath: message.caPath || undefined,
              };
              // The checked servers, so the SDK doesn't look up DNS SRV records again
              const connectionString = await checkClusterCertificate(testConnection);
              const cluster = await connect(connectionString, getConnectOptions(testConnection));
              await cluster.close().catch(() => undefined);
              result = [result, 'Connection was successfull!'].filter(Boolean).join('\n');
            } catch (err) {
              result = [result, '[ERRO]: Connection Failed ' + err].filter(Boolean).join('\n');
            }
          }
          currentPanel.webview.postMessage({ command: 'testConnectionResult', result });
          return;
        }
        // A couchbases:// URL means TLS even when the secure box is not ticked: never test it without TLS
        const secure = Boolean(isSecure) || /^couchbases:\/\//i.test(String(connectionUrl).trim());
        const passwordCaPath = secure ? (message.caPath || undefined) : undefined;
        const passwordCaError = validateCaFile(passwordCaPath);
        if (passwordCaError) {
          currentPanel.webview.postMessage({ command: 'testConnectionResult', result: '[ERRO]: ' + passwordCaError });
          return;
        }
        // The scheme follows the TLS decision, so SDK Doctor doesn't keep a typed couchbase:// when TLS was asked for
        const testUrl = (secure ? Constants.prefixSecureURL : Constants.prefixURL) + String(connectionUrl).trim().replace(/^couchbases?:\/\//i, '');
        if(bucketName === "") {
        try {
          const testConnection: IConnection = {
            url: testUrl,
            username,
            connectionIdentifier: '',
            isSecure: secure,
            caPath: passwordCaPath,
          };
          const connectionString = await checkClusterCertificate(testConnection);
          const cluster = await connect(connectionString, getConnectOptions(testConnection, password));
          await cluster.close().catch(() => undefined);
          currentPanel.webview.postMessage({
            command: 'testConnectionResult',
            result: 'Connection was successfull!'
        });
        }
        catch (err) {
          currentPanel.webview.postMessage({
            command: 'testConnectionResult',
            result: '[ERRO]: Connection Failed ' + err
        });
        }
        return;
      }
        // SDK Doctor gets the password too: run the same check first, so a spoofed DNS answer or an untrusted
        // certificate is refused before anything is sent, and give it the checked servers
        let doctorUrl: string;
        try {
          // In the Go SDK's form: SDK Doctor ignores enable_dns_srv, so a single host gets a port to stop its own lookup
          doctorUrl = await checkClusterCertificate({ url: testUrl, username, connectionIdentifier: '', isSecure: secure, caPath: passwordCaPath }, undefined, "go");
        } catch (err) {
          currentPanel.webview.postMessage({ command: 'testConnectionResult', result: '[ERRO]: Connection Failed ' + err });
          return;
        }
        const results: string[] = [];

        await SdkDoctorRunner.run(
            doctorUrl,
            secure,
            bucketName,
            username,
            password,
            (line) => {
                results.push(line);
            },
            passwordCaPath
        );

        currentPanel.webview.postMessage({
            command: 'testConnectionResult',
            result: results.join('\n')
        });
        break;

      default:
        console.error('Unrecognized command');
    }
  });
  currentPanel.webview.html = getClusterConnectingFormView(message);
}

const CHOOSE_CA = "Choose CA Certificate...";

async function handleConnectionError(err: any, connection?: IConnection, offerCaChoice = false) {
  let answer;
  // DNS named servers outside the cluster's domain: nothing was sent, and choosing a CA wouldn't help
  if (err instanceof UntrustedSrvRecordError) {
    await vscode.window.showErrorMessage(`Could not connect${connection ? ` to ${connection.connectionIdentifier}` : ""}: ${err.message}`, { modal: true });
    return;
  }
  // An untrusted cluster certificate, found by checkClusterCertificate or by a REST call
  const certificateCode = err instanceof UntrustedCertificateError ? err.code : getCertificateErrorCode(err);
  if (connection && certificateCode) {
    const detail = err instanceof UntrustedCertificateError ? err.message : untrustedCertificateMessage(connection, certificateCode);
    const canChoose = offerCaChoice && certificateCode !== "ERR_TLS_CERT_ALTNAME_INVALID" && certificateCode !== "CERT_HAS_EXPIRED" && certificateCode !== "CERT_NOT_YET_VALID";
    answer = await vscode.window.showErrorMessage(`Could not connect to ${connection.connectionIdentifier}: the cluster's certificate is not trusted \n ${detail}`, { modal: true }, ...(canChoose ? [CHOOSE_CA] : []));
    if (answer === CHOOSE_CA) {
      await chooseCaCertificate(connection);
    }
    return;
  }
  if (connection && isJwtAuth(connection)) {
    // A 403 means the cluster accepted the token but the user it maps to lacks a permission
    const detail = err?.response?.status === 403
      ? `The cluster accepted the token, but refused a request for lack of permission (403${err.response.data?.permissions ? `: ${JSON.stringify(err.response.data.permissions)}` : ""}). Give the token's subject the roles it needs.`
      : (err instanceof Error ? err.message : String(err));
    answer = await vscode.window.showErrorMessage(`Could not connect with OAuth 2.0 (JWT) \n ${detail} \n ${JWT_TROUBLESHOOTING}`, { modal: true }, "Troubleshoot Link");
    if (answer === "Troubleshoot Link") {
      vscode.commands.executeCommand('simpleBrowser.show', JWT_DOCS_URL);
    }
    return;
  }
  if (err instanceof AuthenticationFailureError) {
    answer = await vscode.window.showErrorMessage(`
    Authentication Failed: Please check your credentials and try again \n
    or inform a Bucket on Troubleshooting to inspect your connection \n
    or check out this helpful troubleshooting link`, { modal: true }, "Troubleshoot Link");
  }
  else {
    answer = await vscode.window.showErrorMessage(`Could not establish a connection \n ${err} \n Inform a Bucket on Troubleshooting to inspect your connection \n or check out this helpful troubleshooting link`, { modal: true }, "Troubleshoot Link");
  }

  if (answer === "Troubleshoot Link") {
    vscode.commands.executeCommand('simpleBrowser.show', `https://docs.couchbase.com/go-sdk/current/howtos/troubleshooting-cloud-connections.html`);
  }
}

/** Lets the user pick the CA certificate for a saved connection, saves it and connects again. */
async function chooseCaCertificate(connection: IConnection): Promise<void> {
  const picked = await vscode.window.showOpenDialog({
    canSelectMany: false,
    openLabel: 'Use as CA Certificate',
    filters: { 'PEM files': ['pem', 'crt', 'cer'], 'All files': ['*'] },
  });
  if (!picked || !picked[0]) {
    return;
  }
  const caPath = picked[0].fsPath;
  const caError = validateCaFile(caPath);
  if (caError) {
    vscode.window.showErrorMessage(caError);
    return;
  }
  const connections = getConnections();
  const id = getConnectionId(connection);
  if (!connections || !connections[id]) {
    return;
  }
  // saveConnection keeps only the saved fields: the saved object can be the live one, with its cluster attached
  await saveConnection({ ...connections[id], caPath });
  logger.info(`Saved a CA certificate for the connection ${connection.connectionIdentifier}`);
  const updated = getConnections()?.[id];
  // A copy: useConnection attaches the live cluster, which must not end up in the saved connections
  if (updated && await useConnection({ ...updated })) {
    // As the Connect command does: search uses the overview's node list. Loaded here because that module imports this one
    const { getClusterOverviewData } = await import("./OverviewClusterUtils/getOverviewClusterData");
    await getClusterOverviewData(true);
    await vscode.commands.executeCommand('vscode-couchbase.refreshConnection');
  }
}

export async function useConnection(connection: IConnection, { offerCaChoice = true }: { offerCaChoice?: boolean } = {}): Promise<boolean> {
  const id = getConnectionId(connection);
  let status = false;
  const secretService = SecretService.getInstance();
  let password: string | undefined;
  if (isJwtAuth(connection)) {
    const caError = validateCaFile(connection.caPath);
    if (caError) {
      vscode.window.showErrorMessage(`Cannot connect to ${connection.connectionIdentifier}: ${caError}`);
      return status;
    }
    password = await secretService.get(`${Constants.extensionID}-${id}`);
    if (!password) {
      vscode.window.showErrorMessage(`Cannot connect to ${connection.connectionIdentifier}: the OAuth client secret is missing. Remove the connection and add it again.`);
      return status;
    }
  } else if (isCertificateAuth(connection)) {
    const certificateError = validateCertificateFiles(connection.certificatePath, connection.keyPath, connection.caPath);
    if (certificateError) {
      vscode.window.showErrorMessage(`Cannot connect to ${connection.connectionIdentifier}: ${certificateError}`);
      return status;
    }
  } else {
    const caError = usesTls(connection) ? validateCaFile(connection.caPath) : undefined;
    if (caError) {
      vscode.window.showErrorMessage(`Cannot connect to ${connection.connectionIdentifier}: ${caError}`);
      return status;
    }
    password = await secretService.get(`${Constants.extensionID}-${id}`);
    if (!password) {
      return status;
    }
  }
  const options = {
    location: vscode.ProgressLocation.Notification,
    cancellable: false
  };
  await vscode.window.withProgress(
    options, async (progress) => {
      progress.report({ message: "Trying to connect..." });
      let session: JwtSession | undefined;
      try {
        // Before any password, token or client certificate is sent, and instead of an SDK connect() that never settles
        progress.report({ message: "Checking the cluster's certificate..." });
        // The checked servers: the SDK connects to them instead of looking up DNS SRV records again.
        // connection.url stays as the user wrote it: it identifies the saved connection
        const connectionString = await checkClusterCertificate(connection);
        progress.report({ message: "Trying to connect..." });
        if (isJwtAuth(connection)) {
          progress.report({ message: "Requesting an OAuth access token..." });
          const clientSecret = password;
          const fetchToken = () => requestAccessToken(connection.oauth!, clientSecret);
          const token = await fetchToken();
          session = new JwtSession(id, fetchToken, token);
          progress.report({ message: "OAuth token received. Connecting to Couchbase..." });
          connection.cluster = await connectJwt(connection, connectionString, token.token);
          setActiveConnection(connection);
          setActiveJwtSession(session);
          const cluster = connection.cluster;
          // Renew the token on the live connection; the REST calls read the session's current token
          session.start((next) => cluster.updateCredentials(new JwtAuthenticator(next)));
        } else {
          connection.cluster = await connect(connectionString, getConnectOptions(connection, password));
          setActiveConnection(connection);
        }
        // Set Services
        const couchbaseRestAPI = new CouchbaseRestAPI(connection);
        const serviceOverview = await couchbaseRestAPI.getOverview();
        connection.services = getServices(serviceOverview!);
        // Set the isKVCluster context
        vscode.commands.executeCommand('setContext', 'isKVCluster', !hasQueryService(connection.services));
        vscode.commands.executeCommand('setContext', 'isSearchEnabled', hasSearchService(connection.services));
        status = true;
        ConnectionEvents.emitConnectionChanged(connection);
        vscode.window.showInformationMessage("Connection established successfully!");
        logger.info(`Connection established successfully with ${connection.connectionIdentifier}`);
      }
      catch (err) {
        let rolesHint: string | undefined;
        if (session) {
          if (getActiveJwtSession() === session) {
            setActiveConnection();
          }
          session.stop();
          await connection.cluster?.close().catch(() => undefined);
          connection.cluster = undefined;
          // The Data service refuses a user without roles with a bare protocol error; /whoami still answers.
          // Optional: a failure here (even an expired token) must not replace the original error.
          try {
            const identity = await getJwtIdentity(connection, session.current());
            if (identity.roles.length === 0) {
              rolesHint = noRolesMessage(identity.id);
            }
          } catch {
            // keep the original error
          }
        }
        handleConnectionError(rolesHint ? new Error(rolesHint) : err, connection, offerCaChoice);
      }
    });
  return status;
}

export async function removeConnection(connection: IConnection) {
  if (!connection) {
    return;
  }
  const connections = getConnections();
  if (!connections) {
    return;
  }

  const connectionId = getConnectionId(connection);
  let answer = await vscode.window.showInformationMessage(`Are you sure you want to remove cluser connection [${connectionId}]?`, ...["Yes", "No"]);
  if (answer !== "Yes") {
    return;
  }

  delete connections[connectionId];
  Global.state.update(Constants.connectionKeys, connections);
  const secretService = SecretService.getInstance();
  await secretService.delete(`${Constants.extensionID}-${connectionId}`);

  ConnectionEvents.emitConnectionRemoved();
  const activeConnection = getActiveConnection();
  if (connection.connectionIdentifier === activeConnection?.connectionIdentifier) {
    setActiveConnection();
  }
}

const JWT_DOCS_URL = "https://docs.couchbase.com/server/current/manage/manage-security/manage-jwt.html";
const JWT_TROUBLESHOOTING = "Check that the cluster trusts this token issuer (Security > JWT) and maps its subject to an external user with roles, "
  + "that the connection string uses a host name covered by the cluster's certificate, and that the CA certificate is set if the cluster uses a private CA.";

export const JWT_CONNECT_TIMEOUT_MS = 20000;

/**
 * Connects an OAuth 2.0 (JWT) connection, giving up after JWT_CONNECT_TIMEOUT_MS. When the cluster's TLS certificate
 * isn't trusted (no or wrong CA file) or doesn't cover the host name, the SDK's connect() never settles and the
 * extension would wait forever. A connection that still completes after the limit is closed.
 */
async function connectJwt(connection: IConnection, connectionString: string, token: string, timeoutMs = JWT_CONNECT_TIMEOUT_MS): Promise<Cluster> {
  const attempt = connect(connectionString, getConnectOptions(connection, token));
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(
      `The cluster did not answer within ${Math.round(timeoutMs / 1000)} seconds. This usually means its TLS certificate is not trusted: `
      + "set the CA certificate to the CA that signed the cluster's certificate, and use a host name the certificate covers.")), timeoutMs);
  });
  try {
    return await Promise.race([attempt, timeout]);
  } catch (err) {
    // Don't leave a connection open if it completes after we gave up
    attempt.then((late) => late.close()).catch(() => undefined);
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/** The OAuth settings from the connection form. */
function getOAuthSettings(message: any): OAuthSettings {
  const targetParameter = message.oauthTargetParameter === "audience" || message.oauthTargetParameter === "resource" ? message.oauthTargetParameter : undefined;
  return {
    tokenEndpoint: String(message.oauthTokenEndpoint ?? "").trim(),
    clientId: String(message.oauthClientId ?? "").trim(),
    clientAuthMethod: message.oauthClientAuthMethod === "client_secret_post" ? "client_secret_post" : "client_secret_basic",
    ...(String(message.oauthScope ?? "").trim() ? { scope: String(message.oauthScope).trim() } : {}),
    ...(targetParameter ? { targetParameter, targetValue: String(message.oauthTargetValue ?? "").trim() } : {}),
  };
}

/** Checks the OAuth form fields before any request is made. Returns an error message, or undefined when they look valid. */
function validateJwtMessage(message: any): string | undefined {
  try {
    buildTokenRequest(getOAuthSettings(message), message.oauthClientSecret);
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
  return validateCaFile(message.caPath || undefined);
}

/**
 * Test Connection for OAuth 2.0 (JWT): reports each step separately, so the user can tell an identity provider
 * problem from a cluster one, and warns when the token's subject has no roles on the cluster.
 */
async function testJwtConnection(message: any): Promise<string> {
  const lines: string[] = [];
  const settingsError = validateJwtMessage(message);
  if (settingsError) {
    return '[ERRO]: ' + settingsError;
  }
  if (message.bucketName) {
    lines.push('[WARN]: SDK Doctor does not support OAuth 2.0 (JWT) yet; testing the connection only');
  }
  const host = String(message.connectionUrl ?? "").trim().replace(/^couchbases?:\/\//i, '');
  const connection: IConnection = {
    url: Constants.prefixSecureURL + host,
    username: String(message.oauthClientId).trim(),
    connectionIdentifier: '',
    isSecure: true,
    authType: "jwt",
    caPath: message.caPath || undefined,
    oauth: getOAuthSettings(message),
  };
  let token: string;
  try {
    const accessToken = await requestAccessToken(connection.oauth!, message.oauthClientSecret);
    token = accessToken.token;
    lines.push(`OAuth token received (expires ${new Date(accessToken.expiresAt).toLocaleString()}).`);
  } catch (err) {
    lines.push('[ERRO]: ' + (err instanceof Error ? err.message : err));
    return lines.join('\n');
  }
  let cluster: Cluster | undefined;
  let connected = false;
  try {
    const connectionString = await checkClusterCertificate(connection);
    cluster = await connectJwt(connection, connectionString, token);
    connected = true;
    lines.push('Connection was successfull!');
  } catch (err) {
    lines.push('[ERRO]: OAuth token received, but the Couchbase connection failed: ' + err);
  } finally {
    await cluster?.close().catch(() => undefined);
  }
  // Checked even when the connection failed: the HTTP services accept the token for a user the Data service refuses
  let identity: { id: string; domain: string; roles: string[] } | undefined;
  try {
    identity = await getJwtIdentity(connection, token);
    lines.push(`Signed in as '${identity.id}' (${identity.domain}).`);
    lines.push(identity.roles.length ? `Roles: ${identity.roles.join(', ')}` : `[${connected ? 'WARN' : 'ERRO'}]: ${noRolesMessage(identity.id)}`);
  } catch (err) {
    lines.push(`[${connected ? 'WARN' : 'ERRO'}]: Could not read the signed-in user from /whoami: ` + (err instanceof Error ? err.message : err));
  }
  if (!connected && (!identity || identity.roles.length > 0)) {
    lines.push('[ERRO]: ' + JWT_TROUBLESHOOTING);
  }
  return lines.join('\n');
}

/** The user and roles the cluster maps an access token to, from /whoami. */
async function getJwtIdentity(connection: IConnection, token: string): Promise<{ id: string; domain: string; roles: string[] }> {
  const whoAmI = await new CouchbaseRestAPI(connection, token).getWhoAmI();
  if (!whoAmI?.id) {
    throw new Error("the cluster did not name a signed-in user");
  }
  return {
    id: String(whoAmI?.id ?? ''),
    domain: String(whoAmI?.domain ?? ''),
    roles: (whoAmI?.roles ?? []).map(formatRole),
  };
}

/** A role as Couchbase writes it, e.g. data_reader[travel-sample:inventory:airline]; '*' parts at the end are left out. */
export const formatRole = (role: { role: string; bucket_name?: string; scope_name?: string; collection_name?: string }): string => {
  const target = [role.bucket_name, role.scope_name, role.collection_name];
  while (target.length > 1 && (!target[target.length - 1] || target[target.length - 1] === '*')) {
    target.pop();
  }
  return target[0] ? `${role.role}[${target.join(':')}]` : role.role;
};

const noRolesMessage = (user: string) =>
  `The token signs in as '${user}', but this user has no roles, so the cluster refuses every operation. `
  + 'Create an external user named after the token\'s subject with the roles you need, or turn on JIT provisioning with role mapping rules.';
