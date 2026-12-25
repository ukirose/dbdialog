# Security

Report a vulnerability in private, not in an issue:
[open a report](https://github.com/ukirose/dbdialog/security/advisories/new).
Say which version you used, what an attacker needs, and how to see it happen.

Fixes go into the latest version published to npm. Older ones get none.

DBdialog has no sign-in. It listens on `127.0.0.1` unless you give `--host`, and
then anyone who can reach that address may be able to read and change the schema.
