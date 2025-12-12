# Railway Control Plane

A control plane for managing Railway services with Docker container deployment and lifecycle management.

## Features

- **Service Discovery**: Auto-sync all services from your Railway project
- **Docker Deployment**: Deploy services from Docker container images
- **Lifecycle Management**: Start and stop services on-demand
- **State Mapping**: Maps Railway deployment statuses to simplified states (STOPPED, BOOTING, ACTIVE, ERROR, etc.)
- **Suicide Prevention**: Multi-layer protection against stopping the control plane itself
- **Type-Safe API**: tRPC with end-to-end TypeScript safety
- **Operation Locks**: Prevents concurrent operations on the same service

## Tech Stack

- **Framework**: Next.js 16 with App Router
- **API**: tRPC for type-safe procedures
- **State**: TanStack Query for client-side caching
- **Railway**: GraphQL API integration
- **Architecture**: Stateless design - Railway API is the single source of truth

## Setup

1. Install dependencies:

```bash
pnpm install
```

2. Set up environment variables:

```bash
cp .env.example .env
```

Fill in your Railway credentials.

3. Run development server:

```bash
pnpm run dev
```

4. Services are automatically discovered from Railway:
   The app queries Railway API on startup and displays all services in your project.

## Environment Variables

- `RAILWAY_API_TOKEN`: Your Railway API token (from Project Settings)
- `RAILWAY_PROJECT_ID`: Your Railway project ID
- `RAILWAY_ENVIRONMENT_ID`: (Optional) Target environment ID, defaults to "local-env"
- `RAILWAY_PROTECTED_SERVICE_IDS`: Comma-separated list of service IDs to protect from stop/delete operations (for suicide prevention)
- `CONTROL_PLANE_PASSWORD`: Password required for authentication/login
- `DOCKER_HUB_USERNAME`: (Optional) Docker Hub username for authenticated API requests
- `DOCKER_HUB_TOKEN`: (Optional) Docker Hub Personal Access Token (PAT) for authenticated API requests

**Note**: Docker Hub credentials are optional. If not provided, the system will attempt to validate images without authentication. Providing credentials increases rate limits and allows checking private images.

## Architecture

### Stateless Design

The control plane is **stateless** - it does not use a database. Railway API is the single source of truth for all service information. Services are discovered and managed directly through Railway's GraphQL API.

### State Mapping

Service states are derived from Railway deployment statuses, not enforced by the control plane. The system maps Railway's deployment status to simplified states:

- **STOPPED**: No active deployment or deployment status is `REMOVED`
- **BOOTING**: Deployment status is `BUILDING`, `DEPLOYING`, or `INITIALIZING`
- **ACTIVE**: Deployment status is `SUCCESS`
- **ERROR**: Deployment status is `FAILED` or `CRASHED`
- **COMPLETED**: Deployment status is `COMPLETED` or `FINISHED` (for jobs)

States are read directly from Railway API responses and displayed as-is.

### Docker Container Deployment

Services are deployed from Docker container images:

- Create service shell in Railway
- Connect Docker image source (supports public and private registries)
- Set environment variables
- Deploy container instance

### Suicide Prevention

The control plane checks protected service IDs before any stop or delete operation to prevent accidentally shutting down critical services. Protected services are defined via the `RAILWAY_PROTECTED_SERVICE_IDS` environment variable (comma-separated list). Any service ID in the protected list will be prevented from being stopped, having deployments removed, or being deleted.

## API Reference

### tRPC Procedures

- `services.list` - List all services from Railway project
- `services.create` - Create a new service with Docker image
- `services.start` - Start a service (deploy container)
- `services.stop` - Stop a service (remove deployment, works for both ACTIVE and BOOTING states)
- `services.delete` - Delete service entirely from Railway
