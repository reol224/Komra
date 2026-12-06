# Komra

Komra is a Next.js security dashboard backed by Supabase. It includes role-specific
administration, analyst, and viewer interfaces; endpoint and package inventory;
audit and investigation views; and integrations for agent ingestion, billing,
email, and notifications.

Some security and operations features are still prototypes. See
[Current scope and limitations](#current-scope-and-limitations) before using
their results for production decisions.

## Features

- **Cross-Platform System Data Collection** - Automated agents for Windows, Linux, and macOS
- **OSV-Backed Vulnerability Matching** - Match installed package versions against live OSV advisories, with NVD details for CVE records
- **Comprehensive Endpoint Inventory** - Complete visibility into monitored systems
- **Intelligent Triage Interface** - Priority-based vulnerability management
- **Advanced Search & Investigation** - Unified search across audit logs and vulnerabilities
- **Risk Assessment & Reporting** - Visual dashboards and exportable security reports

## Prerequisites

- Node.js 22.x
- npm or pnpm
- Supabase account

## Getting Started

### 1. Clone the Repository

```bash
git clone <repository-url>
cd komra
```

### 2. Install Dependencies

```bash
npm install
```

### 3. Set Up Environment Variables

Create a `.env.local` file in the root directory:

```env
NEXT_PUBLIC_SUPABASE_URL=your_supabase_url
NEXT_PUBLIC_SUPABASE_ANON_KEY=your_supabase_anon_key
SUPABASE_SERVICE_KEY=your_supabase_service_key
SUPABASE_PROJECT_ID=your_project_id
```

### 4. Set Up Database

Run the Supabase migrations to create the required database schema on a new,
empty database. For an existing database, first back it up and reconcile its
schema and migration history: older migrations contain demo data and password
updates and must not be blindly replayed against existing accounts.

```bash
# Ensure you have Supabase CLI installed
npm install -g supabase

# Link to your Supabase project
supabase link --project-ref your_project_ref

# Run migrations
supabase db push
```

New-account setup is temporarily unavailable while its authorization is being
secured. Direct client writes to user profiles are also disabled; user
management requires a secure server-side replacement. Demo accounts do not use
MFA and use a separate organization with no access to customer data. Enable
demo access only after applying and verifying the organization isolation migration.

Deploy the authenticated MFA migration together with the matching application,
after enabling TOTP enrollment and verification in Supabase Auth. Real admins
and analysts must enroll and complete an authenticator challenge; viewers may
defer enrollment, but must complete a challenge once enrolled. Database policies
and organization APIs require the appropriate Supabase Auth assurance level;
the legacy profile flag alone is not proof of MFA. Only TOTP factors are
supported by the sign-in screen. Supabase Auth factor recovery requires an
operator; Komra does not provide backup codes.
Checkout and automatic checkout provisioning are
paused until customer isolation is implemented.
Direct global permission editing is also unavailable until an authorized,
organization-scoped replacement is implemented.
The legacy-data owner designation identifies a verified Auth account. The
organization isolation migration assigns existing application records to a
legacy organization and places the built-in demo accounts in a separate demo
organization. Apply the migration and deploy the matching application together;
back up and verify the database first. The designated Auth account cannot be
deleted until an operator removes or changes the designation.

When a verified owner's email matches a different existing legacy profile, the
operator must verify the identity independently and explicitly approve the link
before designating that owner. From a trusted database session, call
`public.approve_legacy_owner_profile(auth_user_id, profile_id)` with the
verified UUIDs. The profile must belong to the legacy organization and must
not already be linked to another Auth account. The profile UUID is preserved;
email alone never approves a link. Transferring or deleting the designation
revokes the previous owner's legacy membership and administrator role.

Before a new isolation cutover, historical references from legacy triage actions
and remediation plans to demo profiles are cleared and preserved for operators.
References cannot be added back during the cutover. The original references are
then moved to the operator-only `reconciled_legacy_user_references` table. An
additional post-isolation reconciliation handles existing installations; any
other cross-organization references stop it for manual investigation. Keep the
app offline until the entire migration sequence completes.

The pre-cutover migration was added after the original isolation migration was
released. Existing installations must back up and verify their database, then
include out-of-order migrations when deploying this sequence
(`supabase db push --include-all`). Do not blindly replay unrelated historical
migrations on an existing database.

The existing `KOMRA_AGENT_API_KEY` is bound to the legacy organization after
the isolation migration. Organization administrators can create and revoke
separate agent credentials through `/api/admin/agent-credentials`; a new key
is returned only once. Existing push subscriptions are deactivated during the
migration and must be subscribed again. The push-ownership migration deactivates
any remaining duplicate active endpoints. Deploy it together with the matching
application, then use **Re-enable for this account** in notification settings
after signing in. User and session management remain
read-only until secure organization-scoped mutation workflows are implemented;
the legacy session-management list does not track new sign-ins.

Password sign-in uses the application server so rejected credentials can be
audited. The server attributes a failure only when it can resolve a unique
organization; the attempted email remains an unverified claim. Other failures
are stored in the operator-only `operator_authentication_failures` table.
Deploy the failed-sign-in migration with the corresponding application code.
Supabase Auth's upstream rate limits apply to these server-originated requests;
configure appropriate application and proxy rate limits before public use.

### 5. Run Development Server

```bash
npm run dev
```

Open [http://localhost:3000](http://localhost:3000) in your browser.

### Vulnerability data sources

Apply the Supabase migrations with `supabase db push` before storing OSV scan
results. Scans run when endpoint inventory is ingested and currently support
npm, PyPI, and Debian/Ubuntu packages; other package types are reported as
unsupported and are not matched. CVE details are fetched from NVD when a
finding is opened. You may set `NVD_API_KEY` in the server environment to use
your NVD API key; do not expose it through a `NEXT_PUBLIC_` variable.

The demo sign-in and analyst assignment APIs also require the authorization
migration to be applied. Keep `SUPABASE_SERVICE_KEY` server-side; it must not
be exposed through a `NEXT_PUBLIC_` variable.

The CVE details API uses a shared database-backed NVD request limit. Apply the
rate-limit migration before deploying it; the endpoint allows up to 4 requests
per 30 seconds without `NVD_API_KEY` and 40 per 30 seconds with the key.

## Available Scripts

- `npm run dev` - Start development server
- `npm run build` - Build for production
- `npm run start` - Run production build
- `npm run lint` - Run ESLint

## Project Structure

```bash
komra/
├── src/
│   ├── app/              # Next.js app router pages
│   ├── components/       # React components
│   │   ├── auth/        # Authentication components
│   │   ├── dashboard/   # Dashboard components
│   │   └── ui/          # Reusable UI components (shadcn)
│   ├── contexts/        # React contexts
│   ├── hooks/           # Custom React hooks
│   ├── lib/             # Utility libraries and services
│   └── types/           # TypeScript type definitions
├── supabase/
│   └── migrations/      # Database migrations
├── scripts/
│   └── komra-agent.js   # System data collection agent
└── public/              # Static assets
```

## Using the Komra Agent

The standalone agent collects inventory from the machine where it runs and
sends it to the local Komra app. Configure `KOMRA_AGENT_API_KEY` and
`KOMRA_API_KEY` in `.env.local` with the same secret value; never commit or
share the key.

Start the app in one terminal:

```bash
cd /path/to/Komra
npm run dev
```

In a second terminal, load the local settings and run the agent:

```bash
cd /path/to/Komra
set -a
. ./.env.local
set +a
node scripts/komra-agent.js
```

The agent defaults to `http://localhost:3000/api/agent/ingest`. If the
development server starts on another port, set `KOMRA_API_ENDPOINT` to that
local URL before running the agent. Each run scans and submits the current
machine's inventory and current CPU, memory, disk, and running-service report
once; it does not continuously run in the background. The System Health
dashboard uses agent reports from the last five minutes for resource averages.
Run the updated agent again on existing endpoints to start sending resource
telemetry; older reports still show inventory and the services they reported.

## Role-Based Access

Komra supports three user roles:

- **Admin** - Full system access, user management, configuration
- **Analyst** - Vulnerability triage, investigation, reporting
- **Viewer** - Read-only access to dashboards and reports

## Development Guidelines

### Conventional Commits

All commit messages must follow [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/):

```bash
feat: add new feature
fix: bug fix
docs: documentation changes
style: formatting changes
refactor: code refactoring
test: adding tests
chore: maintenance tasks
```

### Code Quality

- Run linters before committing: `npm run lint`
- Ensure all TypeScript types are properly defined
- Write tests for new features
- Update documentation as needed

### Pull Requests

- Create a PR for all changes
- Request code review from team members
- Ensure CI/CD checks pass
- Address all review comments

## Testing

### Unit & Integration Tests (Vitest)

```bash
# Run tests in watch mode
npm test

# Run tests with UI
npm run test:ui

# Run tests with coverage
npm run test:coverage
```

### E2E Tests (Playwright)

```bash
# Run E2E tests
npm run test:e2e

# Run E2E tests with UI
npm run test:e2e:ui

# Install Playwright browsers (first time only)
npx playwright install
```

## Main dependencies

Versions below are resolved by the current `package-lock.json`; `npm ci` uses
those locked versions. Most dependencies in `package.json` use semver ranges,
while the Supabase SDK entries currently use `"latest"`, so use the lockfile
for reproducible installs.

| Package | Locked version |
| --- | --- |
| Next.js | 16.4.4 |
| React / React DOM | 18.3.1 |
| TypeScript | 5.9.2 |
| Tailwind CSS | 3.4.17 |
| Supabase JS | 2.57.4 |
| Supabase SSR | 0.7.0 |
| Stripe | 17.7.0 |
| Resend | 6.37.0 |
| Vitest | 4.1.11 |
| Playwright | 1.56.1 |

Other dependencies and declared version ranges are listed in
[package.json](./package.json).

## Repository layout

```text
src/
  app/                 Next.js pages and API routes
  components/          Auth, dashboard, setup, and shared UI
  contexts/            Authentication and notification contexts
  hooks/               Shared React hooks
  lib/                 Supabase and application services
  types/               TypeScript types
scripts/
  komra-agent.js       Standalone endpoint data collector
supabase/
  migrations/          Database migrations
tests/
  unit/                Unit tests
  integration/         Component and service integration tests
  e2e/                 Playwright browser tests
docs/                  Feature and testing notes
```

## Further reading

- [System data collection notes](./docs/SYSTEM_DATA_COLLECTION.md)
- [Email integration testing notes](./docs/EMAIL_TESTING.md)

No license file is currently included in the repository.
