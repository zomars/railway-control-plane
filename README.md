# Railway Control Plane

A production-grade control plane for managing Railway services with finite state machine orchestration.

## Features

- **Service Discovery**: Auto-sync all services from your Railway project
- **FSM-Based Orchestration**: Strict state transitions (STOPPED → BOOTING → ACTIVE)
- **Suicide Prevention**: Multi-layer protection against stopping the control plane itself
- **Webhook Integration**: Real-time status updates from Railway deployments
- **Type-Safe API**: tRPC with end-to-end TypeScript safety
- **Optimistic Locking**: Prevent concurrent modifications

## Tech Stack

- **Framework**: Next.js 16 with App Router
- **Database**: PostgreSQL with Prisma ORM
- **API**: tRPC for type-safe procedures
- **State**: TanStack Query for client-side caching
- **Railway**: GraphQL API integration

## Setup

1. Install dependencies:
\`\`\`bash
npm install
\`\`\`

2. Set up environment variables:
\`\`\`bash
cp .env.example .env
\`\`\`

Fill in your Railway credentials.

3. Initialize database:
\`\`\`bash
npx prisma migrate dev --name init
\`\`\`

4. Run development server:
\`\`\`bash
npm run dev
\`\`\`

5. Sync services from Railway:
Click the "Sync Services" button in the UI.

## Environment Variables

- `DATABASE_URL`: PostgreSQL connection string
- `RAILWAY_API_TOKEN`: Your Railway API token (from Project Settings)
- `RAILWAY_PROJECT_ID`: Your Railway project ID
- `RAILWAY_SERVICE_ID`: This control plane's service ID (for suicide prevention)
- `RAILWAY_WEBHOOK_SECRET`: (Optional) Secret for webhook signature verification

## Architecture

### Finite State Machine

\`\`\`
STOPPED → BOOTING → ACTIVE
   ↑         ↓        ↓
   └────── ERROR ←────┘
            ↓
         STOPPING
            ↓
         STOPPED
\`\`\`

### Suicide Prevention

The control plane checks `RAILWAY_SERVICE_ID` before any stop operation to prevent accidentally shutting down the management system itself.

## API Reference

### tRPC Procedures

- `services.list` - List all tracked services
- `services.sync` - Sync services from Railway
- `services.start` - Start a service (FSM: STOPPED → BOOTING)
- `services.stop` - Stop a service (FSM: ACTIVE → STOPPING)

### Webhooks

Configure Railway webhooks to point to `/api/webhooks/railway` for real-time state updates.
