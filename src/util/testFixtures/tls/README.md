Test-only TLS files for clusterCertificate.test.ts. Not secrets; never trusted outside the unit tests.

- test-ca.pem: the CA that signed server.pem (its key was deleted after signing)
- server.pem / server.key: a server certificate for IP 127.0.0.1
- other-ca.pem: an unrelated CA, to test a wrong CA (its key was deleted)
- client.pem / client.key: a client certificate (signed by a throwaway CA whose files were deleted)
