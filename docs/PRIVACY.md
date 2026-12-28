# Privacy and security

## Your data

- Everything is stored in one folder in your user profile. **Settings → Open data folder** shows it, and uninstalling Plumb leaves it in place.
- The AI features send table and column names, column statistics, small samples and query results to the AI service you choose. If that is a model on your own computer, they stay there. Personal data in them is masked first, as described below.
- API keys and the Kafka password are encrypted with your operating system's own secure storage. No screen can read them back. A key is only ever sent to the service it was entered for: if you change that service's address, Plumb forgets the key.
- Plumb refuses unencrypted `http://` addresses for AI services outside your own network.
- Conversations with OpenAI are sent with storage turned off. Each online service has its own rules on what it keeps, so check them.
- Database connection strings are used for one import and never saved.
- A Slack or Discord webhook address, if you add one, is saved as plain text in the data folder.
- Plumb has no accounts, analytics or tracking.

## How personal data is masked

Before anything reaches the AI, Plumb replaces personal values with tokens such as `email_3fa91c` or `name_8b21d0`. A value always gets the same token, so the AI can still group, count and filter by it, but it never sees the value itself.

- **Which columns.** A column counts as personal when its name says so (email, phone, name, address, postcode, card or account number, government ID, IP address, date of birth) or when most sampled values look like emails, phone numbers, card numbers that pass the card check digit, US social security numbers, IP addresses, or many distinct person names. The Columns tab on each table shows what was detected, and you can switch any column to masked or sent as is.
- **Values in any column.** Text sent to the AI is also scanned for emails, phone numbers, card numbers, social security numbers and IP addresses, wherever they appear.
- **Renamed columns.** If a query renames a personal column (`SELECT full_name AS who`), the values that come back are checked against your personal columns and masked anyway.
- **Summaries.** The AI never sees the most common values, ranges or examples of a personal column.
- **What you type.** Emails and phone numbers in your messages are masked, as are names that match a personal column.
- **Swapping back.** When the AI writes SQL with a token, the real value is put back on your machine before the query runs, and tokens in the AI's answers are shown to you as the real values.
- **Errors.** A database error that quotes a personal value is masked before the AI sees it.

Tokens come from a keyed hash. The key is created once in `privacy.key` in the data folder and never leaves this machine, so a token can't be turned back into a value without it. Token-to-value pairs are saved with each chat, on this machine only.

**Limits.** Masking is automatic, so treat it as a strong safety net, not a guarantee. Free text such as a notes column can hold a name that matches no pattern and no personal column; mark such columns as masked yourself. Over-masking can happen too: a column named `name` is masked in every table, including product names. Use **Send as is** where that's safe.

## How the app is locked down

- **No local website.** The screens talk to the engine over a private pipe with a secret made fresh on each launch, so no browser or other computer can reach the app.
- **One optional port.** Port 4780 opens only while you have an HTTP stream. It accepts stream data and nothing else, and every request needs that stream's token. It listens to this computer only, unless you allow others in Settings. That traffic isn't encrypted, so allow it only on a network you trust.
- **Limited screens.** They run sandboxed, can't open files by path, and can't contact any website.
- **Limited SQL.** SQL written by the AI must be a single `SELECT`. It can't change data, read files or use the network, and it stops after 30 seconds.
- **Untrusted data.** Table contents are never treated as instructions, chat shows no images, and CSV exports neutralize spreadsheet formulas.

Anyone who can sign in to your computer account can open Plumb. To report a vulnerability, see [SECURITY.md](../SECURITY.md). [ARCHITECTURE.md](ARCHITECTURE.md) explains how these protections work.
