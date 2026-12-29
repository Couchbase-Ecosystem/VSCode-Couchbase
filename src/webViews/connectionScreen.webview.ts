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

// For values placed inside quoted HTML attributes (file paths can contain spaces and quotes)
const escapeAttribute = (value: unknown): string =>
    String(value ?? "").replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export const getClusterConnectingFormView = (message: any) => {
    const authType = message?.authType === "certificate" || message?.authType === "jwt" ? message.authType : "password";
    const useCertificate = authType === "certificate";
    const useJwt = authType === "jwt";
    const targetParameter = message?.oauthTargetParameter === "audience" || message?.oauthTargetParameter === "resource" ? message.oauthTargetParameter : "";
    // @ts-ignore
    return /*HTML*/`
    <!DOCTYPE html>
    <html>
    
    <head>
        <meta charset="UTF-8">
        <title>Add Connection</title>
        <style>
            :root {
                --container-padding: 20px;
                --input-padding-vertical: 6px;
                --input-padding-horizontal: 4px;
                --input-margin-vertical: 4px;
                --input-margin-horizontal: 0;
            }
    
            body {
                padding: 0 var(--container-padding);
                margin-top: 30px;
                color: var(--vscode-foreground);
                font-size: var(--vscode-font-size);
                font-weight: var(--vscode-font-weight);
                font-family: var(--vscode-font-family);
                background-color: var(--vscode-editor-background);
            }
    
            body>*,
            form>* {
                margin-block-start: var(--input-margin-vertical);
                margin-block-end: var(--input-margin-vertical);
            }
    
            *:focus {
                outline-color: var(--vscode-focusBorder) !important;
            }
    
            a {
                color: var(--vscode-textLink-foreground);
            }
    
            a:hover,
            a:active {
                color: var(--vscode-textLink-activeForeground);
            }
    
            code {
                font-size: var(--vscode-editor-font-size);
                font-family: var(--vscode-editor-font-family);
            }
    
            button {
                border: none;
                padding: var(--input-padding-vertical) var(--input-padding-horizontal);
                text-align: center;
                outline: 1px solid transparent;
                outline-offset: 2px !important;
                color: var(--vscode-button-foreground);
                background: var(--vscode-button-background);
            }
    
            input[type="checkbox"] {
                appearance: none;
                -webkit-appearance: none;
                width: 15px;
                height: 15px;
                border-radius: 2px;
                outline: none;
                border: 1px solid #999;
                background-color: white;
            }
    
            input[type="checkbox"]:checked {
                background-color: #ea2328;
            }
    
            input[type="checkbox"]:checked::before {
                content: '\\2714';
                display: flex;
                justify-content: center;
                align-items: center;
                font-size: 12px;
                color: white;
                height: 100%;
            }
    
            .redButton {
                background: #ea2328;
            }
    
            .redButton:hover {
                background: #bb1117;
            }
    
            #cancelButton {
                background: var(--vscode-button-secondaryBackground);
                ;
            }
    
            #cancelButton:hover {
                background: var(--vscode-button-secondaryHoverBackground);
            }
    
            button:hover {
                cursor: pointer;
                background: var(--vscode-button-hoverBackground);
                ;
            }
    
            button:focus {
                outline-color: var(--vscode-focusBorder);
            }
    
            input:not([type='checkbox']):not([type='radio']),
            textarea {
                display: block;
                width: 50%;
                border: none;
                font-family: var(--vscode-font-family);
                padding: var(--input-padding-vertical) var(--input-padding-horizontal);
                color: var(--vscode-input-foreground);
                outline-color: var(--vscode-input-border);
                background-color: var(--vscode-input-background);
            }
    
            .error-message {
                color: red;
            }

            .hint {
                display: block;
                opacity: 0.8;
                font-size: 0.9em;
                margin-top: 2px;
            }

            select {
                padding: var(--input-padding-vertical) var(--input-padding-horizontal);
                color: var(--vscode-dropdown-foreground);
                background-color: var(--vscode-dropdown-background);
                border: 1px solid var(--vscode-dropdown-border);
            }
    
            input::placeholder,
            textarea::placeholder {
                color: var(--vscode-input-placeholderForeground);
            }
    
            .container {
                display: flex;
                flex-direction: row;
                flex-wrap: wrap;
                gap: 20px;
                margin: 50px;
            }
    
            .left-container {
                width: 60%;
            }
    
            .right-container {
                background: #f2f2f2;
                text-align: center;
                color: black;
                padding: 30px;
                width: 200px;
                height: 300px;
                display: flex;
                justify-content: center;
                flex-direction: column;
                align-items: center;
    
                button {
                    background: red;
                }
            }
    
            .button-group {
                display: inline-flex;
                flex-wrap: wrap;
                gap: 12px;
            }
    
            .secure-box {
                margin-top: 5px;
                gap: 2px;
                display: flex;
                align-items: center;
            }
    
            .advanced-settings {
                margin-top: 20px;
            }
    
            .advanced-settings summary {
                cursor: pointer;
                font-weight: bold;
                margin-bottom: 10px;
            }
    
            .troubleshooting-message {
                margin-bottom: 15px;
            }
    
            .bucket-input {
                margin-bottom: 10px;
            }
    
            #testConnectionButton {
                margin-top: 10px;
            }
    
            #testConnectionResults {
                margin-top: 15px;
                border: 1px solid var(--vscode-input-border);
                padding: 10px;
                display: none;
                background-color: var(--vscode-terminal-background);
                color: var(--vscode-terminal-foreground);
                font-family: var(--vscode-editor-font-family);
                font-size: var(--vscode-editor-font-size);
                max-height: 200px;
                overflow-y: auto;
                white-space: pre-wrap;
                word-break: break-all;
            }
            .warning {
                color: #f0ad4e;
                font-weight: bold;
            }

            .error {
                color: #d9534f;
                font-weight: bold;
            }
        </style>
    </head>
    
    <body>
        <div class="container">
            <div class="left-container">
                <h1>Connect to Couchbase</h1>
                <b>Enter your connection details below</b><br><br>
                <div>
                    <label for="url">Connection String</label><br>
                    <input type="text" id="url" name="url" placeholder="localhost" value=${message?.url ?? "localhost" } />
                    <div class="secure-box">
                        <input type="checkbox" id="secureCheck" ${message?.isSecure ? 'checked' : '' }>
                        <label for="secure">Use Secure Connection</label>
                    </div>
                    <span id="urlErr" class="error-message"></span><br />
                    <br />
                    <label>Authentication</label><br>
                    <div class="secure-box">
                        <input type="radio" id="authPassword" name="authType" value="password" ${authType === "password" ? 'checked' : ''} onchange="updateAuthFields()">
                        <label for="authPassword">Username and password</label>
                    </div>
                    <div class="secure-box">
                        <input type="radio" id="authCertificate" name="authType" value="certificate" ${useCertificate ? 'checked' : ''} onchange="updateAuthFields()">
                        <label for="authCertificate">Client certificate</label>
                    </div>
                    <div class="secure-box">
                        <input type="radio" id="authJwt" name="authType" value="jwt" ${useJwt ? 'checked' : ''} onchange="updateAuthFields()">
                        <label for="authJwt">OAuth 2.0 (JWT)</label>
                    </div>
                    <br />
                    <div id="certificateFields" style="display: ${useCertificate ? 'block' : 'none'}">
                        <label for="certificatePath">Client certificate (PEM)</label><br>
                        <input type="text" id="certificatePath" placeholder="/path/to/client.pem" value="${escapeAttribute(message?.certificatePath)}" />
                        <button type="button" class="redButton" onclick="browseFile('certificatePath')">Browse</button>
                        <span id="certificatePathErr" class="error-message"></span><br /><br />
                        <label for="keyPath">Private key (PEM, unencrypted)</label><br>
                        <input type="text" id="keyPath" placeholder="/path/to/client.key" value="${escapeAttribute(message?.keyPath)}" />
                        <button type="button" class="redButton" onclick="browseFile('keyPath')">Browse</button>
                        <span id="keyPathErr" class="error-message"></span><br /><br />
                    </div>
                    <div id="caFields" style="display: ${useCertificate || (authType === "password" && message?.isSecure) ? 'block' : 'none'}">
                        <label for="caPath">CA certificate to trust the cluster (PEM, optional)</label><br>
                        <input type="text" id="caPath" placeholder="Not needed for a cluster with a publicly trusted certificate" value="${escapeAttribute(useJwt ? "" : message?.caPath)}" />
                        <button type="button" class="redButton" onclick="browseFile('caPath')">Browse</button>
                        <span class="hint">Needed when the cluster uses a self-signed certificate (Couchbase Server's default) or one from a private CA. Download it from the Couchbase Web Console: Security &gt; Certificates &gt; Trusted Root Certificates.</span>
                        <br /><br />
                    </div>
                    <div id="jwtFields" style="display: ${useJwt ? 'block' : 'none'}">
                        <p class="hint">The extension gets an access token from your identity provider with the client credentials grant and renews it automatically. The cluster must trust the token's issuer and map its subject to a user with roles.</p>
                        <label for="oauthTokenEndpoint">Token endpoint</label><br>
                        <input type="text" id="oauthTokenEndpoint" placeholder="https://login.example.com/oauth2/token" value="${escapeAttribute(message?.oauthTokenEndpoint)}" />
                        <span class="hint">The identity provider's HTTPS token endpoint (token_endpoint in its OpenID Connect discovery document). For Auth0: https://&lt;tenant-domain&gt;/oauth/token</span>
                        <span id="oauthTokenEndpointErr" class="error-message"></span><br /><br />
                        <label for="oauthClientId">Client ID</label><br>
                        <input type="text" id="oauthClientId" placeholder="Client ID of an application allowed to use the client credentials grant" value="${escapeAttribute(message?.oauthClientId)}" />
                        <span id="oauthClientIdErr" class="error-message"></span><br /><br />
                        <label for="oauthClientSecret">Client secret</label><br>
                        <input type="password" id="oauthClientSecret" placeholder="Client secret" value="${escapeAttribute(message?.oauthClientSecret)}" />
                        <span class="hint">Stored in VS Code's secret storage.</span>
                        <span id="oauthClientSecretErr" class="error-message"></span><br /><br />
                        <label for="oauthCaPath">CA certificate to trust the cluster (PEM, optional)</label><br>
                        <input type="text" id="oauthCaPath" placeholder="Not needed for a cluster with a publicly trusted certificate" value="${escapeAttribute(useJwt ? message?.caPath : "")}" />
                        <button type="button" class="redButton" onclick="browseFile('oauthCaPath')">Browse</button>
                        <br /><br />
                        <details ${message?.oauthScope || targetParameter || message?.oauthClientAuthMethod === "client_secret_post" ? 'open' : ''}>
                            <summary>OAuth request options</summary>
                            <label for="oauthClientAuthMethod">Client authentication</label><br>
                            <select id="oauthClientAuthMethod">
                                <option value="client_secret_basic" ${message?.oauthClientAuthMethod === "client_secret_post" ? '' : 'selected'}>HTTP Basic (client_secret_basic)</option>
                                <option value="client_secret_post" ${message?.oauthClientAuthMethod === "client_secret_post" ? 'selected' : ''}>Request body (client_secret_post)</option>
                            </select>
                            <span class="hint">Match the token endpoint authentication method configured for your OAuth client.</span><br />
                            <label for="oauthScope">Scopes</label><br>
                            <input type="text" id="oauthScope" placeholder="Space-separated, if your provider requires them" value="${escapeAttribute(message?.oauthScope)}" />
                            <br />
                            <label for="oauthTargetParameter">Target parameter</label><br>
                            <select id="oauthTargetParameter" onchange="updateTargetField()">
                                <option value="" ${targetParameter ? '' : 'selected'}>None</option>
                                <option value="audience" ${targetParameter === "audience" ? 'selected' : ''}>audience</option>
                                <option value="resource" ${targetParameter === "resource" ? 'selected' : ''}>resource</option>
                            </select>
                            <span class="hint">Auth0 uses audience for the API identifier; some providers use resource for a resource URI.</span><br />
                            <div id="oauthTargetValueRow" style="display: ${targetParameter ? 'block' : 'none'}">
                                <label for="oauthTargetValue" id="oauthTargetValueLabel">${targetParameter === "resource" ? 'Resource URI' : 'Audience'}</label><br>
                                <input type="text" id="oauthTargetValue" placeholder="Must match the token audience the cluster expects" value="${escapeAttribute(message?.oauthTargetValue)}" />
                                <span id="oauthTargetValueErr" class="error-message"></span>
                            </div>
                        </details>
                        <br />
                    </div>
                    <div id="passwordFields" style="display: ${authType === "password" ? 'block' : 'none'}">
                    <label for="url">Username</label><br>
                    <input type="text" id="username" name="username" placeholder="Username" value=${message?.username
                        ?? "Administrator" } />
                    <span id="usernameErr" class="error-message"></span><br /><br />
                    <label for="password">Password</label><br>
                    <input type="password" id="password" placeholder="Password" value=${message?.password ?? "password" }>
                    <span id="passwordErr" class="error-message"></span><br /><br />
                    </div>
                    <label for="connectionIndetifier">Name</label><br>
                    <input type="text" id="connectionIdentifier" name="identifier" placeHolder="Name of your connection"
                        value=${message?.connectionIdentifier ?? "" }>
                    <span id="connectionIdentifierErr" class="error-message"></span><br /><br />
                    <div class="advanced-settings">
                        <details>
                            <summary>Troubleshooting</summary>
                            <div class="troubleshooting-message">
                                <p>If you can't successfully connect to your cluster, try informing an existing bucket in
                                    the field below and click on <strong>Test Connection</strong>. It will run the
                                    <strong>SDK Doctor</strong>, a utility that tries to identify potential issues.
                                </p>
                            </div>
                            <div class="bucket-input">
                                <label for="bucketName">Bucket Name:</label><br>
                                <input type="text" id="bucketName" name="bucketName"
                                    placeholder="Inform any existing bucket in your cluster">
                            </div>
                            <button class="redButton" id="testConnectionButton" onclick="testConnection()">Test
                                Connection</button>
                            <div id="testConnectionResults"></div>
                        </details>
                        <br />
                    </div>
                    <div class="button-group">
                        <button id="connectButton" class="redButton"
                            onClick="validateRequest() && postRequestToConnect()">Connect</button>
                        <button type="secondary" id="cancelButton" onClick="cancelRequest()"> Cancel </button>
                    </div>
                </div>
            </div>
            <div class="right-container">
                <img src="https://www.couchbase.com/wp-content/uploads/2022/08/CB-logo-R_B_B.png" />
                <div>
                    <h2>
                        New to Couchbase and don't have a cluster?
                    </h2>
                </div>
                <div>
                    <h4>
                        If you don't already have a cluster you can install couchbase locally or create a cluster using
                        capella
                    </h4>
                </div>
                <a href="https://www.couchbase.com/downloads/?family=couchbase-server">
                    <button class="redButton" type="button">Download</button>
                </a>
                <br />
                <a href="https://cloud.couchbase.com/sign-up?source=vscode">
                    <button class="redButton" type="button">Free Capella Trial</button>
                </a>
            </div>
        </div>
        <script>
            const url = document.querySelector("#url");
            const urlErr = document.querySelector("#urlErr");
            const vscode = acquireVsCodeApi();
    
            url.onfocus = function () {
                url.style.border = "none";
                urlErr.innerHTML = "";
            }
    
            const username = document.querySelector("#username");
            const usernameErr = document.querySelector("#usernameErr");
    
            username.onfocus = function () {
                username.style.border = "none";
                usernameErr.innerHTML = "";
            }
    
            const password = document.querySelector("#password");
            const passwordErr = document.querySelector("#passwordErr");
    
            password.onfocus = function () {
                password.style.border = "none";
                passwordErr.innerHTML = "";
            }
    
            const connectionIdentifier = document.querySelector("#connectionIdentifier");
            const connectionIdentifierErr = document.querySelector("#connectionIdentifierErr");
    
            connectionIdentifier.onfocus = function () {
                connectionIdentifier.style.border = "none";
                connectionIdentifierErr.innerHTML = "";
            }
    
            const urlInput = document.getElementById("url");
            const secureCheck = document.getElementById("secureCheck");
    
            urlInput.addEventListener("input", () => {
                // Capella needs TLS, and a couchbases:// URL asks for it
                if (urlInput.value.endsWith(".cloud.couchbase.com") || urlInput.value.trim().toLowerCase().startsWith("couchbases://")) {
                    secureCheck.checked = true;
                }
                updateCaField();
            });

            function isCertificateAuth() {
                return document.getElementById("authCertificate").checked;
            }

            function isJwtAuth() {
                return document.getElementById("authJwt").checked;
            }

            // Certificate and OAuth login need TLS, so the secure connection box is forced on
            function updateAuthFields() {
                const useCertificate = isCertificateAuth();
                const useJwt = isJwtAuth();
                document.getElementById("certificateFields").style.display = useCertificate ? "block" : "none";
                document.getElementById("jwtFields").style.display = useJwt ? "block" : "none";
                document.getElementById("passwordFields").style.display = useCertificate || useJwt ? "none" : "block";
                if (useCertificate || useJwt) {
                    secureCheck.checked = true;
                }
                secureCheck.disabled = useCertificate || useJwt;
                updateCaField();
            }

            // The CA verifies the cluster over TLS: certificate login, or a password connection with the secure box ticked
            // TLS when the box is ticked or the URL asks for it with couchbases://, as Connect and Test Connection decide
            function usesTls() {
                return secureCheck.checked || urlInput.value.trim().toLowerCase().startsWith("couchbases://");
            }

            function updateCaField() {
                const show = isCertificateAuth() || (!isJwtAuth() && usesTls());
                document.getElementById("caFields").style.display = show ? "block" : "none";
            }
            secureCheck.addEventListener("change", updateCaField);
            updateAuthFields();

            function updateTargetField() {
                const target = document.getElementById("oauthTargetParameter").value;
                document.getElementById("oauthTargetValueRow").style.display = target ? "block" : "none";
                document.getElementById("oauthTargetValueLabel").textContent = target === "resource" ? "Resource URI" : "Audience";
            }

            function browseFile(field) {
                vscode.postMessage({ command: 'browseFile', field: field });
            }

            function getCertificateFields() {
                if (isJwtAuth()) {
                    const target = document.getElementById('oauthTargetParameter').value;
                    return {
                        authType: 'jwt',
                        caPath: document.getElementById('oauthCaPath').value.trim(),
                        oauthTokenEndpoint: document.getElementById('oauthTokenEndpoint').value.trim(),
                        oauthClientId: document.getElementById('oauthClientId').value.trim(),
                        oauthClientSecret: document.getElementById('oauthClientSecret').value,
                        oauthClientAuthMethod: document.getElementById('oauthClientAuthMethod').value,
                        oauthScope: document.getElementById('oauthScope').value.trim(),
                        oauthTargetParameter: target,
                        oauthTargetValue: target ? document.getElementById('oauthTargetValue').value.trim() : '',
                    };
                }
                const useCertificate = isCertificateAuth();
                return {
                    authType: useCertificate ? 'certificate' : 'password',
                    certificatePath: document.getElementById('certificatePath').value.trim(),
                    keyPath: document.getElementById('keyPath').value.trim(),
                    // A password connection only uses a CA over TLS
                    caPath: useCertificate || usesTls() ? document.getElementById('caPath').value.trim() : '',
                };
            }
    
            function validateRequest() {
                let url = document.getElementById('url').value;
                let username = document.getElementById('username').value;
                let password = document.getElementById('password').value;
                let identifier = document.getElementById('connectionIdentifier').value;
                let err = false;
                if (url === null || url == "") {
                    document.getElementById('url').style.border = "solid red";
                    document.getElementById('urlErr').innerHTML = 'Cluster Connection URL is required';
                    err = true;
                }
                if (isJwtAuth()) {
                    const oauth = getCertificateFields();
                    // No regex here: backslashes inside this template string would be lost
                    const endpointOk = oauth.oauthTokenEndpoint.toLowerCase().startsWith('https://') && oauth.oauthTokenEndpoint.indexOf(' ') === -1;
                    document.getElementById('oauthTokenEndpointErr').innerHTML = oauth.oauthTokenEndpoint ? (endpointOk ? '' : 'Token endpoint must be an https:// URL') : 'Token endpoint is required';
                    document.getElementById('oauthClientIdErr').innerHTML = oauth.oauthClientId ? '' : 'Client ID is required';
                    document.getElementById('oauthClientSecretErr').innerHTML = oauth.oauthClientSecret ? '' : 'Client secret is required';
                    document.getElementById('oauthTargetValueErr').innerHTML = oauth.oauthTargetParameter && !oauth.oauthTargetValue ? 'Enter the ' + oauth.oauthTargetParameter + ' value' : '';
                    if (!endpointOk || !oauth.oauthClientId || !oauth.oauthClientSecret || (oauth.oauthTargetParameter && !oauth.oauthTargetValue)) {
                        err = true;
                    }
                } else if (isCertificateAuth()) {
                    const certificate = getCertificateFields();
                    document.getElementById('certificatePathErr').innerHTML = certificate.certificatePath ? '' : 'Client certificate is required';
                    document.getElementById('keyPathErr').innerHTML = certificate.keyPath ? '' : 'Private key is required';
                    if (!certificate.certificatePath || !certificate.keyPath) {
                        err = true;
                    }
                } else {
                if (username === null || username == "") {
                    document.getElementById('username').style.border = "solid red";
                    document.getElementById('usernameErr').innerHTML = 'Username is required';
                    err = true;
                }
                if (password === null || password == "") {
                    document.getElementById('password').style.border = "solid red";
                    document.getElementById('passwordErr').innerHTML = 'Password is required';
                    err = true;
                }
                }
                if (identifier === null || identifier == "") {
                    document.getElementById('connectionIdentifier').style.border = "solid red";
                    document.getElementById('connectionIdentifierErr').innerHTML = 'Connection Identifier is required';
                    err = true;
                }
                if (err) {
                    return false
                }
                return true;
            }
            function postRequestToConnect() {
                document.getElementById("connectButton").disabled = 'true';
                document.getElementById("connectButton").style.backgroundColor = 'grey';
                let url = document.getElementById('url').value;
                let username = document.getElementById('username').value;
                let password = document.getElementById('password').value;
                let identifier = document.getElementById('connectionIdentifier').value;
                url = url.trim();
                // A couchbases:// URL means TLS even when the box is not ticked: never connect it without TLS
                const isSecure = usesTls();
                const scheme = url.toLowerCase();
                if (scheme.startsWith("couchbase://") || scheme.startsWith("couchbases://")) {
                    url = url.slice(url.indexOf('//') + 2);
                }
                vscode.postMessage({
                    command: 'submit',
                    url: url,
                    username: username,
                    password: password,
                    connectionIdentifier: identifier,
                    isSecure: isSecure,
                    ...getCertificateFields()
                })
            };
            function cancelRequest() {
                vscode.postMessage({
                    command: 'cancel'
                })
            };

            function testConnection() {
                const bucketName = document.getElementById('bucketName').value;
                const url = document.getElementById('url').value;
                const username = document.getElementById('username').value;
                const password = document.getElementById('password').value;
                const isSecure = usesTls();
                vscode.postMessage({
                    command: 'testConnection',
                    bucketName: bucketName,
                    connectionUrl: url,
                    username: username,
                    password: password,
                    isSecure: isSecure,
                    ...getCertificateFields()
                });
                // Show a loading message
                const resultsDiv = document.getElementById('testConnectionResults');
                resultsDiv.style.display = 'block';
                resultsDiv.innerHTML = 'Testing connection...';
            }

            function escapeHtml(unsafe) {
                return unsafe
                    .replace(/&/g, "&amp;")
                    .replace(/>/g, "&gt;")
                    .replace(/</g, "&lt;")
                    .replace(/"/g, "&quot;")
                    .replace(/'/g, "&#039;");
            }
            
            // Listen for messages from the extension
            window.addEventListener('message', function (event) {
                    let message = event.data;
                    switch (message.command) {
                        case 'browseFileResult':
                            document.getElementById(message.field).value = message.path;
                            break;
                        case 'enableConnect':
                            document.getElementById("connectButton").disabled = false;
                            document.getElementById("connectButton").style.backgroundColor = '';
                            break;
                        case 'testConnectionResult':
                            let resultsDiv = document.getElementById('testConnectionResults');
                            resultsDiv.style.display = 'block';

                            // Process the output
                            let lines = message.result.split('\\n');
                            let formattedResult = '';

                            lines.forEach(function (line) {
                                let escapedLine = escapeHtml(line);
                                if (line.includes('[WARN]') || line.includes('WARN')) {
                                    formattedResult += '<span class="warning">' + escapedLine + '</span><br>';
                                } else if (line.includes('[ERRO]') || line.includes('ERRO')) {
                                    formattedResult += '<span class="error">' + escapedLine + '</span><br>';
                                } else {
                                    formattedResult += escapedLine + '<br>';
                                }
                            });

                            // Set the formatted HTML
                            resultsDiv.innerHTML = formattedResult;
                            break;
                    }
                });
        </script>
    </body>
    
    </html>
     `;
};