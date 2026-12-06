# Komra System Data Collection Agent

The standalone Node.js agent collects endpoint inventory and recent operating-system warning/error events from Windows, Linux, and macOS. It submits data to Komra's authenticated agent ingestion API.

## Setup

Apply the endpoint log and endpoint log source control migrations before deploying the updated server and agent. If the remote database's migration history has not been reconciled, do not push all historical migrations; apply the required SQL deliberately after reviewing it.

1. For the legacy owner organization only, configure `KOMRA_AGENT_API_KEY` on the Komra server. For other organizations, sign in as an organization administrator and create a credential through `/api/admin/agent-credentials`. Save the returned key securely; it is shown only once.
2. Deploy `scripts/komra-agent.js` and `src/lib/logSourceCatalog.json` (keeping their relative paths) to each endpoint with Node.js installed. Update existing agents; older agents do not obey collection settings.
3. Configure the agent with its organization's credential and the server's ingestion URL:

```bash
export KOMRA_API_KEY="your-agent-api-key"
export KOMRA_API_ENDPOINT="https://your-komra-server.com/api/agent/ingest"
node scripts/komra-agent.js
```

The API endpoint defaults to `http://localhost:3000/api/agent/ingest`. For local development, start Komra first, set the server-side `KOMRA_AGENT_API_KEY` to the same value as `KOMRA_API_KEY`, then run the agent. The agent also reads and writes `~/.komra-agent.json` for persistent configuration.

Run the updated agent once to register and report its OS log status. In Dashboard Settings, enable the desired supported sources for each reporting endpoint; all sources default to disabled. Schedule the agent to run at least daily. The agent fetches its endpoint's settings before collecting OS logs and stops the run if it cannot retrieve them. Changes take effect on the next run; a run already in progress may have read events before a source was disabled. The server stores events only for sources enabled at ingestion time, including events submitted by older agents.

Collection output does not confirm ingestion; wait for the agent's success message. Each run collects up to 500 events per enabled source from the preceding 24 hours; delayed or missed runs can therefore leave gaps. macOS collection also retains at most 8 MiB of recent raw events. An old agent may still read and transmit disabled-source events even though the server will not store them, so update all deployed agents.

## OS event sources

| Operating system | Supported sources when enabled                                                | Recommendation                                                                                                                         |
| ---------------- | ---------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Windows          | System and Application event channels; warnings, errors, and critical events | Review the Windows Security channel separately; it is not collected and may require elevated privileges. |
| Linux            | systemd journal; warning priority and more severe events                     | Review access and privacy requirements for authentication logs; journal warnings may already contain authentication events.            |
| macOS            | Unified Log; errors and faults                                               | The agent uses the standard `log show` command and reports collection failures in endpoint status.                                     |

Log access depends on the account running the agent and the host's OS configuration. The audit trail shows source status, recent host events, and OS-specific recommendations only for endpoints that have reported OS log collection. Settings control collection per endpoint, not Komra application audit events. Legacy audit preferences and custom source labels are retained but no longer used by these controls.

Disabling a source does not delete previously stored events. Host events are deduplicated and expire after 90 days; expired records are pruned when an administrator opens the endpoint log view or settings. On macOS, the collector has no verified stable per-record identifier: distinct events with the same timestamp, type, and message can be merged, so these logs are not an exact event count. The agent limits each source to 500 events per run, caps individual messages at 4,000 characters, and does not separately collect Windows Security or authentication log files. Journal warnings may include authentication events. Use HTTPS for remote ingestion and protect the agent API key like any other credential.

## Other collected data

- Hostname, IP addresses, OS and version, architecture, CPU, memory, and disk metrics
- Network interfaces and running services
- Installed package names, versions, package type, vendor, and installation date where available

The inventory is used by Komra's endpoint and vulnerability views. Agent activity is logged locally to `~/.komra-agent.log`.

## Troubleshooting

- **Unauthorized response:** Confirm `KOMRA_API_KEY` is an active credential for the intended organization. The server's `KOMRA_AGENT_API_KEY` is valid only for the legacy owner organization.
- **No events reported:** Check the endpoint's OS-specific collection status in the audit trail and verify that `journalctl`, PowerShell event log access, or `/usr/bin/log` is available.
- **Linux permission status:** Run the agent as an account permitted to read the system journal. Do not grant broader privileges than needed.
- **Network errors:** Verify the configured `KOMRA_API_ENDPOINT`, TLS certificate, firewall, and server availability.
