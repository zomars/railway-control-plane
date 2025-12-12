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
- **PROVISIONING**: Service is being created (transient state during service creation)
- **BOOTING**: Deployment status is `BUILDING`, `DEPLOYING`, or `INITIALIZING`
- **ACTIVE**: Deployment status is `SUCCESS`
- **STOPPING**: Service deployment is being removed (transient state during stop operation)
- **ERROR**: Deployment status is `FAILED` or `CRASHED`
- **COMPLETED**: Deployment status is `COMPLETED` or `FINISHED` (for jobs)
- **ORPHANED**: Service exists but is in an unknown or inconsistent state

## 4. The Finite State Machine (FSM)

The backend enforces state transitions based on Railway API responses. States are derived from Railway deployment status, not stored in a database.

| From             | To               | Trigger              | Logic                                                                                                                                                    |
| :--------------- | :--------------- | :------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **STOPPED**      | **PROVISIONING** | User Action (Create) | Service creation initiated via `createService` with Docker image.                                                                                        |
| **PROVISIONING** | **STOPPED**      | System Auto          | Service creation completed, ready to start.                                                                                                              |
| **STOPPED**      | **BOOTING**      | User Action (Start)  | 1. Check if service exists in Railway.<br>2. If not, call `createService` to create service with image.<br>3. Call `startService` to trigger deployment. |
| **BOOTING**      | **ACTIVE**       | Railway API          | Deployment status is `SUCCESS` (checked via Railway API polling).                                                                                        |
| **BOOTING**      | **ERROR**        | Railway API          | Deployment status is `FAILED` or `CRASHED` (checked via Railway API polling).                                                                            |
| **BOOTING**      | **STOPPING**     | User Action (Stop)   | User stops service while it's booting. Call `stopService` to remove deployment.                                                                          |
| **ACTIVE**       | **STOPPING**     | User Action (Stop)   | Call `stopService` to remove active deployment.                                                                                                          |
| **STOPPING**     | **STOPPED**      | Railway API          | Deployment removal confirmed (checked via Railway API polling).                                                                                          |
| **ACTIVE**       | **COMPLETED**    | Railway API          | (Job Mode) Service exited with Code 0, status `COMPLETED` (checked via Railway API polling).                                                             |
| **COMPLETED**    | **STOPPED**      | System Auto          | (Job Mode) Cleanup. Call `stopService`.                                                                                                                  |
| **ERROR**        | **STOPPED**      | User Action (Stop)   | User manually stops failed service. Call `stopService`.                                                                                                  |
| **ERROR**        | **BOOTING**      | User Action (Start)  | User restarts failed service. Call `startService`.                                                                                                       |
| **ORPHANED**     | **STOPPED**      | System Auto          | Service in inconsistent state, reset to STOPPED.                                                                                                         |
| **ORPHANED**     | **BOOTING**      | User Action (Start)  | User attempts to start orphaned service. Call `startService`.                                                                                            |

**Note**: `INITIALIZING` deployment status from Railway API is automatically mapped to `BOOTING` state.

## 5. Implementation Specifications

### A. The Service Manager (GraphQL Wrapper)

The `RailwayServiceManager` class handles all Railway API interactions.

1. **Rate Limiting & Retry Logic**

   - **Token Bucket Rate Limiter**: Implements token bucket algorithm to stay under Railway's 10 requests/second limit

     - Default: 9 requests/second (1 req/s buffer to avoid hitting limit)
     - Shared across all requests via global rate limiter instance
     - Location: `lib/railway/client.ts`

   - **Exponential Backoff Retry**: Automatically retries on rate limit errors (429)
     - Max retries: 3 attempts
     - Base delay: 2 seconds, exponential backoff up to 30 seconds
     - Respects Railway's `Retry-After` header when provided
     - Extracts and logs rate limit information from `X-RateLimit-*` headers
     - Location: `lib/railway/service-manager.ts` (`withRetry` method)

