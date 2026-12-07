# Security policy

## Reporting a vulnerability

Please **do not open a public issue** for security problems.

Report them privately through GitHub instead: on the repository page, open the **Security** tab and choose **Report a vulnerability**. Describe what you found, how to reproduce it and which version or commit you tested.

You will get an answer as soon as possible. Once a fix is available, the issue will be disclosed together with the fix.

## Supported versions

Elysium CMS is in beta. Security fixes go into the latest release only – please always run the latest version (one click under **Settings → Update**, or `docker compose pull && docker compose up -d`).

## Scope

Elysium CMS runs extensions with full rights on the server, and the preview trusts the frontends you configure. Problems that require installing a malicious extension or configuring a malicious frontend are out of scope. Everything else – authentication, permissions, page areas, the delivery and admin APIs, uploads, the installer – is in scope.
