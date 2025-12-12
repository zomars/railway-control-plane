# Architectural Specification: The Railway Control Plane (RCP)

## 1. Executive Summary & Context

- **Role**: You are building a "Control Plane" application hosted directly on Railway.app.
- **Objective**: Manage the lifecycle of other Railway services ("Workers") within the same project to implement an "On-Demand" infrastructure model.
- **Core Mechanism**: The App acts as the Source of Truth for infrastructure. It:
  - Provisions services from Docker Images (Service Factory).
  - Starts services via GraphQL (Trigger Deploy).
  - Stops services via GraphQL (Remove Deployment / Scale to Zero).
  - Monitors status via Railway API.
- **Hard Constraint**: The Control Plane is a persistent service. It must manage ephemeral workers without ever accidentally killing itself ("Suicide Prevention").

## 2. Recommended Tech Stack

- **Framework**: Next.js (App Router)
- **Language**: TypeScript (Strict)
- **Communication**: tRPC (End-to-end type safety between Dashboard and Backend)
- **State Management**: TanStack Query (React Query)
- **API Client**: `graphql-request` (interacting with `https://backboard.railway.app/graphql/v2`)

## 3. Data Architecture: Stateless Control Plane

The Control Plane is **stateless** - it does not maintain a persistent database. **Railway API is the single source of truth** for all service information.

### Service Discovery

- Services are discovered by querying Railway's GraphQL API (`listServices()`)
- Service metadata (name, image, environment variables, deployment status) is fetched directly from Railway
- No local database synchronization required - Railway API provides real-time state

### Service State Tracking

Service states are derived from Railway deployment status:

- **STOPPED**: No active deployment or deployment status is `REMOVED`
- **BOOTING**: Deployment status is `BUILDING` or `DEPLOYING`
- **ACTIVE**: Deployment status is `SUCCESS`
- **ERROR**: Deployment status is `FAILED` or `CRASHED`
- **COMPLETED**: Deployment status is `COMPLETED` or `FINISHED` (for jobs)

## 4. The Finite State Machine (FSM)

The backend enforces state transitions based on Railway API responses. States are derived from Railway deployment status, not stored in a database.

| From          | To            | Trigger             | Logic                                                                                                                                                    |
| :------------ | :------------ | :------------------ | :------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **STOPPED**   | **BOOTING**   | User Action (Start) | 1. Check if service exists in Railway.<br>2. If not, call `createService` to create service with image.<br>3. Call `startService` to trigger deployment. |
| **BOOTING**   | **ACTIVE**    | Railway API         | Deployment status is `SUCCESS` (checked via Railway API polling).                                                                                        |
| **BOOTING**   | **ERROR**     | Railway API         | Deployment status is `FAILED` or `CRASHED` (checked via Railway API polling).                                                                            |
| **ACTIVE**    | **STOPPED**   | User Action (Stop)  | Call `stopService` to remove active deployment.                                                                                                          |
| **ACTIVE**    | **COMPLETED** | Railway API         | (Job Mode) Service exited with Code 0, status `COMPLETED` (checked via Railway API polling).                                                             |
| **COMPLETED** | **STOPPED**   | System Auto         | (Job Mode) Cleanup. Call `stopService`.                                                                                                                  |

## 5. Implementation Specifications

### A. The Service Manager (GraphQL Wrapper)

The `RailwayServiceManager` class handles all Railway API interactions.

1.  **Docker Container Deployment (`createService`)**

    - Creates a new service in Railway via `serviceCreate` mutation with image source
    - Supports any Docker image from public or private registries (e.g., `nginx:latest`, `ghcr.io/org/app:tag`)
    - Image is set during service creation in a single mutation

2.  **Start Service (`startService`)**

    - Triggers deployment via `serviceInstanceDeploy` mutation
    - Service must already exist (created via `createService`)

3.  **Stop Service (`stopService`)**

    - Gets active deployment ID from Railway API
    - Calls `deploymentRemove` mutation to stop the service
    - Service shell remains in Railway, but deployment is removed (scaled to zero)

4.  **Suicide Prevention (CRITICAL)**

    ```typescript
    const protectedServiceIds = getProtectedServiceIds() // From RAILWAY_PROTECTED_SERVICE_IDS env var
    if (protectedServiceIds.has(targetServiceId)) {
      throw new Error("SUICIDE PREVENTION: Cannot operate on protected service")
    }
    ```

### B. Service Discovery & Sync

- **`listServices()`**: Queries Railway project to get all services
- **`getServiceDetails()`**: Fetches service metadata, source (image), and environment variables
- **Real-time sync**: Services are queried on-demand from Railway API
- **No drift issues**: Railway API is always authoritative

### C. Docker Image Deployment

Services are deployed from Docker container images:

- **Image Format**: Supports standard Docker image references
  - Public images: `nginx:latest`, `node:18-alpine`
  - Private registry: `ghcr.io/org/app:tag`, `docker.io/org/image:v1.0`
- **Image Setting**: Image is set during service creation via `createService()` with image source
- **Deployment**: `startService()` triggers Railway to pull and run the container
- **Image Updates**: Changing image requires creating a new service with the updated image

### D. Start/Stop Operations

**Start Service:**

1. Service must already exist (created via `createService`)
2. Call `startService` to trigger deployment (triggers container pull and start)
3. Monitor deployment via Railway API polling

**Stop Service:**

1. Get active deployment ID from Railway
2. Remove deployment via `deploymentRemove` mutation
3. Container stops, but service shell remains for future use

### E. Observability

- **Service Status**: Real-time status from Railway API
- **Activity Tracking**: Deployment lifecycle updates via Railway API polling

## 6. Development Priorities

1.  **Setup**: Initialize Next.js + tRPC + Railway GraphQL client
2.  **Core**: Implement `RailwayServiceManager` with Docker image deployment and lifecycle management
3.  **UI**: Build Dashboard with "New Service" form (Docker image input, env vars) and Start/Stop controls
