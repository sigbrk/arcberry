# Security policy

Arcbery is an unsigned development extension. Test the current version in a dedicated Firefox profile, keep backups, and upgrade by reloading rather than removing the add-on.

## Reporting vulnerabilities

Use [the repository's Security page](https://github.com/KRIEGER-04/arcberry/security) and private vulnerability reporting if enabled. If it is not available, contact the repository owner privately rather than posting an exploit, credentials or real browsing data in a public issue.

Include the extension version, Firefox version, OS, minimal reproduction and affected security boundary. Redact real URLs, account identifiers, cookies, sessions and backup contents.

## Known boundaries

Container enforcement corrects eligible native tabs after creation; it cannot prevent all initial requests in an incorrectly assigned container. Separate Firefox profiles provide a stronger isolation boundary. Native session and portable URL-based restoration are different; portable backups are unencrypted and do not include cookies or complete history. Recovery records help reconcile interrupted operations but do not make Firefox API mutations atomic.

The current development release is the maintained standalone preview. Inherited upstream code and release tooling are retained for reference, not advertised as supported Arcbery distributions.
