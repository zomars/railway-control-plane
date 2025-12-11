# Railway Control Plane

A production-grade control plane for managing Railway services with Docker container deployment and lifecycle management.

## Features

- **Service Discovery**: Auto-sync all services from your Railway project
- **Docker Deployment**: Deploy services from Docker container images
- **Lifecycle Management**: Start and stop services on-demand
- **FSM-Based Orchestration**: Strict state transitions (STOPPED → BOOTING → ACTIVE)
- **Suicide Prevention**: Multi-layer protection against stopping the control plane itself
- **Webhook Integration**: Real-time status updates from Railway deployments
- **Type-Safe API**: tRPC with end-to-end TypeScript safety
- **Optimistic Locking**: Prevent concurrent modifications

## Tech Stack

- **Framework**: Next.js 16 with App Router
- **API**: tRPC for type-safe procedures
- **State**: TanStack Query for client-side caching
- **Railway**: GraphQL API integration
- **Caching**: In-memory cache for performance (stateless architecture)

## Setup

1. Install dependencies:
```bash
npm install
```

2. Set up environment variables:
```bash
cp .env.example .env
```

Fill in your Railway credentials.

3. Run development server:
```bash
npm run dev
```

4. Services are automatically discovered from Railway:
The app queries Railway API on startup and displays all services in your project.

## Environment Variables

- `RAILWAY_API_TOKEN`: Your Railway API token (from Project Settings)
- `RAILWAY_PROJECT_ID`: Your Railway project ID
- `RAILWAY_ENVIRONMENT_ID`: (Optional) Target environment ID, defaults to "local-env"
- `RAILWAY_PROTECTED_SERVICE_IDS`: Comma-separated list of service IDs to protect from stop/delete operations (for suicide prevention)
- `RAILWAY_SERVICE_ID`: This control plane's service ID (for backward compatibility, also included in protected list)
- `RAILWAY_WEBHOOK_SECRET`: (Optional) Secret for webhook signature verification

## Architecture

### Stateless Design

The control plane is **stateless** - it does not use a database. Railway API is the single source of truth for all service information. Services are discovered and managed directly through Railway's GraphQL API.

### Finite State Machine

```
STOPPED → BOOTING → ACTIVE
   ↑         ↓        ↓
   └────── ERROR ←────┘
            ↓
         STOPPED
```

### Docker Container Deployment

Services are deployed from Docker container images:
- Create service shell in Railway
- Connect Docker image source (supports public and private registries)
- Set environment variables
- Deploy container instance

### Suicide Prevention

The control plane checks protected service IDs before any stop or delete operation to prevent accidentally shutting down critical services. Protected services are defined via the `RAILWAY_PROTECTED_SERVICE_IDS` environment variable (comma-separated list) or `RAILWAY_SERVICE_ID` (for backward compatibility). Any service ID in the protected list will be prevented from being stopped, having deployments removed, or being deleted.

## API Reference

### tRPC Procedures

- `services.list` - List all services from Railway project
- `services.create` - Create a new service with Docker image
- `services.start` - Start a service (deploy container)
- `services.stop` - Stop a service (remove deployment)
- `services.remove` - Remove active deployment (keeps service shell)
- `services.delete` - Delete service entirely from Railway

### Webhooks

Configure Railway webhooks to point to `/api/webhooks/railway` for real-time state updates.