2. **Operation Locks**

   - **In-Memory Locks**: Prevents concurrent operations on the same service

     - TTL-based expiration (30 seconds default)
     - Lock key format: `${serviceId}:${operation}` (e.g., "svc-123:start")
     - Automatic cleanup of expired locks every minute
     - Location: `lib/railway/locks.ts`

   - **Locked Operations**: Start, Stop, Delete operations are protected by locks
     - Prevents duplicate requests from causing race conditions
     - Returns `CONFLICT` error if operation is already in progress

3. **Docker Container Deployment (`createService`)**

   - Creates a new service in Railway via `serviceCreate` mutation with image source
   - Supports any Docker image from public or private registries (e.g., `nginx:latest`, `ghcr.io/org/app:tag`)
   - Image is set during service creation in a single mutation
   - **Image Validation**: Validates Docker image exists before creation (see Section 5.C)
   - **Image Normalization**: Converts short image names to fully qualified format (see Section 5.C)
   - **Service Name Generation**: Auto-generates service name from Docker image URL (see Section 5.C)

4. **Start Service (`startService`)**

   - Triggers deployment via `serviceInstanceDeploy` mutation
   - Service must already exist (created via `createService`)
   - Protected by operation locks to prevent concurrent start operations

5. **Stop Service (`stopService`)**

   - Gets active deployment ID from Railway API
   - Calls `deploymentRemove` mutation to stop the service
   - Service shell remains in Railway, but deployment is removed (scaled to zero)
   - Works for both `ACTIVE` and `BOOTING` states
   - Protected by operation locks and suicide prevention

6. **Delete Service (`deleteService`)**

   - Permanently removes service from Railway via `serviceDelete` mutation
   - Protected by suicide prevention (cannot delete protected services)
   - Protected by operation locks to prevent concurrent delete operations

7. **Suicide Prevention (CRITICAL)**

   ```typescript
   const protectedServiceIds = getProtectedServiceIds() // From RAILWAY_PROTECTED_SERVICE_IDS env var
   if (protectedServiceIds.has(targetServiceId)) {
     throw new Error("SUICIDE PREVENTION: Cannot operate on protected service")
   }
   ```

   - Applied to `stopService()` and `deleteService()` operations
   - Protected service IDs configured via `RAILWAY_PROTECTED_SERVICE_IDS` environment variable (comma-separated)
   - Prevents accidental shutdown or deletion of the Control Plane itself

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

#### Image Validation

Before creating a service, the system validates that the Docker image exists:

- **Docker Hub Validation**: For Docker Hub images, validates via Docker Registry API v2

  - Checks if image manifest exists at `https://registry-1.docker.io/v2/{namespace}/{repository}/manifests/{tag}`
  - Supports authenticated requests via `DOCKER_HUB_USERNAME` and `DOCKER_HUB_TOKEN` environment variables
  - Returns user-friendly error messages if image not found
  - Location: `server/routers/services.ts` (`validateDockerImage` function)

- **Other Registries**: For non-Docker Hub registries (e.g., `ghcr.io`, `quay.io`), validation is deferred to Railway
  - Railway will validate when attempting to pull the image
  - Private registry credentials must be configured in Railway project settings

#### Image Normalization

The system normalizes Docker image references to ensure Railway API compatibility:

- **Short Names**: Converts short image names to fully qualified Docker Hub format

  - `busybox` → `docker.io/library/busybox:latest`
  - `busybox:1.35` → `docker.io/library/busybox:1.35`
  - `org/image` → `docker.io/org/image:latest`

- **Tag Handling**: Ensures all images have explicit tags (defaults to `latest` if missing)

  - Preserves existing tags
  - Handles port numbers in registry URLs correctly (e.g., `localhost:5000/image`)

- **Location**: `server/routers/services.ts` (`normalizeImageForRailway` function)

#### Service Name Generation

Service names are automatically generated from Docker image URLs:

- **Extraction**: Extracts image name from image URL (last segment before tag)

  - `ghcr.io/org/app:tag` → `app`
  - `nginx:latest` → `nginx`
  - `docker.io/library/busybox` → `busybox`

