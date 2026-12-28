# Guide

What each part of Plumb does, and its limits.

## Connect

Drop any number of CSV, TSV, Excel (every sheet becomes a table), JSON or SQLite files. CSV, TSV and JSON Lines files can be up to 20 GB; the rest up to 200 MB each.

Files are read where they are and never changed. CSV, TSV and JSON Lines files over 50 MB are loaded by DuckDB's own reader instead of being held in memory. The first 50,000 rows decide each column's type, and the same cleaning rules then run as SQL over the whole file. A later value that doesn't fit its column is blanked and counted in the cleaning report. JSON Lines files are converted to CSV on the way in. Excel and plain JSON files can't be read in pieces, so save big ones as CSV. Importing never involves the AI, so file size doesn't affect your AI bill.

Or import from PostgreSQL, MySQL, a file URL, a JSON API, or a Google Sheet shared by link. Database imports are snapshots of up to 500,000 rows per table, taken in a read-only session.

## Clean

Runs automatically on import, and every change is reported:

- Finds the header row under report titles, and removes blank rows, repeated headers and "Total" rows
- Reads mixed date formats, including day/month order, and warns when the order can't be proven
- Reads `$1,234.50`, `(1,200)`, `1.234,50`, `45%` and `1.5k` as numbers
- Keeps ZIP codes and other leading-zero identifiers as text
- Merges spelling variants like `USA`, `usa` and `U.S.A`, and removes exact duplicates
- Handles UTF-8, UTF-16 and Windows-1252 files

Judgment calls, like filling missing values or removing outliers, are only suggested. **Review with AI** also looks for problems rules can't see, such as a misspelled city. Nothing changes until you press Apply, and every applied step can be undone.

## Choosing an AI

In **Settings → AI**, pick a service, enter its key or address, and press **Save and test**. The test lists the service's models and never runs one, so it costs nothing. Leave the model empty the first time to see what's available. Plumb remembers a key and model for each service.

- **Tools.** Chat needs a model that can use tools. OpenRouter's list shows only those, and Plumb checks Ollama models for you.
- **Ollama.** Get a model first, for example `ollama pull llama3.2`. Plumb asks Ollama for a context of 16,000 tokens or more, which takes extra memory.
- **LM Studio and other local servers.** Set the context length to at least 16,000 yourself. With less, the model loses part of its instructions and gives poor answers.
- **ChatGPT.** An OpenAI API key is billed separately from a ChatGPT subscription.
- **Switching.** You can change model partway through a chat. The new one sees what was said and the results so far.

## Chat

The AI writes SQL against your tables, charts the results, and can run forecasts and train models. Every chart has a data table view and a CSV download, and can be pinned to a dashboard.

## Dashboards

The AI designs KPIs and charts from your data, runs every query, repairs any that fail, then writes insights from the actual results. Dashboards re-query on each load.

## Timeline

Log what happened and when, such as a promotion, outage or release, and it appears on charts across the app. Plumb also finds unusual days by itself, allowing for trend and weekday or seasonal patterns. Select a day to see which segments account for the change, or press **Measure** on an event to compare the periods before and after it. That result is checked against how often ordinary dates show a change that large, so normal seasonality isn't reported as an effect. Chat can do all of this too, for example "what happened on March 12?".

## Streams

Send live data from your pipelines. Each stream gets its own address and token, with setup snippets for curl, Python, Airflow, Spark, Kafka Connect, Vector, dbt Cloud and Fivetran. Plumb can also read a Kafka topic directly. Rows land in a table, new fields become new columns, and open dashboards update by themselves. Pipeline events, such as a failed dbt or Airflow run, can land on the Timeline instead.

## Metrics

Define a number once, such as net revenue as `SUM(revenue) FILTER (WHERE NOT returned)`, and the AI, dashboards, forecasts, the Timeline and alerts all use that definition. A metric must work out to one number for the whole table, and it runs through the same read-only checks as any other query. The AI can suggest metrics, and each suggestion runs against your data before you see it. Plumb also finds links between tables, such as `orders.customer_id` to `customers.customer_id`, and shows how many rows have no match. The AI joins tables only along these links, so you can ask for net revenue by plan, a column of the customers table.

## Alerts

Get told when a metric drops or rises by a percentage, passes a limit, or has an unusual period, when a table stops receiving data, or when an incident is logged. Rules are checked whenever data arrives and on a timer, while Plumb is running. Unfinished periods are ignored, so today's half-day never looks like a crash, and daily numbers are compared with the same weekday a week earlier. Each problem is reported once, again only if a new period breaks the rule, and once more when it clears. Alerts appear in the app and as desktop notifications, and can also go to Slack, Discord or any webhook. Those messages contain metric names, numbers and dates only, never rows of data.

## Predict

Forecasts compare several methods by backtest on your own data and report accuracy against a simple baseline. Outcome models are random forests evaluated on held-out rows, with what-if scoring. All of this math runs locally, so the accuracy figures come from your data, not from the language model.

## Good to know

- Streams and alerts work only while Plumb is running. **Settings → Keep running when the window is closed** leaves it in the system tray.
- HTTP streams reply after the rows are saved, so a sender that gets an error can safely retry. Each request can carry up to 100,000 records or 50 MB.
- Kafka offsets are committed after the rows are saved. A crash can redeliver messages, so set a unique ID field to skip repeats. Messages must be JSON; Avro and Protobuf aren't supported.
- Excel, JSON and SQLite files are read into memory, so big ones need a matching amount of RAM. Save them as CSV instead.
- A stream's first batch sets its column types. A later value that doesn't fit is blanked and counted on the Streams page.
- Model training uses up to 20,000 sampled rows and doesn't use date columns.
- Unusual-period detection needs at least 14 periods of history. A short incident in a low-volume group can be missed, but you can look up any date yourself.
- The AI can't reason about what a masked value means. For example, it can't tell which customers share a surname.
