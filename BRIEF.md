# Architectural Specification: The Railway Control Plane (RCP)

## 1. Executive Summary & Context

- **Role**: You are building a "Control Plane" application hosted directly on Railway.app.
- **Objective**: Manage the lifecycle of other Railway services ("Workers") within the same project to implement an "On-Demand" infrastructure model.
- **Core Mechanism**: The App acts as the Source of Truth for infrastructure. It:
    - Provisions services from Docker Images (Service Factory).
    - Starts services via GraphQL (Trigger Deploy).
    - Stops services via GraphQL (Remove Deployment / Scale to Zero).
    - Monitors status via Webhooks.
- **Hard Constraint**: The Control Plane is a persistent service. It must manage ephemeral workers without ever accidentally killing itself ("Suicide Prevention").

## 2. Recommended Tech Stack

- **Framework**: Next.js (App Router)
- **Language**: TypeScript (Strict)
- **Communication**: tRPC (End-to-end type safety between Dashboard and Backend)
- **State Management**: TanStack Query (React Query)
- **API Client**: `graphql-request` (interacting with `https://backboard.railway.app/graphql/v2`)
- **Caching**: In-memory cache for performance optimization (not persistence)

## 3. Data Architecture: Stateless Control Plane

The Control Plane is **stateless** - it does not maintain a persistent database. **Railway API is the single source of truth** for all service information.

### Service Discovery

- Services are discovered by querying Railway's GraphQL API (`syncAllServices()`)
- Service metadata (name, image, environment variables, deployment status) is fetched directly from Railway
- No local database synchronization required - Railway API provides real-time state

### Caching Strategy

- **In-memory cache** (`lib/railway/cache.ts`) is used for performance optimization
- Cache TTL: 5-10 seconds for service lists and details
- Cache invalidation on mutations (create, start, stop, delete)
- Cache is ephemeral and does not persist across restarts

### Service State Tracking

Service states are derived from Railway deployment status:
- **STOPPED**: No active deployment or deployment status is `REMOVED`
- **BOOTING**: Deployment status is `BUILDING` or `DEPLOYING`
- **ACTIVE**: Deployment status is `SUCCESS`
- **ERROR**: Deployment status is `FAILED` or `CRASHED`
- **COMPLETED**: Deployment status is `COMPLETED` or `FINISHED` (for jobs)

## 4. The Finite State Machine (FSM)

The backend enforces state transitions based on Railway API responses and webhook events. States are derived from Railway deployment status, not stored in a database.

| From | To | Trigger | Logic |
| :--- | :--- | :--- | :--- |
| **STOPPED** | **BOOTING** | User Action (Start) | 1. Check if service exists in Railway.<br>2. If not, call `serviceCreate` to create service shell.<br>3. Call `connectImageSource` to attach Docker image.<br>4. Call `serviceInstanceDeploy` to trigger deployment. |
| **BOOTING** | **ACTIVE** | Webhook | Received `SUCCESS` status from Railway deployment webhook. |
| **BOOTING** | **ERROR** | Webhook | Received `FAILED` or `CRASHED` status from Railway. |
| **ACTIVE** | **STOPPED** | User Action (Stop) | Call `deploymentRemove` to remove active deployment. |
| **ACTIVE** | **COMPLETED** | Webhook | (Job Mode) Service exited with Code 0, status `COMPLETED`. |
| **COMPLETED** | **STOPPED** | System Auto | (Job Mode) Cleanup. Call `deploymentRemove`. |

## 5. Implementation Specifications

### A. The Service Manager (GraphQL Wrapper)

The `RailwayServiceManager` class handles all Railway API interactions.

1.  **Docker Container Deployment (`createService` + `connectImageSource`)**
    -   Creates a new service shell in Railway via `serviceCreate` mutation
    -   Connects a Docker image source via `serviceConnect` mutation with `type: IMAGE`
    -   Supports any Docker image from public or private registries (e.g., `nginx:latest`, `ghcr.io/org/app:tag`)
    -   Sets environment variables via `variableCollectionUpsert` mutation
    -   Triggers initial deployment via `serviceInstanceDeploy` mutation

2.  **Start Service (`startService` / `deployService`)**
    -   **Check**: Does service exist in Railway?
    -   **NO**: Run `createService` pipeline first (create service, connect image, set env vars, deploy)
    -   **YES**: 
        - If service has active deployment: Call `serviceInstanceRedeploy` to restart
        - If no active deployment: Call `deployService` (connect image if needed, then deploy)

3.  **Stop Service (`stopService`)**
    -   Gets active deployment ID from Railway API
    -   Calls `deploymentRemove` mutation to stop the service
    -   Service shell remains in Railway, but deployment is removed (scaled to zero)

4.  **Suicide Prevention (CRITICAL)**

    ```typescript
    const protectedServiceIds = getProtectedServiceIds(); // From RAILWAY_PROTECTED_SERVICE_IDS env var
    if (protectedServiceIds.has(targetServiceId)) {
      throw new Error("SUICIDE PREVENTION: Cannot operate on protected service");
    }
    ```

### B. Service Discovery & Sync

- **`syncAllServices()`**: Queries Railway project to get all services
- **`getServiceDetails()`**: Fetches service metadata, source (image), and environment variables
- **Real-time sync**: Services are queried on-demand with caching for performance
- **No drift issues**: Railway API is always authoritative

### C. Docker Image Deployment

Services are deployed from Docker container images:

- **Image Format**: Supports standard Docker image references
  - Public images: `nginx:latest`, `node:18-alpine`
  - Private registry: `ghcr.io/org/app:tag`, `docker.io/org/image:v1.0`
- **Image Connection**: `connectImageSource()` attaches image to service before deployment
- **Deployment**: `deployService()` triggers Railway to pull and run the container
- **Image Updates**: Changing image source triggers new deployment automatically

### D. Start/Stop Operations

**Start Service:**
1. Verify service exists (or create if needed)
2. Ensure Docker image source is connected
3. Deploy service instance (triggers container pull and start)
4. Monitor deployment via webhooks

**Stop Service:**
1. Get active deployment ID from Railway
2. Remove deployment via `deploymentRemove` mutation
3. Container stops, but service shell remains for future use

### E. Webhook Ingestion

- **Route**: `/api/webhooks/railway`
- **Security**: Verify `X-Railway-Signature` HMAC
- **Logic**: Handle `SUCCESS`, `FAILED`, `CRASHED`, `REMOVED`, `COMPLETED` events
- **Cache Invalidation**: Automatically invalidates cache on webhook events
- **Lock Management**: Releases operation locks on terminal states

### F. Observability

- **Service Status**: Real-time status from Railway API
- **Deployment Logs**: Support for `deploymentLogs` query (when available)
- **Activity Tracking**: Webhook events provide deployment lifecycle updates

## 6. Development Priorities

1.  **Setup**: Initialize Next.js + tRPC + Railway GraphQL client
2.  **Core**: Implement `RailwayServiceManager` with Docker image deployment and lifecycle management
3.  **Webhooks**: Implement webhook handler for real-time status updates
4.  **UI**: Build Dashboard with "New Service" form (Docker image input, env vars) and Start/Stop controls
