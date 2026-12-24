// The certificate for connections by typed name (sikhitothemax.org/sync → "k7p2").
// The same in every desktop, so a phone that only knows the name can still check
// it is talking to an STTM desktop. It is public (anyone can read it here), so it
// does not stop a device on the same Wi-Fi pretending to be the desktop: QR codes
// and links use each desktop's own certificate for that. The controller PIN still
// protects every command.
export const NAME_CERTIFICATE = {
  certPem:
    '-----BEGIN CERTIFICATE-----\nMIIBJDCByqADAgECAggDFTHfRO5ynjAKBggqhkjOPQQDAjAXMRUwEwYDVQQDDAxz\ndHRtLWRlc2t0b3AwIBcNMjYxMjE0MTAzNjE4WhgPMjA1NjEyMTQxMDM2MThaMBcx\nFTATBgNVBAMMDHN0dG0tZGVza3RvcDBZMBMGByqGSM49AgEGCCqGSM49AwEHA0IA\nBNMi2FhR/uwLtTKGt3GZHm2Lqy45NzMnwSIbLhUZpQ278BUNWjHGTI+uf/GoTGOS\nri/AZaBDj0+8fRrkIX3nzY8wCgYIKoZIzj0EAwIDSQAwRgIhAIsDTmWQHtgqD6P1\nP+MhNOlsD4cppbi3FXXZxSOnkkjwAiEAsAmC+UsHxj1g4zMkqMkd0MsXNYFLrIPq\n3nN2sghx6HE=\n-----END CERTIFICATE-----\n',
  keyPem:
    '-----BEGIN PRIVATE KEY-----\nMIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgvCnklRBqpunDYGjp\n2MCmfg4zDBqZYdzrTRmg2TPZIGShRANCAATTIthYUf7sC7UyhrdxmR5ti6suOTcz\nJ8EiGy4VGaUNu/AVDVoxxkyPrn/xqExjkq4vwGWgQ49PvH0a5CF9582P\n-----END PRIVATE KEY-----\n',
};

export const NAME_FINGERPRINT = '233E62F4B2122C2482E1851D605BC6C4366209C441A2E30EC61F955EA8766777';