- **Sanitization**: Converts to Railway-compatible service name

  - Lowercase conversion
  - Alphanumeric and hyphens only
  - Removes consecutive hyphens
  - Trims leading/trailing hyphens
  - Maximum length: 63 characters

- **Conflict Detection**: Checks if service name already exists before creation
  - Returns `CONFLICT` error if service with same name exists
  - Location: `server/routers/services.ts` (`generateServiceName` function)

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

#### Conditional Polling Strategy

The frontend implements smart polling to optimize for Railway Hobby plan rate limits (1,000 requests/hour, 10 requests/second):

- **Fast Polling (5 seconds)**: When services are in transitioning states

  - Triggers when any service has status `BOOTING` or `STOPPING`
  - Provides near real-time updates during state transitions
  - Rate: ~720 requests/hour per user (well under 1,000/hour limit)

- **Normal Polling (30 seconds)**: When all services are stable

  - Used when no services are transitioning
  - Reduces API calls while maintaining reasonable freshness
  - Rate: ~120 requests/hour per user (well under 1,000/hour limit)

- **Background Polling**: Disabled to prevent unnecessary API calls

  - Polling only occurs when browser tab is active
  - Refetches on window focus (user-initiated)

- **Location**: `app/page.tsx` (React Query `refetchInterval` configuration)

### F. Advanced Features

#### Enhanced Error Handling

- **Comprehensive Error Extraction**: Extracts detailed error information from Railway API responses

  - Parses GraphQL error arrays
  - Extracts error paths, codes, and trace IDs
  - Provides context about which field/argument caused the error
  - Location: `lib/railway/service-manager.ts` (`extractAllRailwayErrors` method)

- **User-Friendly Error Messages**: Converts technical Railway API errors to actionable messages

  - Image validation errors with specific failure reasons
  - Service not found errors
  - Authentication/authorization errors
  - Location: `lib/utils/error-extraction.ts`

- **Global Error Handler**: Centralized error logging for all Railway GraphQL requests
  - Logs full error details including request/response information
  - Extracts operation names from queries/mutations
  - Provides concise summaries for quick debugging
  - Location: `lib/railway/client.ts` (`handleGraphQLError` function)

#### Service Discovery Enhancements

- **Source Information**: Fetches service source (image, repo, branch) from Railway API

  - Included in `listServices()` response
  - Used for displaying image information in UI
  - Location: `server/routers/services.ts` (service enrichment)

- **Project Context**: Identifies whether services belong to the same project
  - Distinguishes between "Same Project (Local)" and "External (Remote)" services
  - Helps identify services from other Railway projects

## 7. Environment Variables

Required environment variables:

- **`RAILWAY_API_TOKEN`**: Railway API token (from Project Settings)
- **`RAILWAY_PROJECT_ID`**: Railway project ID where services are managed
- **`RAILWAY_ENVIRONMENT_ID`**: (Optional) Target environment ID, defaults to "local-env"
- **`RAILWAY_PROTECTED_SERVICE_IDS`**: (Required) Comma-separated list of service IDs to protect from stop/delete operations (for suicide prevention)
- **`CONTROL_PLANE_PASSWORD`**: Password required for authentication/login

Optional environment variables:

- **`DOCKER_HUB_USERNAME`**: (Optional) Docker Hub username for authenticated image validation requests
- **`DOCKER_HUB_TOKEN`**: (Optional) Docker Hub Personal Access Token (PAT) for authenticated API requests
  - Increases rate limits for Docker Hub API calls
  - Allows validation of private Docker Hub images
  - If not provided, system attempts validation without authentication (may hit rate limits)

## 8. Development Priorities

1. **Setup**: Initialize Next.js + tRPC + Railway GraphQL client
2. **Core**: Implement `RailwayServiceManager` with Docker image deployment and lifecycle management
3. **UI**: Build Dashboard with "New Service" form (Docker image input, env vars) and Start/Stop controls
